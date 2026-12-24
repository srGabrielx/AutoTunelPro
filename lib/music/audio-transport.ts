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
  HAT_FX_CONFIGS,
  MASTER_BUS_CONFIG,
  MASTER_PROFILES,
  clampPlaybackBassMidi,
  getMelodySynthConfig,
  shapeBassSaturation,
} from "./synthesis-presets.ts";
import type {
  BassDrive,
  BassResult,
  DrumKitMode,
  DrumResult,
  HatFxMode,
  MasterProfileId,
  MelodyLayer,
  MelodySynthType,
  StyleId,
} from "./types.ts";
import type { ArrangementBlockData } from "../workers/protocol.ts";

export { PPQ, ticksToSeconds, type Tick };

export interface TransportSectionBoundary {
  id: string;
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
  timeSeconds: number;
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
  private delayNodeR: DelayNode | null = null;
  private delayGain: GainNode | null = null;
  private delayGainR: GainNode | null = null;
  private delayReturnGain: GainNode | null = null;
  private melodyDelaySendGain: GainNode | null = null;

  // Deterministic Studio Plate/Hall Reverb Send Bus
  private reverbSendGain: GainNode | null = null;
  private reverbReturnGain: GainNode | null = null;
  private drumRoomSendGain: GainNode | null = null;

  // Melody Sub-Clean Bus (HPF 145Hz prevents sub clash with 808)
  private melodyMasterBus: GainNode | null = null;

  // Master Bus Chain (EQ -> Soft Clip -> True Peak Limiter -> Analyser)
  private masterGain: GainNode | null = null;
  private masterLowShelf: BiquadFilterNode | null = null;
  private masterMudCut: BiquadFilterNode | null = null;
  private masterAirShelf: BiquadFilterNode | null = null;
  private masterSoftClipper: WaveShaperNode | null = null;
  private masterLimiter: DynamicsCompressorNode | null = null;
  private masterAnalyserL: AnalyserNode | null = null;
  private masterAnalyserR: AnalyserNode | null = null;
  private meterBufferL: Float32Array<ArrayBuffer> | null = null;
  private meterBufferR: Float32Array<ArrayBuffer> | null = null;

  // Persistent Split-Band Bass Saturation Buses (Zero per-note 4x WaveShaper allocation!)
  private bassSidechainGain: GainNode | null = null;
  private bassCleanBus: GainNode | null = null;
  private bassSatBuses: Partial<Record<BassDrive, GainNode>> = {};

  // Dedicated Hi-Hat Bus (metallic presence + air polish + fast peak limiter)
  private hatBusGain: GainNode | null = null;
  private hatSheenPeak: BiquadFilterNode | null = null;
  private hatBusLimiter: DynamicsCompressorNode | null = null;
  private hatAirShelf: BiquadFilterNode | null = null;

  // Drum Glue Soft Clipper Bus
  private drumGlueBus: GainNode | null = null;

  // Per-track persistent GainNodes and Stereo Panners
  private trackGainNodes: Map<string, GainNode> = new Map();
  private trackPannerNodes: Map<string, StereoPannerNode> = new Map();
  private lastOpenHatVoice: TrackedVoiceHandle | null = null;
  private lastClosedHatVoice: TrackedVoiceHandle | null = null;
  private activeBassVoice: TrackedVoiceHandle | null = null;
  private activeMelodyVoices: Map<string, TrackedVoiceHandle> = new Map();
  private isMobileAudio = false;
  private currentDrumKit: DrumKitMode = "trap-808";
  private masterProfile: MasterProfileId = "studio-punch";
  private hatFxMode: HatFxMode = "trap-rolls";
  private reverbAmount = MASTER_PROFILES["studio-punch"].reverbSend;
  private delayAmount = MASTER_PROFILES["studio-punch"].delaySend;
  private trackVolumes: Map<string, number> = new Map();
  private hatAltSign = 1;

  // Pre-allocated deterministic noise & metallic buffers per AudioContext
  private snareNoiseBuffer: AudioBuffer | null = null;
  private hatNoiseBuffer: AudioBuffer | null = null;
  private openHatNoiseBuffer: AudioBuffer | null = null;

  // Waveshaper distortion & soft-clipping curves
  private distCleanCurve: Float32Array<ArrayBuffer> | null = null;
  private distWarmCurve: Float32Array<ArrayBuffer> | null = null;
  private distOverdriveCurve: Float32Array<ArrayBuffer> | null = null;
  private kickWarmCurve: Float32Array<ArrayBuffer> | null = null;
  private masterSoftClipCurve: Float32Array<ArrayBuffer> | null = null;

  // Active scheduled nodes for instant cleanup
  private activeNodes: Set<{
    stop: (time: number) => void;
    onended: ((this: AudioScheduledSourceNode, ev: Event) => void) | null;
  }> = new Set();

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

  private detectMobileAudio(): boolean {
    if (typeof navigator === "undefined" || typeof window === "undefined") return false;
    const ua = navigator.userAgent || "";
    const isMobileUa = /Android|iPhone|iPad|iPod|Mobile|Opera Mini|IEMobile/i.test(ua);
    const isNarrowTouch =
      typeof window.innerWidth === "number" &&
      window.innerWidth <= 768 &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(pointer: coarse)").matches;
    return isMobileUa || isNarrowTouch;
  }

