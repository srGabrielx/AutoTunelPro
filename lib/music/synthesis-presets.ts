import type {
  BassDrive,
  BassOctave,
  DrumKitMode,
  HatFxMode,
  MasterProfileId,
  MelodySynthType,
  StyleId,
} from "./types";

/**
 * High-Fidelity Synthesis & Mastering Presets (Single Source of Truth)
 * Shared between Web Audio Live Transport and Worker DSP WAV Renderer.
 */

export interface DrumKitSynthConfig {
  hatInharmonicFreqs: number[];
  hatMetalRatio: number;
  hatNoiseRatio: number;
  hatFilterCutoff: number;
  hatBandpassFreq: number;
  hatAirGain: number;
  openHatCutoff: number;
  snareBodyFreq: number;
  snareNoiseCutoff: number;
  snareWireFreq: number;
  clapCenterFreq: number;
  kickTransientFreq: number;
  kickMidFreq: number;
  kickSubFreq: number;
  kickClickFreq: number;
  kickDrive: number;
}

export const DRUM_KIT_SYNTH_CONFIGS: Record<DrumKitMode, DrumKitSynthConfig> = {
  "trap-808": {
    // Classic TR-808 upper-metallic inharmonic cluster + silky crisp air
    hatInharmonicFreqs: [3120, 3890, 4670, 5490, 6680, 8120],
    hatMetalRatio: 0.52,
    hatNoiseRatio: 0.48,
    hatFilterCutoff: 7400,
    hatBandpassFreq: 10200,
    hatAirGain: 0.36,
    openHatCutoff: 6100,
    snareBodyFreq: 192,
    snareNoiseCutoff: 3400,
    snareWireFreq: 7200,
    clapCenterFreq: 1480,
    kickTransientFreq: 320,
    kickMidFreq: 112,
    kickSubFreq: 48,
    kickClickFreq: 2600,
    kickDrive: 1.45,
  },
  "drill-punch": {
    // Razor-sharp UK Drill transients with bright metallic bite
    hatInharmonicFreqs: [3480, 4290, 5140, 6190, 7420, 8950],
    hatMetalRatio: 0.62,
    hatNoiseRatio: 0.38,
    hatFilterCutoff: 8400,
    hatBandpassFreq: 11200,
    hatAirGain: 0.44,
    openHatCutoff: 6900,
    snareBodyFreq: 218,
    snareNoiseCutoff: 4200,
    snareWireFreq: 8400,
    clapCenterFreq: 1680,
    kickTransientFreq: 360,
    kickMidFreq: 126,
    kickSubFreq: 52,
    kickClickFreq: 3600,
    kickDrive: 1.7,
  },
  "funk-tamborzao": {
    // Punchy warm Tamborzão / Mandelão SP bounce
    hatInharmonicFreqs: [2750, 3520, 4380, 5210, 6340, 7600],
    hatMetalRatio: 0.38,
    hatNoiseRatio: 0.62,
    hatFilterCutoff: 6700,
    hatBandpassFreq: 9400,
    hatAirGain: 0.32,
    openHatCutoff: 5600,
    snareBodyFreq: 232,
    snareNoiseCutoff: 2950,
    snareWireFreq: 6200,
    clapCenterFreq: 1320,
    kickTransientFreq: 290,
    kickMidFreq: 118,
    kickSubFreq: 55,
    kickClickFreq: 2100,
    kickDrive: 1.65,
  },
  "boom-bap": {
    // Gritty SP-1200 / MPC vintage dust & fat mid-kick
    hatInharmonicFreqs: [2480, 3260, 4120, 4980, 6010, 7150],
    hatMetalRatio: 0.44,
    hatNoiseRatio: 0.56,
    hatFilterCutoff: 5900,
    hatBandpassFreq: 8600,
    hatAirGain: 0.24,
    openHatCutoff: 5000,
    snareBodyFreq: 198,
    snareNoiseCutoff: 2650,
    snareWireFreq: 5800,
    clapCenterFreq: 1240,
    kickTransientFreq: 260,
    kickMidFreq: 108,
    kickSubFreq: 58,
    kickClickFreq: 1850,
    kickDrive: 1.55,
  },
  "amapiano-log": {
    // Mellow shaker-forward percussion & deep organic kick
    hatInharmonicFreqs: [2980, 3760, 4690, 5580, 6720, 7950],
    hatMetalRatio: 0.30,
    hatNoiseRatio: 0.70,
    hatFilterCutoff: 6400,
    hatBandpassFreq: 9800,
    hatAirGain: 0.30,
    openHatCutoff: 5400,
    snareBodyFreq: 176,
    snareNoiseCutoff: 2500,
    snareWireFreq: 6400,
    clapCenterFreq: 1380,
    kickTransientFreq: 235,
    kickMidFreq: 96,
    kickSubFreq: 46,
    kickClickFreq: 1950,
    kickDrive: 1.25,
  },
};

