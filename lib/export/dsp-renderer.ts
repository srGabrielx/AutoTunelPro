import {
  buildCanonicalTimeline,
  ticksToSamples,
  ticksToSeconds,
  timelineDurationSamples,
  type CanonicalArrangementBlockInput,
  type CanonicalTimelineDescriptor,
} from "../music/canonical-timeline.ts";
import {
  BASS_808_CONFIGS,
  DRUM_KIT_SYNTH_CONFIGS,
  HAT_FX_CONFIGS,
  MASTER_BUS_CONFIG,
  MASTER_PROFILES,
  clampPlaybackBassMidi,
  getMelodySynthConfig,
  shapeBassSaturation,
} from "../music/synthesis-presets.ts";
import type {
  BassDrive,
  DrumKitMode,
  HatFxMode,
  MasterProfileId,
  MelodyLayer,
  MelodySynthType,
  StyleId,
  TrackSettings,
} from "../music/types";

// ==========================================================
// DSP HELPERS & BIQUAD FILTER (Direct Form II Transposed)
// ==========================================================

export class BiquadFilter {
  b0 = 1;
  b1 = 0;
  b2 = 0;
  a1 = 0;
  a2 = 0;
  z1 = 0;
  z2 = 0;

  setLowpass(cutoff: number, q: number, sampleRate: number) {
    const normCutoff = Math.max(10, Math.min(sampleRate * 0.45, cutoff));
    const w0 = (2 * Math.PI * normCutoff) / sampleRate;
    const alpha = Math.sin(w0) / (2 * Math.max(0.1, q));
    const cosw0 = Math.cos(w0);

    const a0 = 1 + alpha;
    this.b0 = (1 - cosw0) / (2 * a0);
    this.b1 = (1 - cosw0) / a0;
    this.b2 = (1 - cosw0) / (2 * a0);
    this.a1 = (-2 * cosw0) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  setHighpass(cutoff: number, q: number, sampleRate: number) {
    const normCutoff = Math.max(10, Math.min(sampleRate * 0.45, cutoff));
    const w0 = (2 * Math.PI * normCutoff) / sampleRate;
    const alpha = Math.sin(w0) / (2 * Math.max(0.1, q));
    const cosw0 = Math.cos(w0);

    const a0 = 1 + alpha;
    this.b0 = (1 + cosw0) / (2 * a0);
    this.b1 = -(1 + cosw0) / a0;
    this.b2 = (1 + cosw0) / (2 * a0);
    this.a1 = (-2 * cosw0) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  setBandpass(centerFreq: number, q: number, sampleRate: number) {
    const normFreq = Math.max(10, Math.min(sampleRate * 0.45, centerFreq));
    const w0 = (2 * Math.PI * normFreq) / sampleRate;
    const alpha = Math.sin(w0) / (2 * Math.max(0.1, q));
    const cosw0 = Math.cos(w0);

    const a0 = 1 + alpha;
    this.b0 = (Math.sin(w0) / 2) / a0;
    this.b1 = 0;
    this.b2 = -(Math.sin(w0) / 2) / a0;
    this.a1 = (-2 * cosw0) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  setLowShelf(freq: number, gainDb: number, sampleRate: number) {
    const normFreq = Math.max(10, Math.min(sampleRate * 0.45, freq));
    const A = Math.pow(10, gainDb / 40);
    const w0 = (2 * Math.PI * normFreq) / sampleRate;
    const cosw0 = Math.cos(w0);
    const sinw0 = Math.sin(w0);
    const alpha = (sinw0 / 2) * Math.SQRT2;
    const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;

    const a0 = A + 1 + (A - 1) * cosw0 + twoSqrtAAlpha;
    this.b0 = (A * (A + 1 - (A - 1) * cosw0 + twoSqrtAAlpha)) / a0;
    this.b1 = (2 * A * (A - 1 - (A + 1) * cosw0)) / a0;
    this.b2 = (A * (A + 1 - (A - 1) * cosw0 - twoSqrtAAlpha)) / a0;
    this.a1 = (-2 * (A - 1 + (A + 1) * cosw0)) / a0;
    this.a2 = (A + 1 + (A - 1) * cosw0 - twoSqrtAAlpha) / a0;
  }

  setHighShelf(freq: number, gainDb: number, sampleRate: number) {
    const normFreq = Math.max(10, Math.min(sampleRate * 0.45, freq));
    const A = Math.pow(10, gainDb / 40);
    const w0 = (2 * Math.PI * normFreq) / sampleRate;
    const cosw0 = Math.cos(w0);
    const sinw0 = Math.sin(w0);
    const alpha = (sinw0 / 2) * Math.SQRT2;
    const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;

    const a0 = A + 1 - (A - 1) * cosw0 + twoSqrtAAlpha;
    this.b0 = (A * (A + 1 + (A - 1) * cosw0 + twoSqrtAAlpha)) / a0;
    this.b1 = (-2 * A * (A - 1 + (A + 1) * cosw0)) / a0;
    this.b2 = (A * (A + 1 + (A - 1) * cosw0 - twoSqrtAAlpha)) / a0;
    this.a1 = (2 * (A - 1 - (A + 1) * cosw0)) / a0;
    this.a2 = (A + 1 - (A - 1) * cosw0 - twoSqrtAAlpha) / a0;
  }

  setPeaking(freq: number, q: number, gainDb: number, sampleRate: number) {
    const normFreq = Math.max(10, Math.min(sampleRate * 0.45, freq));
    const A = Math.pow(10, gainDb / 40);
    const w0 = (2 * Math.PI * normFreq) / sampleRate;
    const cosw0 = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * Math.max(0.1, q));

    const a0 = 1 + alpha / A;
    this.b0 = (1 + alpha * A) / a0;
    this.b1 = (-2 * cosw0) / a0;
    this.b2 = (1 - alpha * A) / a0;
    this.a1 = (-2 * cosw0) / a0;
    this.a2 = (1 - alpha / A) / a0;
  }

  process(sample: number): number {
    const out = this.b0 * sample + this.z1;
    this.z1 = this.b1 * sample - this.a1 * out + this.z2;
    this.z2 = this.b2 * sample - this.a2 * out;
    return out;
  }

  reset() {
    this.z1 = 0;
    this.z2 = 0;
  }
}

// PolyBLEP residual anti-aliasing function for step discontinuities
function polyBLEP(t: number, dt: number): number {
  if (t < dt) {
    const v = t / dt;
    return v + v - v * v - 1.0;
  } else if (t > 1.0 - dt) {
    const v = (t - 1.0) / dt;
    return v * v + v + v + 1.0;
  }
  return 0.0;
}

function sampleOsc(type: OscillatorType, phase: number, phaseInc: number): number {
  if (type === "sine") {
    return Math.sin(2 * Math.PI * phase);
  }
  if (type === "triangle") {
    return 2.0 * Math.abs(2.0 * (phase - Math.floor(phase + 0.5))) - 1.0;
  }
  if (type === "square") {
    let s = phase < 0.5 ? 1.0 : -1.0;
    s += polyBLEP(phase, phaseInc);
    s -= polyBLEP((phase + 0.5) % 1.0, phaseInc);
    return s;
  }
  // sawtooth with PolyBLEP
  let s = 2.0 * phase - 1.0;
  s -= polyBLEP(phase, phaseInc);
  return s;
}

// Deterministic Pseudo-Random Generator (seeded LCG)
class SeededRandom {
  private seed: number;
  constructor(seed = 123456789) {
    this.seed = seed;
  }
  next(): number {
    this.seed = (1664525 * this.seed + 1013904223) % 4294967296;
    return this.seed / 4294967296;
  }
  nextNoise(): number {
    return this.next() * 2.0 - 1.0;
  }
}

// Warm Asymmetric Analog Tube Saturation matching audio-transport.ts
function applyWaveshaper(sample: number, drive: BassDrive): number {
  const cfg = BASS_808_CONFIGS[drive] || BASS_808_CONFIGS.warm;
  return shapeBassSaturation(sample, cfg.satDrive);
}

// Lightweight Deterministic Stereo Schroeder Plate Reverb (Zero allocation per sample)
class StereoPlateReverb {
  private combL: Float32Array[];
  private combR: Float32Array[];
  private combIdxL: number[];
  private combIdxR: number[];
  private combStoreL: number[];
  private combStoreR: number[];
  private allpassL: Float32Array[];
  private allpassR: Float32Array[];
  private apIdxL: number[];
  private apIdxR: number[];
  private hpL = new BiquadFilter();
  private hpR = new BiquadFilter();
  private lpL = new BiquadFilter();
  private lpR = new BiquadFilter();
  private feedback = 0.78;
  private damp = 0.34;

  constructor(sampleRate: number) {
    const scale = sampleRate / 44100;
    const combTunings = [1116, 1188, 1277, 1356];
    const apTunings = [225, 556];

    this.combL = combTunings.map((n) => new Float32Array(Math.max(16, Math.round(n * scale))));
    this.combR = combTunings.map(
      (n) => new Float32Array(Math.max(16, Math.round((n + 23) * scale)))
    );
    this.combIdxL = combTunings.map(() => 0);
    this.combIdxR = combTunings.map(() => 0);
    this.combStoreL = combTunings.map(() => 0);
    this.combStoreR = combTunings.map(() => 0);

    this.allpassL = apTunings.map((n) => new Float32Array(Math.max(8, Math.round(n * scale))));
    this.allpassR = apTunings.map(
      (n) => new Float32Array(Math.max(8, Math.round((n + 19) * scale)))
    );
    this.apIdxL = apTunings.map(() => 0);
    this.apIdxR = apTunings.map(() => 0);

    this.hpL.setHighpass(280, 0.707, sampleRate);
    this.hpR.setHighpass(280, 0.707, sampleRate);
    this.lpL.setLowpass(6000, 0.707, sampleRate);
    this.lpR.setLowpass(6000, 0.707, sampleRate);
  }

  reset() {
    for (let i = 0; i < this.combL.length; i++) {
      this.combL[i].fill(0);
      this.combR[i].fill(0);
      this.combIdxL[i] = 0;
      this.combIdxR[i] = 0;
      this.combStoreL[i] = 0;
      this.combStoreR[i] = 0;
    }
    for (let i = 0; i < this.allpassL.length; i++) {
      this.allpassL[i].fill(0);
      this.allpassR[i].fill(0);
      this.apIdxL[i] = 0;
      this.apIdxR[i] = 0;
    }
    this.hpL.reset();
    this.hpR.reset();
    this.lpL.reset();
    this.lpR.reset();
  }

  processStereo(inL: number, inR: number): [number, number] {
    const fL = this.lpL.process(this.hpL.process(inL));
    const fR = this.lpR.process(this.hpR.process(inR));
    const monoInL = fL * 0.7 + fR * 0.3;
    const monoInR = fR * 0.7 + fL * 0.3;

    let outL = 0;
    let outR = 0;
    const d1 = this.damp;
    const d2 = 1 - d1;

    for (let i = 0; i < this.combL.length; i++) {
      const bufL = this.combL[i];
      const idxL = this.combIdxL[i];
      const yL = bufL[idxL];
      this.combStoreL[i] = yL * d2 + this.combStoreL[i] * d1;
      bufL[idxL] = monoInL + this.combStoreL[i] * this.feedback;
      this.combIdxL[i] = (idxL + 1) % bufL.length;
      outL += yL;

      const bufR = this.combR[i];
      const idxR = this.combIdxR[i];
      const yR = bufR[idxR];
      this.combStoreR[i] = yR * d2 + this.combStoreR[i] * d1;
      bufR[idxR] = monoInR + this.combStoreR[i] * this.feedback;
      this.combIdxR[i] = (idxR + 1) % bufR.length;
      outR += yR;
    }

    outL *= 0.25;
    outR *= 0.25;

    for (let i = 0; i < this.allpassL.length; i++) {
      const apBufL = this.allpassL[i];
      const apIL = this.apIdxL[i];
      const bufOutL = apBufL[apIL];
      apBufL[apIL] = outL + bufOutL * 0.5;
      outL = bufOutL - outL * 0.5;
      this.apIdxL[i] = (apIL + 1) % apBufL.length;

      const apBufR = this.allpassR[i];
      const apIR = this.apIdxR[i];
      const bufOutR = apBufR[apIR];
      apBufR[apIR] = outR + bufOutR * 0.5;
      outR = bufOutR - outR * 0.5;
      this.apIdxR[i] = (apIR + 1) % apBufR.length;
    }

    return [outL, outR];
  }
}

// ==========================================================
// WAV PCM 16-BIT ENCODER
// ==========================================================

export function encodeWav16Bit(
  left: Float32Array,
  right: Float32Array,
  sampleRate = 44100
): ArrayBuffer {
  const numChannels = 2;
  const numSamples = left.length;
  const format = 1; // PCM
  const bitDepth = 16;
  const bytesPerSample = bitDepth / 8;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numSamples * blockAlign;

  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  function writeString(offset: number, str: string) {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  }

  // RIFF header
  writeString(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, "WAVE");

  // FMT sub-chunk
  writeString(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, format, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);

  // DATA sub-chunk
  writeString(36, "data");
  view.setUint32(40, dataSize, true);

  // Interleave and apply deterministic TPDF Dither
  let offset = 44;
  let ditherR1 = 0.5;

  for (let i = 0; i < numSamples; i++) {
    for (let ch = 0; ch < 2; ch++) {
      let sample = ch === 0 ? left[i] : right[i];
      if (!Number.isFinite(sample)) sample = 0;
      sample = Math.max(-1.0, Math.min(1.0, sample));

      const ditherR2 = (Math.sin((i * 2 + ch + 1) * 12.9898) * 43758.5453) % 1;
      const tpdf = (ditherR1 + ditherR2 - 1.0) * (1.0 / 32768.0);
      ditherR1 = ditherR2;

      const dithered = sample + tpdf;
      const clamped = Math.max(-1.0, Math.min(1.0, dithered));
      const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);

      view.setInt16(offset, Math.max(-32768, Math.min(32767, int16)), true);
      offset += 2;
    }
  }

  return buffer;
}

// ==========================================================
// PURE FLOAT32 DSP SYNTHESIZER (PRO MASTER EDITION)
// ==========================================================

export interface RenderDSPDspOptions {
  bpm: number;
  melodyLayers?: MelodyLayer[];
  blocks?: CanonicalArrangementBlockInput[];
  muteBass?: boolean;
  muteDrums?: boolean;
  loops?: number;
  /** Audio-only tail. Zero by default so the musical duration stays canonical. */
  tailSeconds?: number;
  /** Reuse an already resolved descriptor instead of interpreting blocks again. */
  timeline?: CanonicalTimelineDescriptor;
  bassDrive?: BassDrive;
  drumKit?: DrumKitMode;
  masterProfile?: MasterProfileId;
  reverbAmount?: number;
  delayAmount?: number;
  hatFxMode?: HatFxMode;
  sampleRate?: number;
  bassVolume?: number;  // 0 to 1
  drumsVolume?: number; // 0 to 1
  trackSettings?: Record<string, TrackSettings>; // per-layer volume lookup
}

export interface RenderDspAudioResult {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  timeline: CanonicalTimelineDescriptor;
  timelineHash: string;
  durationSeconds: number;
}

export function renderDspAudio({
  bpm,
  melodyLayers = [],
  blocks = [],
  muteBass = false,
  muteDrums = false,
  loops = 1,
  tailSeconds = 0,
  timeline: providedTimeline,
  bassDrive = "warm",
  drumKit = "trap-808",
  masterProfile = "studio-punch",
  reverbAmount,
  delayAmount,
  hatFxMode = "trap-rolls",
  sampleRate = 44100,
  bassVolume = 1.0,
  drumsVolume = 1.0,
  trackSettings = {},
}: RenderDSPDspOptions): RenderDspAudioResult {
  const timeline =
    providedTimeline ??
    buildCanonicalTimeline({ bpm, melodyLayers, blocks, muteBass, muteDrums });
  const safeBpm = timeline.bpm;
  const stepDuration = 60 / safeBpm / 4;
  const passes = Number.isFinite(loops) ? Math.max(1, Math.floor(loops)) : 1;
  const explicitTailSeconds = Number.isFinite(tailSeconds) ? Math.max(0, tailSeconds) : 0;
  const totalSamples = timelineDurationSamples(timeline, sampleRate, {
    passes,
    tailSeconds: explicitTailSeconds,
  });

  const left = new Float32Array(totalSamples);
  const right = new Float32Array(totalSamples);
  const melodyDryL = new Float32Array(totalSamples);
  const melodyDryR = new Float32Array(totalSamples);
  const reverbSendL = new Float32Array(totalSamples);
  const reverbSendR = new Float32Array(totalSamples);
  const hatBusL = new Float32Array(totalSamples);
  const hatBusR = new Float32Array(totalSamples);

  const rng = new SeededRandom(777);
  const kitCfg = DRUM_KIT_SYNTH_CONFIGS[drumKit] ?? DRUM_KIT_SYNTH_CONFIGS["trap-808"];
  const hatFx = HAT_FX_CONFIGS[hatFxMode] ?? HAT_FX_CONFIGS["trap-rolls"];
  const masterCfg = MASTER_PROFILES[masterProfile] ?? MASTER_PROFILES["studio-punch"];
  const effectiveReverb = Math.max(
    0,
    Math.min(0.85, reverbAmount !== undefined ? reverbAmount : masterCfg.reverbSend)
  );
  const effectiveDelay = Math.max(
    0,
    Math.min(0.75, delayAmount !== undefined ? delayAmount : masterCfg.delaySend)
  );
  const fallbackStyle: StyleId =
    melodyLayers[0]?.style ?? blocks[0]?.bass?.style ?? blocks[0]?.drums?.style ?? "trap-br";

  // Collect exact arrangement section boundary samples to eliminate cross-section echo/reverb bleed
  const sectionBoundarySamples = new Set<number>();

  // --- 1. SINTETIZAR CAMADAS DE MELODIA (FM BELLS + 3-VOICE STEREO ANALOG SYNTH) ---
  const activeMelodyTracks = timeline.tracks.filter((track) => track.role === "melody");
  const layerVolScale =
    activeMelodyTracks.length > 1 ? 0.80 / Math.sqrt(activeMelodyTracks.length) : 1.0;

  for (let loop = 0; loop < passes; loop++) {
    const loopOffsetSec = loop * timeline.durationSeconds;
    const loopOffsetSamples = ticksToSamples(
      loop * timeline.arrangementEndTick,
      safeBpm,
      sampleRate
    );

    for (const canonicalBlock of timeline.blocks) {
      const sectionStartSample =
        loopOffsetSamples + ticksToSamples(canonicalBlock.startTick, safeBpm, sampleRate);
      const sectionEndSample = Math.min(
        totalSamples,
        loopOffsetSamples + ticksToSamples(canonicalBlock.endTick, safeBpm, sampleRate)
      );
      if (sectionStartSample > 0 && sectionStartSample < totalSamples) {
        sectionBoundarySamples.add(sectionStartSample);
      }

      const blockEvents = timeline.events.filter(
        (event) => event.sectionId === canonicalBlock.id
      );

      activeMelodyTracks.forEach((track, trackIdx) => {
        if (trackSettings[track.id]?.muted) return;
        const synthType: MelodySynthType = track.synthType || "lead";
        const layerStyle: StyleId =
          melodyLayers.find((l) => l.id === track.id)?.style ?? fallbackStyle;
        const notes = blockEvents.filter((event) => event.trackId === track.id);

        let layerPan = 0;
        if (trackIdx > 0) {
          layerPan =
            (trackIdx % 2 === 1 ? -1 : 1) *
            Math.min(0.58, 0.25 + Math.floor((trackIdx - 1) / 2) * 0.16);
        }
        const panL = Math.cos(((layerPan + 1) * Math.PI) / 4);
        const panR = Math.sin(((layerPan + 1) * Math.PI) / 4);

        notes.forEach((note) => {
          const startSample =
            loopOffsetSamples + ticksToSamples(note.startTick, safeBpm, sampleRate);
          const rawDurSamples = Math.max(
            1,
            ticksToSamples(note.endTick - note.startTick, safeBpm, sampleRate)
          );
          const durSamples = Math.max(1, Math.min(rawDurSamples, sectionEndSample - startSample));
          if (durSamples <= 0 || startSample >= sectionEndSample) return;

          const freq = 440 * Math.pow(2, (note.pitch - 69) / 12);
          const layerVol = trackSettings[track.id]?.volume ?? 0.8;
          const cfg = getMelodySynthConfig(synthType, layerStyle);
          const velNorm = Math.max(0.15, Math.min(1, note.velocity / 127));
          const velCurve = Math.pow(velNorm, 1.35);
          const vel = velCurve * cfg.baseVol * cfg.gainCompensation * layerVolScale * layerVol;

          const filterL = new BiquadFilter();
          const filterR = new BiquadFilter();
          const velBright = 0.72 + velNorm * 0.42;
          const startCutoff = Math.min(sampleRate * 0.42, cfg.filterStartCutoff * velBright);
          const endCutoff = Math.max(220, cfg.filterEndCutoff);
          const qVal = cfg.filterQ;

          const durationSec = durSamples / sampleRate;
          const attackTime = Math.min(durationSec * 0.25, cfg.attackSec);
          const decayTime = Math.min(durationSec * 0.45, cfg.decaySec);
          const sustainLevel = cfg.sustainLevel;
          const releaseTime = Math.min(0.14, durationSec * cfg.releaseRatio);
          const releaseStart = Math.max(attackTime + decayTime, durationSec - releaseTime);
          const fadeOutSamples = Math.max(1, Math.min(durSamples, Math.floor(0.005 * sampleRate)));

          const detuneDown = Math.pow(2, -cfg.detuneCents / 1200);
          const detuneUp = Math.pow(2, cfg.detuneCents / 1200);
          let phase1 = 0;
          let phase2 = 0;
          let phase3 = 0;
          let subPhase = 0;
          let shimPhase = 0;
          let fmModPhase = 0;

          const useFm = cfg.fmRatio > 0 && cfg.fmIndex > 0;
          const useOsc3 = Boolean(cfg.osc3Type);
          const hasVibrato = cfg.vibratoRateHz > 0 && cfg.vibratoDepthCents > 0;
          const width = cfg.stereoWidth;
          const leftBias = 0.5 + width * 0.42;
          const rightBias = 0.5 - width * 0.42;
          const reverbMult = synthType === "pad" ? 0.55 : synthType === "pluck" ? 0.44 : 0.34;

          for (let n = 0; n < durSamples; n++) {
            const sampleIdx = startSample + n;
            if (sampleIdx >= sectionEndSample) break;

            const progress = n / durSamples;
            const timeSec = n / sampleRate;

            // ADSR Envelope matching audio-transport.ts
            let env = 0;
            if (timeSec < attackTime && attackTime > 0) {
              env = vel * (timeSec / attackTime);
            } else if (timeSec < attackTime + decayTime && decayTime > 0) {
              const decayProg = (timeSec - attackTime) / decayTime;
              env = vel * (1.0 - (1.0 - sustainLevel) * decayProg);
            } else if (timeSec < releaseStart) {
              env = vel * sustainLevel;
            } else {
              const relDenom = Math.max(0.001, durationSec - releaseStart);
              const relProg = Math.min(1, (timeSec - releaseStart) / relDenom);
              env = vel * sustainLevel * Math.exp(-relProg * cfg.decayExp);
            }

            const remaining = durSamples - n;
            if (remaining < fadeOutSamples) {
              env *= remaining / fadeOutSamples;
            }

            // Dynamic cutoff sweep
            if (n % 16 === 0) {
              const currentCutoff =
                startCutoff * Math.pow(endCutoff / Math.max(20, startCutoff), progress * 0.88);
              filterL.setLowpass(currentCutoff, qVal, sampleRate);
              filterR.setLowpass(currentCutoff, qVal, sampleRate);
            }

            // Expressive vibrato pitch modulation on sustained leads/pads
            let vibMult = 1.0;
            if (hasVibrato && timeSec > 0.04) {
              const vibRamp = Math.min(1, (timeSec - 0.04) / 0.08);
              const vibCents =
                Math.sin(2 * Math.PI * cfg.vibratoRateHz * timeSec) *
                cfg.vibratoDepthCents *
                vibRamp;
              vibMult = Math.pow(2, vibCents / 1200);
            }

            const instFreq = freq * vibMult;
            const inc1 = (instFreq * detuneDown) / sampleRate;
            const inc2 = (instFreq * detuneUp) / sampleRate;

            let sigL = 0;
            let sigR = 0;

            if (useFm) {
              // Authentic FM Dark Bell / Kalimba synthesis
              const fmEnv = cfg.fmIndex * Math.exp(-timeSec / Math.max(0.015, cfg.fmDecaySec));
              const modSignal = Math.sin(2 * Math.PI * fmModPhase);
              const carrier = Math.sin(2 * Math.PI * phase1 + fmEnv * modSignal);
              const warmBody = sampleOsc(cfg.osc2Type, phase2, inc2);
              fmModPhase = (fmModPhase + (instFreq * cfg.fmRatio) / sampleRate) % 1.0;

              sigL = carrier * 0.62 * leftBias + warmBody * 0.42 * rightBias;
              sigR = carrier * 0.62 * rightBias + warmBody * 0.42 * leftBias;
            } else {
              const s1 = sampleOsc(cfg.osc1Type, phase1, inc1);
              const s2 = sampleOsc(cfg.osc2Type, phase2, inc2);
              let s3 = 0;
              if (useOsc3 && cfg.osc3Type) {
                const inc3 = instFreq / sampleRate;
                s3 = sampleOsc(cfg.osc3Type, phase3, inc3);
                phase3 = (phase3 + inc3) % 1.0;
              }
              sigL = s1 * leftBias + s2 * rightBias + s3 * 0.28;
              sigR = s1 * rightBias + s2 * leftBias + s3 * 0.28;
            }

            phase1 = (phase1 + inc1) % 1.0;
            phase2 = (phase2 + inc2) % 1.0;

            // Warm sub-octave body (mono-centered)
            if (cfg.subOctaveGain > 0 && freq >= 180) {
              const subS = Math.sin(2 * Math.PI * subPhase) * cfg.subOctaveGain;
              subPhase = (subPhase + (instFreq * 0.5) / sampleRate) % 1.0;
              sigL += subS;
              sigR += subS;
            }

            // Crystalline upper-octave shimmer
            if (cfg.shimmerOctaveGain > 0 && freq * 2 < sampleRate * 0.35) {
              const shimEnv = Math.exp(-timeSec / 0.14);
              const shimS = Math.sin(2 * Math.PI * shimPhase) * cfg.shimmerOctaveGain * shimEnv;
              shimPhase = (shimPhase + (instFreq * 2) / sampleRate) % 1.0;
              sigL += shimS * 0.9;
              sigR += shimS * 1.1;
            }

            const outL = filterL.process(sigL * env);
            const outR = filterR.process(sigR * env);

            // Apply track stereo placement
            const placedL = outL * panL;
            const placedR = outR * panR;
            melodyDryL[sampleIdx] += placedL;
            melodyDryR[sampleIdx] += placedR;
            reverbSendL[sampleIdx] += placedL * reverbMult;
            reverbSendR[sampleIdx] += placedR * reverbMult;
          }
        });
      });

      const drumEvents = blockEvents
        .filter((event) => event.role === "drums")
        .sort((a, b) => a.startTick - b.startTick || (a.subIndex ?? 0) - (b.subIndex ?? 0));
      const kickTimes = drumEvents
        .filter((event) => event.instrument === "kick")
        .map((event) => loopOffsetSec + ticksToSeconds(event.startTick, safeBpm));

      const effectiveBassVol = trackSettings["bass"]?.volume ?? bassVolume;
      const effectiveDrumsVol = trackSettings["drums"]?.volume ?? drumsVolume;

      // --- 2. SINTETIZAR 808 SUB-BASS (Split-Band Pure Sub + Band-Limited Warm Tube Harmonics) ---
      const bassEvents = blockEvents.filter((event) => event.role === "bass");
      if (!muteBass && bassEvents.length > 0 && !trackSettings["bass"]?.muted) {
        const cfg = BASS_808_CONFIGS[bassDrive] || BASS_808_CONFIGS.warm;
        const mixNorm = 1 / Math.max(1.0, cfg.cleanSubGain + cfg.parallelSatGain * 0.75);

        bassEvents.forEach((bNote) => {
          const startSec = loopOffsetSec + ticksToSeconds(bNote.startTick, safeBpm);
          const startSample =
            loopOffsetSamples + ticksToSamples(bNote.startTick, safeBpm, sampleRate);
          const rawDurSamples = Math.max(
            1,
            ticksToSamples(bNote.endTick - bNote.startTick, safeBpm, sampleRate)
          );
          const durSamples = Math.max(1, Math.min(rawDurSamples, sectionEndSample - startSample));
          if (durSamples <= 0 || startSample >= sectionEndSample) return;

          const safeMidi = clampPlaybackBassMidi(bNote.pitch);
          const rootFreq = 440 * Math.pow(2, (safeMidi - 69) / 12);
          const baseVel = (bNote.velocity / 127) * 0.62 * effectiveBassVol * mixNorm;
          const durationSec = durSamples / sampleRate;
          const attackSamples = Math.max(1, Math.floor(0.004 * sampleRate));
          const sustainHoldSec = Math.min(0.28, durationSec * 0.52);
          const fadeOutSamples = Math.max(1, Math.min(durSamples, Math.floor(0.006 * sampleRate)));

          const subFilter = new BiquadFilter();
          subFilter.setLowpass(cfg.subLpCutoff, 0.707, sampleRate);
          const satHpFilter = new BiquadFilter();
          satHpFilter.setHighpass(cfg.satHpCutoff, 0.707, sampleRate);
          const satLpFilter = new BiquadFilter();
          satLpFilter.setLowpass(cfg.satLpStart, 0.75, sampleRate);

          const glideStartFreq = Math.max(24, rootFreq * 0.8409);
          const glideDur = Math.min(0.085, durationSec * 0.34);
          const diveStartFreq = Math.min(220, rootFreq * cfg.pitchDiveStartMultiplier);

          let phase = 0;

          for (let n = 0; n < durSamples; n++) {
            const sampleIdx = startSample + n;
            if (sampleIdx >= sectionEndSample) break;

            const progress = n / durSamples;
            const timeSec = n / sampleRate;
            const absTimeSec = startSec + timeSec;

            let currentFreq = rootFreq;
            if (bNote.slide) {
              if (timeSec < glideDur && glideDur > 0) {
                const t = timeSec / glideDur;
                currentFreq = glideStartFreq * Math.pow(rootFreq / glideStartFreq, t);
              }
            } else if (timeSec < cfg.pitchDiveDurationSec && cfg.pitchDiveDurationSec > 0) {
              const t = timeSec / cfg.pitchDiveDurationSec;
              currentFreq = diveStartFreq * Math.pow(rootFreq / diveStartFreq, t);
            }

            const phaseInc = currentFreq / sampleRate;
            phase = (phase + phaseInc) % 1.0;

            let env = baseVel;
            if (n < attackSamples) {
              env *= n / attackSamples;
            } else if (timeSec > sustainHoldSec) {
              const decayProg =
                (timeSec - sustainHoldSec) / Math.max(0.01, durationSec - sustainHoldSec);
              env *= Math.exp(-decayProg * 2.5);
            }
            const remaining = durSamples - n;
            if (remaining < fadeOutSamples) {
              env *= remaining / fadeOutSamples;
            }

            if (n % 16 === 0) {
              const lpfProg = Math.min(1, progress / 0.55);
              const cutoff = cfg.satLpStart * Math.pow(cfg.satLpEnd / cfg.satLpStart, lpfProg);
              satLpFilter.setLowpass(cutoff, 0.75, sampleRate);
            }

            // Sidechain Kick -> 808 ducking factor (5ms attack, 75ms release, 0.32 floor)
            let duckFactor = 1.0;
            for (let k = 0; k < kickTimes.length; k++) {
              const dt = absTimeSec - kickTimes[k];
              if (dt >= 0 && dt < 0.08) {
                const kDuck =
                  dt < 0.005
                    ? 1.0 - 0.68 * (dt / 0.005)
                    : 0.32 + 0.68 * ((dt - 0.005) / 0.075);
                duckFactor = Math.min(duckFactor, kDuck);
              }
            }

            const sineSample = Math.sin(2 * Math.PI * phase);
            const pureSub = subFilter.process(sineSample) * cfg.cleanSubGain;
            const saturated = applyWaveshaper(sineSample, bassDrive);
            const warmHarmonics =
              satLpFilter.process(satHpFilter.process(saturated)) * cfg.parallelSatGain;
            const filteredBass = (pureSub + warmHarmonics) * env * duckFactor;

            left[sampleIdx] += filteredBass;
            right[sampleIdx] += filteredBass;
          }
        });
      }

      // --- 3. SINTETIZAR DRUMS (2-Stage Kick + Dual-Band Snare + 4-Layer Stereo Clap + 3D Metallic Hats) ---
      if (!muteDrums && drumEvents.length > 0 && !trackSettings["drums"]?.muted) {
        const hatStartSamples = drumEvents
          .filter((ev) => ev.instrument === "hat" || ev.instrument === "open-hat")
          .map((ev) => loopOffsetSamples + ticksToSamples(ev.startTick, safeBpm, sampleRate));

        drumEvents.forEach((ev) => {
          const startSample =
            loopOffsetSamples + ticksToSamples(ev.startTick, safeBpm, sampleRate);
          if (startSample >= sectionEndSample) return;
          const currentVel = ev.velocity;

          if (ev.instrument === "kick") {
            const durSec = 0.30;
            const durSamples = Math.min(
              Math.floor(durSec * sampleRate),
              sectionEndSample - startSample
            );
            const startF = kitCfg.kickTransientFreq;
            const midF = kitCfg.kickMidFreq;
            const endF = kitCfg.kickSubFreq;
            const driveNorm = Math.tanh(kitCfg.kickDrive) || 1;
            const vel =
              (currentVel / 127) *
              (drumKit === "funk-tamborzao" ? 0.54 : 0.48) *
              effectiveDrumsVol;
            const attackSamples = Math.max(1, Math.floor(0.0018 * sampleRate));
            const clickSamples = Math.min(durSamples, Math.floor(0.005 * sampleRate));
            const clickFilter = new BiquadFilter();
            clickFilter.setBandpass(kitCfg.kickClickFreq, 1.8, sampleRate);

            let phase = 0;
            for (let n = 0; n < durSamples; n++) {
              const sampleIdx = startSample + n;
              if (sampleIdx >= sectionEndSample) break;

              const t = n / sampleRate;
              const progress = n / Math.max(1, durSamples);
              // 2-stage punch curve matching audio-transport.ts
              let f = endF;
              if (t < 0.018) {
                f = startF * Math.pow(midF / startF, t / 0.018);
              } else if (t < 0.086) {
                f = midF * Math.pow(endF / midF, (t - 0.018) / 0.068);
              }
              phase = (phase + f / sampleRate) % 1.0;

              let env = vel * Math.exp(-progress * 6.2);
              if (n < attackSamples) env *= n / attackSamples;

              let s = Math.sin(2 * Math.PI * phase);
              if (drumKit === "funk-tamborzao") {
                s = 2.0 * Math.abs(2.0 * (phase - Math.floor(phase + 0.5))) - 1.0;
              }
              // Warm analog kick saturation
              const driven = Math.tanh(s * kitCfg.kickDrive) / driveNorm;
              let out = driven * env;

              if (n < clickSamples) {
                const clickEnv = (1 - n / clickSamples) * vel * 0.32;
                out += clickFilter.process(rng.nextNoise()) * clickEnv;
              }

              left[sampleIdx] += out;
              right[sampleIdx] += out;
            }
          } else if (ev.instrument === "snare") {
            const durSec = drumKit === "funk-tamborzao" ? 0.11 : 0.155;
            const durSamples = Math.min(
              Math.floor(durSec * sampleRate),
              sectionEndSample - startSample
            );
            const vel = (currentVel / 127) * 0.39 * effectiveDrumsVol;

            const crackBp = new BiquadFilter();
            crackBp.setBandpass(kitCfg.snareNoiseCutoff, 1.15, sampleRate);
            const wireHp = new BiquadFilter();
            wireHp.setHighpass(kitCfg.snareWireFreq, 0.85, sampleRate);

            let tPhase = 0;
            for (let n = 0; n < durSamples; n++) {
              const sampleIdx = startSample + n;
              if (sampleIdx >= sectionEndSample) break;

              const progress = n / Math.max(1, durSamples);
              const t = n / sampleRate;

              const noise = rng.nextNoise();
              const midCrack = crackBp.process(noise) * vel * 0.85 * Math.exp(-progress * 7.2);
              const wireSizzle = wireHp.process(noise) * vel * 0.42 * Math.exp(-progress * 5.8);

              const toneFreq =
                t < 0.055
                  ? kitCfg.snareBodyFreq * Math.pow(90 / kitCfg.snareBodyFreq, t / 0.055)
                  : 90;
              tPhase = (tPhase + toneFreq / sampleRate) % 1.0;
              const bodyTone =
                (Math.sin(2 * Math.PI * tPhase) * 0.65 +
                  (2.0 * Math.abs(2.0 * (tPhase - Math.floor(tPhase + 0.5))) - 1.0) * 0.35) *
                (vel * 0.78) *
                Math.exp(-progress * 10.5);

              const out = midCrack + wireSizzle + bodyTone;
              left[sampleIdx] += out;
              right[sampleIdx] += out;
              reverbSendL[sampleIdx] += out * 0.22;
              reverbSendR[sampleIdx] += out * 0.22;
            }
          } else if (ev.instrument === "clap") {
            const vel = (currentVel / 127) * 0.38 * effectiveDrumsVol;
            const offsets = [0, 0.009, 0.019, 0.029];
            const pans = [-0.22, 0.2, -0.14, 0.04];

            offsets.forEach((offsetSec, idx) => {
              const burstStart = startSample + Math.floor(offsetSec * sampleRate);
              if (burstStart >= sectionEndSample) return;
              const isMain = idx === offsets.length - 1;
              const burstDurSec = isMain ? 0.165 : 0.016;
              const burstDurSamples = Math.min(
                Math.floor(burstDurSec * sampleRate),
                sectionEndSample - burstStart
              );
              const burstVel = isMain ? vel : vel * 0.58;
              const pan = pans[idx] ?? 0;
              const pL = Math.cos(((pan + 1) * Math.PI) / 4);
              const pR = Math.sin(((pan + 1) * Math.PI) / 4);

              const bpFilter = new BiquadFilter();
              bpFilter.setBandpass(kitCfg.clapCenterFreq * (isMain ? 1.0 : 1.08), 1.4, sampleRate);

              for (let n = 0; n < burstDurSamples; n++) {
                const sampleIdx = burstStart + n;
                if (sampleIdx >= sectionEndSample) break;
                const progress = n / Math.max(1, burstDurSamples);
                const noise = rng.nextNoise();
                const out =
                  bpFilter.process(noise) *
                  burstVel *
                  Math.exp(-progress * (isMain ? 7.8 : 19.0));
                left[sampleIdx] += out * pL;
                right[sampleIdx] += out * pR;
                if (isMain) {
                  reverbSendL[sampleIdx] += out * pL * 0.28;
                  reverbSendR[sampleIdx] += out * pR * 0.28;
                }
              }
            });
          } else if (ev.instrument === "open-hat") {
            const durSec = 0.24;
            let endLimit = Math.min(
              startSample + Math.floor(durSec * sampleRate),
              sectionEndSample
            );
            const nextHat = hatStartSamples.find((s) => s > startSample && s < endLimit);
            const chokeFadeSamples = Math.max(1, Math.floor(0.004 * sampleRate));
            if (nextHat !== undefined) {
              endLimit = Math.min(endLimit, nextHat + chokeFadeSamples);
            }
            const durSamples = Math.max(1, endLimit - startSample);
            const vel = (currentVel / 127) * 0.20 * effectiveDrumsVol;

            const hpFilter = new BiquadFilter();
            const cutoff = Math.max(
              5400,
              Math.min(sampleRate * 0.43, kitCfg.openHatCutoff * hatFx.cutoffMultiplier)
            );
            hpFilter.setHighpass(cutoff, Math.min(0.9, hatFx.resonanceQ), sampleRate);
            const bpFilter = new BiquadFilter();
            bpFilter.setBandpass(
              Math.min(sampleRate * 0.43, kitCfg.hatBandpassFreq),
              1.1,
              sampleRate
            );

            // Subtle stereo placement for open hat
            const stepIndex = Math.round(ev.startTick / 240);
            const pan = (stepIndex % 2 === 0 ? 0.14 : -0.14) * Math.min(1, hatFx.stereoSpread + 0.2);
            const pL = Math.cos(((pan + 1) * Math.PI) / 4);
            const pR = Math.sin(((pan + 1) * Math.PI) / 4);

            let prevNoise = 0;
            for (let n = 0; n < durSamples; n++) {
              const sampleIdx = startSample + n;
              if (sampleIdx >= sectionEndSample) break;

              const progress = n / Math.max(1, Math.floor(durSec * sampleRate));
              const t = n / sampleRate;
              const white = rng.nextNoise();
              const airyNoise = (white - 0.80 * prevNoise) * 0.64;
              prevNoise = white;

              // Pure band-limited upper shimmer (zero whistling ring-mod difference tone!)
              let metal = 0;
              let activePartials = 0;
              for (let f = 0; f < kitCfg.hatInharmonicFreqs.length; f++) {
                const freq = kitCfg.hatInharmonicFreqs[f];
                if (freq < sampleRate * 0.44) {
                  metal += Math.sin(2 * Math.PI * freq * t);
                  activePartials++;
                }
              }
              if (activePartials > 0) metal /= activePartials;

              const rawSig =
                metal * (kitCfg.hatMetalRatio * 0.72) +
                airyNoise * (kitCfg.hatNoiseRatio * 1.18);
              let env = vel * Math.exp(-progress * 4.4);
              const remaining = durSamples - n;
              if (remaining < chokeFadeSamples) {
                env *= remaining / chokeFadeSamples;
              }
              const shaped =
                (hpFilter.process(rawSig) + bpFilter.process(rawSig) * kitCfg.hatAirGain * hatFx.airBoost) *
                env;
              hatBusL[sampleIdx] += shaped * pL;
              hatBusR[sampleIdx] += shaped * pR;
            }
          } else {
            // Closed Hat — crisp noise core + subtle upper shimmer, tight non-overlapping rolls (matches audio-transport.ts)
            const rollCount = Math.max(1, ev.rollCount ?? 1);
            const isRollSub =
              rollCount > 1 || (ev.subIndex ?? 0) > 0 || ev.pitchCents !== undefined || ev.filterCurve !== undefined;
            const baseDurSec = (isRollSub ? 0.028 : 0.040) * hatFx.rollTightness;
            const nextHat = hatStartSamples.find((s) => s > startSample);
            const nextGapSec = nextHat !== undefined ? (nextHat - startSample) / sampleRate : 1.0;
            const durSec = isRollSub
              ? Math.max(0.015, Math.min(baseDurSec, nextGapSec * 0.78))
              : baseDurSec;
            let endLimit = Math.min(
              startSample + Math.floor(durSec * sampleRate),
              sectionEndSample
            );
            const chokeFadeSamples = Math.max(1, Math.floor(0.0025 * sampleRate));
            if (nextHat !== undefined && nextHat < endLimit) {
              endLimit = Math.min(endLimit, nextHat + chokeFadeSamples);
            }
            const durSamples = Math.max(1, endLimit - startSample);
            const velNorm = Math.max(0.15, Math.min(1, currentVel / 127));
            const vel = velNorm * (isRollSub ? 0.165 : 0.185) * effectiveDrumsVol;
            const velBright = 0.90 + velNorm * 0.16;

            const subIndex = ev.subIndex ?? 0;
            const minHatCutoff = 5800;
            const hpFilter = new BiquadFilter();
            const baseCutoff = kitCfg.hatFilterCutoff * hatFx.cutoffMultiplier * velBright;
            let resolvedCutoff = Math.max(minHatCutoff, Math.min(sampleRate * 0.43, baseCutoff));
            if (ev.filterCurve) {
              const sweepProgress = rollCount > 1 ? subIndex / Math.max(1, rollCount - 1) : 0;
              const interpHz =
                ev.filterCurve.startHz + (ev.filterCurve.endHz - ev.filterCurve.startHz) * sweepProgress;
              resolvedCutoff = Math.max(
                minHatCutoff,
                Math.min(sampleRate * 0.43, interpHz * hatFx.cutoffMultiplier)
              );
            }
            hpFilter.setHighpass(resolvedCutoff, Math.min(0.95, hatFx.resonanceQ), sampleRate);

            const bpFilter = new BiquadFilter();
            bpFilter.setBandpass(
              Math.min(sampleRate * 0.43, kitCfg.hatBandpassFreq * velBright),
              1.2,
              sampleRate
            );

            const scaledCents = Math.max(
              -260,
              Math.min(200, (ev.pitchCents ?? 0) * hatFx.pitchDropScale)
            );
            const pitchRate = scaledCents !== 0 ? Math.pow(2, scaledCents / 1200) : 1.0;

            // Keep straight closed hats rock-solid centered; apply smooth stereo pan ONLY on rolls (matches audio-transport.ts)
            const stepIndex = Math.round(ev.startTick / 240);
            let pan = 0;
            if (isRollSub) {
              const sweepDir = stepIndex % 2 === 0 ? 1 : -1;
              const phasePos = rollCount > 1 ? (subIndex / (rollCount - 1)) * 2 - 1 : 0;
              pan = sweepDir * phasePos * hatFx.stereoSpread;
            }
            pan = Math.max(-0.55, Math.min(0.55, pan));
            const pL = Math.cos(((pan + 1) * Math.PI) / 4);
            const pR = Math.sin(((pan + 1) * Math.PI) / 4);

            let prevNoise = 0;
            for (let n = 0; n < durSamples; n++) {
              const sampleIdx = startSample + n;
              if (sampleIdx >= sectionEndSample) break;

              const progress = n / Math.max(1, Math.floor(durSec * sampleRate));
              const t = n / sampleRate;
              const white = rng.nextNoise();
              const airyNoise = (white - 0.84 * prevNoise) * 0.62;
              prevNoise = white;

              let metal = 0;
              let activePartials = 0;
              for (let f = 0; f < kitCfg.hatInharmonicFreqs.length; f++) {
                const freq = kitCfg.hatInharmonicFreqs[f] * pitchRate;
                if (freq < sampleRate * 0.44) {
                  metal += Math.sin(2 * Math.PI * freq * t);
                  activePartials++;
                }
              }
              if (activePartials > 0) metal /= activePartials;

              const rawSig =
                metal * (kitCfg.hatMetalRatio * 0.68) + airyNoise * (kitCfg.hatNoiseRatio * 1.15);
              let env = vel * Math.exp(-progress * 11.5);
              const remaining = durSamples - n;
              if (remaining < chokeFadeSamples) {
                env *= remaining / chokeFadeSamples;
              }
              const shaped =
                (hpFilter.process(rawSig) +
                  bpFilter.process(rawSig) * kitCfg.hatAirGain * hatFx.airBoost) *
                env;
              hatBusL[sampleIdx] += shaped * pL;
              hatBusR[sampleIdx] += shaped * pR;
            }
          }
        });
      }
    } // End of canonical section loop
  } // End of explicit passes

  // --- 3.5. STEREO-LINKED HI-HAT BUS LIMITER (Crisp 1/32 & 1/64 rolls without distortion) ---
  {
    const hatThreshold = 0.30;
    const hatReleaseCoeff = Math.exp(-1 / Math.max(1, 0.028 * sampleRate));
    let hatEnv = 0;
    for (let i = 0; i < totalSamples; i++) {
      const hL = hatBusL[i];
      const hR = hatBusR[i];
      const absH = Math.max(Math.abs(hL), Math.abs(hR));
      hatEnv = absH > hatEnv ? absH : hatEnv * hatReleaseCoeff;
      const gain = hatEnv > hatThreshold ? hatThreshold / hatEnv : 1.0;
      left[i] += hL * gain;
      right[i] += hR * gain;
    }
  }

  // --- 3.8. MELODY SUB-CLEAN HPF + STEREO PING-PONG DELAY + STUDIO PLATE REVERB (Zero cross-section bleed) ---
  {
    const melHpL = new BiquadFilter();
    const melHpR = new BiquadFilter();
    melHpL.setHighpass(145, 0.707, sampleRate);
    melHpR.setHighpass(145, 0.707, sampleRate);

    const delaySamplesL = Math.max(1, Math.round(stepDuration * 1.5 * sampleRate));
    const delaySamplesR = Math.max(1, Math.round(stepDuration * 3.0 * sampleRate));
    const delayBufL = new Float32Array(delaySamplesL);
    const delayBufR = new Float32Array(delaySamplesR);
    const delayHpL = new BiquadFilter();
    const delayHpR = new BiquadFilter();
    const delayLpL = new BiquadFilter();
    const delayLpR = new BiquadFilter();
    delayHpL.setHighpass(320, 0.7, sampleRate);
    delayHpR.setHighpass(320, 0.7, sampleRate);
    delayLpL.setLowpass(3600, 0.7, sampleRate);
    delayLpR.setLowpass(3600, 0.7, sampleRate);

    const reverb = new StereoPlateReverb(sampleRate);

    let delayPosL = 0;
    let delayPosR = 0;
    const boundaryFadeSamples = Math.max(1, Math.floor(0.012 * sampleRate));
    let wetMuteCountdown = 0;

    for (let i = 0; i < totalSamples; i++) {
      // Strictly flush delay & reverb at every arrangement section boundary so zero tail bleeds across sections
      if (sectionBoundarySamples.has(i)) {
        delayBufL.fill(0);
        delayBufR.fill(0);
        delayHpL.reset();
        delayHpR.reset();
        delayLpL.reset();
        delayLpR.reset();
        melHpL.reset();
        melHpR.reset();
        reverb.reset();
        wetMuteCountdown = boundaryFadeSamples;
      }

      const dryL = melHpL.process(melodyDryL[i]);
      const dryR = melHpR.process(melodyDryR[i]);

      // Stereo Ping-Pong Delay
      const rawOutL = delayBufL[delayPosL];
      const rawOutR = delayBufR[delayPosR];
      const filtOutL = delayLpL.process(delayHpL.process(rawOutL));
      const filtOutR = delayLpR.process(delayHpR.process(rawOutR));

      delayBufL[delayPosL] = dryL * 0.24 + filtOutR * 0.28;
      delayBufR[delayPosR] = dryR * 0.24 + filtOutL * 0.28;
      delayPosL = (delayPosL + 1) % delaySamplesL;
      delayPosR = (delayPosR + 1) % delaySamplesR;

      // Studio Plate Reverb
      const [revOutL, revOutR] = reverb.processStereo(reverbSendL[i], reverbSendR[i]);

      let boundaryScale = 1.0;
      if (wetMuteCountdown > 0) {
        boundaryScale = 1 - wetMuteCountdown / boundaryFadeSamples;
        wetMuteCountdown--;
      }

      const delayReturnGain = effectiveDelay * 1.15 * boundaryScale;
      const reverbReturnGain = effectiveReverb * 1.15 * boundaryScale;

      left[i] += dryL + filtOutL * delayReturnGain + revOutL * reverbReturnGain;
      right[i] += dryR + filtOutR * delayReturnGain + revOutR * reverbReturnGain;
    }
  }

  // --- 4. MASTER BUS (DC Blocker + Mastering EQ + Soft-Clipper + Peak Limiter + -1.0 dBFS Ceiling) ---
  let dcPrevX_L = 0;
  let dcPrevY_L = 0;
  let dcPrevX_R = 0;
  let dcPrevY_R = 0;

  const eqLowL = new BiquadFilter();
  const eqLowR = new BiquadFilter();
  const eqMudL = new BiquadFilter();
  const eqMudR = new BiquadFilter();
  const eqAirL = new BiquadFilter();
  const eqAirR = new BiquadFilter();

  eqLowL.setLowShelf(masterCfg.lowShelfFreq, masterCfg.lowShelfDb, sampleRate);
  eqLowR.setLowShelf(masterCfg.lowShelfFreq, masterCfg.lowShelfDb, sampleRate);
  eqMudL.setPeaking(masterCfg.mudCutFreq, masterCfg.mudCutQ, masterCfg.mudCutDb, sampleRate);
  eqMudR.setPeaking(masterCfg.mudCutFreq, masterCfg.mudCutQ, masterCfg.mudCutDb, sampleRate);
  eqAirL.setHighShelf(masterCfg.airShelfFreq, masterCfg.airShelfDb, sampleRate);
  eqAirR.setHighShelf(masterCfg.airShelfFreq, masterCfg.airShelfDb, sampleRate);

  const ceiling = MASTER_BUS_CONFIG.peakCeiling;
  const threshold = MASTER_BUS_CONFIG.softClipThreshold;
  const softKneeSlope = 2.5 * masterCfg.softClipDrive;
  const limAttackCoeff = Math.exp(-1 / Math.max(1, 0.0005 * sampleRate));
  const limReleaseCoeff = Math.exp(-1 / Math.max(1, 0.06 * sampleRate));
  let limiterEnv = 0;

  for (let i = 0; i < totalSamples; i++) {
    // 0. DC Blocker
    const xL = Number.isFinite(left[i]) ? left[i] : 0;
    const dcL = xL - dcPrevX_L + MASTER_BUS_CONFIG.dcBlockerR * dcPrevY_L;
    dcPrevX_L = xL;
    dcPrevY_L = dcL;

    const xR = Number.isFinite(right[i]) ? right[i] : 0;
    const dcR = xR - dcPrevX_R + MASTER_BUS_CONFIG.dcBlockerR * dcPrevY_R;
    dcPrevX_R = xR;
    dcPrevY_R = dcR;

    // 1. Mastering EQ (Low-End Weight -> Low-Mid Mud Control -> Hi-Fi Air Shelf)
    const yL = eqAirL.process(eqMudL.process(eqLowL.process(dcL)));
    const yR = eqAirR.process(eqMudR.process(eqLowR.process(dcR)));

    // 2. Soft-Clipper Stage (Smooth analog saturation above softClipThreshold)
    const peak = Math.max(Math.abs(yL), Math.abs(yR));
    let softGain = 1.0;
    if (peak > threshold) {
      softGain = threshold + (peak - threshold) / (1 + (peak - threshold) * softKneeSlope);
      softGain /= peak;
    }

    let outL = yL * softGain;
    let outR = yR * softGain;

    // 3. Smooth Stereo-Linked Envelope Peak Limiter
    const postSoftPeak = Math.max(Math.abs(outL), Math.abs(outR));
    limiterEnv =
      postSoftPeak > limiterEnv
        ? postSoftPeak + (limiterEnv - postSoftPeak) * limAttackCoeff
        : postSoftPeak + (limiterEnv - postSoftPeak) * limReleaseCoeff;

    if (limiterEnv > ceiling) {
      const envScale = ceiling / limiterEnv;
      outL *= envScale;
      outR *= envScale;
    }

    // 4. True Peak Hard Safety Ceiling (-1.0 dBFS)
    const finalPeak = Math.max(Math.abs(outL), Math.abs(outR));
    if (finalPeak > ceiling) {
      const safetyScale = ceiling / finalPeak;
      outL *= safetyScale;
      outR *= safetyScale;
    }

    left[i] = outL;
    right[i] = outR;
  }

  return {
    left,
    right,
    sampleRate,
    timeline,
    timelineHash: timeline.timelineHash,
    durationSeconds: totalSamples / sampleRate,
  };
}
