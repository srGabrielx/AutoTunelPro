import { PPQ, ticksToSeconds, type Tick } from "../../core/time/tick.ts";
import type { GrooveEvent } from "./groove-plan.ts";
import {
  TICKS_PER_STEP,
  buildCanonicalTimeline,
  type CanonicalArrangementBlockInput,
} from "./canonical-timeline.ts";
import {
  BASS_808_CONFIGS,
  DRUM_KIT_SYNTH_CONFIGS,
  MASTER_BUS_CONFIG,
  clampPlaybackBassMidi,
  getMelodySynthConfig,
  shapeBassSaturation,
} from "./synthesis-presets.ts";
import type {
  BassDrive,
  BassResult,
  DrumKitMode,
  DrumResult,
  MelodyLayer,
  MelodySynthType,
  StyleId,
} from "./types.ts";
import type { ArrangementBlockData } from "../workers/protocol.ts";

export { PPQ, ticksToSeconds, type Tick };

export interface TransportSectionBoundary {
  id: string; // Ex: "intro-1", "verse-a", "hook-2" (sem tipos hardcoded)
  startTick: Tick;
  durationTicks: Tick;
}

export type PlaybackScope = 
  | { mode: "all" }
  | { mode: "section"; sectionId: string };

export interface TransportEvent {
  eventId: string;
  trackId: "melody" | "bass" | "drums" | string;
  startTick: Tick;
  durationTicks: Tick;
  timeSeconds: number; // Calculado no agendamento via ticksToSeconds
  payload: {
    note?: number;
    velocity: number;
    instrument?: "kick" | "snare" | "clap" | "hat" | "open-hat";
    synthType?: string;
    slide?: boolean;
    drive?: string;
    [key: string]: unknown;
  };
}

export type PlaybackMode = "all" | "melody" | "bass" | "drums";

export interface TransportPlayheadPosition {
  absoluteStep: number;
  localStep: number;
  sectionIndex: number;
}

type TransportArrangementBlock = ArrangementBlockData & {
  id?: string;
  startStep?: number;
  durationSteps?: number;
};

interface TrackedVoiceHandle {
  gains: GainNode[];
  sources: AudioScheduledSourceNode[];
}

export interface ScheduledStepEvent {
  step: number;
  sectionIndex: number;
  sectionStartStep: number;
  sectionEndStep: number;
  style: StyleId;
  melodyNotes: Array<{
    layerId: string;
    note: number;
    duration: number;
    velocity: number;
    synthType: MelodySynthType;
    style: StyleId;
    volScale: number;
  }>;
  bassNote?: {
    note: number;
    duration: number;
    velocity: number;
    slide?: boolean;
    drive: BassDrive;
  };
  grooveEvents: GrooveEvent[];
  drumKit: DrumKitMode;
}

export class SampleAccurateAudioEngine {
  private ctx: AudioContext | null = null;
  private delayNode: DelayNode | null = null;
  private delayGain: GainNode | null = null;
  private delayReturnGain: GainNode | null = null;
  private melodyDelaySendGain: GainNode | null = null;
  private masterGain: GainNode | null = null;
  private masterLimiter: DynamicsCompressorNode | null = null;
  private bassSidechainGain: GainNode | null = null;

  // Dedicated Hi-Hat Bus (prevents 1/32 roll stacking distortion)
  private hatBusGain: GainNode | null = null;
  private hatBusLimiter: DynamicsCompressorNode | null = null;

  // Per-track persistent GainNodes and Stereo Panners
  private trackGainNodes: Map<string, GainNode> = new Map();
  private trackPannerNodes: Map<string, StereoPannerNode> = new Map();
  private lastOpenHatVoice: TrackedVoiceHandle | null = null;
  private lastClosedHatVoice: TrackedVoiceHandle | null = null;
  private activeBassVoice: TrackedVoiceHandle | null = null;
  private currentDrumKit: DrumKitMode = "trap-808";
  private trackVolumes: Map<string, number> = new Map();

  // Pre-allocated noise buffers per AudioContext
  private snareNoiseBuffer: AudioBuffer | null = null;
  private hatNoiseBuffer: AudioBuffer | null = null;
  private openHatNoiseBuffer: AudioBuffer | null = null;

  // Waveshaper distortion & soft-clipping curves
  private distCleanCurve: Float32Array<ArrayBuffer> | null = null;
  private distWarmCurve: Float32Array<ArrayBuffer> | null = null;
  private distOverdriveCurve: Float32Array<ArrayBuffer> | null = null;
  private masterSoftClipCurve: Float32Array<ArrayBuffer> | null = null;

  // Active scheduled nodes for instant cleanup (using Set to avoid unbounded array growth or orphan nodes)
  private activeNodes: Set<{ stop: (time: number) => void; onended: ((this: AudioScheduledSourceNode, ev: Event) => void) | null }> = new Set();

  // Transport state
  private isPlaying = false;
  private transportStartTime = 0;
  private nextAbsoluteStep = 0;
  private bpm = 140;
  private isLooping = true;
  private playbackMode: PlaybackMode = "all";
  private playbackScope: PlaybackScope = { mode: "all" };
  private sections: TransportSectionBoundary[] = [];
  private totalTicks: Tick = 0;
  private patternLengthSteps = 16;
  private preparedTimelineHash = "empty";
  private preparedSignature = "";
  private lastScheduledSectionIndex = -1;
  private wakeTimer: NodeJS.Timeout | number | null = null;
  private boundaryStopTimer: NodeJS.Timeout | number | null = null;

  // Pre-indexed step event map
  private indexedEvents: ScheduledStepEvent[] = [];

  public getPreparedTimelineSummary() {
    return {
      totalSteps: this.patternLengthSteps,
      arrangementEndTick: this.patternLengthSteps * (PPQ / 4),
      melodyEvents: this.indexedEvents.reduce((sum, event) => sum + event.melodyNotes.length, 0),
      bassEvents: this.indexedEvents.reduce((sum, event) => sum + (event.bassNote ? 1 : 0), 0),
      drumEvents: this.indexedEvents.reduce((sum, event) => sum + event.grooveEvents.length, 0),
      timelineHash: this.preparedTimelineHash,
    };
  }

  // Callbacks
  private onStopCallback?: () => void;
  private onLoopCompleteCallback?: () => void;

  public setSections(sections: TransportSectionBoundary[], totalTicks: Tick) {
    this.sections = sections;
    this.totalTicks = totalTicks;
  }

  public setPlaybackScope(scope: PlaybackScope) {
    this.playbackScope = scope;
  }

  /**
   * Retorna a janela ativa [startTick, endTick] e a duração em ticks
   */
  public getActiveWindow(): { startTick: Tick; endTick: Tick; durationTicks: Tick } {
    const scope = this.playbackScope;
    if (scope.mode === "section") {
      const target = this.sections.find((s) => s.id === scope.sectionId);
      if (target) {
        return {
          startTick: target.startTick,
          endTick: target.startTick + target.durationTicks,
          durationTicks: target.durationTicks,
        };
      }
    }
    return {
      startTick: 0,
      endTick: this.totalTicks,
      durationTicks: Math.max(PPQ * 4, this.totalTicks),
    };
  }

