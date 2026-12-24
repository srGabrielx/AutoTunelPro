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
    // Crisp TR-808 sculpted noise core + subtle upper cymbal metallic sheen (zero mid-range whistle)
    hatInharmonicFreqs: [5420, 6490, 7680, 8940, 10420, 11980],
    hatMetalRatio: 0.20,
    hatNoiseRatio: 0.80,
    hatFilterCutoff: 7600,
    hatBandpassFreq: 10400,
    hatAirGain: 0.28,
    openHatCutoff: 6400,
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
    // Razor-sharp UK Drill transients with crisp top-end tick (zero harsh metallic buzz)
    hatInharmonicFreqs: [5860, 6980, 8240, 9620, 11180, 12850],
    hatMetalRatio: 0.24,
    hatNoiseRatio: 0.76,
    hatFilterCutoff: 8400,
    hatBandpassFreq: 11200,
    hatAirGain: 0.34,
    openHatCutoff: 7000,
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
    // Punchy warm Tamborzão / Mandelão SP bounce with clean dry shaker-hat
    hatInharmonicFreqs: [5240, 6280, 7420, 8680, 10050, 11520],
    hatMetalRatio: 0.16,
    hatNoiseRatio: 0.84,
    hatFilterCutoff: 7000,
    hatBandpassFreq: 9600,
    hatAirGain: 0.24,
    openHatCutoff: 5900,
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
    // Gritty SP-1200 / MPC vintage hi-hat dust & fat mid-kick
    hatInharmonicFreqs: [5080, 6120, 7250, 8480, 9820, 11200],
    hatMetalRatio: 0.18,
    hatNoiseRatio: 0.82,
    hatFilterCutoff: 6400,
    hatBandpassFreq: 9000,
    hatAirGain: 0.20,
    openHatCutoff: 5600,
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
    hatInharmonicFreqs: [5340, 6410, 7560, 8820, 10200, 11700],
    hatMetalRatio: 0.14,
    hatNoiseRatio: 0.86,
    hatFilterCutoff: 6800,
    hatBandpassFreq: 9800,
    hatAirGain: 0.24,
    openHatCutoff: 5800,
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
    stereoSpread: 0.30,
    cutoffMultiplier: 1.0,
    resonanceQ: 0.82,
    pitchDropScale: 0.85,
    airBoost: 1.04,
    rollTightness: 0.82,
  },
  "stereo-shimmer": {
    label: "Stereo Shimmer 3D",
    stereoSpread: 0.50,
    cutoffMultiplier: 1.06,
    resonanceQ: 0.90,
    pitchDropScale: 0.80,
    airBoost: 1.22,
    rollTightness: 0.84,
  },
  "dark-filtered": {
    label: "Dark Filtered",
    stereoSpread: 0.20,
    cutoffMultiplier: 0.88,
    resonanceQ: 0.78,
    pitchDropScale: 0.90,
    airBoost: 0.78,
    rollTightness: 0.80,
  },
  classic: {
    label: "Classic Tight",
    stereoSpread: 0.10,
    cutoffMultiplier: 0.98,
    resonanceQ: 0.74,
    pitchDropScale: 0.65,
    airBoost: 0.94,
    rollTightness: 0.88,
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
    reverbSend: 0.22,
    delaySend: 0.18,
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
    reverbSend: 0.16,
    delaySend: 0.15,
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
    reverbSend: 0.30,
    delaySend: 0.24,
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
    reverbSend: 0.28,
    delaySend: 0.22,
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
  fmRatio: number;            // >0 enables FM bell/kalimba overtone modulation (sine carrier only)
  fmIndex: number;            // Peak FM modulation index (decays smoothly, strictly <= 1.1 to avoid aliasing)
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
      // Clean warm dual-oscillator analog lead (zero mud, lightweight on mobile)
      const voiceCount = 2;
      return {
        voiceCount,
        detuneCents: isDarkTrap ? 9 : 7,
        gainCompensation: 1 / Math.sqrt(voiceCount),
        filterStartCutoff: isVintage ? 2300 : 3200,
        filterEndCutoff: isDarkTrap ? 580 : 720,
        filterQ: 1.45,
        decayExp: 4.0,
        osc1Type: "sawtooth",
        osc2Type: "triangle",
        subOctaveGain: 0.14,
        shimmerOctaveGain: 0,
        fmRatio: 0,
        fmIndex: 0,
        fmDecaySec: 0.06,
        attackSec: 0.012,
        decaySec: 0.13,
        sustainLevel: 0.64,
        releaseRatio: 0.24,
        stereoWidth: 0.24,
        vibratoRateHz: 4.8,
        vibratoDepthCents: 5,
        baseVol: 0.24,
      };
    }
    case "pad": {
      // Warm silky 2-voice detuned chord pad (no overlapping buzz)
      const voiceCount = 2;
      return {
        voiceCount,
        detuneCents: 11,
        gainCompensation: 1 / Math.sqrt(voiceCount),
        filterStartCutoff: isVintage ? 1550 : 2050,
        filterEndCutoff: 540,
        filterQ: 1.0,
        decayExp: 2.0,
        osc1Type: "triangle",
        osc2Type: "sawtooth",
        subOctaveGain: 0.12,
        shimmerOctaveGain: 0.08,
        fmRatio: 0,
        fmIndex: 0,
        fmDecaySec: 0.1,
        attackSec: 0.045,
        decaySec: 0.18,
        sustainLevel: 0.74,
        releaseRatio: 0.30,
        stereoWidth: 0.42,
        vibratoRateHz: 3.2,
        vibratoDepthCents: 4,
        baseVol: 0.27,
      };
    }
    case "pluck": {
      // Clean Dark Bell / Kalimba / EP Pluck (pure sine carrier + musical FM index <= 0.95)
      const voiceCount = 2;
      return {
        voiceCount,
        detuneCents: 4,
        gainCompensation: 1 / Math.sqrt(voiceCount),
        filterStartCutoff: isVintage ? 3200 : 4400,
        filterEndCutoff: isDarkTrap ? 760 : 920,
        filterQ: 1.4,
        decayExp: 5.5,
        osc1Type: "sine",
        osc2Type: "triangle",
        subOctaveGain: 0.08,
        shimmerOctaveGain: 0.14,
        fmRatio: isWarmGroove ? 2.0 : 2.0, // Clean octave harmonic bell/kalimba (zero dissonant sidebands)
        fmIndex: isDarkTrap ? 0.92 : 0.72,
        fmDecaySec: 0.065,
        attackSec: 0.004,
        decaySec: 0.11,
        sustainLevel: 0.28,
        releaseRatio: 0.30,
        stereoWidth: 0.28,
        vibratoRateHz: 0,
        vibratoDepthCents: 0,
        baseVol: 0.30,
      };
    }
    case "arp":
    default: {
      // Crystalline glassy arp (pure sine FM carrier — zero triangle/sawtooth FM aliasing!)
      const voiceCount = 2;
      return {
        voiceCount,
        detuneCents: 6,
        gainCompensation: 1 / Math.sqrt(voiceCount),
        filterStartCutoff: 4200,
        filterEndCutoff: 740,
        filterQ: 1.5,
        decayExp: 5.2,
        osc1Type: "sine",
        osc2Type: "triangle",
        subOctaveGain: 0,
        shimmerOctaveGain: 0.16,
        fmRatio: 2.0,
        fmIndex: 0.62,
        fmDecaySec: 0.048,
        attackSec: 0.004,
        decaySec: 0.08,
        sustainLevel: 0.32,
        releaseRatio: 0.26,
        stereoWidth: 0.32,
        vibratoRateHz: 0,
        vibratoDepthCents: 0,
        baseVol: 0.26,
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
