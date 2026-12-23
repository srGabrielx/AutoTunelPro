/**
 * Melody Pipeline — Structured, musically coherent melody generation.
 *
 * This module implements a multi-stage pipeline that transforms raw parameters
 * into melodies with harmonic awareness, motif development, voice leading,
 * and phrasing. It composes ON TOP of the existing engine — the output format
 * is identical to the original `MelodyResult`.
 *
 * Pipeline stages:
 *  1. Musical context creation (root, scale, chord progression)
 *  2. Motif generation (2-4 note rhythmic/melodic seed)
 *  3. Phrase construction (motif + variations across 4 beats)
 *  4. Voice leading & register correction
 *  5. Rhythmic refinement (rests, durations, syncopation)
 *  6. Deterministic humanization (velocity variation)
 *  7. Final validation (scale membership, register bounds)
 */

import { pick } from "../music/random.ts";
import { KEYS, SCALES, STYLES } from "../music/styles.ts";
import type { GenerateOptions, MelodyNote, StyleId } from "../music/types.ts";
import {
  GENRE_MELODY_PROFILES,
  type ChordDegrees,
  type GenreMelodyProfile,
} from "./melody-context.ts";

// ============================================================
// INTERNAL TYPES
// ============================================================

interface MotifNote {
  /** Offset in steps from phrase start */
  offset: number;
  /** Scale degree index (0-based into scaleIntervals) */
  degree: number;
  /** Duration in steps */
  duration: number;
}

interface PipelineContext {
  root: number;
  scaleIntervals: number[];
  scaleSize: number;
  profile: GenreMelodyProfile;
  complexity: number;
  random: () => number;
  style: StyleId;
  sharedProgression?: ChordDegrees[];
}

// ============================================================
// STAGE 1: CREATE MUSICAL CONTEXT
// ============================================================

function createContext(
  options: GenerateOptions,
  random: () => number,
): PipelineContext {
  const preset = STYLES[options.style] ?? STYLES["trap-br"];
  const root = KEYS[options.key || "C"] ?? 60;
  const comp = Math.min(5, Math.max(1, options.complexity || 3));

  const scaleIntervals =
    options.scale && SCALES[options.scale]
      ? SCALES[options.scale].intervals
      : preset.scale;

  return {
    root,
    scaleIntervals,
    scaleSize: scaleIntervals.length,
    profile: GENRE_MELODY_PROFILES[options.style] ?? GENRE_MELODY_PROFILES["trap-br"],
    complexity: comp,
    random,
    style: options.style,
    sharedProgression: options.compositionPlan?.harmonicGrid.map((region) => ({
      label: region.label,
      tones: [...region.chordDegrees],
    })),
  };
}

// ============================================================
// STAGE 2: SELECT CHORD PROGRESSION
// ============================================================

function selectProgression(ctx: PipelineContext): ChordDegrees[] {
  if (ctx.sharedProgression && ctx.sharedProgression.length > 0) {
    return ctx.sharedProgression;
  }
  const progressions = ctx.profile.progressions;
  return pick(ctx.random, progressions);
}

// ============================================================
// STAGE 3: GENERATE MOTIF
// ============================================================

// Genre-calibrated 1-beat rhythmic cells (strictly ascending offsets inside 0..3, zero collisions)
const RHYTHM_CELLS: Record<"trap" | "groove" | "soul", Array<{ offsets: number[]; durations: number[] }>> = {
  trap: [
    { offsets: [0, 2, 3], durations: [2, 1, 1] },
    { offsets: [0, 3], durations: [3, 1] },
    { offsets: [0, 2], durations: [2, 2] },
    { offsets: [0, 1, 3], durations: [1, 2, 1] },
    { offsets: [0, 1, 2], durations: [1, 1, 2] },
  ],
  groove: [
    { offsets: [0, 2, 3], durations: [2, 1, 1] },
    { offsets: [0, 1, 3], durations: [1, 2, 1] },
    { offsets: [0, 3], durations: [2, 1] },
    { offsets: [0, 2], durations: [2, 2] },
  ],
  soul: [
    { offsets: [0, 2], durations: [2, 2] },
    { offsets: [0, 3], durations: [3, 1] },
    { offsets: [0, 2, 3], durations: [2, 1, 2] },
    { offsets: [0, 1, 3], durations: [1, 2, 2] },
  ],
};

