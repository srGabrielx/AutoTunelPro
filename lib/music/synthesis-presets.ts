import type { BassDrive, BassOctave, DrumKitMode, MelodySynthType, StyleId } from "./types";

/**
 * High-Fidelity Synthesis Presets (Single Source of Truth)
 * Shared between Web Audio Live Transport and Worker DSP WAV Renderer.
 */

export interface DrumKitSynthConfig {
  hatInharmonicFreqs: number[];
  hatMetalRatio: number;
  hatNoiseRatio: number;
  hatFilterCutoff: number;
  openHatCutoff: number;
  snareBodyFreq: number;
  snareNoiseCutoff: number;
  clapCenterFreq: number;
  kickTransientFreq: number;
  kickSubFreq: number;
}

export const DRUM_KIT_SYNTH_CONFIGS: Record<DrumKitMode, DrumKitSynthConfig> = {
  "trap-808": {
    // Classic TR-808 inharmonic metallic square wave bank
    hatInharmonicFreqs: [245, 306, 384, 422, 659, 866],
    hatMetalRatio: 0.65,
    hatNoiseRatio: 0.35,
    hatFilterCutoff: 7500,
    openHatCutoff: 6200,
    snareBodyFreq: 185,
    snareNoiseCutoff: 3200,
    clapCenterFreq: 1400,
    kickTransientFreq: 175,
    kickSubFreq: 48,
  },
  "drill-punch": {
    // Sharp, crisp metallic frequencies with bright transient snap
    hatInharmonicFreqs: [290, 395, 480, 620, 780, 940],
    hatMetalRatio: 0.72,
    hatNoiseRatio: 0.28,
    hatFilterCutoff: 8200,
    openHatCutoff: 6800,
    snareBodyFreq: 210,
    snareNoiseCutoff: 4000,
    clapCenterFreq: 1550,
    kickTransientFreq: 195,
    kickSubFreq: 52,
  },
  "funk-tamborzao": {
    // Punchy acoustic/sampled simulation with warmer mids
    hatInharmonicFreqs: [220, 330, 440, 580, 720, 880],
    hatMetalRatio: 0.45,
    hatNoiseRatio: 0.55,
    hatFilterCutoff: 6800,
    openHatCutoff: 5600,
    snareBodyFreq: 225,
    snareNoiseCutoff: 2800,
    clapCenterFreq: 1300,
    kickTransientFreq: 165,
    kickSubFreq: 55,
  },
  "boom-bap": {
    // Gritty, vintage filtered character
    hatInharmonicFreqs: [205, 310, 415, 540, 690, 820],
    hatMetalRatio: 0.50,
    hatNoiseRatio: 0.50,
    hatFilterCutoff: 6000,
    openHatCutoff: 5200,
    snareBodyFreq: 195,
    snareNoiseCutoff: 2600,
    clapCenterFreq: 1250,
    kickTransientFreq: 150,
    kickSubFreq: 60,
  },
  "amapiano-log": {
    // Mellow percussion and organic shaker/woodblock hats
    hatInharmonicFreqs: [260, 370, 490, 610, 740, 910],
    hatMetalRatio: 0.35,
    hatNoiseRatio: 0.65,
    hatFilterCutoff: 6400,
    openHatCutoff: 5400,
    snareBodyFreq: 170,
    snareNoiseCutoff: 2400,
    clapCenterFreq: 1350,
    kickTransientFreq: 140,
    kickSubFreq: 46,
  },
};

export interface MelodySynthVoiceConfig {
  voiceCount: number;
  detuneCents: number;
  gainCompensation: number; // 1 / Math.sqrt(voiceCount)
  filterStartCutoff: number;
  filterEndCutoff: number;
  filterQ: number;
  decayExp: number;
  osc1Type: OscillatorType;
  osc2Type: OscillatorType;
  baseVol: number;
}

export function getMelodySynthConfig(synthType: MelodySynthType, style: StyleId = "trap-br"): MelodySynthVoiceConfig {
  const isDarkTrap = style === "trap-uk" || style === "trap-usa" || style === "trap-br";
  const voiceCount = 2;
  const gainCompensation = 1 / Math.sqrt(voiceCount); // ~0.707

  switch (synthType) {
    case "lead":
      return {
        voiceCount,
        detuneCents: isDarkTrap ? 10 : 8,
        gainCompensation,
        filterStartCutoff: 3400,
        filterEndCutoff: 380,
        filterQ: 2.6,
        decayExp: 4.5,
        osc1Type: "sawtooth",
        osc2Type: "sawtooth",
        baseVol: 0.22,
      };
    case "pad":
      return {
        voiceCount,
        detuneCents: 9,
        gainCompensation,
        filterStartCutoff: 2200,
        filterEndCutoff: 340,
        filterQ: 1.8,
        decayExp: 2.2,
        osc1Type: "sawtooth",
        osc2Type: "triangle",
        baseVol: 0.26,
      };
    case "pluck":
      return {
        voiceCount,
        detuneCents: 6,
        gainCompensation,
        filterStartCutoff: 4600,
        filterEndCutoff: 420,
        filterQ: 4.2,
        decayExp: 6.5,
        osc1Type: "sawtooth",
        osc2Type: "sine",
        baseVol: 0.24,
      };
    case "arp":
    default:
      return {
        voiceCount,
        detuneCents: 7,
        gainCompensation,
        filterStartCutoff: 3800,
        filterEndCutoff: 400,
        filterQ: 3.0,
        decayExp: 5.5,
        osc1Type: "sawtooth",
        osc2Type: "sawtooth",
        baseVol: 0.22,
      };
  }
}