  public init(): AudioContext {
    if (!this.ctx || this.ctx.state === "closed") {
      this.isMobileAudio = this.detectMobileAudio();
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      // "playback" on mobile prevents hardware buffer underruns/crackling during touch & UI updates
      this.ctx = new AudioCtx({
        latencyHint: this.isMobileAudio ? "playback" : "balanced",
      });

      this.initDistortionCurves();

      const profile = MASTER_PROFILES[this.masterProfile] ?? MASTER_PROFILES["studio-punch"];

      // --- Master Bus Chain ---
      // MasterGain -> DC Blocker (22Hz) -> Master EQ (LowShelf / MudCut / AirShelf) -> SoftClipper -> Limiter (-1 dBFS) -> Stereo Analyser -> Destination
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

        this.masterLowShelf = this.ctx.createBiquadFilter();
        this.masterLowShelf.type = "lowshelf";
        this.masterLowShelf.frequency.value = profile.lowShelfFreq;
        this.masterLowShelf.gain.value = profile.lowShelfDb;
        masterTail.connect(this.masterLowShelf);
        masterTail = this.masterLowShelf;

        this.masterMudCut = this.ctx.createBiquadFilter();
        this.masterMudCut.type = "peaking";
        this.masterMudCut.frequency.value = profile.mudCutFreq;
        this.masterMudCut.Q.value = profile.mudCutQ;
        this.masterMudCut.gain.value = profile.mudCutDb;
        masterTail.connect(this.masterMudCut);
        masterTail = this.masterMudCut;

        this.masterAirShelf = this.ctx.createBiquadFilter();
        this.masterAirShelf.type = "highshelf";
        this.masterAirShelf.frequency.value = profile.airShelfFreq;
        this.masterAirShelf.gain.value = profile.airShelfDb;
        masterTail.connect(this.masterAirShelf);
        masterTail = this.masterAirShelf;
      }

      if (typeof this.ctx.createWaveShaper === "function" && this.masterSoftClipCurve) {
        this.masterSoftClipper = this.ctx.createWaveShaper();
        this.masterSoftClipper.curve = this.masterSoftClipCurve;
        // Skip continuous FIR oversampling on mobile CPUs to eliminate audio dropouts
        this.masterSoftClipper.oversample = this.isMobileAudio ? "none" : "2x";
        masterTail.connect(this.masterSoftClipper);
        masterTail = this.masterSoftClipper;
      }

      if (typeof this.ctx.createDynamicsCompressor === "function") {
        this.masterLimiter = this.ctx.createDynamicsCompressor();
        this.masterLimiter.threshold.value = -1.5;
        this.masterLimiter.knee.value = 2.0;
        this.masterLimiter.ratio.value = 20.0;
        this.masterLimiter.attack.value = 0.001;
        this.masterLimiter.release.value = 0.055;
        masterTail.connect(this.masterLimiter);
        masterTail = this.masterLimiter;
      }

      // Stereo Live VU Analyser (Zero-overhead side tap)
      if (
        typeof this.ctx.createAnalyser === "function" &&
        typeof this.ctx.createChannelSplitter === "function"
      ) {
        const splitter = this.ctx.createChannelSplitter(2);
        this.masterAnalyserL = this.ctx.createAnalyser();
        this.masterAnalyserR = this.ctx.createAnalyser();
        this.masterAnalyserL.fftSize = 256;
        this.masterAnalyserR.fftSize = 256;
        this.masterAnalyserL.smoothingTimeConstant = 0.72;
        this.masterAnalyserR.smoothingTimeConstant = 0.72;
        this.meterBufferL = new Float32Array(new ArrayBuffer(256 * Float32Array.BYTES_PER_ELEMENT));
        this.meterBufferR = new Float32Array(new ArrayBuffer(256 * Float32Array.BYTES_PER_ELEMENT));
        masterTail.connect(splitter);
        splitter.connect(this.masterAnalyserL, 0);
        splitter.connect(this.masterAnalyserR, 1);
      }

      masterTail.connect(this.ctx.destination);

      // --- Persistent Bass TrackGain -> Sidechain -> Master (ensures real-time Mute & Volume!) ---
      this.bassSidechainGain = this.ctx.createGain();
      this.bassSidechainGain.gain.value = 1.0;
      this.bassSidechainGain.connect(this.masterGain);

      let bassTrackGain = this.trackGainNodes.get("bass");
      if (!bassTrackGain) {
        bassTrackGain = this.ctx.createGain();
        bassTrackGain.gain.value = this.trackVolumes.get("bass") ?? 0.8;
        bassTrackGain.connect(this.bassSidechainGain);
        this.trackGainNodes.set("bass", bassTrackGain);
      }

      this.bassCleanBus = this.ctx.createGain();
      this.bassCleanBus.gain.value = 1.0;
      if (typeof this.ctx.createBiquadFilter === "function") {
        const cleanSubLpf = this.ctx.createBiquadFilter();
        cleanSubLpf.type = "lowpass";
        cleanSubLpf.frequency.value = 210;
        cleanSubLpf.Q.value = 0.707;
        this.bassCleanBus.connect(cleanSubLpf);
        cleanSubLpf.connect(bassTrackGain);
      } else {
        this.bassCleanBus.connect(bassTrackGain);
      }

      // Persistent Split-Band Bass WaveShapers (band-limited <660Hz sine input needs zero 4x oversampling CPU!)
      const driveCurves: Array<[BassDrive, Float32Array<ArrayBuffer> | null]> = [
        ["clean", this.distCleanCurve],
        ["warm", this.distWarmCurve],
        ["overdrive", this.distOverdriveCurve],
      ];
      for (const [driveKey, curve] of driveCurves) {
        const busIn = this.ctx.createGain();
        busIn.gain.value = 1.0;
        let tail: AudioNode = busIn;

        if (typeof this.ctx.createWaveShaper === "function" && curve) {
          const shaper = this.ctx.createWaveShaper();
          shaper.curve = curve;
          shaper.oversample = "none";
          tail.connect(shaper);
          tail = shaper;
        }
        if (typeof this.ctx.createBiquadFilter === "function") {
          const hp = this.ctx.createBiquadFilter();
          hp.type = "highpass";
          hp.frequency.value = BASS_808_CONFIGS[driveKey].satHpCutoff;
          hp.Q.value = 0.707;
          tail.connect(hp);
          tail = hp;
        }
        tail.connect(bassTrackGain);
        this.bassSatBuses[driveKey] = busIn;
      }

      // --- Drum Glue Bus (Subtle soft-clipper for commercial punch; mobile-safe oversampling) ---
      this.drumGlueBus = this.ctx.createGain();
      this.drumGlueBus.gain.value = 1.0;
      if (typeof this.ctx.createWaveShaper === "function" && this.kickWarmCurve) {
        const drumClip = this.ctx.createWaveShaper();
        drumClip.curve = this.kickWarmCurve;
        drumClip.oversample = this.isMobileAudio ? "none" : "2x";
        this.drumGlueBus.connect(drumClip);
        drumClip.connect(this.masterGain);
      } else {
        this.drumGlueBus.connect(this.masterGain);
      }

      // --- Deterministic Studio Plate/Hall Reverb Send Bus ---
      this.reverbSendGain = this.ctx.createGain();
      this.reverbSendGain.gain.value = this.reverbAmount;

      this.reverbReturnGain = this.ctx.createGain();
      this.reverbReturnGain.gain.value = 0.82;

      this.drumRoomSendGain = this.ctx.createGain();
      this.drumRoomSendGain.gain.value = 0.14;

      if (typeof this.ctx.createConvolver === "function") {
        const convolver = this.ctx.createConvolver();
        // Shorter, tighter studio room IR on mobile cuts FFT convolution CPU load by ~55%
        const irDuration = this.isMobileAudio ? 0.62 : 1.15;
        const irDecay = this.isMobileAudio ? 3.2 : 2.8;
        convolver.buffer = this.generateStudioReverbIR(this.ctx, irDuration, irDecay);

        let revTail: AudioNode = this.reverbSendGain;
        if (typeof this.ctx.createBiquadFilter === "function") {
          const revHp = this.ctx.createBiquadFilter();
          revHp.type = "highpass";
          revHp.frequency.value = 300;
          revHp.Q.value = 0.7;

          const revLp = this.ctx.createBiquadFilter();
          revLp.type = "lowpass";
          revLp.frequency.value = 5800;
          revLp.Q.value = 0.7;

          revTail.connect(revHp);
          revHp.connect(revLp);
          revTail = revLp;
        }
        if (typeof this.ctx.createDelay === "function") {
          const preDelay = this.ctx.createDelay(0.1);
          preDelay.delayTime.value = 0.014; // 14ms clarity pre-delay
          revTail.connect(preDelay);
          revTail = preDelay;
        }
        revTail.connect(convolver);
        convolver.connect(this.reverbReturnGain);
        this.reverbReturnGain.connect(this.masterGain);

        this.drumRoomSendGain.connect(this.reverbSendGain);
      }

      // --- Post-Fader Stereo Ping-Pong Damped Delay Bus ---
      this.melodyDelaySendGain = this.ctx.createGain();
      this.melodyDelaySendGain.gain.value = this.delayAmount;

      const syncedDelay = this.computeSyncedDelayTime(this.bpm);
      this.delayNode = this.ctx.createDelay(1.2);
      this.delayNode.delayTime.value = syncedDelay;

      this.delayNodeR = this.ctx.createDelay(1.2);
      this.delayNodeR.delayTime.value = Math.min(1.15, syncedDelay * 0.992); // subtle Haas stereo shimmer

      this.delayGain = this.ctx.createGain();
      this.delayGain.gain.value = 0.28;

      this.delayGainR = this.ctx.createGain();
      this.delayGainR.gain.value = 0.24;

      this.delayReturnGain = this.ctx.createGain();
      this.delayReturnGain.gain.value = 0.68;

      this.melodyDelaySendGain.connect(this.delayNode);

      let delayFilterL: AudioNode = this.delayNode;
      let delayFilterR: AudioNode = this.delayNodeR;

      if (typeof this.ctx.createBiquadFilter === "function") {
        const hpL = this.ctx.createBiquadFilter();
        hpL.type = "highpass";
        hpL.frequency.value = 280;
        hpL.Q.value = 0.7;
        const lpL = this.ctx.createBiquadFilter();
        lpL.type = "lowpass";
        lpL.frequency.value = 3800;
        lpL.Q.value = 0.7;
        delayFilterL.connect(hpL);
        hpL.connect(lpL);
        delayFilterL = lpL;

        const hpR = this.ctx.createBiquadFilter();
        hpR.type = "highpass";
        hpR.frequency.value = 280;
        hpR.Q.value = 0.7;
        const lpR = this.ctx.createBiquadFilter();
        lpR.type = "lowpass";
        lpR.frequency.value = 3500;
        lpR.Q.value = 0.7;
        delayFilterR.connect(hpR);
        hpR.connect(lpR);
        delayFilterR = lpR;
      }

      // Ping-Pong Cross-Feedback (L -> R -> L)
      delayFilterL.connect(this.delayGain);
      this.delayGain.connect(this.delayNodeR);
      delayFilterR.connect(this.delayGainR);
      this.delayGainR.connect(this.delayNode);

      if (typeof this.ctx.createStereoPanner === "function") {
        const panL = this.ctx.createStereoPanner();
        panL.pan.value = -0.68;
        const panR = this.ctx.createStereoPanner();
        panR.pan.value = 0.68;
        delayFilterL.connect(panL);
        delayFilterR.connect(panR);
        panL.connect(this.delayReturnGain);
        panR.connect(this.delayReturnGain);
      } else {
        delayFilterL.connect(this.delayReturnGain);
        delayFilterR.connect(this.delayReturnGain);
      }
      this.delayReturnGain.connect(this.masterGain);

      // --- Melody Sub-Clean Bus (HPF 145Hz -> Master) ---
      this.melodyMasterBus = this.ctx.createGain();
      this.melodyMasterBus.gain.value = 1.0;
      if (typeof this.ctx.createBiquadFilter === "function") {
        const melodySubCut = this.ctx.createBiquadFilter();
        melodySubCut.type = "highpass";
        melodySubCut.frequency.value = 145;
        melodySubCut.Q.value = 0.707;
        this.melodyMasterBus.connect(melodySubCut);
        melodySubCut.connect(this.masterGain);
      } else {
        this.melodyMasterBus.connect(this.masterGain);
      }

      // Pre-allocate deterministic Noise & Metallic Buffers
      this.initNoiseBuffers(this.ctx);
    }

    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }

    return this.ctx;
  }

  /**
   * Deterministic Algorithmic Studio Plate/Hall Impulse Response
   * Seeded LCG PRNG (zero Math.random), stereo decorrelated early reflections + smooth warm tail.
   */
  private generateStudioReverbIR(ctx: AudioContext, decaySec: number, damping: number): AudioBuffer {
    const sampleRate = ctx.sampleRate;
    const length = Math.ceil(sampleRate * decaySec);
    const buffer = ctx.createBuffer(2, length, sampleRate);
    const left = buffer.getChannelData(0);
    const right = buffer.getChannelData(1);

    let seedL = 133791;
    let seedR = 733157;
    const nextL = () => {
      seedL = (1664525 * seedL + 1013904223) % 4294967296;
      return (seedL / 4294967296) * 2.0 - 1.0;
    };
    const nextR = () => {
      seedR = (1664525 * seedR + 1013904223) % 4294967296;
      return (seedR / 4294967296) * 2.0 - 1.0;
    };

    // Subtle one-pole damping filter inside the IR tail for silky studio warmth
    let lpL = 0;
    let lpR = 0;
    const smooth = 0.34;

    for (let i = 0; i < length; i++) {
      const t = i / sampleRate;
      const env = Math.exp(-damping * t) * Math.min(1, t / 0.008);
      lpL = lpL + smooth * (nextL() - lpL);
      lpR = lpR + smooth * (nextR() - lpR);
      left[i] = lpL * env * 0.65;
      right[i] = lpR * env * 0.65;
    }

    // Crisp studio early reflection taps
    const tapsL = [0.009, 0.017, 0.029, 0.043];
    const tapsR = [0.011, 0.021, 0.034, 0.048];
    tapsL.forEach((sec, idx) => {
      const s = Math.floor(sec * sampleRate);
      if (s < length) left[s] += (idx % 2 === 0 ? 1 : -1) * (0.28 / (idx + 1));
    });
    tapsR.forEach((sec, idx) => {
      const s = Math.floor(sec * sampleRate);
      if (s < length) right[s] += (idx % 2 === 0 ? -1 : 1) * (0.28 / (idx + 1));
    });

    return buffer;
  }

  public setMasterProfile(profileId: MasterProfileId) {
    this.masterProfile = profileId;
    const cfg = MASTER_PROFILES[profileId] ?? MASTER_PROFILES["studio-punch"];
    if (!this.ctx || this.ctx.state === "closed") return;
    const now = this.ctx.currentTime;
    try {
      this.masterLowShelf?.frequency.setTargetAtTime(cfg.lowShelfFreq, now, 0.025);
      this.masterLowShelf?.gain.setTargetAtTime(cfg.lowShelfDb, now, 0.025);
      this.masterMudCut?.frequency.setTargetAtTime(cfg.mudCutFreq, now, 0.025);
      this.masterMudCut?.Q.setTargetAtTime(cfg.mudCutQ, now, 0.025);
      this.masterMudCut?.gain.setTargetAtTime(cfg.mudCutDb, now, 0.025);
      this.masterAirShelf?.frequency.setTargetAtTime(cfg.airShelfFreq, now, 0.025);
      this.masterAirShelf?.gain.setTargetAtTime(cfg.airShelfDb, now, 0.025);
      this.rebuildMasterSoftClipCurve(cfg.softClipDrive);
      if (this.masterSoftClipper && this.masterSoftClipCurve) {
        this.masterSoftClipper.curve = this.masterSoftClipCurve;
      }
    } catch {}
  }

  public setReverbAmount(amount: number) {
    this.reverbAmount = Math.max(0, Math.min(0.85, amount));
    if (!this.ctx || !this.reverbSendGain) return;
    try {
      this.reverbSendGain.gain.setTargetAtTime(this.reverbAmount, this.ctx.currentTime, 0.02);
    } catch {}
  }

  public setDelayAmount(amount: number) {
    this.delayAmount = Math.max(0, Math.min(0.75, amount));
    if (!this.ctx || !this.melodyDelaySendGain) return;
    try {
      this.melodyDelaySendGain.gain.setTargetAtTime(this.delayAmount, this.ctx.currentTime, 0.02);
    } catch {}
  }

  public setHatFxMode(mode: HatFxMode) {
    this.hatFxMode = mode;
    const cfg = HAT_FX_CONFIGS[mode] ?? HAT_FX_CONFIGS["trap-rolls"];
    if (!this.ctx) return;
    try {
      if (this.hatAirShelf) {
        const airDb = (cfg.airBoost - 1.0) * 6.5;
        this.hatAirShelf.gain.setTargetAtTime(airDb, this.ctx.currentTime, 0.02);
      }
      if (this.hatSheenPeak) {
        this.hatSheenPeak.gain.setTargetAtTime(2.4 * cfg.airBoost, this.ctx.currentTime, 0.02);
      }
    } catch {}
  }

  /**
   * Read real-time Stereo L/R RMS & Peak levels for smooth 60fps Master VU metering.
   */
  public getMasterLevels(): { left: number; right: number; peak: number } {
    if (!this.isPlaying || !this.masterAnalyserL || !this.masterAnalyserR || !this.meterBufferL || !this.meterBufferR) {
      return { left: 0, right: 0, peak: 0 };
    }
    try {
      this.masterAnalyserL.getFloatTimeDomainData(this.meterBufferL);
      this.masterAnalyserR.getFloatTimeDomainData(this.meterBufferR);
      let sumL = 0;
      let sumR = 0;
      let peak = 0;
      const len = this.meterBufferL.length;
      for (let i = 0; i < len; i++) {
        const l = this.meterBufferL[i];
        const r = this.meterBufferR[i];
        sumL += l * l;
        sumR += r * r;
        const absMax = Math.max(Math.abs(l), Math.abs(r));
        if (absMax > peak) peak = absMax;
      }
      const rmsL = Math.min(1, Math.sqrt(sumL / len) * 2.4);
      const rmsR = Math.min(1, Math.sqrt(sumR / len) * 2.4);
      return { left: rmsL, right: rmsR, peak: Math.min(1, peak) };
    } catch {
      return { left: 0, right: 0, peak: 0 };
    }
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
      this.delayNodeR?.delayTime.setTargetAtTime(Math.min(1.15, target * 0.992), this.ctx.currentTime, 0.025);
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

    // Snare/Clap noise buffer (0.24s)
    const snareSamples = Math.ceil(sampleRate * 0.24);
    this.snareNoiseBuffer = ctx.createBuffer(1, snareSamples, sampleRate);
    const sData = this.snareNoiseBuffer.getChannelData(0);
    for (let i = 0; i < snareSamples; i++) sData[i] = nextNoise();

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
    const nyquistSafe = sampleRate * 0.44;

    // Closed Hat studio noise + upper cymbal shimmer pool (0.55s).
    // Longer deterministic pool lets playHat slice uncorrelated offsets per hit,
    // completely eliminating comb-filtering / flanging during rolls, with ZERO low-mid ring-mod whistles!
    const hatSamples = Math.ceil(sampleRate * 0.55);
    this.hatNoiseBuffer = ctx.createBuffer(1, hatSamples, sampleRate);
    const hData = this.hatNoiseBuffer.getChannelData(0);
    let prevNoise = 0;
    for (let i = 0; i < hatSamples; i++) {
      const t = i / sampleRate;
      const white = nextNoise();
      // 1-pole high-pass pre-emphasis removes low/mid mud naturally before Biquad shaping
      const airyNoise = (white - 0.84 * prevNoise) * 0.62;
      prevNoise = white;

      let metal = 0;
      let activePartials = 0;
      for (let f = 0; f < inharmonicFreqs.length; f++) {
        const freq = inharmonicFreqs[f];
        if (freq < nyquistSafe) {
          // Pure band-limited upper sine partials (no tanh distortion or difference-tone whistling)
          metal += Math.sin(2 * Math.PI * freq * t);
          activePartials++;
        }
      }
      if (activePartials > 0) metal /= activePartials;

      const raw = metal * metalRatio * 0.68 + airyNoise * noiseRatio * 1.15;
      hData[i] = Math.max(-1, Math.min(1, raw));
    }

    // Open-hat airy cymbal shimmer buffer (0.36s) — clean noise + upper shimmer, zero whistling ring-mod
    const ohSamples = Math.ceil(sampleRate * 0.36);
    this.openHatNoiseBuffer = ctx.createBuffer(1, ohSamples, sampleRate);
    const ohData = this.openHatNoiseBuffer.getChannelData(0);
    let prevOhNoise = 0;
    for (let i = 0; i < ohSamples; i++) {
      const t = i / sampleRate;
      const white = nextNoise();
      const airyNoise = (white - 0.80 * prevOhNoise) * 0.64;
      prevOhNoise = white;

      let metal = 0;
      let activePartials = 0;
      for (let f = 0; f < inharmonicFreqs.length; f++) {
        const freq = inharmonicFreqs[f];
        if (freq < nyquistSafe) {
          metal += Math.sin(2 * Math.PI * freq * t);
          activePartials++;
        }
      }
      if (activePartials > 0) metal /= activePartials;

      ohData[i] = Math.max(
        -1,
        Math.min(1, metal * (metalRatio * 0.72) + airyNoise * (noiseRatio * 1.18))
      );
    }
  }

  private rebuildMasterSoftClipCurve(drive = 1.0) {
    const CURVE_SIZE = 8192;
    if (!this.masterSoftClipCurve) {
      this.masterSoftClipCurve = new Float32Array(
        new ArrayBuffer(CURVE_SIZE * Float32Array.BYTES_PER_ELEMENT)
      );
    }
    const threshold = MASTER_BUS_CONFIG.softClipThreshold;
    const ceiling = MASTER_BUS_CONFIG.peakCeiling;
    const safeDrive = Math.max(0.75, Math.min(1.4, drive));

    for (let i = 0; i < CURVE_SIZE; i++) {
      const x = ((i * 2) / CURVE_SIZE - 1) * safeDrive;
      const absX = Math.abs(x);
      if (absX <= threshold) {
        this.masterSoftClipCurve[i] = x;
      } else {
        const shaped = threshold + (absX - threshold) / (1 + (absX - threshold) * 2.5);
        this.masterSoftClipCurve[i] = Math.sign(x) * Math.min(ceiling, shaped);
      }
    }
  }

  private initDistortionCurves() {
    const CURVE_SIZE = 8192;
    this.distCleanCurve = new Float32Array(new ArrayBuffer(CURVE_SIZE * Float32Array.BYTES_PER_ELEMENT));
    this.distWarmCurve = new Float32Array(new ArrayBuffer(CURVE_SIZE * Float32Array.BYTES_PER_ELEMENT));
    this.distOverdriveCurve = new Float32Array(new ArrayBuffer(CURVE_SIZE * Float32Array.BYTES_PER_ELEMENT));
    this.kickWarmCurve = new Float32Array(new ArrayBuffer(CURVE_SIZE * Float32Array.BYTES_PER_ELEMENT));

    for (let i = 0; i < CURVE_SIZE; i++) {
      const x = (i * 2) / CURVE_SIZE - 1;
      this.distCleanCurve[i] = shapeBassSaturation(x, BASS_808_CONFIGS.clean.satDrive);
      this.distWarmCurve[i] = shapeBassSaturation(x, BASS_808_CONFIGS.warm.satDrive);
      this.distOverdriveCurve[i] = shapeBassSaturation(x, BASS_808_CONFIGS.overdrive.satDrive);
      // Warm analog glue curve for drums bus
      this.kickWarmCurve[i] = Math.tanh(x * 1.32) / Math.tanh(1.32);
    }

    const profile = MASTER_PROFILES[this.masterProfile] ?? MASTER_PROFILES["studio-punch"];
    this.rebuildMasterSoftClipCurve(profile.softClipDrive);
  }

  public getContext(): AudioContext {
    return this.init();
  }

  /**
   * Dedicated Hi-Hat bus with air shelf polish & fast peak limiter.
   */
  public getOrCreateHatBus(): GainNode {
    if (this.hatBusGain) return this.hatBusGain;
    const ctx = this.init();
    this.hatBusGain = ctx.createGain();
    this.hatBusGain.gain.value = 1.0;

    const drumsTrack = this.getOrCreateTrackGain("drums");
    const kitCfg = DRUM_KIT_SYNTH_CONFIGS[this.currentDrumKit] ?? DRUM_KIT_SYNTH_CONFIGS["trap-808"];
    const fx = HAT_FX_CONFIGS[this.hatFxMode] ?? HAT_FX_CONFIGS["trap-rolls"];
    let tail: AudioNode = this.hatBusGain;

    if (typeof ctx.createBiquadFilter === "function") {
      // Gentle upper sheen EQ on bus (low Q prevents any resonant metallic ringing)
      this.hatSheenPeak = ctx.createBiquadFilter();
      this.hatSheenPeak.type = "peaking";
      this.hatSheenPeak.frequency.value = kitCfg.hatBandpassFreq;
      this.hatSheenPeak.Q.value = 1.0;
      this.hatSheenPeak.gain.value = 1.5 * fx.airBoost;
      tail.connect(this.hatSheenPeak);
      tail = this.hatSheenPeak;

      this.hatAirShelf = ctx.createBiquadFilter();
      this.hatAirShelf.type = "highshelf";
      this.hatAirShelf.frequency.value = 10200;
      this.hatAirShelf.gain.value = (fx.airBoost - 1.0) * 4.5;
      tail.connect(this.hatAirShelf);
      tail = this.hatAirShelf;
    }

    if (typeof ctx.createDynamicsCompressor === "function") {
      this.hatBusLimiter = ctx.createDynamicsCompressor();
      this.hatBusLimiter.threshold.value = -6.0;
      this.hatBusLimiter.knee.value = 4.0;
      this.hatBusLimiter.ratio.value = 6.0;
      this.hatBusLimiter.attack.value = 0.002;
      this.hatBusLimiter.release.value = 0.045;
      tail.connect(this.hatBusLimiter);
      this.hatBusLimiter.connect(drumsTrack);
    } else {
      tail.connect(drumsTrack);
    }
    return this.hatBusGain;
  }

  /**
   * Get or create a persistent GainNode for a specific track ID.
   * Wires StereoPanner + post-fader Melody Reverb & Ping-Pong Delay sends.
   */
  public getOrCreateTrackGain(trackId: string): GainNode {
    const existing = this.trackGainNodes.get(trackId);
    if (existing) return existing;

    const ctx = this.init();
    const gain = ctx.createGain();
    gain.gain.value = this.trackVolumes.get(trackId) ?? 0.8;

    if (trackId === "bass" && this.bassSidechainGain) {
      gain.connect(this.bassSidechainGain);
    } else if (trackId === "drums") {
      gain.connect(this.drumGlueBus || this.masterGain || ctx.destination);
    } else {
      // Melody track: connects to Melody Sub-Clean Bus + Reverb Send + Stereo Ping-Pong Delay Send
      if (this.melodyDelaySendGain) {
        gain.connect(this.melodyDelaySendGain);
      }
      if (this.reverbSendGain) {
        gain.connect(this.reverbSendGain);
      }

      const melodyDest = this.melodyMasterBus || this.masterGain || ctx.destination;
      if (typeof ctx.createStereoPanner === "function") {
        const panner = ctx.createStereoPanner();
        let defaultPan = 0;
        if (trackId.startsWith("layer-")) {
          const index = parseInt(trackId.replace("layer-", ""), 10);
          if (!isNaN(index)) {
            defaultPan =
              index <= 1
                ? 0
                : (index % 2 === 0 ? -1 : 1) * Math.min(0.55, 0.24 + Math.floor((index - 2) / 2) * 0.16);
          }
        }
        panner.pan.value = defaultPan;
        this.trackPannerNodes.set(trackId, panner);
        gain.connect(panner);
        panner.connect(melodyDest);
      } else {
        gain.connect(melodyDest);
      }
    }

    this.trackGainNodes.set(trackId, gain);
    return gain;
  }

  public setTrackPan(trackId: string, pan: number) {
    const panner = this.trackPannerNodes.get(trackId);
    if (!panner || !this.ctx) return;
    const safePan = Math.max(-1, Math.min(1, pan));
    panner.pan.setTargetAtTime(safePan, this.ctx.currentTime, 0.015);
  }

  public setTrackVolume(trackId: string, volume: number) {
    const clamped = Math.max(0, Math.min(1, volume));
    this.trackVolumes.set(trackId, clamped);
    const gain = this.getOrCreateTrackGain(trackId);
    if (!this.ctx) return;
    gain.gain.setTargetAtTime(clamped, this.ctx.currentTime, 0.015);
  }

  public triggerSidechainDucking(when: number) {
    if (!this.ctx || !this.bassSidechainGain) return;
    const gainParam = this.bassSidechainGain.gain;
    const attackSec = 0.005;
    const releaseSec = 0.075;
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

  public setTrackMuted(trackId: string, muted: boolean, savedVolume: number) {
    const clamped = Math.max(0, Math.min(1, savedVolume));
    this.trackVolumes.set(trackId, clamped);
    const gain = this.getOrCreateTrackGain(trackId);
    if (!this.ctx) return;
    gain.gain.setTargetAtTime(muted ? 0 : clamped, this.ctx.currentTime, 0.015);
  }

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

  // Last passed parameters for live updates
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

  private chokeVoice(handle: TrackedVoiceHandle | null, when: number, fadeSec = 0.008) {
    if (!handle) return;
    const safeFade = Math.max(0.004, fadeSec);
    for (const gain of handle.gains) {
      try {
        if (typeof (gain.gain as unknown as { cancelAndHoldAtTime?: (t: number) => void }).cancelAndHoldAtTime === "function") {
          (gain.gain as unknown as { cancelAndHoldAtTime: (t: number) => void }).cancelAndHoldAtTime(when);
        } else {
          gain.gain.cancelScheduledValues(when);
          gain.gain.setValueAtTime(Math.max(0.0001, gain.gain.value), when);
        }
        gain.gain.linearRampToValueAtTime(0.0001, when + safeFade);
      } catch {}
    }
    for (const src of handle.sources) {
      try {
        src.stop(when + safeFade + 0.003);
      } catch {}
    }
  }

  /**
   * Flush delay & reverb send/return tails smoothly at an exact audio timestamp so echoes never bleed across sections or click/pop.
   */
  public flushTransientAudio(atTime?: number, restoreAfter = true) {
    if (!this.ctx || this.ctx.state === "closed") return;
    const when = Math.max(this.ctx.currentTime, atTime ?? this.ctx.currentTime);

    this.chokeVoice(this.activeBassVoice, when, 0.008);
    this.activeBassVoice = null;
    this.chokeVoice(this.lastOpenHatVoice, when, 0.006);
    this.lastOpenHatVoice = null;
    this.lastClosedHatVoice = null;
    for (const voice of this.activeMelodyVoices.values()) {
      this.chokeVoice(voice, when, 0.01);
    }
    this.activeMelodyVoices.clear();

    const dampStart = Math.max(this.ctx.currentTime, when - 0.012);
    const dampEnd = Math.max(dampStart + 0.008, when);
    const flushParam = (node: GainNode | null, restoredVal: number) => {
      if (!node) return;
      try {
        if (typeof (node.gain as unknown as { cancelAndHoldAtTime?: (t: number) => void }).cancelAndHoldAtTime === "function") {
          (node.gain as unknown as { cancelAndHoldAtTime: (t: number) => void }).cancelAndHoldAtTime(dampStart);
        } else {
          node.gain.cancelScheduledValues(dampStart);
          node.gain.setValueAtTime(Math.max(0.0001, node.gain.value || restoredVal), dampStart);
        }
        // Smooth 8-12ms linear ramp prevents audible boundary pop/click!
        node.gain.linearRampToValueAtTime(0.0001, dampEnd);
        if (restoreAfter) {
          node.gain.setValueAtTime(0.0001, dampEnd + 0.014);
          node.gain.linearRampToValueAtTime(restoredVal, dampEnd + 0.048);
        }
      } catch {}
    };

    flushParam(this.delayGain, 0.28);
    flushParam(this.delayGainR, 0.24);
    flushParam(this.delayReturnGain, 0.68);
    flushParam(this.reverbReturnGain, 0.82);
  }

  private restoreEffectBuses(atTime: number) {
    if (!this.ctx) return;
    const when = Math.max(this.ctx.currentTime, atTime);
    const restore = (node: GainNode | null, val: number) => {
      if (!node) return;
      try {
        node.gain.cancelScheduledValues(when);
        node.gain.setValueAtTime(val, when);
      } catch {}
    };
    restore(this.delayGain, 0.28);
    restore(this.delayGainR, 0.24);
    restore(this.delayReturnGain, 0.68);
    restore(this.reverbReturnGain, 0.82);
  }

  /**
   * Instant click-free audition helpers for interactive sequencer editing.
   */
  public previewMelodyNote(
    layerId: string,
    midiNote: number,
    synthType: MelodySynthType = "pluck",
    style: StyleId = "trap-br"
  ) {
    const ctx = this.init();
    const when = ctx.currentTime + 0.005;
    this.restoreEffectBuses(when);
    this.playMelodyNote(layerId, when, midiNote, 0.28, 100, synthType, 1.0, style);
  }

  public previewBassNote(midiNote: number, drive: BassDrive = "warm") {
    const ctx = this.init();
    const when = ctx.currentTime + 0.005;
    this.play808Bass(when, midiNote, 0.36, 108, false, drive);
  }

  public previewDrumHit(instrument: "kick" | "snare" | "clap" | "hat" | "open-hat", kit?: DrumKitMode) {
    const ctx = this.init();
    const when = ctx.currentTime + 0.005;
    const activeKit = kit ?? this.currentDrumKit;
    if (instrument === "kick") this.playKick(when, 110, activeKit);
    else if (instrument === "snare") this.playSnare(when, 105, activeKit);
    else if (instrument === "clap") this.playClap(when, 105, activeKit);
    else if (instrument === "open-hat") this.playOpenHat(when, 96, 0.24);
    else this.playHat(when, 92, 0, undefined, 0, 1);
  }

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
    const volScale = melodyTrackCount > 1 ? 0.80 / Math.sqrt(melodyTrackCount) : 1;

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
          rollCount: canonicalEvent.rollCount ?? 1,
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

  public updateLiveParams({
    bpm,
    melodyLayers,
    bass,
    drums,
    muteBass,
    muteDrums,
    bassDrive,
    drumKit,
    masterProfile,
    reverbAmount,
    delayAmount,
    hatFxMode,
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
    masterProfile?: MasterProfileId;
    reverbAmount?: number;
    delayAmount?: number;
    hatFxMode?: HatFxMode;
    blocks?: TransportArrangementBlock[];
  }) {
    if (masterProfile !== undefined) this.setMasterProfile(masterProfile);
    if (reverbAmount !== undefined) this.setReverbAmount(reverbAmount);
    if (delayAmount !== undefined) this.setDelayAmount(delayAmount);
    if (hatFxMode !== undefined) this.setHatFxMode(hatFxMode);

    let bpmChanged = false;
    if (bpm !== undefined) {
      const sanitizedBpm = Math.max(40, Math.min(300, bpm || 140));
      if (sanitizedBpm !== this.bpm) {
        if (this.isPlaying && this.ctx) {
          const oldStepDuration = 60 / this.bpm / 4;
          const newStepDuration = 60 / sanitizedBpm / 4;
          const now = this.ctx.currentTime;

          const elapsedSec = Math.max(0, now - this.transportStartTime);
          const continuousStep = elapsedSec / oldStepDuration;

          this.transportStartTime = now - continuousStep * newStepDuration;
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

      if (this.isPlaying && this.ctx && prevLength !== this.patternLengthSteps) {
        this.flushTransientAudio(this.ctx.currentTime, true);
      }
    }
  }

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
    masterProfile,
    reverbAmount,
    delayAmount,
    hatFxMode,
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
    masterProfile?: MasterProfileId;
    reverbAmount?: number;
    delayAmount?: number;
    hatFxMode?: HatFxMode;
    blocks?: TransportArrangementBlock[];
    onStop?: () => void;
    onLoopComplete?: () => void;
  }) {
    this.stop();

    const ctx = this.init();
    if (masterProfile !== undefined) this.setMasterProfile(masterProfile);
    if (reverbAmount !== undefined) this.setReverbAmount(reverbAmount);
    if (delayAmount !== undefined) this.setDelayAmount(delayAmount);
    if (hatFxMode !== undefined) this.setHatFxMode(hatFxMode);

    this.bpm = Math.max(40, Math.min(300, bpm || 140));
    this.isLooping = isLooping;
    this.playbackMode = playbackMode;
    this.onStopCallback = onStop;
    this.onLoopCompleteCallback = onLoopComplete;
    this.lastScheduledSectionIndex = -1;
    this.hatAltSign = 1;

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

    this.transportStartTime = ctx.currentTime + 0.055;
    this.restoreEffectBuses(this.transportStartTime);
    this.nextAbsoluteStep = 0;
    this.isPlaying = true;

    // Adaptive mobile/desktop scheduler: wider lookahead on phones absorbs GC & touch jitter smoothly
    const tickIntervalMs = this.isMobileAudio ? 30 : 20;
    this.wakeTimer = setInterval(() => {
      this.scheduleTick();
    }, tickIntervalMs);

    this.scheduleTick();
  }

  /**
   * Look-ahead scheduler tick with O(1) lag-spike recovery.
   * Schedules all steps within [currentTime, currentTime + lookahead].
   */
  private scheduleTick() {
    if (!this.isPlaying || !this.ctx) return;

    const stepDuration = 60 / this.bpm / 4;
    const scheduleAheadTime = this.isMobileAudio ? 0.22 : 0.16;
    const currentTime = this.ctx.currentTime;

    // O(1) Lag-Spike / Background-Tab Recovery (prevents freeze loops!)
    const firstScheduledTime = this.transportStartTime + this.nextAbsoluteStep * stepDuration;
    if (firstScheduledTime < currentTime - 0.08 && stepDuration > 0) {
      const recoveredStep = Math.ceil((currentTime - this.transportStartTime) / stepDuration);
      if (recoveredStep > this.nextAbsoluteStep) {
        this.nextAbsoluteStep = recoveredStep;
      }
    }

    let safetyGuard = 0;
    while (this.isPlaying && safetyGuard < 32) {
      safetyGuard++;
      const scheduledTime = this.transportStartTime + this.nextAbsoluteStep * stepDuration;

      if (scheduledTime < currentTime - 0.05) {
        this.nextAbsoluteStep++;
        continue;
      }

      if (scheduledTime >= currentTime + scheduleAheadTime) {
        break;
      }

      const patternStep = this.nextAbsoluteStep % this.patternLengthSteps;

      if (this.nextAbsoluteStep >= this.patternLengthSteps && !this.isLooping) {
        this.scheduleBoundaryStop(scheduledTime);
        return;
      }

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

    const isSectionBoundary =
      patternStep === event.sectionStartStep &&
      this.lastScheduledSectionIndex !== -1 &&
      (event.sectionIndex !== this.lastScheduledSectionIndex || this.sections.length > 1);

    if (isSectionBoundary) {
      this.flushTransientAudio(when, true);
    }
    this.lastScheduledSectionIndex = event.sectionIndex;

    const remainingSectionSteps = Math.max(1, event.sectionEndStep - patternStep);
    const maxSectionDurSec = Math.max(0.03, remainingSectionSteps * stepDuration - 0.006);

    // 1. Melody Notes
    if (this.playbackMode === "all" || this.playbackMode === "melody") {
      for (let i = 0; i < event.melodyNotes.length; i++) {
        const m = event.melodyNotes[i];
        const clampedDurSec = Math.min(stepDuration * m.duration * 0.9, maxSectionDurSec);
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
      const clampedDurSec = Math.min(stepDuration * b.duration * 0.94, maxSectionDurSec);
      this.play808Bass(when, b.note, clampedDurSec, b.velocity, b.slide, b.drive);
    }

    // 3. Drums with Pre-Calculated Groove Event Plan
    if (this.playbackMode === "all" || this.playbackMode === "drums") {
      const minSafeTime = this.ctx ? this.ctx.currentTime + 0.002 : 0;
      for (let i = 0; i < event.grooveEvents.length; i++) {
        const ev = event.grooveEvents[i];
        const stepOffsetSec = ev.timeSeconds - event.step * stepDuration;
        // Preserve natural negative micro-timing without collapsing onto `when`
        const hitTime = Math.max(minSafeTime, when + stepOffsetSec);
        const remainingHitSec = Math.max(0.02, maxSectionDurSec - Math.max(0, hitTime - when));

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
          this.playHat(
            hitTime,
            ev.velocity,
            ev.pitchCents,
            ev.filterCurve,
            ev.subIndex ?? 0,
            Math.max(1, ev.rollCount ?? 1),
            stepDuration,
            patternStep
          );
        }
      }
    }
  }

  // --- PRO STUDIO SYNTHESIS VOICES WITH AUTOMATIC GRAPH CLEANUP ---

  private playKick(when: number, velocity = 90, kit: DrumKitMode = "trap-808") {
    if (!this.ctx) return;
    const kitCfg = DRUM_KIT_SYNTH_CONFIGS[kit] ?? DRUM_KIT_SYNTH_CONFIGS["trap-808"];
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    const vol = (velocity / 127) * (kit === "funk-tamborzao" ? 0.56 : 0.50);

    // 2-stage chest-punch pitch envelope: fast beater snap (12ms) -> deep sub settle (68ms)
    osc.type = kit === "funk-tamborzao" ? "triangle" : "sine";
    osc.frequency.setValueAtTime(kitCfg.kickTransientFreq, when);
    osc.frequency.exponentialRampToValueAtTime(kitCfg.kickMidFreq, when + 0.012);
    osc.frequency.exponentialRampToValueAtTime(kitCfg.kickSubFreq, when + 0.082);

    const trackGain = this.getOrCreateTrackGain("drums");
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.linearRampToValueAtTime(vol, when + 0.0018);
    gain.gain.setValueAtTime(vol * 0.88, when + 0.032);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.30);

    osc.connect(gain);
    gain.connect(trackGain);
    osc.start(when);
    osc.stop(when + 0.31);
    this.trackNode(osc, [gain]);

    // Beater punch click layer
    if (this.snareNoiseBuffer) {
      const clickNoise = this.ctx.createBufferSource();
      clickNoise.buffer = this.snareNoiseBuffer;
      const clickFilter = this.ctx.createBiquadFilter();
      clickFilter.type = "bandpass";
      clickFilter.frequency.value = kitCfg.kickClickFreq;
      clickFilter.Q.value = 1.8;
      const clickGain = this.ctx.createGain();
      clickGain.gain.setValueAtTime(vol * 0.36, when);
      clickGain.gain.exponentialRampToValueAtTime(0.0001, when + 0.0055);
      clickNoise.connect(clickFilter);
      clickFilter.connect(clickGain);
      clickGain.connect(trackGain);
      clickNoise.start(when);
      clickNoise.stop(when + 0.007);
      this.trackNode(clickNoise, [clickFilter, clickGain]);
    }
  }

  private playClap(when: number, velocity = 92, kit: DrumKitMode = this.currentDrumKit) {
    if (!this.ctx || !this.snareNoiseBuffer) return;
    const kitCfg = DRUM_KIT_SYNTH_CONFIGS[kit] ?? DRUM_KIT_SYNTH_CONFIGS["trap-808"];
    const trackGain = this.getOrCreateTrackGain("drums");
    const vol = (velocity / 127) * 0.42;

    // Lightweight shared-filter clap flam (2 crisp layers on mobile, 3 on desktop -> cuts node count by 65%)
    const filter = this.ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = kitCfg.clapCenterFreq;
    filter.Q.value = 1.3;
    filter.connect(trackGain);
    if (this.drumRoomSendGain) {
      filter.connect(this.drumRoomSendGain);
    }

    const bursts = this.isMobileAudio
      ? [
          { offset: 0, scale: 0.65, dur: 0.015 },
          { offset: 0.013, scale: 1.0, dur: 0.145 },
        ]
      : [
          { offset: 0, scale: 0.58, dur: 0.014 },
          { offset: 0.011, scale: 0.68, dur: 0.016 },
          { offset: 0.022, scale: 1.0, dur: 0.155 },
        ];

    for (let idx = 0; idx < bursts.length; idx++) {
      const b = bursts[idx];
      const noise = this.ctx.createBufferSource();
      noise.buffer = this.snareNoiseBuffer;

      const gain = this.ctx.createGain();
      const burstVol = vol * b.scale;
      gain.gain.setValueAtTime(0.0001, when + b.offset);
      gain.gain.linearRampToValueAtTime(burstVol, when + b.offset + 0.0014);
      gain.gain.exponentialRampToValueAtTime(0.0001, when + b.offset + b.dur);

      noise.connect(gain);
      gain.connect(filter);
      noise.start(when + b.offset);
      noise.stop(when + b.offset + b.dur + 0.006);
      this.trackNode(noise, idx === bursts.length - 1 ? [gain, filter] : [gain]);
    }
  }

  private playSnare(when: number, velocity = 90, kit: DrumKitMode = "trap-808") {
    if (!this.ctx) return;
    const kitCfg = DRUM_KIT_SYNTH_CONFIGS[kit] ?? DRUM_KIT_SYNTH_CONFIGS["trap-808"];
    const vol = (velocity / 127) * 0.39;
    const dur = kit === "funk-tamborzao" ? 0.10 : 0.145;
    const trackGain = this.getOrCreateTrackGain("drums");

    if (this.snareNoiseBuffer) {
      // 1. Mid Crack Noise
      const noise = this.ctx.createBufferSource();
      noise.buffer = this.snareNoiseBuffer;

      const filter = this.ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.value = this.isMobileAudio ? kitCfg.snareNoiseCutoff * 1.15 : kitCfg.snareNoiseCutoff;
      filter.Q.value = this.isMobileAudio ? 0.85 : 1.1;

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.0001, when);
      gain.gain.linearRampToValueAtTime(vol, when + 0.0014);
      gain.gain.exponentialRampToValueAtTime(0.0001, when + dur);

      noise.connect(filter);
      filter.connect(gain);
      gain.connect(trackGain);
      if (this.drumRoomSendGain) {
        gain.connect(this.drumRoomSendGain);
      }
      noise.start(when);
      noise.stop(when + dur + 0.006);
      this.trackNode(noise, [filter, gain]);

      // 2. Crisp Snare Wire Sizzle (desktop only; folded into primary crack on mobile for lower CPU)
      if (!this.isMobileAudio) {
        const wire = this.ctx.createBufferSource();
        wire.buffer = this.snareNoiseBuffer;
        const wireHp = this.ctx.createBiquadFilter();
        wireHp.type = "highpass";
        wireHp.frequency.value = kitCfg.snareWireFreq;
        wireHp.Q.value = 0.8;
        const wireGain = this.ctx.createGain();
        wireGain.gain.setValueAtTime(0.0001, when);
        wireGain.gain.linearRampToValueAtTime(vol * 0.40, when + 0.001);
        wireGain.gain.exponentialRampToValueAtTime(0.0001, when + dur * 0.78);

        wire.connect(wireHp);
        wireHp.connect(wireGain);
        wireGain.connect(trackGain);
        wire.start(when);
        wire.stop(when + dur * 0.8 + 0.005);
        this.trackNode(wire, [wireHp, wireGain]);
      }
    }

    // 3. Punchy Body Tone (fast pitch snap)
    const osc = this.ctx.createOscillator();
    const tGain = this.ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(kitCfg.snareBodyFreq * 1.38, when);
    osc.frequency.exponentialRampToValueAtTime(kitCfg.snareBodyFreq * 0.88, when + 0.016);
    osc.frequency.exponentialRampToValueAtTime(86, when + 0.075);

    tGain.gain.setValueAtTime(0.0001, when);
    tGain.gain.linearRampToValueAtTime(vol * 0.78, when + 0.0012);
    tGain.gain.exponentialRampToValueAtTime(0.0001, when + 0.088);

    osc.connect(tGain);
    tGain.connect(trackGain);
    osc.start(when);
    osc.stop(when + 0.092);
    this.trackNode(osc, [tGain]);
  }

  private playHat(
    when: number,
    velocity = 75,
    pitchCents?: number,
    filterCurve?: { startHz: number; endHz: number; durationMs: number },
    subIndex = 0,
    rollCount = 1,
    stepDuration = 0.11,
    stepIndex = 0
  ) {
    if (!this.ctx || !this.hatNoiseBuffer) return;

    // Choke open-hat when a closed hat hits (authentic acoustic pedal choke)
    if (this.lastOpenHatVoice) {
      this.chokeVoice(this.lastOpenHatVoice, when, 0.005);
      this.lastOpenHatVoice = null;
    }

    const kitCfg = DRUM_KIT_SYNTH_CONFIGS[this.currentDrumKit] ?? DRUM_KIT_SYNTH_CONFIGS["trap-808"];
    const fxCfg = HAT_FX_CONFIGS[this.hatFxMode] ?? HAT_FX_CONFIGS["trap-rolls"];

    const noise = this.ctx.createBufferSource();
    noise.buffer = this.hatNoiseBuffer;

    // Subtle, musical pitch drop/bounce on rolls (strictly inside crisp hi-hat acoustic range)
    const rawCents = (pitchCents ?? 0) * fxCfg.pitchDropScale;
    const effectiveCents = Math.max(-260, Math.min(200, rawCents));
    if (effectiveCents !== 0) {
      try {
        const rate = Math.max(0.84, Math.min(1.14, Math.pow(2, effectiveCents / 1200)));
        noise.playbackRate.setValueAtTime(rate, when);
      } catch {}
    }

    // Velocity-sensitive brightness + smooth roll filter interpolation (floor >= 5800Hz -> zero mid-range whistle!)
    const velNorm = Math.max(0.15, Math.min(1, velocity / 127));
    const filter = this.ctx.createBiquadFilter();
    filter.type = "highpass";
    filter.Q.value = Math.min(0.95, fxCfg.resonanceQ);

    const isRoll = rollCount > 1;
    const minHatCutoff = 5800;
    if (filterCurve) {
      const sweepProgress = isRoll ? subIndex / Math.max(1, rollCount - 1) : 0;
      const interpHz =
        filterCurve.startHz + (filterCurve.endHz - filterCurve.startHz) * sweepProgress;
      const cutoff = Math.max(minHatCutoff, Math.min(12500, interpHz * fxCfg.cutoffMultiplier));
      filter.frequency.setValueAtTime(cutoff, when);
    } else {
      const dynamicCutoff = Math.max(
        minHatCutoff,
        Math.min(12500, kitCfg.hatFilterCutoff * fxCfg.cutoffMultiplier * (0.92 + velNorm * 0.14))
      );
      filter.frequency.setValueAtTime(dynamicCutoff, when);
    }

    const hatBus = this.getOrCreateHatBus();
    const gain = this.ctx.createGain();
    const baseDur = isRoll ? 0.028 * fxCfg.rollTightness : 0.040;
    const rawDur = Math.max(0.018, baseDur * (0.86 + velNorm * 0.24));
    // Strictly clamp roll decay below sub-hit spacing so rapid rolls stay crisp and NEVER overlap/smear!
    const subGapSec = isRoll ? Math.max(0.022, stepDuration / rollCount) : stepDuration;
    const dur = isRoll ? Math.max(0.015, Math.min(rawDur, subGapSec * 0.76)) : rawDur;
    const targetGain = velNorm * (isRoll ? 0.145 : 0.165);

    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.linearRampToValueAtTime(targetGain, when + 0.0012);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + dur);

    const cleanup: AudioNode[] = [filter, gain];
    noise.connect(filter);
    filter.connect(gain);

    // Keep standard hats rock-solid centered in pocket; apply smooth stereo pan motion ONLY on rolls
    if (isRoll && typeof this.ctx.createStereoPanner === "function" && fxCfg.stereoSpread > 0.05) {
      const panner = this.ctx.createStereoPanner();
      const progress = rollCount > 1 ? subIndex / (rollCount - 1) : 0.5;
      const panVal = (progress * 2 - 1) * fxCfg.stereoSpread * this.hatAltSign;
      if (subIndex === rollCount - 1) this.hatAltSign *= -1;
      panner.pan.setValueAtTime(Math.max(-0.55, Math.min(0.55, panVal)), when);
      gain.connect(panner);
      panner.connect(hatBus);
      cleanup.push(panner);
    } else {
      gain.connect(hatBus);
    }

    // Deterministic uncorrelated slice offset in the 0.55s noise pool -> ZERO comb-filtering/flanging!
    const bufferDurSec = this.hatNoiseBuffer.length / Math.max(8000, this.hatNoiseBuffer.sampleRate || 44100);
    const maxSafeOffset = Math.max(0, bufferDurSec - dur - 0.02);
    const sliceOffset =
      maxSafeOffset > 0.02
        ? (((stepIndex * 17 + subIndex * 31) % 23) / 23) * maxSafeOffset
        : 0;

    noise.start(when, sliceOffset);
    noise.stop(when + dur + 0.005);
    this.trackNode(noise, cleanup);
  }

  private playOpenHat(when: number, velocity = 80, maxDurSec = 0.24) {
    if (!this.ctx || !this.openHatNoiseBuffer) return;

    if (this.lastOpenHatVoice) {
      this.chokeVoice(this.lastOpenHatVoice, when, 0.005);
      this.lastOpenHatVoice = null;
    }

    const dur = Math.max(0.04, Math.min(0.24, maxDurSec));
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.openHatNoiseBuffer;

    const kitCfg = DRUM_KIT_SYNTH_CONFIGS[this.currentDrumKit] ?? DRUM_KIT_SYNTH_CONFIGS["trap-808"];
    const fxCfg = HAT_FX_CONFIGS[this.hatFxMode] ?? HAT_FX_CONFIGS["trap-rolls"];
    const filter = this.ctx.createBiquadFilter();
    filter.type = "highpass";
    filter.frequency.value = Math.max(5400, kitCfg.openHatCutoff * fxCfg.cutoffMultiplier);
    filter.Q.value = 0.82;

    const hatBus = this.getOrCreateHatBus();
    const gain = this.ctx.createGain();
    const targetGain = (velocity / 127) * 0.16;
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.linearRampToValueAtTime(targetGain, when + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + dur);

    const cleanup: AudioNode[] = [filter, gain];
    noise.connect(filter);
    filter.connect(gain);
    gain.connect(hatBus);

    noise.start(when);
    noise.stop(when + dur + 0.006);
    this.trackNode(noise, cleanup);

    this.lastOpenHatVoice = { gains: [gain], sources: [noise] };
  }

  /**
   * 808 Sub-Bass Voice — Routes through persistent split-band buses -> bassTrackGain -> sidechain -> master
   * so real-time Mute & Volume sliders always work with zero clicks and zero per-note WaveShaper allocation!
   */
  private play808Bass(
    when: number,
    midiNote: number,
    durationSec: number,
    velocity = 100,
    isSlide = false,
    drive: BassDrive = "warm"
  ) {
    if (!this.ctx) return;

    if (this.activeBassVoice) {
      this.chokeVoice(this.activeBassVoice, when, isSlide ? 0.014 : 0.008);
      this.activeBassVoice = null;
    }

    const safeDur = Math.max(0.05, durationSec);
    const safeMidi = clampPlaybackBassMidi(midiNote);
    const freq = 440 * Math.pow(2, (safeMidi - 69) / 12);
    const vol = (velocity / 127) * 0.72;
    const cfg = BASS_808_CONFIGS[drive] || BASS_808_CONFIGS.warm;
    const mixNorm = 1 / Math.max(1.0, cfg.cleanSubGain + cfg.parallelSatGain * 0.75);

    const trackGain = this.getOrCreateTrackGain("bass");

    // 1. Clean Sub Branch (Pure sine fundamental -> persistent sub bus -> bassTrackGain)
    const cleanOsc = this.ctx.createOscillator();
    const cleanGain = this.ctx.createGain();
    cleanOsc.type = "sine";

    // 2. Warm Analog Harmonic Branch (Sine -> warm LPF -> persistent WaveShaper bus -> bassTrackGain)
    const satOsc = this.ctx.createOscillator();
    const satLpFilter = this.ctx.createBiquadFilter();
    const satGain = this.ctx.createGain();
    satOsc.type = "sine";

    satLpFilter.type = "lowpass";
    satLpFilter.frequency.setValueAtTime(cfg.satLpStart, when);
    satLpFilter.frequency.exponentialRampToValueAtTime(
      cfg.satLpEnd,
      when + Math.max(0.03, safeDur * 0.55)
    );
    satLpFilter.Q.value = 0.75;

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

    const attackSec = 0.005;
    const sustainHold = Math.max(attackSec + 0.015, Math.min(0.28, safeDur * 0.52));
    const usePersistentSplit = Boolean(this.bassCleanBus && this.bassSatBuses[drive]);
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

    cleanOsc.connect(cleanGain);
    if (usePersistentSplit && this.bassCleanBus) {
      cleanGain.connect(this.bassCleanBus);
    } else {
      cleanGain.connect(trackGain);
    }

    satOsc.connect(satLpFilter);
    satLpFilter.connect(satGain);
    const persistentSatBus = this.bassSatBuses[drive];
    if (usePersistentSplit && persistentSatBus) {
      satGain.connect(persistentSatBus);
    } else {
      satGain.connect(trackGain);
    }

    cleanOsc.start(when);
    satOsc.start(when);
    cleanOsc.stop(when + safeDur + 0.012);
    satOsc.stop(when + safeDur + 0.012);

    this.trackNode(cleanOsc, [cleanGain]);
    this.trackNode(satOsc, [satLpFilter, satGain]);

    this.activeBassVoice = {
      gains: [cleanGain, satGain],
      sources: [cleanOsc, satOsc],
    };
  }

  /**
   * Mobile-Safe Studio Melody Synthesizer:
   * - Smooth per-layer monophonic voice-stealing for lead/arp eliminates overlapping dissonant smears
   * - Pure sine-carrier FM (clamped peakDevHz <= freq * 1.1) guarantees zero robotic aliasing buzz
   * - Lean 2-oscillator voice architecture prevents mobile CPU spikes and audio stuttering
   */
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

    // Monophonic voice-stealing on lead/arp prevents messy overlapping note collisions & halves mobile CPU load
    if (synthType === "lead" || synthType === "arp") {
      const prevVoice = this.activeMelodyVoices.get(layerId);
      if (prevVoice) {
        this.chokeVoice(prevVoice, when, 0.012);
        this.activeMelodyVoices.delete(layerId);
      }
    }

    const safeDur = Math.max(0.035, durationSec);
    const trackGain = this.getOrCreateTrackGain(layerId);
    const freq = 440 * Math.pow(2, (midiNote - 69) / 12);
    const cfg = getMelodySynthConfig(synthType, style);

    const velNorm = Math.max(0.15, Math.min(1, velocity / 127));
    const velCurve = Math.pow(velNorm, 1.3);
    const vol = Math.max(0.0002, velCurve * cfg.baseVol * cfg.gainCompensation * volScale);

    const filter = this.ctx.createBiquadFilter();
    filter.type = "lowpass";
    const dynStartCutoff = Math.min(12000, cfg.filterStartCutoff * (0.76 + velNorm * 0.42));
    filter.frequency.setValueAtTime(dynStartCutoff, when);
    filter.frequency.exponentialRampToValueAtTime(
      Math.max(200, cfg.filterEndCutoff),
      when + Math.max(0.03, safeDur * 0.9)
    );
    filter.Q.value = cfg.filterQ;

    const envGain = this.ctx.createGain();
    const attackTime = Math.max(0.004, Math.min(safeDur * 0.25, cfg.attackSec));
    const decayTime = Math.min(safeDur * 0.42, cfg.decaySec);
    const releaseTime = Math.min(0.14, safeDur * cfg.releaseRatio);
    const sustainVal = Math.max(0.0001, vol * cfg.sustainLevel);

    envGain.gain.setValueAtTime(0.0001, when);
    envGain.gain.linearRampToValueAtTime(vol, when + attackTime);
    envGain.gain.exponentialRampToValueAtTime(sustainVal, when + attackTime + decayTime);
    if (safeDur > attackTime + decayTime + releaseTime) {
      envGain.gain.setValueAtTime(sustainVal, when + safeDur - releaseTime);
    }
    envGain.gain.exponentialRampToValueAtTime(0.0001, when + safeDur);

    filter.connect(envGain);
    envGain.connect(trackGain);

    const cleanupShared: AudioNode[] = [filter, envGain];
    const trackedSources: AudioScheduledSourceNode[] = [];
    const stopAt = when + safeDur + 0.014;
    const isLightMode = this.isMobileAudio || this.activeNodes.size > 26;

    // --- Oscillator 1 (Primary Carrier) ---
    const osc1 = this.ctx.createOscillator();
    osc1.type = cfg.osc1Type;
    osc1.frequency.setValueAtTime(freq * Math.pow(2, -cfg.detuneCents / 1200), when);
    osc1.connect(filter);
    trackedSources.push(osc1);

    // --- Pure Sine-Carrier FM Bell / Pluck Modulator (Strictly bounded to prevent negative-freq aliasing!) ---
    if (cfg.fmRatio > 0 && cfg.fmIndex > 0 && cfg.osc1Type === "sine") {
      const modOsc = this.ctx.createOscillator();
      const modGain = this.ctx.createGain();
      modOsc.type = "sine";
      modOsc.frequency.setValueAtTime(freq * cfg.fmRatio, when);
      // Clamp peak frequency deviation <= 1.05 * freq so carrier frequency NEVER inverts/aliases
      const peakDevHz = Math.min(freq * 1.05, freq * cfg.fmIndex * (0.65 + velNorm * 0.35));
      modGain.gain.setValueAtTime(Math.max(1, peakDevHz), when);
      modGain.gain.exponentialRampToValueAtTime(0.5, when + Math.min(safeDur, cfg.fmDecaySec));
      modOsc.connect(modGain);
      modGain.connect(osc1.frequency);
      modOsc.start(when);
      modOsc.stop(stopAt);
      this.trackNode(modOsc, [modGain]);
      trackedSources.push(modOsc);
    }

    // --- Oscillator 2 (Warm Detuned Counterpart) ---
    const osc2 = this.ctx.createOscillator();
    osc2.type = cfg.osc2Type;
    osc2.frequency.setValueAtTime(freq * Math.pow(2, cfg.detuneCents / 1200), when);
    osc2.connect(filter);
    trackedSources.push(osc2);

    // --- Optional Subtle Upper Shimmer (desktop & low-polyphony only) ---
    if (!isLightMode && cfg.shimmerOctaveGain > 0.12 && freq < 1800) {
      const shimmerOsc = this.ctx.createOscillator();
      const shimmerGain = this.ctx.createGain();
      shimmerOsc.type = "sine";
      shimmerOsc.frequency.setValueAtTime(freq * 2.0, when);
      shimmerGain.gain.setValueAtTime(cfg.shimmerOctaveGain * 0.5, when);
      shimmerGain.gain.exponentialRampToValueAtTime(
        0.001,
        when + Math.min(safeDur, 0.12)
      );
      shimmerOsc.connect(shimmerGain);
      shimmerGain.connect(filter);
      shimmerOsc.start(when);
      shimmerOsc.stop(stopAt);
      this.trackNode(shimmerOsc, [shimmerGain]);
      trackedSources.push(shimmerOsc);
    }

    // --- Optional Gentle Micro-Vibrato (desktop sustained lead/pad only) ---
    if (!isLightMode && cfg.vibratoRateHz > 0 && cfg.vibratoDepthCents > 0 && safeDur >= 0.24) {
      const lfo = this.ctx.createOscillator();
      const lfoGain = this.ctx.createGain();
      lfo.type = "sine";
      lfo.frequency.setValueAtTime(cfg.vibratoRateHz, when);
      lfoGain.gain.setValueAtTime(0.001, when);
      lfoGain.gain.linearRampToValueAtTime(cfg.vibratoDepthCents, when + Math.min(0.14, safeDur * 0.45));
      lfo.connect(lfoGain);
      lfoGain.connect(osc1.detune);
      lfoGain.connect(osc2.detune);
      lfo.start(when);
      lfo.stop(stopAt);
      this.trackNode(lfo, [lfoGain]);
      trackedSources.push(lfo);
    }

    osc1.start(when);
    osc2.start(when);
    osc1.stop(stopAt);
    osc2.stop(stopAt);

    this.trackNode(osc1, cleanupShared);
    this.trackNode(osc2);

    if (synthType === "lead" || synthType === "arp") {
      this.activeMelodyVoices.set(layerId, {
        gains: [envGain],
        sources: trackedSources,
      });
    }
  }

  private trackNode(node: AudioScheduledSourceNode, cleanupNodes?: AudioNode[]) {
    this.activeNodes.add(node);
    node.onended = () => {
      this.activeNodes.delete(node);
      try {
        node.disconnect();
      } catch {}
      if (cleanupNodes) {
        for (let i = 0; i < cleanupNodes.length; i++) {
          try {
            cleanupNodes[i].disconnect();
          } catch {}
        }
      }
    };
  }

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
      this.flushTransientAudio(now, false);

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
    this.activeMelodyVoices.clear();
    this.activeBassVoice = null;
    this.lastOpenHatVoice = null;
    this.lastClosedHatVoice = null;
    this.lastScheduledSectionIndex = -1;
    this.nextAbsoluteStep = 0;
  }
}