function getRhythmCellFamily(style: StyleId): "trap" | "groove" | "soul" {
  if (style === "funk" || style === "amapiano") return "groove";
  if (style === "boombap-default" || style === "hip-hop" || style === "reggae-default") return "soul";
  return "trap";
}

/**
 * Creates a clean, non-colliding melodic seed (motif) of 2-3 notes.
 * Starts on a strong chord tone and moves with expressive stepwise/chord-tone motion.
 */
function generateMotif(ctx: PipelineContext, chordTones: number[]): MotifNote[] {
  const family = getRhythmCellFamily(ctx.style);
  const cells = RHYTHM_CELLS[family];
  // Lower complexity favors spacious 2-note hooks; higher complexity unlocks 3-note syncopations
  const eligibleCells =
    ctx.complexity <= 2
      ? cells.filter((c) => c.offsets.length <= 2)
      : cells;
  const chosenCell = pick(ctx.random, eligibleCells.length > 0 ? eligibleCells : cells);
  const motif: MotifNote[] = [];

  // Start on a strong chord tone (root, 3rd, or 5th)
  let currentDegree = chordTones[Math.floor(ctx.random() * chordTones.length)];
  const primaryDirection = ctx.random() > 0.45 ? 1 : -1;

  for (let i = 0; i < chosenCell.offsets.length; i++) {
    const offset = chosenCell.offsets[i];
    const baseDur = chosenCell.durations[i] ?? 1;
    const duration =
      ctx.random() < ctx.profile.longNoteProbability
        ? Math.max(baseDur, ctx.profile.durations[1] ?? baseDur)
        : baseDur;

    motif.push({
      offset,
      degree: currentDegree,
      duration,
    });

    // Prefer musical stepwise motion or expressive 3rd leap within scale
    const keepDirection = ctx.random() > 0.35;
    const direction = keepDirection ? primaryDirection : -primaryDirection;
    const stepSize = ctx.random() > 0.72 ? 2 : 1;
    currentDegree =
      (((currentDegree + direction * stepSize) % ctx.scaleSize) + ctx.scaleSize) % ctx.scaleSize;
  }

  return motif;
}

// ============================================================
// STAGE 4: DEVELOP MOTIF INTO PHRASES
// ============================================================

/**
 * Develops the motif across 4 beats using a coherent A-A'-B-C musical hook arc:
 *  - Beat 0 (Call): States the motif clearly on chord tones.
 *  - Beat 1 (Echo): Transposes the motif smoothly to Beat 1's harmony.
 *  - Beat 2 (Peak): Lifts tension / inverts contour for emotional climax.
 *  - Beat 3 (Cadence): Resolves cleanly toward tonic/fifth with optional turnaround pickup.
 */