export interface HatFxConfig {
  label: string;
  stereoSpread: number;      // 0..0.75 pan sweep on rolls & alternating hits
  cutoffMultiplier: number;  // Scales kit hatFilterCutoff
  resonanceQ: number;        // Bandpass/highpass sheen resonance
  pitchDropScale: number;    // Scales pitchCents sweep intensity
  airBoost: number;          // Extra top-end shimmer gain multiplier
  rollTightness: number;     // Decay tightening multiplier on rapid rolls
}

export const HAT_FX_CONFIGS: Record<HatFxMode, HatFxConfig> = {
  "trap-rolls": {
    label: "Trap Rolls + Pitch",
    stereoSpread: 0.48,
    cutoffMultiplier: 1.0,
    resonanceQ: 1.45,
    pitchDropScale: 1.25,
    airBoost: 1.15,
    rollTightness: 0.82,
  },
  "stereo-shimmer": {
    label: "Stereo Shimmer 3D",
    stereoSpread: 0.72,
    cutoffMultiplier: 1.12,
    resonanceQ: 1.9,
    pitchDropScale: 1.05,
    airBoost: 1.45,
    rollTightness: 0.88,
  },
  "dark-filtered": {
    label: "Dark Filtered",
    stereoSpread: 0.34,
    cutoffMultiplier: 0.74,
    resonanceQ: 1.2,
    pitchDropScale: 1.35,
    airBoost: 0.72,
    rollTightness: 0.78,
  },
  classic: {
    label: "Classic Tight",
    stereoSpread: 0.14,
    cutoffMultiplier: 0.96,
    resonanceQ: 1.0,
    pitchDropScale: 0.8,
    airBoost: 0.92,
    rollTightness: 0.9,
  },
};

export interface MasterProfileConfig {
  label: string;
  lowShelfFreq: number;
  lowShelfDb: number;
  mudCutFreq: number;
  mudCutDb: number;
  mudCutQ: number;
  airShelfFreq: number;
  airShelfDb: number;
  softClipDrive: number;
  reverbSend: number;
  delaySend: number;
}

