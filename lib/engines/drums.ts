import { makeSeed } from "../music/random.ts";
import { STYLES } from "../music/styles.ts";
import type { DrumHit, DrumResult, DrumRoll, GenerateOptions, StyleId } from "../music/types.ts";
import { buildCompositionPlan, type CompositionPlan } from "../music/composition-plan.ts";

// Default Groove DNA per Genre
const GENRE_GROOVE_DNA: Record<
  StyleId,
  {
    defaultSwing: number;
    defaultRollDensity: number;
    defaultHumanize: number;
    favoredRollCount: 2 | 3 | 4 | 6;
    pitchDropProbability: number;
    swingOffsetMs: number;
  }
> = {
  "trap-br": {
    defaultSwing: 25,
    defaultRollDensity: 65,
    defaultHumanize: 50,
    favoredRollCount: 2, // 1/32 roll
    pitchDropProbability: 0.25,
    swingOffsetMs: 6,
  },
  "trap-uk": {
    defaultSwing: 40,
    defaultRollDensity: 80,
    defaultHumanize: 60,
    favoredRollCount: 3, // Triplet 1/24 & Sextuplets
    pitchDropProbability: 0.75, // Signature Drill Hat Drop
    swingOffsetMs: 10,
  },
  "trap-usa": {
    defaultSwing: 20,
    defaultRollDensity: 70,
    defaultHumanize: 45,
    favoredRollCount: 4, // 1/64 fast rolls & 1/32
    pitchDropProbability: 0.4,
    swingOffsetMs: 4,
  },
  "funk": {
    defaultSwing: 60,
    defaultRollDensity: 40,
    defaultHumanize: 70,
    favoredRollCount: 2,
    pitchDropProbability: 0.1,
    swingOffsetMs: 14,
  },
  "hip-hop": {
    defaultSwing: 55,
    defaultRollDensity: 30,
    defaultHumanize: 85,
    favoredRollCount: 2,
    pitchDropProbability: 0.05,
    swingOffsetMs: 12,
  },
  "amapiano": {
    defaultSwing: 50,
    defaultRollDensity: 60,
    defaultHumanize: 65,
    favoredRollCount: 3,
    pitchDropProbability: 0.2,
    swingOffsetMs: 10,
  },
  "reggae-default": {
    defaultSwing: 30,
    defaultRollDensity: 10,
    defaultHumanize: 80,
    favoredRollCount: 2,
    pitchDropProbability: 0,
    swingOffsetMs: 5,
  },
  "boombap-default": {
    defaultSwing: 65,
    defaultRollDensity: 30,
    defaultHumanize: 75,
    favoredRollCount: 2,
    pitchDropProbability: 0.05,
    swingOffsetMs: 15,
  },
  "hiphop-default": {
    defaultSwing: 40,
    defaultRollDensity: 50,
    defaultHumanize: 50,
    favoredRollCount: 3,
    pitchDropProbability: 0.1,
    swingOffsetMs: 8,
  },
  "dubstep-default": {
    defaultSwing: 0,
    defaultRollDensity: 85,
    defaultHumanize: 20,
    favoredRollCount: 4,
    pitchDropProbability: 0.5,
    swingOffsetMs: 0,
  },
};

/**
 * Deterministic PRNG based on seed, track name, step and sub-index.
 * Guarantees identical output across playback and WAV rendering.
 */
function deterministicRng(seed: number, track: string, step: number, subIndex = 0): number {
  let h = (seed ^ (step * 397) ^ (subIndex * 1009)) >>> 0;
  for (let i = 0; i < track.length; i++) {
    h = Math.imul(h ^ track.charCodeAt(i), 2246822507) >>> 0;
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507) >>> 0;
  h = (h ^ (h >>> 13)) >>> 0;
  return (h >>> 0) / 4294967296;
}

