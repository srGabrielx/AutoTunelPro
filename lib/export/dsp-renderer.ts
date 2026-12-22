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
  clampPlaybackBassMidi,
  getMelodySynthConfig,
  MASTER_BUS_CONFIG,
  shapeBassSaturation,
} from "../music/synthesis-presets.ts";
import type {
  BassDrive,
  DrumKitMode,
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
    const normCutoff = Math.max(10, Math.min(sampleRate * 0.49, cutoff));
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
    const normCutoff = Math.max(10, Math.min(sampleRate * 0.49, cutoff));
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
    const normFreq = Math.max(10, Math.min(sampleRate * 0.49, centerFreq));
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

  // Helper to write string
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

  // Interleave and apply TPDF Dither
  let offset = 44;
  let ditherR1 = 0.5;

  for (let i = 0; i < numSamples; i++) {
    for (let ch = 0; ch < 2; ch++) {
      let sample = ch === 0 ? left[i] : right[i];
      if (!Number.isFinite(sample)) sample = 0;
      sample = Math.max(-1.0, Math.min(1.0, sample));

      // Triangular Probability Density Function (TPDF) Dither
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
// PURE FLOAT32 DSP SYNTHESIZER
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
  const hatBus = new Float32Array(totalSamples);

  const rng = new SeededRandom(777);
  const kitCfg = DRUM_KIT_SYNTH_CONFIGS[drumKit] ?? DRUM_KIT_SYNTH_CONFIGS["trap-808"];
  const fallbackStyle: StyleId =
    melodyLayers[0]?.style ?? blocks[0]?.bass?.style ?? blocks[0]?.drums?.style ?? "trap-br";

  // Collect exact arrangement section boundary samples to eliminate cross-section echo bleed
  const sectionBoundarySamples = new Set<number>();

  // --- 1. SINTETIZAR CAMADAS DE MELODIA (DRY BUS) ---
  const activeMelodyTracks = timeline.tracks.filter((track) => track.role === "melody");
  const layerVolScale =
    activeMelodyTracks.length > 1 ? 0.78 / Math.sqrt(activeMelodyTracks.length) : 1.0;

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

        // Constant-power stereo spread matching audio-transport.ts
        let layerPan = 0;
        if (trackIdx > 0) {
          layerPan =
            (trackIdx % 2 === 1 ? -1 : 1) *
            Math.min(0.6, 0.26 + Math.floor((trackIdx - 1) / 2) * 0.16);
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
          // Strictly clamp note inside its own arrangement section
          const durSamples = Math.max(1, Math.min(rawDurSamples, sectionEndSample - startSample));
          if (durSamples <= 0 || startSample >= sectionEndSample) return;

          const freq = 440 * Math.pow(2, (note.pitch - 69) / 12);
          const layerVol = trackSettings[track.id]?.volume ?? 0.8;
          const cfg = getMelodySynthConfig(synthType, layerStyle);
          const velCurve = Math.pow(note.velocity / 127, 1.5);
          const vel = velCurve * cfg.baseVol * cfg.gainCompensation * layerVolScale * layerVol;

          const filter = new BiquadFilter();
          const startCutoff = cfg.filterStartCutoff;
          const endCutoff = cfg.filterEndCutoff;
          const qVal = cfg.filterQ;

          const isPercussive = synthType === "pluck" || synthType === "arp";
          const durationSec = durSamples / sampleRate;
          const attackTime = Math.min(durationSec * 0.2, isPercussive ? 0.003 : 0.012);
          const decayTime = Math.min(durationSec * 0.4, isPercussive ? 0.06 : 0.1);
          const sustainLevel = isPercussive ? 0.4 : 0.7;
          const releaseTime = Math.min(0.12, durationSec * 0.18);
          const releaseStart = Math.max(attackTime + decayTime, durationSec - releaseTime);
          const fadeOutSamples = Math.max(1, Math.min(durSamples, Math.floor(0.005 * sampleRate)));

          let phase1 = 0;
          let phase2 = 0;
          const phaseInc1 = (freq * Math.pow(2, -cfg.detuneCents / 1200)) / sampleRate;
          const phaseInc2 = (freq * Math.pow(2, cfg.detuneCents / 1200)) / sampleRate;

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
              env = vel * sustainLevel * Math.exp(-relProg * 4.5);
            }

            // Anti-click boundary fade-out on final 5ms
            const remaining = durSamples - n;
            if (remaining < fadeOutSamples) {
              env *= remaining / fadeOutSamples;
            }

            // Dynamic cutoff sweep
            const currentCutoff = startCutoff * Math.pow(endCutoff / startCutoff, progress * 0.92);
            if (n % 16 === 0) {
              filter.setLowpass(currentCutoff, qVal, sampleRate);
            }

            // Oscillators with PolyBLEP anti-aliasing
            let s1 = 0;
            if (cfg.osc1Type === "triangle") {
              s1 = 2.0 * Math.abs(2.0 * (phase1 - Math.floor(phase1 + 0.5))) - 1.0;
            } else {
              s1 = 2.0 * phase1 - 1.0;
              s1 -= polyBLEP(phase1, phaseInc1);
            }

            let s2 = 0;
            if (cfg.osc2Type === "sine") {
              s2 = Math.sin(2 * Math.PI * phase2);
            } else if (cfg.osc2Type === "triangle") {
              s2 = 2.0 * Math.abs(2.0 * (phase2 - Math.floor(phase2 + 0.5))) - 1.0;
            } else {
              s2 = 2.0 * phase2 - 1.0;
              s2 -= polyBLEP(phase2, phaseInc2);
            }

            phase1 = (phase1 + phaseInc1) % 1.0;
            phase2 = (phase2 + phaseInc2) % 1.0;

            const mixed = (s1 * 0.55 + s2 * 0.45) * env;
            const filtered = filter.process(mixed);

            melodyDryL[sampleIdx] += filtered * panL;
            melodyDryR[sampleIdx] += filtered * panR;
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

            // Musical pitch envelope matching audio-transport.ts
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

            // Weighty 808 envelope: 4ms anti-click attack -> rich sustain hold -> smooth exponential release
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

            // Dynamic warm lowpass sweep on harmonic branch only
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
            const warmHarmonics = satLpFilter.process(satHpFilter.process(saturated)) * cfg.parallelSatGain;
            const filteredBass = (pureSub + warmHarmonics) * env * duckFactor;

            left[sampleIdx] += filteredBass;
            right[sampleIdx] += filteredBass;
          }
        });
      }

      // --- 3. SINTETIZAR DRUMS (Kit-Aware Synthesis + Hat Choke Groups + Section Clamping) ---
      if (!muteDrums && drumEvents.length > 0 && !trackSettings["drums"]?.muted) {
        // Pre-compute hat start samples for choke group truncation
        const hatStartSamples = drumEvents
          .filter((ev) => ev.instrument === "hat" || ev.instrument === "open-hat")
          .map((ev) => loopOffsetSamples + ticksToSamples(ev.startTick, safeBpm, sampleRate));

        drumEvents.forEach((ev) => {
          const startSample =
            loopOffsetSamples + ticksToSamples(ev.startTick, safeBpm, sampleRate);
          if (startSample >= sectionEndSample) return;
          const currentVel = ev.velocity;

          if (ev.instrument === "kick") {
            const durSec = 0.31;
            const durSamples = Math.min(
              Math.floor(durSec * sampleRate),
              sectionEndSample - startSample
            );
            const startF = kitCfg.kickTransientFreq;
            const endF = kitCfg.kickSubFreq;
            const vel =
              (currentVel / 127) *
              (drumKit === "funk-tamborzao" ? 0.52 : 0.45) *
              effectiveDrumsVol;
            const attackSamples = Math.max(1, Math.floor(0.002 * sampleRate));
            const clickSamples = Math.min(durSamples, Math.floor(0.0045 * sampleRate));
            const clickFilter = new BiquadFilter();
            clickFilter.setBandpass(drumKit === "drill-punch" ? 3400 : 2200, 2.0, sampleRate);

            let phase = 0;
            for (let n = 0; n < durSamples; n++) {
              const sampleIdx = startSample + n;
              if (sampleIdx >= sectionEndSample) break;

              const t = n / sampleRate;
              const progress = n / Math.max(1, durSamples);
              const f = t < 0.075 ? startF * Math.pow(endF / startF, t / 0.075) : endF;
              phase = (phase + f / sampleRate) % 1.0;

              let env = vel * Math.exp(-progress * 6.5);
              if (n < attackSamples) env *= n / attackSamples;

              let s = Math.sin(2 * Math.PI * phase);
              if (drumKit === "funk-tamborzao") {
                s = 2.0 * Math.abs(2.0 * (phase - Math.floor(phase + 0.5))) - 1.0;
              }
              let out = s * env;

              // Transient click burst matching audio-transport.ts
              if (n < clickSamples) {
                const clickEnv = (1 - n / clickSamples) * vel * 0.3;
                out += clickFilter.process(rng.nextNoise()) * clickEnv;
              }

              left[sampleIdx] += out;
              right[sampleIdx] += out;
            }
          } else if (ev.instrument === "snare") {
            const durSec = drumKit === "funk-tamborzao" ? 0.095 : 0.135;
            const durSamples = Math.min(
              Math.floor(durSec * sampleRate),
              sectionEndSample - startSample
            );
            const vel = (currentVel / 127) * 0.36 * effectiveDrumsVol;

            const bpFilter = new BiquadFilter();
            bpFilter.setBandpass(kitCfg.snareNoiseCutoff, 1.2, sampleRate);

            let tPhase = 0;
            for (let n = 0; n < durSamples; n++) {
              const sampleIdx = startSample + n;
              if (sampleIdx >= sectionEndSample) break;

              const progress = n / Math.max(1, durSamples);
              const t = n / sampleRate;

              const noise = rng.nextNoise();
              const filteredNoise = bpFilter.process(noise) * vel * Math.exp(-progress * 7.5);

              const toneFreq =
                t < 0.07
                  ? kitCfg.snareBodyFreq * Math.pow(85 / kitCfg.snareBodyFreq, t / 0.07)
                  : 85;
              tPhase = (tPhase + toneFreq / sampleRate) % 1.0;
              const triangleTone =
                (2.0 * Math.abs(2.0 * (tPhase - Math.floor(tPhase + 0.5))) - 1.0) *
                (vel * 0.72) *
                Math.exp(-progress * 10.0);

              const out = filteredNoise + triangleTone;
              left[sampleIdx] += out;
              right[sampleIdx] += out;
            }
          } else if (ev.instrument === "clap") {
            const vel = (currentVel / 127) * 0.36 * effectiveDrumsVol;
            const offsets = [0, 0.011, 0.022];
            const bpFilter = new BiquadFilter();
            bpFilter.setBandpass(kitCfg.clapCenterFreq, 1.5, sampleRate);

            offsets.forEach((offsetSec, idx) => {
              const burstStart = startSample + Math.floor(offsetSec * sampleRate);
              if (burstStart >= sectionEndSample) return;
              const isMain = idx === 2;
              const burstDurSec = isMain ? 0.15 : 0.015;
              const burstDurSamples = Math.min(
                Math.floor(burstDurSec * sampleRate),
                sectionEndSample - burstStart
              );
              const burstVel = isMain ? vel : vel * 0.55;

              for (let n = 0; n < burstDurSamples; n++) {
                const sampleIdx = burstStart + n;
                if (sampleIdx >= sectionEndSample) break;
                const progress = n / Math.max(1, burstDurSamples);
                const noise = rng.nextNoise();
                const out =
                  bpFilter.process(noise) *
                  burstVel *
                  Math.exp(-progress * (isMain ? 8.5 : 20.0));
                left[sampleIdx] += out;
                right[sampleIdx] += out;
              }
            });
          } else if (ev.instrument === "open-hat") {
            const durSec = 0.22;
            let endLimit = Math.min(
              startSample + Math.floor(durSec * sampleRate),
              sectionEndSample
            );
            // Choke open-hat cleanly when a subsequent hat triggers in this section
            const nextHat = hatStartSamples.find((s) => s > startSample && s < endLimit);
            const chokeFadeSamples = Math.max(1, Math.floor(0.004 * sampleRate));
            if (nextHat !== undefined) {
              endLimit = Math.min(endLimit, nextHat + chokeFadeSamples);
            }
            const durSamples = Math.max(1, endLimit - startSample);
            const vel = (currentVel / 127) * 0.18 * effectiveDrumsVol;

            const hpFilter = new BiquadFilter();
            hpFilter.setHighpass(kitCfg.openHatCutoff, 1.2, sampleRate);

            for (let n = 0; n < durSamples; n++) {
              const sampleIdx = startSample + n;
              if (sampleIdx >= sectionEndSample) break;

              const progress = n / Math.max(1, Math.floor(durSec * sampleRate));
              const t = n / sampleRate;
              let metal = 0;
              for (let f = 0; f < kitCfg.hatInharmonicFreqs.length; f++) {
                metal += Math.sin(2 * Math.PI * kitCfg.hatInharmonicFreqs[f] * t) > 0 ? 0.12 : -0.12;
              }
              const rawSig =
                metal * (kitCfg.hatMetalRatio * 0.85) +
                rng.nextNoise() * (kitCfg.hatNoiseRatio * 1.15);
              let env = vel * Math.exp(-progress * 4.5);
              const remaining = durSamples - n;
              if (remaining < chokeFadeSamples) {
                env *= remaining / chokeFadeSamples;
              }
              hatBus[sampleIdx] += hpFilter.process(rawSig) * env;
            }
          } else {
            // Closed Hat with Kit-Aware Metallic Bank, Pitch Cents, Filter Sweep, & Choke
            const durSec = 0.034;
            let endLimit = Math.min(
              startSample + Math.floor(durSec * sampleRate),
              sectionEndSample
            );
            const nextHat = hatStartSamples.find((s) => s > startSample && s < endLimit);
            const chokeFadeSamples = Math.max(1, Math.floor(0.0025 * sampleRate));
            if (nextHat !== undefined) {
              endLimit = Math.min(endLimit, nextHat + chokeFadeSamples);
            }
            const durSamples = Math.max(1, endLimit - startSample);
            const vel = (currentVel / 127) * 0.15 * effectiveDrumsVol;

            const hpFilter = new BiquadFilter();
            const startCutoff = ev.filterCurve
              ? Math.max(800, ev.filterCurve.startHz)
              : kitCfg.hatFilterCutoff;
            const endCutoff = ev.filterCurve
              ? Math.max(800, ev.filterCurve.endHz)
              : startCutoff;
            hpFilter.setHighpass(startCutoff, 1.2, sampleRate);

            const pitchRate = ev.pitchCents ? Math.pow(2, ev.pitchCents / 1200) : 1.0;

            for (let n = 0; n < durSamples; n++) {
              const sampleIdx = startSample + n;
              if (sampleIdx >= sectionEndSample) break;

              const progress = n / Math.max(1, Math.floor(durSec * sampleRate));
              if (ev.filterCurve && n % 16 === 0) {
                const c = startCutoff * Math.pow(endCutoff / startCutoff, Math.min(1, progress));
                hpFilter.setHighpass(c, 1.2, sampleRate);
              }
              const t = n / sampleRate;
              let metal = 0;
              for (let f = 0; f < kitCfg.hatInharmonicFreqs.length; f++) {
                metal +=
                  Math.sin(2 * Math.PI * kitCfg.hatInharmonicFreqs[f] * t * pitchRate) > 0
                    ? 0.12
                    : -0.12;
              }
              const rawSig =
                metal * kitCfg.hatMetalRatio + rng.nextNoise() * kitCfg.hatNoiseRatio;
              let env = vel * Math.exp(-progress * 13.0);
              const remaining = durSamples - n;
              if (remaining < chokeFadeSamples) {
                env *= remaining / chokeFadeSamples;
              }
              hatBus[sampleIdx] += hpFilter.process(rawSig) * env;
            }
          }
        });
      }
    } // End of canonical section loop
  } // End of explicit passes

  // --- 3.5. HI-HAT BUS PEAK LIMITER (Eliminates 1/32 roll stacking distortion) ---
  {
    const hatThreshold = 0.28;
    const hatReleaseCoeff = Math.exp(-1 / Math.max(1, 0.03 * sampleRate));
    let hatEnv = 0;
    for (let i = 0; i < totalSamples; i++) {
      const h = hatBus[i];
      const absH = Math.abs(h);
      hatEnv = absH > hatEnv ? absH : hatEnv * hatReleaseCoeff;
      const gain = hatEnv > hatThreshold ? hatThreshold / hatEnv : 1.0;
      const limitedHat = h * gain;
      left[i] += limitedHat;
      right[i] += limitedHat;
    }
  }

  // --- 3.8. CHRONOLOGICAL DAMPED STEREO MELODY DELAY (Zero cross-section bleed) ---
  {
    const delaySamples = Math.max(1, Math.round(stepDuration * 1.5 * sampleRate));
    const delayBufL = new Float32Array(delaySamples);
    const delayBufR = new Float32Array(delaySamples);
    const delayHpL = new BiquadFilter();
    const delayHpR = new BiquadFilter();
    const delayLpL = new BiquadFilter();
    const delayLpR = new BiquadFilter();
    delayHpL.setHighpass(280, 0.7, sampleRate);
    delayHpR.setHighpass(280, 0.7, sampleRate);
    delayLpL.setLowpass(3800, 0.7, sampleRate);
    delayLpR.setLowpass(3800, 0.7, sampleRate);

    let delayPos = 0;
    const boundaryFadeSamples = Math.max(1, Math.floor(0.012 * sampleRate));
    let wetMuteCountdown = 0;

    for (let i = 0; i < totalSamples; i++) {
      // At every arrangement section boundary, clear delay buffers cleanly so echoes never bleed across arrangements
      if (sectionBoundarySamples.has(i)) {
        delayBufL.fill(0);
        delayBufR.fill(0);
        delayHpL.reset();
        delayHpR.reset();
        delayLpL.reset();
        delayLpR.reset();
        wetMuteCountdown = boundaryFadeSamples;
      }

      const dryL = melodyDryL[i];
      const dryR = melodyDryR[i];
      const sendL = dryL * 0.18;
      const sendR = dryR * 0.18;

      const rawOutL = delayBufL[delayPos];
      const rawOutR = delayBufR[delayPos];
      const filtOutL = delayLpL.process(delayHpL.process(rawOutL));
      const filtOutR = delayLpR.process(delayHpR.process(rawOutR));

      delayBufL[delayPos] = sendL + filtOutR * 0.24;
      delayBufR[delayPos] = sendR + filtOutL * 0.24;
      delayPos = (delayPos + 1) % delaySamples;

      let wetGain = 0.65;
      if (wetMuteCountdown > 0) {
        wetGain *= 1 - wetMuteCountdown / boundaryFadeSamples;
        wetMuteCountdown--;
      }

      left[i] += dryL + filtOutL * wetGain;
      right[i] += dryR + filtOutR * wetGain;
    }
  }

  // --- 4. MASTER BUS (DC Blocker + Soft-Clipper + Envelope Peak Limiter + -1.0 dBFS Ceiling) ---
  let dcPrevX_L = 0;
  let dcPrevY_L = 0;
  let dcPrevX_R = 0;
  let dcPrevY_R = 0;

  const ceiling = MASTER_BUS_CONFIG.peakCeiling;
  const threshold = MASTER_BUS_CONFIG.softClipThreshold;
  const limAttackCoeff = Math.exp(-1 / Math.max(1, 0.0005 * sampleRate));
  const limReleaseCoeff = Math.exp(-1 / Math.max(1, 0.06 * sampleRate));
  let limiterEnv = 0;

  for (let i = 0; i < totalSamples; i++) {
    // DC Blocker (R = MASTER_BUS_CONFIG.dcBlockerR)
    const xL = Number.isFinite(left[i]) ? left[i] : 0;
    const yL = xL - dcPrevX_L + MASTER_BUS_CONFIG.dcBlockerR * dcPrevY_L;
    dcPrevX_L = xL;
    dcPrevY_L = yL;

    const xR = Number.isFinite(right[i]) ? right[i] : 0;
    const yR = xR - dcPrevX_R + MASTER_BUS_CONFIG.dcBlockerR * dcPrevY_R;
    dcPrevX_R = xR;
    dcPrevY_R = yR;

    // 1. Soft-Clipper Stage (Smooth analog saturation above softClipThreshold)
    const peak = Math.max(Math.abs(yL), Math.abs(yR));
    let softGain = 1.0;
    if (peak > threshold) {
      softGain = threshold + (peak - threshold) / (1 + (peak - threshold) * 2.5);
      softGain /= peak;
    }

    let outL = yL * softGain;
    let outR = yR * softGain;

    // 2. Smooth Stereo-Linked Envelope Peak Limiter (eliminates harsh digital clipping)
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

    // 3. True Peak Hard Safety Ceiling (-1.0 dBFS)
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
