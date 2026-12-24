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
    
    const rawSnareOn = profile?.snareOn;
    const snareSteps = !rawSnareOn || rawSnareOn.length === 0
      ? [4, 12]
      : rawSnareOn.every((v) => v >= 1 && v <= 4)
        ? rawSnareOn.map((beat) => (beat - 1) * 4)
        : rawSnareOn;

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

    // 3. Hi-Hats — Clean 8th-note groove foundation + selective pocket 16ths & strictly capped non-adjacent rolls
    const safeBpm = Math.max(40, Math.min(300, options.bpm || 140));
    const stepDurationMs = (60 / safeBpm / 4) * 1000;
    const minSubHitGapMs = 35;
    const maxMusicalRollCount: 2 | 3 | 4 | 6 =
      stepDurationMs / 6 >= minSubHitGapMs
        ? 6
        : stepDurationMs / 4 >= minSubHitGapMs
          ? 4
          : stepDurationMs / 3 >= minSubHitGapMs
            ? 3
            : 2;

    const maxRollsPerBar =
      effectiveRolls <= 15 || profile?.hatRolls === false
        ? 0
        : effectiveRolls >= 70
          ? 2
          : 1;
    const maxOpenHatsPerBar = comp >= 3 ? 2 : 1;
    const maxGhostSixteenthsPerBar = comp >= 4 ? 2 : comp >= 3 ? 1 : 0;
    const rollChanceThreshold = 1.0 - (effectiveRolls / 100) * 0.56;

    let rollsInBar = 0;
    let lastRollStep = -10;
    let openHatsInBar = 0;
    let lastOpenHatStep = -10;
    let ghostSixteenthsInBar = 0;

    for (let s = barStart; s < barStart + plan.timeline.stepsPerBar; s++) {
      const localStep = s - barStart;
      const isStrongBeat = localStep % 4 === 0;
      const isEighth = localStep % 2 === 0; // Steps 0, 2, 4, 6, 8, 10, 12, 14 (classic tight trap/hip-hop backbone)
      const isPreSnare = localStep === 3 || localStep === 11;
      const isTurnaround = localStep === 7 || localStep === 14 || localStep === 15;
      const isRollAnchorSlot = isPreSnare || isTurnaround || localStep === 5 || localStep === 13;

      const energy = plan.energyCurve[s] ?? 0.5;

      // Leave 1 sixteenth breathing space immediately after an open-hat so it rings cleanly
      if (s === lastOpenHatStep + 1) {
        continue;
      }

      // Tasteful open-hat accents on syncopated pocket steps (6, 10, 14) — max 2 per bar, never crowding rolls
      let hatType: DrumHit["drum"] = "hat";
      const isOpenHatSlot = localStep === 6 || localStep === 14 || (localStep === 10 && comp >= 4);
      if (
        isOpenHatSlot &&
        openHatsInBar < maxOpenHatsPerBar &&
        s - lastOpenHatStep >= 4 &&
        s - lastRollStep >= 2 &&
        deterministicRng(seed, "accent-openhat", s) > (localStep === 6 ? 0.42 : 0.62)
      ) {
        hatType = "open-hat";
        openHatsInBar++;
        lastOpenHatStep = s;
      }

      // Natural drummer/trap producer velocity pocket:
      // Downbeats anchor, 8ths push, 16ths ghost softly so rolls & open-hats pop
      let stepVel =
        localStep % 8 === 0
          ? 94
          : isStrongBeat
            ? 88
            : localStep % 4 === 2
              ? 82
              : isPreSnare
                ? 74
                : 64;

      // Selective signature rolls: strictly bounded per bar, non-adjacent (gap >= 3 steps)
      let roll: DrumRoll | undefined = undefined;
      const canRollHere =
        hatType === "hat" &&
        !isStrongBeat &&
        isRollAnchorSlot &&
        rollsInBar < maxRollsPerBar &&
        s - lastRollStep >= 3 &&
        (profile?.hatRolls ?? true) &&
        (comp >= 3 || (comp >= 2 && isTurnaround));

      const turnaroundBonus = isTurnaround ? -0.18 : isPreSnare ? -0.10 : 0.04;
      const dynamicRollChance =
        (profile?.hatRollThreshold ?? rollChanceThreshold) +
        (0.75 - energy) * 0.34 +
        turnaroundBonus;

      if (canRollHere && deterministicRng(seed, "hat-roll", s) > dynamicRollChance) {
        const favored = profile?.favoredRollCount ?? dna.favoredRollCount;
        const rollPick = deterministicRng(seed, "roll-count", s);
        const rawRollCount: DrumRoll["count"] =
          comp >= 5 && localStep === 15 && effectiveRolls >= 85 && rollPick > 0.72
            ? 6
            : rollPick > 0.42
              ? favored
              : 2;
        // Clamp subdivision so sub-hits never collapse into an unintelligible <30ms buzz at high BPMs
        const rollCount: DrumRoll["count"] =
          rawRollCount > maxMusicalRollCount ? maxMusicalRollCount : rawRollCount;

        const pitchProb =
          (profile?.pitchDropProbability ?? dna.pitchDropProbability) +
          (isTurnaround ? 0.2 : 0);
        const appliesPitchDrop = deterministicRng(seed, "pitch-drop", s) < pitchProb;

        const velocityCurve: DrumRoll["velocityCurve"] = isPreSnare || isTurnaround
          ? "crescendo"
          : deterministicRng(seed, "roll-vel-curve", s) > 0.45
            ? "crescendo"
            : "decrescendo";

        // Tight, subtle musical pitch drop / drill bounce curves (stays crisp and natural, never laser-like)
        let pitchCurve: DrumRoll["pitchCurve"] = undefined;
        if (appliesPitchDrop) {
          if (rollCount >= 3) {
            const drillBounce =
              (options.style === "trap-uk" || options.style === "trap-usa") &&
              deterministicRng(seed, "drill-bounce", s) > 0.55;
            pitchCurve = drillBounce
              ? {
                  startCents: 90,
                  endCents: -190,
                  durationMs: Math.round(stepDurationMs),
                }
              : {
                  startCents: 0,
                  endCents: -210,
                  durationMs: Math.round(stepDurationMs),
                };
          } else {
            pitchCurve = {
              startCents: 0,
              endCents: -135,
              durationMs: Math.round(stepDurationMs * 0.85),
            };
          }
        }

        // Dynamic filter sweep strictly inside crisp hi-hat air band (>= 6600Hz, zero mid-range honk)
        let filterCurve: DrumRoll["filterCurve"] = undefined;
        if (deterministicRng(seed, "roll-filter", s) > 0.25) {
          if (velocityCurve === "crescendo" && !pitchCurve) {
            filterCurve = {
              startHz: 6600,
              endHz: 10200,
              durationMs: Math.round(stepDurationMs),
            };
          } else {
            filterCurve = {
              startHz: 10000,
              endHz: 6800,
              durationMs: Math.round(stepDurationMs),
            };
          }
        }

        roll = {
          count: rollCount,
          pitchCurve,
          filterCurve,
          velocityCurve,
        };
        stepVel = Math.min(116, stepVel + 12);
        rollsInBar++;
        lastRollStep = s;
      }

      // Play clean 8th-note foundation + selective rolls/open-hats + subtle ghost 16ths (never 16-step machine-gun spam)
      let playHat = isEighth || hatType === "open-hat" || Boolean(roll);
      if (
        !playHat &&
        ghostSixteenthsInBar < maxGhostSixteenthsPerBar &&
        s - lastRollStep >= 2 &&
        deterministicRng(seed, "hat-ghost-16", s) > 0.72
      ) {
        playHat = true;
        stepVel = Math.min(stepVel, 62);
        ghostSixteenthsInBar++;
      }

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