export function generateDrums(options: GenerateOptions): DrumResult {
  const seed = makeSeed(options.seed);
  const preset = STYLES[options.style] ?? STYLES["trap-br"];
  const dna = GENRE_GROOVE_DNA[options.style] ?? GENRE_GROOVE_DNA["trap-br"];
  const hits: DrumHit[] = [];
  const comp = Math.min(5, Math.max(1, options.complexity || 3));
  const profile = options.drumProfile;
  
  // Create or reuse the composition plan
  const plan: CompositionPlan = options.compositionPlan ?? buildCompositionPlan(options, () => deterministicRng(seed, "plan", 0));

  // Effective groove parameters
  const effectiveSwing = options.swing !== undefined ? options.swing : dna.defaultSwing;
  const effectiveRolls = options.rollDensity !== undefined ? options.rollDensity : dna.defaultRollDensity;
  const effectiveHumanize = options.humanize !== undefined ? options.humanize : dna.defaultHumanize;

  const getMicroTiming = (drum: string, step: number) => {
    const isOffbeat = step % 2 === 1;
    if ((drum === "kick" || drum === "snare") && step % 4 === 0) {
      return 0;
    }
    const swingMs = isOffbeat ? dna.swingOffsetMs * (effectiveSwing / 50) : 0;
    
    // Add emphasis for reggae/amapiano if profile requests it
    const offbeatEmphasis = isOffbeat && profile?.offbeatEmphasis ? 10 : 0;
    
    const jitterFactor = deterministicRng(seed, `${drum}-jitter`, step) * 2 - 1;
    const humanizeJitter = jitterFactor * (effectiveHumanize / 100) * 3.5;
    return Math.max(-15, Math.min(15, Math.round(swingMs + humanizeJitter)));
  };

  const getHumanizedVel = (drum: string, step: number, base: number) => {
    const isOffbeat = step % 2 === 1;
    const velNoise = deterministicRng(seed, `${drum}-vel`, step) * 2 - 1;
    const range = (effectiveHumanize / 100) * 20;
    const offset = velNoise * range;
    const offbeatBoost = isOffbeat && profile?.offbeatEmphasis ? 15 : 0;
    return Math.max(35, Math.min(127, Math.round(base + offset + offbeatBoost)));
  };

  const add = (
    step: number,
    drum: DrumHit["drum"],
    baseVel = 88,
    extra?: Partial<Omit<DrumHit, "step" | "drum" | "velocity">>
  ) => {
    hits.push({
      step,
      drum,
      velocity: getHumanizedVel(drum, step, baseVel),
      microTimingMs: getMicroTiming(drum, step),
      ...extra,
    });
  };

  for (let bar = 0; bar < plan.timeline.bars; bar++) {
    const barStart = bar * plan.timeline.stepsPerBar;
    
    // 1. Snare / Clap Placement
    const mainSnareDrum: DrumHit["drum"] = deterministicRng(seed, "prefer-clap", 0) > 0.4 ? "clap" : "snare";
    
    const snareSteps = profile?.snareOn ?? [4, 12];

    snareSteps.forEach(snareStep => {
      const globalStep = barStart + snareStep;
      add(globalStep, mainSnareDrum, 104);
      
      // Layer snare + clap on strongest backbeats
      if (comp >= 3 && deterministicRng(seed, "layer-clap", globalStep) > 0.4) {
        add(globalStep, "clap", 92);
      }
    });
      
    // 2. Kick Placement (Downbeats and Syncopations)
    plan.rhythmicAnchors
      .filter(a => a.step >= barStart && a.step < barStart + plan.timeline.stepsPerBar && (a.type === "downbeat" || a.type === "syncopation"))
      .forEach(anchor => {
        if (anchor.type === "downbeat") {
          add(anchor.step, "kick", 108);
        } else if (anchor.type === "syncopation") {
          const syncProb = profile?.kickSyncopation ?? 0.5;
          if (deterministicRng(seed, "kick-sync", anchor.step) < anchor.weight * (comp / 2) * syncProb * 2) {
            add(anchor.step, "kick", 85 + (anchor.weight * 10));
          }
        }
      });

    // 2.5 Ghost Notes
    if (profile?.ghostNoteProbability && profile.ghostNoteProbability > 0) {
      plan.rhythmicAnchors
        .filter(a => a.step >= barStart && a.step < barStart + plan.timeline.stepsPerBar && a.type === "ghost")
        .forEach(anchor => {
          if (deterministicRng(seed, "ghost-note", anchor.step) < profile.ghostNoteProbability!) {
             add(anchor.step, mainSnareDrum, 50 + (anchor.weight * 20));
          }
        });
    }

    // 3. Hi-Hats with Expressive Groove Dynamics, Pitch Drops & Filter-Sweep Rolls
    const rollChanceThreshold = 1.0 - (effectiveRolls / 100) * 0.58;

    for (let s = barStart; s < barStart + plan.timeline.stepsPerBar; s++) {
      const localStep = s - barStart;
      const isStrongBeat = localStep % 4 === 0;
      const isOffbeat = localStep % 2 === 1;
      const isPreSnare = localStep % 4 === 3; // Steps 3, 7, 11, 15 lead into snare/downbeat
      const isTurnaround = localStep === 7 || localStep === 14 || localStep === 15;

      const energy = plan.energyCurve[s] ?? 0.5;

      // Determine base hat type (tasteful open-hat accents on syncopated pocket steps)
      const isOpenHatAcc =
        isOffbeat &&
        !isPreSnare &&
        deterministicRng(seed, "openhat-acc", s) > 0.72;
      let hatType: DrumHit["drum"] = isOpenHatAcc ? "open-hat" : "hat";

      if (localStep % 8 === 6 && deterministicRng(seed, "accent-openhat", s) > 0.48) {
        hatType = "open-hat";
      }

      // Natural drummer/trap producer velocity pocket:
      // Downbeats anchor, 8ths push, 16ths ghost softly so rolls & open-hats pop
      let stepVel =
        localStep % 8 === 0
          ? 96
          : isStrongBeat
            ? 90
            : localStep % 4 === 2
              ? 84
              : isPreSnare
                ? 76
                : 68;

      // Should we roll? Higher energy & turnaround steps attract signature trap/drill rolls
      const turnaroundBonus = isTurnaround ? -0.12 : 0;
      const dynamicRollChance =
        (profile?.hatRollThreshold ?? rollChanceThreshold) +
        (0.8 - energy) * 0.48 +
        turnaroundBonus;
      let roll: DrumRoll | undefined = undefined;

      const allowRolls =
        hatType === "hat" &&
        !isStrongBeat &&
        (profile?.hatRolls ?? true) &&
        (comp >= 3 || (comp >= 2 && isTurnaround));

      if (allowRolls && deterministicRng(seed, "hat-roll", s) > dynamicRollChance) {
        const favored = profile?.favoredRollCount ?? dna.favoredRollCount;
        const rollPick = deterministicRng(seed, "roll-count", s);
        const rollCount: DrumRoll["count"] =
          comp >= 4 && isTurnaround && rollPick > 0.72
            ? 6
            : rollPick > 0.36
              ? favored
              : 2;

        const pitchProb =
          (profile?.pitchDropProbability ?? dna.pitchDropProbability) +
          (isTurnaround ? 0.2 : 0);
        const appliesPitchDrop = deterministicRng(seed, "pitch-drop", s) < pitchProb;

        // Expressive velocity envelope per rhythmic role
        const velocityCurve: DrumRoll["velocityCurve"] = isPreSnare
          ? "crescendo"
          : localStep % 4 === 1
            ? "decrescendo"
            : deterministicRng(seed, "roll-vel-curve", s) > 0.45
              ? "crescendo"
              : "decrescendo";

        // Expressive pitch drop / drill bounce curves
        let pitchCurve: DrumRoll["pitchCurve"] = undefined;
        if (appliesPitchDrop) {
          if (rollCount >= 3) {
            const drillBounce =
              (options.style === "trap-uk" || options.style === "trap-usa") &&
              deterministicRng(seed, "drill-bounce", s) > 0.55;
            pitchCurve = drillBounce
              ? {
                  startCents: 220,
                  endCents: -420,
                  durationMs: 135,
                }
              : {
                  startCents: 0,
                  endCents: rollCount >= 4 ? -600 : -480,
                  durationMs: 145,
                };
          } else {
            // Subtle 1/32 double-tap pitch dip
            pitchCurve = {
              startCents: 0,
              endCents: -260,
              durationMs: 95,
            };
          }
        }

        // Dynamic filter sweep on rolls (opens bright on crescendo, dives dark on decrescendo/pitch-drop)
        let filterCurve: DrumRoll["filterCurve"] = undefined;
        if (deterministicRng(seed, "roll-filter", s) > 0.22) {
          if (velocityCurve === "crescendo" && !pitchCurve) {
            filterCurve = {
              startHz: 4200,
              endHz: 9800,
              durationMs: 135,
            };
          } else {
            filterCurve = {
              startHz: 9400,
              endHz: 4500,
              durationMs: 145,
            };
          }
        }

        roll = {
          count: rollCount,
          pitchCurve,
          filterCurve,
          velocityCurve,
        };
        stepVel = Math.min(122, stepVel + 14);
      }

      // Determine if we play a hat here at all
      const playHat = true;

      if (playHat) {
        add(s, hatType, stepVel, roll ? { roll } : undefined);
      }
    }
  }

  return {
    engine: "drums",
    seed,
    style: options.style,
    bpm: options.bpm,
    hits: hits.sort((a, b) => a.step - b.step),
  };
}