function developPhrases(
  ctx: PipelineContext,
  motif: MotifNote[],
  progression: ChordDegrees[],
): MelodyNote[] {
  const notes: MelodyNote[] = [];
  const beatsPerBar = 4;
  const stepsPerBeat = 4;
  const motifRoot = progression[0].tones[0];

  for (let beat = 0; beat < beatsPerBar; beat++) {
    const beatStart = beat * stepsPerBeat;
    const chord = progression[beat] ?? progression[0];
    const chordRoot = chord.tones[0];

    for (let i = 0; i < motif.length; i++) {
      const motifNote = motif[i];

      // Give phrases natural breathing room on non-anchor notes (never rest beat 0 start)
      const restChance =
        beat === 3 && i === motif.length - 1
          ? ctx.profile.restProbability * 0.65
          : ctx.profile.restProbability;
      if (beat > 0 && i > 0 && ctx.random() < restChance) {
        continue;
      }

      // Calculate step position
      let step = beatStart + motifNote.offset;
      if (step >= 16) continue;

      if (notes.some((n) => n.step === step)) {
        step += 1;
        if (step >= 16 || notes.some((n) => n.step === step)) continue;
      }

      // Structured hook arc per beat
      let degree = motifNote.degree;
      if (beat === 1) {
        // Beat 1: Harmonic echo transposed to current chord
        const shift = chordRoot - motifRoot;
        degree = (((degree + shift) % ctx.scaleSize) + ctx.scaleSize) % ctx.scaleSize;
      } else if (beat === 2) {
        // Beat 2: Emotional peak — melodic lift or inversion
        if (ctx.random() < 0.55) {
          const lift = 1 + (ctx.random() > 0.65 ? 1 : 0);
          degree = (((degree + lift) % ctx.scaleSize) + ctx.scaleSize) % ctx.scaleSize;
        } else {
          const centerDegree = motif[0].degree;
          const originalOffset = motifNote.degree - centerDegree;
          degree =
            (((centerDegree - originalOffset) % ctx.scaleSize) + ctx.scaleSize) % ctx.scaleSize;
        }
      } else if (beat === 3) {
        // Beat 3: Cadential resolution anchoring back to chord tones / tonic
        if (i === 0) {
          degree = chord.tones[Math.floor(ctx.random() * chord.tones.length)];
        } else if (i === motif.length - 1) {
          // Turnaround leading note back into beat 0 tonic
          degree =
            ctx.random() > 0.4
              ? progression[0].tones[0]
              : findNearestChordTone(degree, chord.tones, ctx.scaleSize);
        } else {
          const shift = chordRoot - motifRoot;
          degree = (((degree + shift) % ctx.scaleSize) + ctx.scaleSize) % ctx.scaleSize;
        }
      }

      // Strong beats (step 0, 4, 8, 12) anchor firmly to harmony
      const isStrongBeat = step % 4 === 0;
      if (isStrongBeat && ctx.random() > 0.15) {
        degree = findNearestChordTone(degree, chord.tones, ctx.scaleSize);
      }

      const interval = ctx.scaleIntervals[degree % ctx.scaleSize];
      const octaveOffset = selectOctave(ctx, beat);
      const midiNote = ctx.root + interval + octaveOffset;

      // Phrase-aware velocity shaping
      const baseVelocity = isStrongBeat
        ? beat === 0 || beat === 2
          ? 98
          : 92
        : step % 2 === 0
          ? 86
          : 76;

      notes.push({
        step,
        note: midiNote,
        velocity: baseVelocity,
        duration: motifNote.duration,
      });
    }

    // Subtle syncopated grace/passing ornament on higher complexity (spacious, never crowds downbeat)
    if (ctx.complexity >= 4 && beat !== 0 && ctx.random() > 0.74) {
      const weakStep = beatStart + (ctx.random() > 0.45 ? 3 : 1);
      if (weakStep < 16 && !notes.some((n) => n.step === weakStep)) {
        const anchorDegree = chord.tones[Math.floor(ctx.random() * chord.tones.length)];
        const neighborOffset = ctx.random() > 0.5 ? 1 : -1;
        const passingDegree =
          (((anchorDegree + neighborOffset) % ctx.scaleSize) + ctx.scaleSize) % ctx.scaleSize;
        const passingInterval = ctx.scaleIntervals[passingDegree];
        const octave = selectOctave(ctx, beat);
        notes.push({
          step: weakStep,
          note: ctx.root + passingInterval + octave,
          velocity: 72,
          duration: 1,
        });
      }
    }
  }

  return notes;
}

// ============================================================
// STAGE 5: VOICE LEADING & REGISTER CORRECTION
// ============================================================

/**
 * Corrects large melodic jumps and enforces register limits.
 */
