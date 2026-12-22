import { makeSeed, rng } from "../music/random.ts";
import { KEYS } from "../music/styles.ts";
import { normalizeBassMidi } from "../music/synthesis-presets.ts";
import type { BassNote, BassOctave, BassResult, GenerateOptions } from "../music/types.ts";
import { buildCompositionPlan, type CompositionPlan } from "../music/composition-plan.ts";

export function generateBass(options: GenerateOptions): BassResult {
  const seed = makeSeed(options.seed);
  const random = rng(seed);
  
  const plan: CompositionPlan = options.compositionPlan ?? buildCompositionPlan(options, random);

  const rootMidi = KEYS[plan.key] ?? 60;
  const octaveOffset: BassOctave = options.bassOctave ?? -24;
  const bassRoot = rootMidi + octaveOffset;

  const comp = Math.min(5, Math.max(1, options.complexity || 3));
  const notes: BassNote[] = [];

  for (let bar = 0; bar < plan.timeline.bars; bar++) {
    const barStart = bar * plan.timeline.stepsPerBar;
    
    for (let beat = 0; beat < 4; beat++) {
      const beatStart = barStart + (beat * 4);
      
      const region = plan.harmonicGrid.find(r => r.startStep <= beatStart && r.endStep > beatStart) 
                     ?? plan.harmonicGrid[0];
                     
      // The exact root of the current chord, folded into the deep 808 sub register
      const chordRootTone = region.chordDegrees[0];
      const deepNote = normalizeBassMidi(bassRoot + chordRootTone, octaveOffset);

      // Bass anchors itself to strong beats
      const anchor = plan.rhythmicAnchors.find(a => a.step === beatStart);
      const isStrongAnchor = anchor && anchor.type === "downbeat";

      if (isStrongAnchor || (anchor && random() < anchor.weight * (comp / 3))) {
        const isSlide = comp >= 4 && !isStrongAnchor && random() > 0.78;
        const duration = isSlide ? 2 : (comp >= 3 && random() > 0.4 ? 4 : 3);

        notes.push({
          step: beatStart,
          note: deepNote,
          velocity: Math.round(92 + (anchor ? anchor.weight * 28 : 10) + (random() * 8 - 4)),
          duration,
          slide: isSlide,
        });
      }

      // Syncopations / Ghost notes (strictly locked to deep sub register, never jumping high)
      if (comp >= 3) {
        // Find syncopation anchors in this beat
        const syncAnchors = plan.rhythmicAnchors.filter(a => a.step > beatStart && a.step < beatStart + 4 && a.type === "syncopation");
        
        for (const sa of syncAnchors) {
          if (!notes.some(n => n.step === sa.step) && random() < sa.weight * (comp / 5)) {
            notes.push({
              step: sa.step,
              note: deepNote,
              velocity: Math.round(78 + (sa.weight * 20)),
              duration: 2,
              slide: random() > 0.75,
            });
          }
        }
      }
    }
  }

  // Ensure at least step 0 has a strong root if empty
  if (!notes.some((n) => n.step === 0)) {
    const firstRegion = plan.harmonicGrid[0];
    notes.unshift({
      step: 0,
      note: normalizeBassMidi(bassRoot + firstRegion.chordDegrees[0], octaveOffset),
      velocity: 110,
      duration: 4,
    });
  }

  return {
    engine: "bass",
    seed,
    style: options.style,
    bpm: options.bpm,
    key: options.key || "C",
    scale: options.scale,
    octaveOffset,
    notes: notes.sort((a, b) => a.step - b.step),
  };
}