  public init(): AudioContext {
    if (!this.ctx || this.ctx.state === "closed") {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();

      // Pre-allocate WaveShaper Curves before wiring master chain
      this.initDistortionCurves();

      // --- Master Bus Chain: MasterGain -> DC Blocker (22Hz HP) -> Soft Clipper -> True Peak Limiter (-1 dBFS) -> Destination ---
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = MASTER_BUS_CONFIG.peakCeiling;

      let masterTail: AudioNode = this.masterGain;

      if (typeof this.ctx.createBiquadFilter === "function") {
        const dcBlocker = this.ctx.createBiquadFilter();
        dcBlocker.type = "highpass";
        dcBlocker.frequency.value = 22;
        dcBlocker.Q.value = 0.707;
        masterTail.connect(dcBlocker);
        masterTail = dcBlocker;
      }

      if (typeof this.ctx.createWaveShaper === "function" && this.masterSoftClipCurve) {
        const softClipper = this.ctx.createWaveShaper();
        softClipper.curve = this.masterSoftClipCurve;
        softClipper.oversample = "4x";
        masterTail.connect(softClipper);
        masterTail = softClipper;
      }

      if (typeof this.ctx.createDynamicsCompressor === "function") {
        this.masterLimiter = this.ctx.createDynamicsCompressor();
        this.masterLimiter.threshold.value = -1.5;
        this.masterLimiter.knee.value = 2.5;
        this.masterLimiter.ratio.value = 20.0;
        this.masterLimiter.attack.value = 0.001;
        this.masterLimiter.release.value = 0.06;
        masterTail.connect(this.masterLimiter);
        masterTail = this.masterLimiter;
      }

      masterTail.connect(this.ctx.destination);

      // Bass Dedicated Sidechain Gain (Between Bass TrackGain and MasterGain)
      this.bassSidechainGain = this.ctx.createGain();
      this.bassSidechainGain.gain.value = 1.0;
      this.bassSidechainGain.connect(this.masterGain);

      // Post-Fader Damped Stereo Delay Bus (syncs to BPM, flushable across arrangements)
      this.melodyDelaySendGain = this.ctx.createGain();
      this.melodyDelaySendGain.gain.value = 0.18;

      this.delayNode = this.ctx.createDelay(1.0);
      this.delayNode.delayTime.value = this.computeSyncedDelayTime(this.bpm);

      this.delayGain = this.ctx.createGain();
      this.delayGain.gain.value = 0.24;

      this.delayReturnGain = this.ctx.createGain();
      this.delayReturnGain.gain.value = 0.65;

      this.melodyDelaySendGain.connect(this.delayNode);

      let delayFilterTail: AudioNode = this.delayNode;
      if (typeof this.ctx.createBiquadFilter === "function") {
        const delayHp = this.ctx.createBiquadFilter();
        delayHp.type = "highpass";
        delayHp.frequency.value = 280;
        delayHp.Q.value = 0.7;

        const delayLp = this.ctx.createBiquadFilter();
        delayLp.type = "lowpass";
        delayLp.frequency.value = 3800;
        delayLp.Q.value = 0.7;

        delayFilterTail.connect(delayHp);
        delayHp.connect(delayLp);
        delayFilterTail = delayLp;
      }

      delayFilterTail.connect(this.delayGain);
      this.delayGain.connect(this.delayNode);
      delayFilterTail.connect(this.delayReturnGain);
      this.delayReturnGain.connect(this.masterGain);

      // Pre-allocate Noise Buffers
      this.initNoiseBuffers(this.ctx);
    }

    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }

    return this.ctx;
  }

  private computeSyncedDelayTime(bpm: number): number {
    const stepDur = 60 / Math.max(40, Math.min(300, bpm || 140)) / 4;
    // Dotted-eighth feel matching dsp-renderer.ts (stepDuration * 1.5)
    return Math.max(0.06, Math.min(0.75, stepDur * 1.5));
  }

  private updateDelayTimeForBpm(bpm: number) {
    if (!this.ctx || !this.delayNode) return;
    const target = this.computeSyncedDelayTime(bpm);
    try {
      this.delayNode.delayTime.setTargetAtTime(target, this.ctx.currentTime, 0.025);
    } catch {}
  }

  private initNoiseBuffers(ctx: AudioContext) {
    const sampleRate = ctx.sampleRate;

    // Deterministic PRNG matching dsp-renderer.ts SeededRandom(777)
    let noiseSeed = 777;
    const nextNoise = (): number => {
      noiseSeed = (1664525 * noiseSeed + 1013904223) % 4294967296;
      return (noiseSeed / 4294967296) * 2.0 - 1.0;
    };

    // Snare noise buffer (0.18s)
    const snareSamples = Math.ceil(sampleRate * 0.18);
    this.snareNoiseBuffer = ctx.createBuffer(1, snareSamples, sampleRate);
    const sData = this.snareNoiseBuffer.getChannelData(0);
    for (let i = 0; i < snareSamples; i++) sData[i] = nextNoise();

    // Build hat buffers using kit-specific frequencies
    this.rebuildHatBuffers(ctx, sampleRate, nextNoise, this.currentDrumKit);
  }

  private rebuildHatBuffers(
    ctx: AudioContext | BaseAudioContext,
    sampleRate: number,
    nextNoise: () => number,
    kit: DrumKitMode
  ) {
    const kitConfig = DRUM_KIT_SYNTH_CONFIGS[kit] ?? DRUM_KIT_SYNTH_CONFIGS["trap-808"];
    const inharmonicFreqs = kitConfig.hatInharmonicFreqs;
    const metalRatio = kitConfig.hatMetalRatio;
    const noiseRatio = kitConfig.hatNoiseRatio;

    // Closed Hat noise buffer (0.05s)
    const hatSamples = Math.ceil(sampleRate * 0.05);
    this.hatNoiseBuffer = ctx.createBuffer(1, hatSamples, sampleRate);
    const hData = this.hatNoiseBuffer.getChannelData(0);
    for (let i = 0; i < hatSamples; i++) {
      const t = i / sampleRate;
      let metal = 0;
      for (let f = 0; f < inharmonicFreqs.length; f++) {
        metal += Math.sin(2 * Math.PI * inharmonicFreqs[f] * t) > 0 ? 0.12 : -0.12;
      }
      const noise = nextNoise();
      hData[i] = metal * metalRatio + noise * noiseRatio;
    }

    // Open-hat noise buffer (0.25s)
    const ohSamples = Math.ceil(sampleRate * 0.25);
    this.openHatNoiseBuffer = ctx.createBuffer(1, ohSamples, sampleRate);
    const ohData = this.openHatNoiseBuffer.getChannelData(0);
    for (let i = 0; i < ohSamples; i++) {
      const t = i / sampleRate;
      let metal = 0;
      for (let f = 0; f < inharmonicFreqs.length; f++) {
        metal += Math.sin(2 * Math.PI * inharmonicFreqs[f] * t) > 0 ? 0.12 : -0.12;
      }
      const noise = nextNoise();
      ohData[i] = metal * (metalRatio * 0.85) + noise * (noiseRatio * 1.15);
    }
  }

  private initDistortionCurves() {
    const CURVE_SIZE = 8192;
    const cleanBuf = new ArrayBuffer(CURVE_SIZE * Float32Array.BYTES_PER_ELEMENT);
    const warmBuf = new ArrayBuffer(CURVE_SIZE * Float32Array.BYTES_PER_ELEMENT);
    const overBuf = new ArrayBuffer(CURVE_SIZE * Float32Array.BYTES_PER_ELEMENT);
    const masterBuf = new ArrayBuffer(CURVE_SIZE * Float32Array.BYTES_PER_ELEMENT);
    this.distCleanCurve = new Float32Array(cleanBuf);
    this.distWarmCurve = new Float32Array(warmBuf);
    this.distOverdriveCurve = new Float32Array(overBuf);
    this.masterSoftClipCurve = new Float32Array(masterBuf);

    const threshold = MASTER_BUS_CONFIG.softClipThreshold;
    const ceiling = MASTER_BUS_CONFIG.peakCeiling;

    for (let i = 0; i < CURVE_SIZE; i++) {
      const x = (i * 2) / CURVE_SIZE - 1;
      // Smooth asymmetric tube/tape harmonic curves shared with dsp-renderer.ts
      this.distCleanCurve[i] = shapeBassSaturation(x, BASS_808_CONFIGS.clean.satDrive);
      this.distWarmCurve[i] = shapeBassSaturation(x, BASS_808_CONFIGS.warm.satDrive);
      this.distOverdriveCurve[i] = shapeBassSaturation(x, BASS_808_CONFIGS.overdrive.satDrive);

      // Smooth analog-style master soft-knee curve matching dsp-renderer.ts
      const absX = Math.abs(x);
      if (absX <= threshold) {
        this.masterSoftClipCurve[i] = x;
      } else {
        const shaped = threshold + (absX - threshold) / (1 + (absX - threshold) * 2.5);
        this.masterSoftClipCurve[i] = Math.sign(x) * Math.min(ceiling, shaped);
      }
    }
  }

  public getContext(): AudioContext {
    return this.init();
  }

  /**
   * Dedicated Hi-Hat bus with fast peak limiter to prevent harsh roll distortion.
   */
  public getOrCreateHatBus(): GainNode {
    if (this.hatBusGain) return this.hatBusGain;
    const ctx = this.init();
    this.hatBusGain = ctx.createGain();
    this.hatBusGain.gain.value = 1.0;

    const drumsTrack = this.getOrCreateTrackGain("drums");
    if (typeof ctx.createDynamicsCompressor === "function") {
      this.hatBusLimiter = ctx.createDynamicsCompressor();
      this.hatBusLimiter.threshold.value = -10.0;
      this.hatBusLimiter.knee.value = 2.0;
      this.hatBusLimiter.ratio.value = 16.0;
      this.hatBusLimiter.attack.value = 0.001;
      this.hatBusLimiter.release.value = 0.035;
      this.hatBusGain.connect(this.hatBusLimiter);
      this.hatBusLimiter.connect(drumsTrack);
    } else {
      this.hatBusGain.connect(drumsTrack);
    }
    return this.hatBusGain;
  }

  /**
   * Get or create a persistent GainNode for a specific track ID.
   * Also wires a persistent StereoPannerNode and post-fader melody delay send.
   */
  public getOrCreateTrackGain(trackId: string): GainNode {
    const existing = this.trackGainNodes.get(trackId);
    if (existing) return existing;

    const ctx = this.init();
    const gain = ctx.createGain();
    gain.gain.value = this.trackVolumes.get(trackId) ?? 0.8;

    // 808 Bass connects through bassSidechainGain (centered mono); others connect via StereoPanner
    if (trackId === "bass" && this.bassSidechainGain) {
      gain.connect(this.bassSidechainGain);
    } else {
      const isMelodyTrack = trackId !== "drums" && trackId !== "bass";
      // Connect post-fader melody track to delay send so muting/volume controls also control echoes
      if (isMelodyTrack && this.melodyDelaySendGain) {
        gain.connect(this.melodyDelaySendGain);
      }

      if (typeof ctx.createStereoPanner === "function") {
        const panner = ctx.createStereoPanner();
        let defaultPan = 0;
        if (trackId.startsWith("layer-")) {
          const index = parseInt(trackId.replace("layer-", ""), 10);
          if (!isNaN(index)) {
            defaultPan = index === 0 ? 0 : (index % 2 === 1 ? -1 : 1) * Math.min(0.6, 0.26 + Math.floor((index - 1) / 2) * 0.16);
          }
        }
        panner.pan.value = defaultPan;
        this.trackPannerNodes.set(trackId, panner);
        gain.connect(panner);
        panner.connect(this.masterGain || ctx.destination);
      } else {
        gain.connect(this.masterGain || ctx.destination);
      }
    }

    this.trackGainNodes.set(trackId, gain);
    return gain;
  }

  /**
   * Set stereo pan (-1.0 full left to +1.0 full right) for a track.
   */
  public setTrackPan(trackId: string, pan: number) {
    const panner = this.trackPannerNodes.get(trackId);
    if (!panner || !this.ctx) return;
    const safePan = Math.max(-1, Math.min(1, pan));
    panner.pan.setTargetAtTime(safePan, this.ctx.currentTime, 0.015);
  }

  /**
   * Smoothly set volume for a track without pops/clicks.
   */
  public setTrackVolume(trackId: string, volume: number) {
    const clamped = Math.max(0, Math.min(1, volume));
    this.trackVolumes.set(trackId, clamped);
    const gain = this.getOrCreateTrackGain(trackId);
    if (!this.ctx) return;
    gain.gain.setTargetAtTime(clamped, this.ctx.currentTime, 0.015);
  }

  /**
   * Duck 808 sub-bass via dedicated Sidechain GainNode when kick triggers.
   */
  public triggerSidechainDucking(when: number) {
    if (!this.ctx || !this.bassSidechainGain) return;
    const gainParam = this.bassSidechainGain.gain;
    const attackSec = 0.005;  // 5ms attack
    const releaseSec = 0.075; // 75ms release
    const duckTarget = 0.32;
    const baseline = 1.0;

    try {
      if (typeof (gainParam as unknown as { cancelAndHoldAtTime?: (t: number) => void }).cancelAndHoldAtTime === "function") {
        (gainParam as unknown as { cancelAndHoldAtTime: (t: number) => void }).cancelAndHoldAtTime(when);
      } else {
        gainParam.cancelScheduledValues(when);
        gainParam.setValueAtTime(baseline, when);
      }
      gainParam.setValueAtTime(baseline, when);
      gainParam.linearRampToValueAtTime(duckTarget, when + attackSec);
      gainParam.linearRampToValueAtTime(baseline, when + attackSec + releaseSec);
    } catch {}
  }

  /**
   * Mute/unmute a track by setting gain to 0 or restoring volume.
   */
  public setTrackMuted(trackId: string, muted: boolean, savedVolume: number) {
    const clamped = Math.max(0, Math.min(1, savedVolume));
    this.trackVolumes.set(trackId, clamped);
    const gain = this.getOrCreateTrackGain(trackId);
    if (!this.ctx) return;
    gain.gain.setTargetAtTime(muted ? 0 : clamped, this.ctx.currentTime, 0.015);
  }

  /**
   * Remove and disconnect a track's GainNode.
   */
  public removeTrackGain(trackId: string) {
    const gain = this.trackGainNodes.get(trackId);
    if (gain) {
      try { gain.disconnect(); } catch {}
      this.trackGainNodes.delete(trackId);
    }
    const panner = this.trackPannerNodes.get(trackId);
    if (panner) {
      try { panner.disconnect(); } catch {}
      this.trackPannerNodes.delete(trackId);
    }
  }

  /**
   * Get the output node for a track (its GainNode).
   */
  public getTrackOutput(trackId: string): AudioNode {
    return this.getOrCreateTrackGain(trackId);
  }

  public getTransportStartTime(): number {
    return this.transportStartTime;
  }

  public getStepDuration(): number {
    return 60 / this.bpm / 4;
  }

  public getIsPlaying(): boolean {
    return this.isPlaying;
  }

  public getPlayheadPosition(): TransportPlayheadPosition {
    if (!this.ctx || this.patternLengthSteps <= 0) {
      return { absoluteStep: 0, localStep: 0, sectionIndex: 0 };
    }
    const elapsedSteps = Math.max(
      0,
      (this.ctx.currentTime - this.transportStartTime) / this.getStepDuration(),
    );
    const absoluteStep = this.isLooping
      ? elapsedSteps % this.patternLengthSteps
      : Math.min(elapsedSteps, this.patternLengthSteps);
    const absoluteTick = absoluteStep * TICKS_PER_STEP;
    const sectionIndex = Math.max(0, this.sections.findIndex((section, index) => {
      const isLast = index === this.sections.length - 1;
      const sectionEnd = section.startTick + section.durationTicks;
      return absoluteTick >= section.startTick
        && (absoluteTick < sectionEnd || (isLast && absoluteTick <= sectionEnd));
    }));
    const sectionStartStep = (this.sections[sectionIndex]?.startTick ?? 0) / TICKS_PER_STEP;
    return {
      absoluteStep,
      localStep: Math.max(0, absoluteStep - sectionStartStep),
      sectionIndex,
    };
  }

  // Last passed parameters for instant dynamic live updates
  private lastParams: {
    melodyLayers: MelodyLayer[];
    bass: BassResult | null;
    drums: DrumResult | null;
    muteBass: boolean;
    muteDrums: boolean;
    bassDrive: BassDrive;
    drumKit: DrumKitMode;
    blocks?: TransportArrangementBlock[];
  } = {
    melodyLayers: [],
    bass: null,
    drums: null,
    muteBass: false,
    muteDrums: false,
    bassDrive: "warm",
    drumKit: "trap-808",
    blocks: undefined,
  };

  /**
   * Smoothly choke a tracked voice handle (bass, open-hat, closed-hat) at exact audio time
   * without clicks or pops.
   */
  private chokeVoice(handle: TrackedVoiceHandle | null, when: number, fadeSec = 0.006) {
    if (!handle) return;
    const safeFade = Math.max(0.002, fadeSec);
    for (const gain of handle.gains) {
      try {
        if (typeof (gain.gain as unknown as { cancelAndHoldAtTime?: (t: number) => void }).cancelAndHoldAtTime === "function") {
          (gain.gain as unknown as { cancelAndHoldAtTime: (t: number) => void }).cancelAndHoldAtTime(when);
        } else {
          gain.gain.cancelScheduledValues(when);
        }
        gain.gain.linearRampToValueAtTime(0.0001, when + safeFade);
      } catch {}
    }
    for (const src of handle.sources) {
      try {
        src.stop(when + safeFade + 0.002);
      } catch {}
    }
  }

  /**
   * Flush delay feedback/return tails at an exact audio timestamp (e.g. arrangement boundary or stop)
   * so echoes never bleed into the next section or keep ringing after Stop.
   */
  public flushTransientAudio(atTime?: number, restoreAfter = true) {
    if (!this.ctx || this.ctx.state === "closed") return;
    const when = Math.max(this.ctx.currentTime, atTime ?? this.ctx.currentTime);

    this.chokeVoice(this.activeBassVoice, when, 0.006);
    this.activeBassVoice = null;
    this.chokeVoice(this.lastOpenHatVoice, when, 0.004);
    this.lastOpenHatVoice = null;
    this.chokeVoice(this.lastClosedHatVoice, when, 0.003);
    this.lastClosedHatVoice = null;

    const dampLead = Math.max(this.ctx.currentTime, when - 0.004);
    if (this.delayGain) {
      try {
        this.delayGain.gain.cancelScheduledValues(dampLead);
        this.delayGain.gain.setValueAtTime(0.0001, dampLead);
        if (restoreAfter) {
          this.delayGain.gain.setValueAtTime(0.0001, when + 0.015);
          this.delayGain.gain.linearRampToValueAtTime(0.24, when + 0.045);
        }
      } catch {}
    }
    if (this.delayReturnGain) {
      try {
        this.delayReturnGain.gain.cancelScheduledValues(dampLead);
        this.delayReturnGain.gain.setValueAtTime(0.0001, dampLead);
        if (restoreAfter) {
          this.delayReturnGain.gain.setValueAtTime(0.0001, when + 0.015);
          this.delayReturnGain.gain.linearRampToValueAtTime(0.65, when + 0.045);
        }
      } catch {}
    }
  }

  /**
   * Restore delay bus gains cleanly when starting playback after a stop() flush.
   */
  private restoreDelayBus(atTime: number) {
    if (!this.ctx) return;
    const when = Math.max(this.ctx.currentTime, atTime);
    if (this.delayGain) {
      try {
        this.delayGain.gain.cancelScheduledValues(when);
        this.delayGain.gain.setValueAtTime(0.24, when);
      } catch {}
    }
    if (this.delayReturnGain) {
      try {
        this.delayReturnGain.gain.cancelScheduledValues(when);
        this.delayReturnGain.gain.setValueAtTime(0.65, when);
      } catch {}
    }
  }

  /**
   * Pre-indexes the selected canonical arrangement into dense step structures.
   * Avoids redundant re-indexing when timelineHash + audio params are unchanged.
   */
  public prepareStepEvents({
    bpm,
    melodyLayers,
    bass,
    drums,
    muteBass,
    muteDrums,
    bassDrive,
    drumKit,
    blocks,
  }: {
    bpm?: number;
    melodyLayers: MelodyLayer[];
    bass: BassResult | null;
    drums: DrumResult | null;
    muteBass: boolean;
    muteDrums: boolean;
    bassDrive: BassDrive;
    drumKit: DrumKitMode;
    blocks?: TransportArrangementBlock[];
  }) {
    if (bpm !== undefined) this.bpm = Math.max(40, Math.min(300, bpm || 140));
    this.lastParams = {
      melodyLayers,
      bass,
      drums,
      muteBass,
      muteDrums,
      bassDrive,
      drumKit,
      blocks,
    };

    // Rebuild hat noise buffers when drum kit changes
    if (drumKit !== this.currentDrumKit && this.ctx) {
      this.currentDrumKit = drumKit;
      let noiseSeed = 42;
      const nextNoise = (): number => {
        noiseSeed = (1664525 * noiseSeed + 1013904223) % 4294967296;
        return (noiseSeed / 4294967296) * 2.0 - 1.0;
      };
      this.rebuildHatBuffers(this.ctx, this.ctx.sampleRate, nextNoise, drumKit);
    }

    this.updateDelayTimeForBpm(this.bpm);

    const style: StyleId = bass?.style ?? drums?.style ?? melodyLayers[0]?.style ?? "trap-br";
    const activeBlock: CanonicalArrangementBlockInput = {
      id: "active-section",
      type: "verse",
      startStep: 0,
      durationSteps: 16,
      bass: bass ?? {
        engine: "bass",
        seed: 0,
        style,
        bpm: this.bpm,
        key: melodyLayers[0]?.key ?? "C",
        scale: melodyLayers[0]?.scale,
        notes: [],
      },
      drums: drums ?? {
        engine: "drums",
        seed: 0,
        style,
        bpm: this.bpm,
        hits: [],
      },
      melodyResults: melodyLayers.flatMap((layer) =>
        layer.result ? [{ layerId: layer.id, result: layer.result }] : []
      ),
    };
    const timeline = buildCanonicalTimeline({
      bpm: this.bpm,
      melodyLayers,
      blocks: blocks && blocks.length > 0 ? blocks : [activeBlock],
      muteBass,
      muteDrums,
    });

    const nextSignature = `${timeline.timelineHash}|${this.bpm}|${bassDrive}|${drumKit}`;
    if (nextSignature === this.preparedSignature && this.indexedEvents.length > 0) {
      return;
    }

    this.patternLengthSteps = Math.max(
      1,
      Math.ceil(timeline.arrangementEndTick / TICKS_PER_STEP),
    );
    this.totalTicks = timeline.arrangementEndTick;
    this.sections = timeline.blocks.map((block) => ({
      id: block.id,
      startTick: block.startTick,
      durationTicks: block.endTick - block.startTick,
    }));

    // Map each step to its exact arrangement section boundaries (for zero bleed across sections)
    const events: ScheduledStepEvent[] = Array.from({ length: this.patternLengthSteps }, (_, step) => {
      const stepTick = step * TICKS_PER_STEP;
      const foundIdx = timeline.blocks.findIndex(
        (b) => stepTick >= b.startTick && stepTick < b.endTick
      );
      const sectionIndex = foundIdx >= 0 ? foundIdx : Math.max(0, timeline.blocks.length - 1);
      const secBlock = timeline.blocks[sectionIndex];
      const sectionStartStep = secBlock ? Math.floor(secBlock.startTick / TICKS_PER_STEP) : 0;
      const sectionEndStep = secBlock
        ? Math.ceil(secBlock.endTick / TICKS_PER_STEP)
        : this.patternLengthSteps;

      return {
        step,
        sectionIndex,
        sectionStartStep,
        sectionEndStep,
        style,
        melodyNotes: [],
        grooveEvents: [],
        drumKit,
      };
    });

    const melodyTrackCount = Math.max(
      1,
      timeline.tracks.filter((track) => track.role === "melody").length,
    );
    const volScale = melodyTrackCount > 1 ? 0.78 / Math.sqrt(melodyTrackCount) : 1;

    for (const canonicalEvent of timeline.events) {
      const targetStep = Math.floor(canonicalEvent.startTick / TICKS_PER_STEP);
      const target = events[targetStep];
      if (!target) continue;

      if (canonicalEvent.role === "melody") {
        const layer = melodyLayers.find((candidate) => candidate.id === canonicalEvent.trackId);
        target.melodyNotes.push({
          layerId: canonicalEvent.trackId,
          note: canonicalEvent.pitch,
          duration: (canonicalEvent.endTick - canonicalEvent.startTick) / TICKS_PER_STEP,
          velocity: canonicalEvent.velocity,
          synthType: layer?.synthType ?? "lead",
          style: layer?.style ?? style,
          volScale,
        });
      } else if (canonicalEvent.role === "bass") {
        target.bassNote = {
          note: canonicalEvent.pitch,
          duration: (canonicalEvent.endTick - canonicalEvent.startTick) / TICKS_PER_STEP,
          velocity: canonicalEvent.velocity,
          slide: canonicalEvent.slide,
          drive: bassDrive,
        };
      } else if (canonicalEvent.instrument) {
        target.grooveEvents.push({
          eventId: canonicalEvent.id,
          trackId: canonicalEvent.trackId,
          instrument: canonicalEvent.instrument,
          step: targetStep,
          subIndex: canonicalEvent.subIndex ?? 0,
          timeSeconds: ticksToSeconds(canonicalEvent.startTick, this.bpm),
          velocity: canonicalEvent.velocity,
          microTimingMs: canonicalEvent.microTimingMs ?? 0,
          pitchCents: canonicalEvent.pitchCents,
          filterCurve: canonicalEvent.filterCurve,
        });
      }
    }

    this.indexedEvents = events;
    this.preparedTimelineHash = timeline.timelineHash;
    this.preparedSignature = nextSignature;
  }

  /**
   * Update BPM or musical events live on the fly without cutting playback or stalling.
   * Smoothly transitions the audio clock and preserves current playback phase.
   */
  public updateLiveParams({
    bpm,
    melodyLayers,
    bass,
    drums,
    muteBass,
    muteDrums,
    bassDrive,
    drumKit,
    blocks,
  }: {
    bpm?: number;
    melodyLayers?: MelodyLayer[];
    bass?: BassResult | null;
    drums?: DrumResult | null;
    muteBass?: boolean;
    muteDrums?: boolean;
    bassDrive?: BassDrive;
    drumKit?: DrumKitMode;
    blocks?: TransportArrangementBlock[];
  }) {
    let bpmChanged = false;
    if (bpm !== undefined) {
      const sanitizedBpm = Math.max(40, Math.min(300, bpm || 140));
      if (sanitizedBpm !== this.bpm) {
        if (this.isPlaying && this.ctx) {
          const oldStepDuration = 60 / this.bpm / 4;
          const newStepDuration = 60 / sanitizedBpm / 4;
          const now = this.ctx.currentTime;

          // Seamless phase calculation: preserve continuous position in current compass
          const elapsedSec = Math.max(0, now - this.transportStartTime);
          const continuousStep = elapsedSec / oldStepDuration;

          // Re-anchor transportStartTime so that step progression continues smoothly from 'now'
          this.transportStartTime = now - continuousStep * newStepDuration;

          // Next step to schedule is the immediate upcoming step after current time
          this.nextAbsoluteStep = Math.floor(continuousStep) + 1;
        }
        this.bpm = sanitizedBpm;
        bpmChanged = true;
      }
    }

    if (
      bpmChanged ||
      melodyLayers !== undefined ||
      bass !== undefined ||
      drums !== undefined ||
      muteBass !== undefined ||
      muteDrums !== undefined ||
      bassDrive !== undefined ||
      drumKit !== undefined ||
      blocks !== undefined
    ) {
      const prevLength = this.patternLengthSteps;
      this.prepareStepEvents({
        melodyLayers: melodyLayers ?? this.lastParams.melodyLayers,
        bass: bass !== undefined ? bass : this.lastParams.bass,
        drums: drums !== undefined ? drums : this.lastParams.drums,
        muteBass: muteBass ?? this.lastParams.muteBass,
        muteDrums: muteDrums ?? this.lastParams.muteDrums,
        bassDrive: bassDrive ?? this.lastParams.bassDrive,
        drumKit: drumKit ?? this.lastParams.drumKit,
        blocks: blocks !== undefined ? blocks : this.lastParams.blocks,
      });

      // If arrangement length changed mid-playback (e.g. Auto toggle or single-block switch),
      // keep phase clean and flush lingering voices/delay tails so nothing bleeds over.
      if (this.isPlaying && this.ctx && prevLength !== this.patternLengthSteps) {
        this.flushTransientAudio(this.ctx.currentTime, true);
      }
    }
  }

  /**
   * Start sample-accurate lookahead playback.
   */
  public start({
    bpm,
    isLooping,
    playbackMode,
    melodyLayers,
    bass,
    drums,
    muteBass,
    muteDrums,
    bassDrive,
    drumKit,
    blocks,
    onStop,
    onLoopComplete,
  }: {
    bpm: number;
    isLooping: boolean;
    playbackMode: PlaybackMode;
    melodyLayers: MelodyLayer[];
    bass: BassResult | null;
    drums: DrumResult | null;
    muteBass: boolean;
    muteDrums: boolean;
    bassDrive: BassDrive;
    drumKit: DrumKitMode;
    blocks?: TransportArrangementBlock[];
    onStop?: () => void;
    onLoopComplete?: () => void;
  }) {
    this.stop();

    const ctx = this.init();
    this.bpm = Math.max(40, Math.min(300, bpm || 140));
    this.isLooping = isLooping;
    this.playbackMode = playbackMode;
    this.onStopCallback = onStop;
    this.onLoopCompleteCallback = onLoopComplete;
    this.lastScheduledSectionIndex = -1;

    this.prepareStepEvents({
      melodyLayers,
      bass,
      drums,
      muteBass,
      muteDrums,
      bassDrive,
      drumKit,
      blocks,
    });

    // Schedule slightly ahead of currentTime to ensure click-free start
    this.transportStartTime = ctx.currentTime + 0.05;
    this.restoreDelayBus(this.transportStartTime);
    this.nextAbsoluteStep = 0;
    this.isPlaying = true;

    // Wake-up interval: 25ms
    this.wakeTimer = setInterval(() => {
      this.scheduleTick();
    }, 25);

    // Run the first scheduler pass only after the wake timer exists, so a
    // very short arrangement can cancel it when its exact boundary is armed.
    this.scheduleTick();
  }

  /**
   * Look-ahead scheduler tick.
   * Schedules all steps within [currentTime, currentTime + 0.12s].
   */
  private scheduleTick() {
    if (!this.isPlaying || !this.ctx) return;

    const stepDuration = 60 / this.bpm / 4;
    const scheduleAheadTime = 0.12; // 120ms lookahead
    const currentTime = this.ctx.currentTime;

    while (this.isPlaying) {
      // ABSOLUTE CALCULATION: zero drift
      const scheduledTime = this.transportStartTime + this.nextAbsoluteStep * stepDuration;

      // Protection: if scheduledTime is far behind current time (e.g. lag spike), skip to avoid audio burst
      if (scheduledTime < currentTime - 0.05) {
        this.nextAbsoluteStep++;
        continue;
      }

      if (scheduledTime >= currentTime + scheduleAheadTime) {
        break; // Beyond lookahead window
      }

      const patternStep = this.nextAbsoluteStep % this.patternLengthSteps;

      // Stop at the exact end of the prepared canonical arrangement.
      if (this.nextAbsoluteStep >= this.patternLengthSteps && !this.isLooping) {
        this.scheduleBoundaryStop(scheduledTime);
        return;
      }

      // Trigger loop complete callback BEFORE scheduling the first step of the new loop
      if (patternStep === 0 && this.nextAbsoluteStep > 0 && this.isLooping) {
        if (this.onLoopCompleteCallback) {
          this.onLoopCompleteCallback();
        }
      }

      this.scheduleStepEvents(patternStep, scheduledTime, stepDuration);
      this.nextAbsoluteStep++;
    }
  }

  private scheduleBoundaryStop(boundaryTime: number) {
    if (!this.ctx || this.boundaryStopTimer !== null) return;
    if (this.wakeTimer) {
      clearInterval(this.wakeTimer);
      this.wakeTimer = null;
    }

    const delayMs = Math.max(0, (boundaryTime - this.ctx.currentTime) * 1000);
    this.boundaryStopTimer = setTimeout(() => {
      this.boundaryStopTimer = null;
      if (!this.isPlaying) return;
      this.stop();
      this.onStopCallback?.();
    }, delayMs);
  }

  private scheduleStepEvents(patternStep: number, when: number, stepDuration: number) {
    const event = this.indexedEvents[patternStep];
    if (!event) return;

    // Clean arrangement boundary transition: when crossing into a different arrangement block
    // (or wrapping back to the first block on loop), choke lingering 808/hats and damp delay bleed
    const isSectionBoundary =
      patternStep === event.sectionStartStep &&
      this.lastScheduledSectionIndex !== -1 &&
      (event.sectionIndex !== this.lastScheduledSectionIndex || this.sections.length > 1);

    if (isSectionBoundary) {
      this.flushTransientAudio(when, true);
    }
    this.lastScheduledSectionIndex = event.sectionIndex;

    // Remaining time within current arrangement section so no note bleeds into the next section
    const remainingSectionSteps = Math.max(1, event.sectionEndStep - patternStep);
    const maxSectionDurSec = Math.max(0.03, remainingSectionSteps * stepDuration - 0.006);

    // 1. Melody Notes
    if (this.playbackMode === "all" || this.playbackMode === "melody") {
      for (let i = 0; i < event.melodyNotes.length; i++) {
        const m = event.melodyNotes[i];
        const clampedDurSec = Math.min(stepDuration * m.duration * 0.94, maxSectionDurSec);
        this.playMelodyNote(
          m.layerId,
          when,
          m.note,
          clampedDurSec,
          m.velocity,
          m.synthType,
          m.volScale,
          m.style
        );
      }
    }

    // 2. 808 Bass Note (monophonic, strictly bounded to section)
    if ((this.playbackMode === "all" || this.playbackMode === "bass") && event.bassNote) {
      const b = event.bassNote;
      const clampedDurSec = Math.min(stepDuration * b.duration * 0.96, maxSectionDurSec);
      this.play808Bass(
        when,
        b.note,
        clampedDurSec,
        b.velocity,
        b.slide,
        b.drive
      );
    }

    // 3. Drums with Pre-Calculated Groove Event Plan (Zero Runtime Calculations)
    if (this.playbackMode === "all" || this.playbackMode === "drums") {
      for (let i = 0; i < event.grooveEvents.length; i++) {
        const ev = event.grooveEvents[i];
        const stepOffsetSec = ev.timeSeconds - (event.step * stepDuration);
        const hitTime = Math.max(when, when + stepOffsetSec);
        const remainingHitSec = Math.max(0.02, maxSectionDurSec - (hitTime - when));

        if (ev.instrument === "kick") {
          this.triggerSidechainDucking(hitTime);
          this.playKick(hitTime, ev.velocity, event.drumKit);
        } else if (ev.instrument === "clap") {
          this.playClap(hitTime, ev.velocity, event.drumKit);
        } else if (ev.instrument === "snare") {
          this.playSnare(hitTime, ev.velocity, event.drumKit);
        } else if (ev.instrument === "open-hat") {
          this.playOpenHat(hitTime, ev.velocity, remainingHitSec);
        } else {
          this.playHat(hitTime, ev.velocity, ev.pitchCents, ev.filterCurve);
        }
      }
    }
  }

  // --- AUDIO SYNTHESIS NODES WITH ACTIVE TRACKING ---

  private playKick(when: number, velocity = 90, kit: DrumKitMode = "trap-808") {
    if (!this.ctx) return;
    const kitCfg = DRUM_KIT_SYNTH_CONFIGS[kit] ?? DRUM_KIT_SYNTH_CONFIGS["trap-808"];
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    const vol = (velocity / 127) * (kit === "funk-tamborzao" ? 0.52 : 0.45);
    const startFreq = kitCfg.kickTransientFreq;
    const endFreq = kitCfg.kickSubFreq;

    osc.type = kit === "funk-tamborzao" ? "triangle" : "sine";
    osc.frequency.setValueAtTime(startFreq, when);
    osc.frequency.exponentialRampToValueAtTime(endFreq, when + 0.075);

    const trackGain = this.getOrCreateTrackGain("drums");
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.linearRampToValueAtTime(vol, when + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.30);

    osc.connect(gain).connect(trackGain);
    osc.start(when);
    osc.stop(when + 0.31);
    this.trackNode(osc);

    // Transient click layer: short noise burst for punch/presence
    if (this.snareNoiseBuffer) {
      const clickNoise = this.ctx.createBufferSource();
      clickNoise.buffer = this.snareNoiseBuffer;
      const clickFilter = this.ctx.createBiquadFilter();
      clickFilter.type = "bandpass";
      clickFilter.frequency.value = kit === "drill-punch" ? 3400 : 2200;
      clickFilter.Q.value = 2.0;
      const clickGain = this.ctx.createGain();
      clickGain.gain.setValueAtTime(vol * 0.30, when);
      clickGain.gain.exponentialRampToValueAtTime(0.0001, when + 0.004);
      clickNoise.connect(clickFilter).connect(clickGain).connect(trackGain);
      clickNoise.start(when);
      clickNoise.stop(when + 0.005);
      this.trackNode(clickNoise);
    }
  }

  private playClap(when: number, velocity = 92, kit: DrumKitMode = this.currentDrumKit) {
    if (!this.ctx || !this.snareNoiseBuffer) return;
    const kitCfg = DRUM_KIT_SYNTH_CONFIGS[kit] ?? DRUM_KIT_SYNTH_CONFIGS["trap-808"];
    const trackGain = this.getOrCreateTrackGain("drums");
    const vol = (velocity / 127) * 0.36;

    const burstOffsets = [0, 0.011, 0.022];
    burstOffsets.forEach((offset, idx) => {
      if (!this.ctx || !this.snareNoiseBuffer) return;
      const noise = this.ctx.createBufferSource();
      noise.buffer = this.snareNoiseBuffer;
      const filter = this.ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.value = kitCfg.clapCenterFreq;
      filter.Q.value = 1.5;

      const gain = this.ctx.createGain();
      const burstVol = idx === 2 ? vol : vol * 0.55;
      const burstDur = idx === 2 ? 0.15 : 0.015;
      gain.gain.setValueAtTime(0.0001, when + offset);
      gain.gain.linearRampToValueAtTime(burstVol, when + offset + 0.0015);
      gain.gain.exponentialRampToValueAtTime(0.0001, when + offset + burstDur);

      noise.connect(filter).connect(gain).connect(trackGain);
      noise.start(when + offset);
      noise.stop(when + offset + burstDur + 0.005);
      this.trackNode(noise);
    });
  }

  private playSnare(when: number, velocity = 90, kit: DrumKitMode = "trap-808") {
    if (!this.ctx) return;
    const kitCfg = DRUM_KIT_SYNTH_CONFIGS[kit] ?? DRUM_KIT_SYNTH_CONFIGS["trap-808"];
    const vol = (velocity / 127) * 0.35;
    const dur = kit === "funk-tamborzao" ? 0.09 : 0.13;
    const trackGain = this.getOrCreateTrackGain("drums");

    if (this.snareNoiseBuffer) {
      const noise = this.ctx.createBufferSource();
      noise.buffer = this.snareNoiseBuffer;

      const filter = this.ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.value = kitCfg.snareNoiseCutoff;
      filter.Q.value = 1.2;

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.0001, when);
      gain.gain.linearRampToValueAtTime(vol, when + 0.0015);
      gain.gain.exponentialRampToValueAtTime(0.0001, when + dur);

      noise.connect(filter).connect(gain).connect(trackGain);
      noise.start(when);
      noise.stop(when + dur + 0.005);
      this.trackNode(noise);
    }

    // Body tone using kit-specific frequency
    const osc = this.ctx.createOscillator();
    const tGain = this.ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(kitCfg.snareBodyFreq, when);
    osc.frequency.exponentialRampToValueAtTime(85, when + 0.07);

    tGain.gain.setValueAtTime(0.0001, when);
    tGain.gain.linearRampToValueAtTime(vol * 0.72, when + 0.0015);
    tGain.gain.exponentialRampToValueAtTime(0.0001, when + 0.08);

    osc.connect(tGain).connect(trackGain);
    osc.start(when);
    osc.stop(when + 0.085);
    this.trackNode(osc);
  }

  private playHat(
    when: number,
    velocity = 75,
    pitchCents?: number,
    filterCurve?: { startHz: number; endHz: number; durationMs: number }
  ) {
    if (!this.ctx || !this.hatNoiseBuffer) return;

    // Smooth Choke Groups: closed hat chokes any sustaining open hat and prior closed hat
    if (this.lastOpenHatVoice) {
      this.chokeVoice(this.lastOpenHatVoice, when, 0.004);
      this.lastOpenHatVoice = null;
    }
    if (this.lastClosedHatVoice) {
      this.chokeVoice(this.lastClosedHatVoice, when, 0.0025);
      this.lastClosedHatVoice = null;
    }

    const noise = this.ctx.createBufferSource();
    noise.buffer = this.hatNoiseBuffer;

    if (pitchCents !== undefined && pitchCents !== 0) {
      try {
        noise.playbackRate.setValueAtTime(Math.pow(2, pitchCents / 1200), when);
      } catch {}
    }

    const kitCfg = DRUM_KIT_SYNTH_CONFIGS[this.currentDrumKit] ?? DRUM_KIT_SYNTH_CONFIGS["trap-808"];
    const filter = this.ctx.createBiquadFilter();
    filter.type = "highpass";
    if (filterCurve) {
      filter.frequency.setValueAtTime(Math.max(800, filterCurve.startHz), when);
      filter.frequency.exponentialRampToValueAtTime(
        Math.max(800, filterCurve.endHz),
        when + Math.max(0.008, filterCurve.durationMs / 1000)
      );
    } else {
      filter.frequency.setValueAtTime(kitCfg.hatFilterCutoff, when);
    }

    const hatBus = this.getOrCreateHatBus();
    const gain = this.ctx.createGain();
    const dur = 0.032;
    const targetGain = (velocity / 127) * 0.11;
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.linearRampToValueAtTime(targetGain, when + 0.0015);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + dur);

    noise.connect(filter).connect(gain).connect(hatBus);
    noise.start(when);
    noise.stop(when + dur + 0.004);
    this.trackNode(noise);

    this.lastClosedHatVoice = { gains: [gain], sources: [noise] };
  }

  private playOpenHat(when: number, velocity = 80, maxDurSec = 0.22) {
    if (!this.ctx || !this.openHatNoiseBuffer) return;

    if (this.lastOpenHatVoice) {
      this.chokeVoice(this.lastOpenHatVoice, when, 0.004);
      this.lastOpenHatVoice = null;
    }

    const dur = Math.max(0.03, Math.min(0.22, maxDurSec));
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.openHatNoiseBuffer;

    const kitCfg = DRUM_KIT_SYNTH_CONFIGS[this.currentDrumKit] ?? DRUM_KIT_SYNTH_CONFIGS["trap-808"];
    const filter = this.ctx.createBiquadFilter();
    filter.type = "highpass";
    filter.frequency.value = kitCfg.openHatCutoff;

    const hatBus = this.getOrCreateHatBus();
    const gain = this.ctx.createGain();
    const targetGain = (velocity / 127) * 0.135;
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.linearRampToValueAtTime(targetGain, when + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + dur);

    noise.connect(filter).connect(gain).connect(hatBus);
    noise.start(when);
    noise.stop(when + dur + 0.005);
    this.trackNode(noise);

    this.lastOpenHatVoice = { gains: [gain], sources: [noise] };
  }

  private play808Bass(
    when: number,
    midiNote: number,
    durationSec: number,
    velocity = 100,
    isSlide = false,
    drive: BassDrive = "warm"
  ) {
    if (!this.ctx) return;

    // Monophonic 808 Voice Choke: cleanly crossfade out previous 808 so subs never clash
    if (this.activeBassVoice) {
      this.chokeVoice(this.activeBassVoice, when, isSlide ? 0.014 : 0.006);
      this.activeBassVoice = null;
    }

    const safeDur = Math.max(0.05, durationSec);
    // Keep 808 firmly in true sub/bass register even for legacy saved snapshots
    const safeMidi = clampPlaybackBassMidi(midiNote);
    const freq = 440 * Math.pow(2, (safeMidi - 69) / 12);
    const vol = (velocity / 127) * 0.68;
    const cfg = BASS_808_CONFIGS[drive] || BASS_808_CONFIGS.warm;
    // Normalize parallel split sum to preserve headroom without thinning sub weight
    const mixNorm = 1 / Math.max(1.0, cfg.cleanSubGain + cfg.parallelSatGain * 0.75);

    const trackGain = this.getOrCreateTrackGain("bass");

    // 1. Clean Sub Branch (Pure phase-locked sine fundamental -> Butterworth LPF -> trackGain)
    const cleanOsc = this.ctx.createOscillator();
    const subFilter = this.ctx.createBiquadFilter();
    const cleanGain = this.ctx.createGain();
    cleanOsc.type = "sine";
    subFilter.type = "lowpass";
    subFilter.frequency.setValueAtTime(cfg.subLpCutoff, when);
    subFilter.Q.value = 0.707;

    // 2. Warm Analog Harmonic Branch (Sine -> 4x asymmetric tube saturator -> HPF -> warm LPF -> trackGain)
    const satOsc = this.ctx.createOscillator();
    const satDist = this.ctx.createWaveShaper();
    const satHpFilter = this.ctx.createBiquadFilter();
    const satLpFilter = this.ctx.createBiquadFilter();
    const satGain = this.ctx.createGain();

    satOsc.type = "sine";
    satDist.oversample = "4x";
    if (drive === "overdrive" && this.distOverdriveCurve) {
      satDist.curve = this.distOverdriveCurve;
    } else if (drive === "warm" && this.distWarmCurve) {
      satDist.curve = this.distWarmCurve;
    } else if (this.distCleanCurve) {
      satDist.curve = this.distCleanCurve;
    } else {
      satDist.curve = null;
    }

    // Highpass strips sub fundamental & DC offset from saturated branch (zero phase mud)
    satHpFilter.type = "highpass";
    satHpFilter.frequency.setValueAtTime(cfg.satHpCutoff, when);
    satHpFilter.Q.value = 0.707;

    // Warm lowpass envelope removes harsh buzz while keeping fat low-mid presence
    satLpFilter.type = "lowpass";
    satLpFilter.frequency.setValueAtTime(cfg.satLpStart, when);
    satLpFilter.frequency.exponentialRampToValueAtTime(
      cfg.satLpEnd,
      when + Math.max(0.03, safeDur * 0.55)
    );
    satLpFilter.Q.value = 0.75;

    // Pitch envelope: musical portamento glide UP into target sub on slides,
    // or tight chest-thump pitch dive on standard hits (never squealing above target pitch)
    if (isSlide) {
      const glideStartFreq = Math.max(24, freq * 0.8409); // -3 semitones -> target root
      const glideDur = Math.min(0.085, safeDur * 0.34);
      cleanOsc.frequency.setValueAtTime(glideStartFreq, when);
      cleanOsc.frequency.exponentialRampToValueAtTime(freq, when + glideDur);
      satOsc.frequency.setValueAtTime(glideStartFreq, when);
      satOsc.frequency.exponentialRampToValueAtTime(freq, when + glideDur);
    } else {
      const diveStartFreq = Math.min(220, freq * cfg.pitchDiveStartMultiplier);
      cleanOsc.frequency.setValueAtTime(diveStartFreq, when);
      cleanOsc.frequency.exponentialRampToValueAtTime(freq, when + cfg.pitchDiveDurationSec);
      satOsc.frequency.setValueAtTime(diveStartFreq, when);
      satOsc.frequency.exponentialRampToValueAtTime(freq, when + cfg.pitchDiveDurationSec);
    }

    // Weighty 808 Envelope: 4ms anti-click attack -> rich sustain hold -> smooth release
    const attackSec = 0.004;
    const sustainHold = Math.max(attackSec + 0.015, Math.min(0.28, safeDur * 0.52));
    const cleanLevel = Math.max(0.0001, vol * cfg.cleanSubGain * mixNorm);
    const satLevel = Math.max(0.0001, vol * cfg.parallelSatGain * mixNorm);

    cleanGain.gain.setValueAtTime(0.0001, when);
    cleanGain.gain.linearRampToValueAtTime(cleanLevel, when + attackSec);
    cleanGain.gain.setValueAtTime(cleanLevel, when + sustainHold);
    cleanGain.gain.exponentialRampToValueAtTime(0.0001, when + safeDur);

    satGain.gain.setValueAtTime(0.0001, when);
    satGain.gain.linearRampToValueAtTime(satLevel, when + attackSec);
    satGain.gain.setValueAtTime(satLevel, when + sustainHold);
    satGain.gain.exponentialRampToValueAtTime(0.0001, when + safeDur);

    // Split-Band Parallel Routing:
    // cleanOsc -> subFilter -> cleanGain -> trackGain
    // satOsc -> satDist -> satHpFilter -> satLpFilter -> satGain -> trackGain
    cleanOsc.connect(subFilter);
    subFilter.connect(cleanGain);
    cleanGain.connect(trackGain);

    satOsc.connect(satDist);
    satDist.connect(satHpFilter);
    satHpFilter.connect(satLpFilter);
    satLpFilter.connect(satGain);
    satGain.connect(trackGain);

    cleanOsc.start(when);
    satOsc.start(when);
    cleanOsc.stop(when + safeDur + 0.012);
    satOsc.stop(when + safeDur + 0.012);

    this.trackNode(cleanOsc);
    this.trackNode(satOsc);

    this.activeBassVoice = {
      gains: [cleanGain, satGain],
      sources: [cleanOsc, satOsc],
    };
  }

  private playMelodyNote(
    layerId: string,
    when: number,
    midiNote: number,
    durationSec: number,
    velocity = 90,
    synthType: MelodySynthType = "lead",
    volScale = 1.0,
    style: StyleId = "trap-br"
  ) {
    if (!this.ctx) return;
    const safeDur = Math.max(0.025, durationSec);
    const trackGain = this.getOrCreateTrackGain(layerId);
    const freq = 440 * Math.pow(2, (midiNote - 69) / 12);
    const cfg = getMelodySynthConfig(synthType, style);
    // Exponential velocity curve for natural musical dynamics
    const velCurve = Math.pow(velocity / 127, 1.5);
    const vol = Math.max(0.0002, velCurve * cfg.baseVol * cfg.gainCompensation * volScale);

    const osc1 = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    osc1.type = cfg.osc1Type;
    osc1.frequency.setValueAtTime(freq * Math.pow(2, -cfg.detuneCents / 1200), when);

    osc2.type = cfg.osc2Type;
    osc2.frequency.setValueAtTime(freq * Math.pow(2, cfg.detuneCents / 1200), when);

    filter.type = "lowpass";
    filter.frequency.setValueAtTime(cfg.filterStartCutoff, when);
    filter.frequency.exponentialRampToValueAtTime(cfg.filterEndCutoff, when + safeDur * 0.92);
    filter.Q.value = cfg.filterQ;

    // ADSR Envelope: Attack -> Decay -> Sustain -> Release (click-free)
    const isPercussive = synthType === "pluck" || synthType === "arp";
    const attackTime = Math.min(safeDur * 0.2, isPercussive ? 0.003 : 0.012);
    const decayTime = Math.min(safeDur * 0.4, isPercussive ? 0.06 : 0.1);
    const sustainLevel = isPercussive ? 0.4 : 0.7;
    const releaseTime = Math.min(0.12, safeDur * 0.18);

    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.linearRampToValueAtTime(vol, when + attackTime);
    gain.gain.exponentialRampToValueAtTime(
      Math.max(0.0001, vol * sustainLevel),
      when + attackTime + decayTime
    );
    if (safeDur > attackTime + decayTime + releaseTime) {
      gain.gain.setValueAtTime(
        Math.max(0.0001, vol * sustainLevel),
        when + safeDur - releaseTime
      );
    }
    gain.gain.exponentialRampToValueAtTime(0.0001, when + safeDur);

    osc1.connect(filter);
    osc2.connect(filter);
    filter.connect(gain);
    gain.connect(trackGain); // Delay send is post-fader on trackGain

    osc1.start(when);
    osc2.start(when);
    osc1.stop(when + safeDur + 0.012);
    osc2.stop(when + safeDur + 0.012);

    this.trackNode(osc1);
    this.trackNode(osc2);
  }

  private trackNode(node: AudioScheduledSourceNode) {
    this.activeNodes.add(node);
    node.onended = () => {
      this.activeNodes.delete(node);
    };
  }

  /**
   * Immediately stops playback, cancels wake timer, flushes delay tails, and terminates all active audio nodes.
   */
  public stop() {
    this.isPlaying = false;
    if (this.wakeTimer) {
      clearInterval(this.wakeTimer);
      this.wakeTimer = null;
    }
    if (this.boundaryStopTimer) {
      clearTimeout(this.boundaryStopTimer);
      this.boundaryStopTimer = null;
    }

    if (this.ctx && this.ctx.state !== "closed") {
      const now = this.ctx.currentTime;
      // Flush delay echoes immediately without restoring until next start()
      this.flushTransientAudio(now, false);

      // Reset sidechain gain cleanly to baseline
      if (this.bassSidechainGain) {
        try {
          this.bassSidechainGain.gain.cancelScheduledValues(now);
          this.bassSidechainGain.gain.setValueAtTime(1.0, now);
        } catch {}
      }

      for (const node of this.activeNodes) {
        try {
          node.stop(now);
          if ("disconnect" in node && typeof node.disconnect === "function") {
            (node as unknown as AudioNode).disconnect();
          }
        } catch {
          // Ignore already stopped nodes
        }
      }
    }
    this.activeNodes.clear();
    this.activeBassVoice = null;
    this.lastOpenHatVoice = null;
    this.lastClosedHatVoice = null;
    this.lastScheduledSectionIndex = -1;
    this.nextAbsoluteStep = 0;
  }
}