function applyVoiceLeading(notes: MelodyNote[], ctx: PipelineContext): MelodyNote[] {
  if (notes.length < 2) return notes;

  // Sort by step first
  const sorted = [...notes].sort((a, b) => a.step - b.step);

  // Enforce register limits (MIDI 48-84 for most instruments)
  const minMidi = ctx.root + ctx.profile.registerRange[0];
  const maxMidi = ctx.root + ctx.profile.registerRange[1];
  const safeMin = Math.max(36, minMidi);
  const safeMax = Math.min(96, maxMidi);

  for (let i = 0; i < sorted.length; i++) {
    // Clamp to register
    while (sorted[i].note < safeMin) sorted[i] = { ...sorted[i], note: sorted[i].note + 12 };
    while (sorted[i].note > safeMax) sorted[i] = { ...sorted[i], note: sorted[i].note - 12 };

    // Voice leading: limit jump to maxJump semitones
    if (i > 0) {
      const prev = sorted[i - 1].note;
      const jump = Math.abs(sorted[i].note - prev);
      if (jump > ctx.profile.maxJump) {
        // First try every in-register octave equivalent. The old alternating
        // while-loop could bounce forever between two pitches (for example a
        // six-semitone jump with maxJump=5, reproduced by hip-hop seed 8).
        const original = sorted[i].note;
        let candidate = original;
        let bestJump = Math.abs(candidate - prev);
        let bestDisplacement = 0;
        for (let octave = -5; octave <= 5; octave++) {
          const octaveCandidate = original + octave * 12;
          if (octaveCandidate < safeMin || octaveCandidate > safeMax) continue;
          const jump = Math.abs(octaveCandidate - prev);
          const displacement = Math.abs(octaveCandidate - original);
          if (
            jump < bestJump ||
            (jump === bestJump && displacement < bestDisplacement)
          ) {
            candidate = octaveCandidate;
            bestJump = jump;
            bestDisplacement = displacement;
          }
        }

        // If still exceeding maxJump, snap candidate to nearest valid scale note within maxJump distance
        if (Math.abs(candidate - prev) > ctx.profile.maxJump) {
          let best = candidate;
          let bestDiff = Infinity;
          for (let oct = -2; oct <= 4; oct++) {
            for (const inter of ctx.scaleIntervals) {
              const pitch = ctx.root + inter + oct * 12;
              if (pitch >= safeMin && pitch <= safeMax && Math.abs(pitch - prev) <= ctx.profile.maxJump) {
                const diff = Math.abs(pitch - candidate);
                if (diff < bestDiff) {
                  bestDiff = diff;
                  best = pitch;
                }
              }
            }
          }
          candidate = best;
        }

        sorted[i] = { ...sorted[i], note: candidate };
      }
    }
  }

  return sorted;
}

// ============================================================
// STAGE 6: HUMANIZE VELOCITY (DETERMINISTIC)
// ============================================================

function humanizeVelocity(notes: MelodyNote[], random: () => number): MelodyNote[] {
  return notes.map((note) => {
    const variation = Math.round((random() * 2 - 1) * 12);
    const velocity = Math.max(55, Math.min(120, note.velocity + variation));
    return { ...note, velocity };
  });
}

// ============================================================
// STAGE 7: VALIDATE
// ============================================================

/**
 * Ensures all notes belong to the scale (allowing chromatic passing tones
 * within ±1 semitone on weak beats only).
 */
function validateNotes(notes: MelodyNote[], ctx: PipelineContext): MelodyNote[] {
  const scaleSet = new Set<number>();
  // Build set of all valid MIDI notes across octaves
  for (let octave = -2; octave <= 4; octave++) {
    for (const interval of ctx.scaleIntervals) {
      scaleSet.add(ctx.root + interval + octave * 12);
    }
  }

  return notes.filter((note) => {
    // Must have valid step
    if (note.step < 0 || note.step >= 16) return false;
    // Must have valid velocity
    if (note.velocity <= 0 || note.velocity > 127) return false;
    // Must have positive duration
    if (note.duration <= 0) return false;
    // Must not be NaN
    if (!Number.isFinite(note.note)) return false;

    // Check scale membership (allow ±1 semitone passing tones on weak beats)
    if (!scaleSet.has(note.note)) {
      const isWeakBeat = note.step % 4 !== 0;
      const isNeighbor = scaleSet.has(note.note - 1) || scaleSet.has(note.note + 1);
      if (!(isWeakBeat && isNeighbor)) {
        // Snap to nearest scale note
        let bestNote = note.note;
        let bestDist = Infinity;
        for (const sn of scaleSet) {
          const dist = Math.abs(sn - note.note);
          if (dist < bestDist) {
            bestDist = dist;
            bestNote = sn;
          }
        }
        return { ...note, note: bestNote } as unknown as boolean; // will be handled below
      }
    }
    return true;
  }).map((note) => {
    // Second pass: snap invalid notes
    const scaleArr = Array.from(scaleSet);
    if (!scaleSet.has(note.note)) {
      const isWeakBeat = note.step % 4 !== 0;
      const isNeighbor = scaleSet.has(note.note - 1) || scaleSet.has(note.note + 1);
      if (!(isWeakBeat && isNeighbor)) {
        let bestNote = note.note;
        let bestDist = Infinity;
        for (const sn of scaleArr) {
          const dist = Math.abs(sn - note.note);
          if (dist < bestDist) {
            bestDist = dist;
            bestNote = sn;
          }
        }
        return { ...note, note: bestNote };
      }
    }
    return note;
  });
}