export const MASTER_PROFILES: Record<MasterProfileId, MasterProfileConfig> = {
  "studio-punch": {
    label: "Studio Punch",
    lowShelfFreq: 68,
    lowShelfDb: 1.8,
    mudCutFreq: 280,
    mudCutDb: -1.6,
    mudCutQ: 1.1,
    airShelfFreq: 8600,
    airShelfDb: 1.8,
    softClipDrive: 1.0,
    reverbSend: 0.24,
    delaySend: 0.22,
  },
  "club-bass": {
    label: "Club Bass",
    lowShelfFreq: 58,
    lowShelfDb: 3.1,
    mudCutFreq: 255,
    mudCutDb: -2.2,
    mudCutQ: 1.2,
    airShelfFreq: 9200,
    airShelfDb: 1.2,
    softClipDrive: 1.16,
    reverbSend: 0.18,
    delaySend: 0.18,
  },
  "lofi-tape": {
    label: "Lo-Fi Tape",
    lowShelfFreq: 85,
    lowShelfDb: 1.5,
    mudCutFreq: 310,
    mudCutDb: -0.6,
    mudCutQ: 0.9,
    airShelfFreq: 5400,
    airShelfDb: -3.2,
    softClipDrive: 1.24,
    reverbSend: 0.34,
    delaySend: 0.28,
  },
  "airy-hifi": {
    label: "Airy Hi-Fi",
    lowShelfFreq: 65,
    lowShelfDb: 1.1,
    mudCutFreq: 295,
    mudCutDb: -1.8,
    mudCutQ: 1.15,
    airShelfFreq: 9600,
    airShelfDb: 2.8,
    softClipDrive: 0.92,
    reverbSend: 0.32,
    delaySend: 0.26,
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
  osc3Type?: OscillatorType;
  subOctaveGain: number;      // Adds warm body one octave down (0..0.4)
  shimmerOctaveGain: number;  // Adds crystalline sparkle one octave up (0..0.35)
  fmRatio: number;            // >0 enables FM bell/kalimba overtone modulation
  fmIndex: number;            // Peak FM modulation index (decays smoothly)
  fmDecaySec: number;         // Fast harmonic transient decay for bells/plucks
  attackSec: number;
  decaySec: number;
  sustainLevel: number;
  releaseRatio: number;
  stereoWidth: number;        // 0..0.65 internal voice stereo spread
  vibratoRateHz: number;
  vibratoDepthCents: number;
  baseVol: number;
}

export function getMelodySynthConfig(
  synthType: MelodySynthType,
  style: StyleId = "trap-br"
): MelodySynthVoiceConfig {
  const isDarkTrap = style === "trap-uk" || style === "trap-usa" || style === "trap-br";
  const isVintage = style === "boombap-default" || style === "hip-hop" || style === "reggae-default";
  const isWarmGroove = style === "amapiano" || style === "funk";

  switch (synthType) {
    case "lead": {
      const voiceCount = 3;
      return {
        voiceCount,
        detuneCents: isDarkTrap ? 11 : 8,
        gainCompensation: 1 / Math.sqrt(voiceCount),
        filterStartCutoff: isVintage ? 2800 : 4100,
        filterEndCutoff: isDarkTrap ? 620 : 760,
        filterQ: 2.2,
        decayExp: 4.2,
        osc1Type: "sawtooth",
        osc2Type: "sawtooth",
        osc3Type: "triangle",
        subOctaveGain: 0.28,
        shimmerOctaveGain: 0.08,
        fmRatio: 0,
        fmIndex: 0,
        fmDecaySec: 0.08,
        attackSec: 0.011,
        decaySec: 0.14,
        sustainLevel: 0.68,
        releaseRatio: 0.22,
        stereoWidth: 0.34,
        vibratoRateHz: 5.2,
        vibratoDepthCents: isDarkTrap ? 7 : 10,
        baseVol: 0.26,
      };
    }
    case "pad": {
      const voiceCount = 3;
      return {
        voiceCount,
        detuneCents: 14,
        gainCompensation: 1 / Math.sqrt(voiceCount),
        filterStartCutoff: isVintage ? 1750 : 2350,
        filterEndCutoff: 580,
        filterQ: 1.35,
        decayExp: 2.0,
        osc1Type: "sawtooth",
        osc2Type: "triangle",
        osc3Type: "sawtooth",
        subOctaveGain: 0.22,
        shimmerOctaveGain: 0.14,
        fmRatio: 0,
        fmIndex: 0,
        fmDecaySec: 0.12,
        attackSec: 0.048,
        decaySec: 0.18,
        sustainLevel: 0.78,
        releaseRatio: 0.28,
        stereoWidth: 0.56,
        vibratoRateHz: 3.4,
        vibratoDepthCents: 5,
        baseVol: 0.30,
      };
    }
    case "pluck": {
      // Authentic Dark Bell / Kalimba / Omnisphere FM Pluck (zero harsh saw buzz!)
      const voiceCount = 2;
      return {
        voiceCount,
        detuneCents: 5,
        gainCompensation: 1 / Math.sqrt(voiceCount),
        filterStartCutoff: isVintage ? 3600 : 5400,
        filterEndCutoff: isDarkTrap ? 780 : 950,
        filterQ: 2.4,
        decayExp: 5.8,
        osc1Type: "sine",
        osc2Type: "triangle",
        subOctaveGain: 0.12,
        shimmerOctaveGain: 0.24,
        fmRatio: isWarmGroove ? 2.0 : 3.0, // 3:1 dark glassy bell, 2:1 warm Rhodes/kalimba
        fmIndex: isDarkTrap ? 2.6 : 1.9,
        fmDecaySec: 0.085,
        attackSec: 0.0025,
        decaySec: 0.11,
        sustainLevel: 0.32,
        releaseRatio: 0.32,
        stereoWidth: 0.38,
        vibratoRateHz: 0,
        vibratoDepthCents: 0,
        baseVol: 0.31,
      };
    }
    case "arp":
    default: {
      // Crystalline bright pluck-arp with harmonic upper-octave sheen
      const voiceCount = 2;
      return {
        voiceCount,
        detuneCents: 7,
        gainCompensation: 1 / Math.sqrt(voiceCount),
        filterStartCutoff: 5200,
        filterEndCutoff: 720,
        filterQ: 2.6,
        decayExp: 5.4,
        osc1Type: "triangle",
        osc2Type: "sawtooth",
        subOctaveGain: 0.06,
        shimmerOctaveGain: 0.28,
        fmRatio: 2.0,
        fmIndex: 1.15,
        fmDecaySec: 0.055,
        attackSec: 0.003,
        decaySec: 0.075,
        sustainLevel: 0.36,
        releaseRatio: 0.26,
        stereoWidth: 0.44,
        vibratoRateHz: 0,
        vibratoDepthCents: 0,
        baseVol: 0.27,
      };
    }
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
  return Math.tanh(biased * driveAmount) / (norm || 1);
}

export const BASS_808_CONFIGS: Record<BassDrive, Bass808SynthConfig> = {
  clean: {
    cleanSubGain: 0.94,
    parallelSatGain: 0.16,
    pitchDiveStartMultiplier: 2.1,
    pitchDiveDurationSec: 0.020,
    satDrive: 1.5,
    satHpCutoff: 75,
    satLpStart: 340,
    satLpEnd: 140,
    subLpCutoff: 195,
  },
  warm: {
    cleanSubGain: 0.87,
    parallelSatGain: 0.32,
    pitchDiveStartMultiplier: 2.35,
    pitchDiveDurationSec: 0.022,
    satDrive: 2.8,
    satHpCutoff: 80,
    satLpStart: 480,
    satLpEnd: 170,
    subLpCutoff: 210,
  },
  overdrive: {
    cleanSubGain: 0.86,
    parallelSatGain: 0.44,
    pitchDiveStartMultiplier: 2.6,
    pitchDiveDurationSec: 0.024,
    satDrive: 4.6,
    satHpCutoff: 85,
    satLpStart: 660,
    satLpEnd: 215,
    subLpCutoff: 225,
  },
};

export const MASTER_BUS_CONFIG = {
  dcBlockerR: 0.995,
  softClipThreshold: 0.82,
  peakCeiling: 0.89125, // -1.0 dBFS to prevent inter-sample clipping and ensure safe headroom
};