export interface Bass808SynthConfig {
  cleanSubGain: number;      // Preserves pure fundamental for physical subwoofers
  parallelSatGain: number;   // Upper harmonic saturation for mobile/small speakers
  pitchDiveStartMultiplier: number;
  pitchDiveDurationSec: number;
  satDrive: number;          // Smooth asymmetric tanh tube drive amount
  satHpCutoff: number;       // Keeps sub frequencies out of saturation (zero phase mud)
  satLpStart: number;        // Warm lowpass start cutoff on harmonic branch
  satLpEnd: number;          // Warm lowpass resting cutoff on harmonic branch
  subLpCutoff: number;       // Clean Butterworth LPF on sub fundamental
}

/**
 * Folds any MIDI pitch into the optimal studio 808 sub-bass register while
 * strictly preserving its exact pitch class (note % 12).
 *
 * - Deep Sub  (-36): MIDI 24..35 (C1 32.7Hz .. B1 61.7Hz)
 * - Punch Sub (-24): MIDI 28..39 (E1 41.2Hz .. D#2 77.8Hz) — modern Trap/Funk sweet spot
 * - Mid Bass  (-12): MIDI 36..47 (C2 65.4Hz .. B2 123.5Hz)
 */
export function normalizeBassMidi(midiNote: number, octaveOffset: BassOctave = -24): number {
  let note = Math.round(midiNote);
  let minMidi = 28;
  let maxMidi = 39;
  if (octaveOffset <= -36) {
    minMidi = 24;
    maxMidi = 35;
  } else if (octaveOffset >= -12) {
    minMidi = 36;
    maxMidi = 47;
  }
  while (note > maxMidi) note -= 12;
  while (note < minMidi) note += 12;
  return note;
}

/**
 * Synthesis-time safety guard so legacy high-pitched bass notes (e.g. from older saved
 * snapshots) are folded down by octaves into real sub/bass territory without mutating data.
 */
export function clampPlaybackBassMidi(midiNote: number): number {
  let note = Math.round(midiNote);
  while (note > 43) note -= 12; // Keep fundamental <= G2 (~98Hz)
  while (note < 24) note += 12; // Keep fundamental >= C1 (~32.7Hz)
  return note;
}

/**
 * Smooth asymmetric analog tube/tape waveshaper shared between Web Audio WaveShaper
 * and WAV DSP renderer. Produces musical 2nd & 3rd harmonics without harsh odd fuzz.
 */
export function shapeBassSaturation(x: number, driveAmount: number): number {
  const clamped = Math.max(-1.5, Math.min(1.5, x));
  if (driveAmount <= 0.01) return Math.max(-1, Math.min(1, clamped));
  const norm = Math.tanh(driveAmount);
  // Subtle even-harmonic asymmetry with zero DC offset at x = 0
  const biased = clamped + 0.14 * (clamped * clamped);
  const dcAtZero = 0;
  return (Math.tanh(biased * driveAmount) - dcAtZero) / (norm || 1);
}

export const BASS_808_CONFIGS: Record<BassDrive, Bass808SynthConfig> = {
  clean: {
    cleanSubGain: 0.94,
    parallelSatGain: 0.14,
    pitchDiveStartMultiplier: 2.0,
    pitchDiveDurationSec: 0.020,
    satDrive: 1.4,
    satHpCutoff: 75,
    satLpStart: 320,
    satLpEnd: 135,
    subLpCutoff: 195,
  },
  warm: {
    cleanSubGain: 0.86,
    parallelSatGain: 0.30,
    pitchDiveStartMultiplier: 2.25,
    pitchDiveDurationSec: 0.022,
    satDrive: 2.6,
    satHpCutoff: 80,
    satLpStart: 460,
    satLpEnd: 165,
    subLpCutoff: 210,
  },
  overdrive: {
    cleanSubGain: 0.86,
    parallelSatGain: 0.42,
    pitchDiveStartMultiplier: 2.5,
    pitchDiveDurationSec: 0.024,
    satDrive: 4.5,
    satHpCutoff: 85,
    satLpStart: 640,
    satLpEnd: 210,
    subLpCutoff: 225,
  },
};

export const MASTER_BUS_CONFIG = {
  dcBlockerR: 0.995,
  softClipThreshold: 0.82,
  peakCeiling: 0.89125, // -1.0 dBFS to prevent inter-sample clipping and ensure safe headroom
};