// ============================================================
// HELPERS
// ============================================================

function findNearestChordTone(
  degree: number,
  chordTones: number[],
  scaleSize: number,
): number {
  let best = chordTones[0];
  let bestDist = Infinity;
  for (const ct of chordTones) {
    const wrapped = ((ct % scaleSize) + scaleSize) % scaleSize;
    const wrappedDegree = ((degree % scaleSize) + scaleSize) % scaleSize;
    const dist = Math.min(
      Math.abs(wrapped - wrappedDegree),
      scaleSize - Math.abs(wrapped - wrappedDegree),
    );
    if (dist < bestDist) {
      bestDist = dist;
      best = wrapped;
    }
  }
  return best;
}

function selectOctave(ctx: PipelineContext, beat: number): number {
  // Keep register cohesive and singable across all 4 beats (melodic peak comes from scale-degree lift)
  const contour = [0, 0, 0, 0];
  const baseOctave = contour[beat] || 0;

  if (ctx.complexity >= 5 && beat === 2 && ctx.random() > 0.86) {
    return baseOctave + 12;
  }

  return baseOctave;
}

// ============================================================
// MAIN PIPELINE
// ============================================================

/**
 * Generates a melody through the structured pipeline.
 * Returns MelodyNote[] compatible with the existing MelodyResult format.
 */
export function runMelodyPipeline(options: GenerateOptions, random: () => number): MelodyNote[] {
  // Stage 1: Create musical context
  const ctx = createContext(options, random);

  // Stage 2: Select chord progression
  const progression = selectProgression(ctx);

  // Stage 3: Generate motif from first chord
  const firstChordTones = progression[0].tones.map(
    (t) => ((t % ctx.scaleSize) + ctx.scaleSize) % ctx.scaleSize,
  );
  const motif = generateMotif(ctx, firstChordTones);

  // Stage 4: Develop motif into phrases across 4 beats
  let notes = developPhrases(ctx, motif, progression);

  // Stage 5: Voice leading & register correction
  notes = applyVoiceLeading(notes, ctx);

  // Stage 6: Humanize velocity
  notes = humanizeVelocity(notes, random);

  // Stage 7: Validate
  notes = validateNotes(notes, ctx);

  // Re-apply voice leading after validation to guarantee maxJump invariant
  notes = applyVoiceLeading(notes, ctx);

  // Ensure at least some notes exist (fallback)
  if (notes.length < 2) {
    const root = ctx.root;
    const third = ctx.scaleIntervals[2 % ctx.scaleSize] || 3;
    const fifth = ctx.scaleIntervals[4 % ctx.scaleSize] || 7;
    notes = [
      { step: 0, note: root, velocity: 95, duration: 2 },
      { step: 4, note: root + third, velocity: 85, duration: 1 },
      { step: 8, note: root + fifth, velocity: 90, duration: 2 },
      { step: 12, note: root, velocity: 88, duration: 1 },
    ];
  }

  // Remove duplicate steps (keep first) and trim overlapping note tails so phrases stay crisp & articulated
  const seen = new Set<number>();
  const deduped: MelodyNote[] = [];
  for (const n of notes) {
    if (!seen.has(n.step)) {
      seen.add(n.step);
      deduped.push(n);
    }
  }

  deduped.sort((a, b) => a.step - b.step);
  for (let i = 0; i < deduped.length; i++) {
    const curr = deduped[i];
    const next = deduped[i + 1];
    const maxNonOverlapDur = next ? Math.max(1, next.step - curr.step) : Math.max(1, 16 - curr.step);
    if (curr.duration > maxNonOverlapDur) {
      deduped[i] = { ...curr, duration: maxNonOverlapDur };
    }
  }

  return deduped;
}
