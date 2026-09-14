import { PPQ, ticksToSeconds, type Tick } from "../../core/time/tick";
import type { GrooveEvent } from "./groove-plan";
import {
  TICKS_PER_STEP,
  buildCanonicalTimeline,
  type CanonicalArrangementBlockInput,
} from "./canonical-timeline";
import {
  BASS_808_CONFIGS,
  BASS_808_MIX_CONFIG,
  DRUM_KIT_SYNTH_CONFIGS,
  HAT_MIX_CONFIG,
  getMelodySynthConfig,
} from "./synthesis-presets";
import type {
  BassDrive,
  BassResult,
  DrumKitMode,
  DrumResult,
  MelodyLayer,
  MelodySynthType,
} from "./types";
import type { ArrangementBlockData } from "../workers/protocol";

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

export interface ScheduledStepEvent {
  step: number;
  melodyNotes: Array<{
    layerId: string;
    note: number;
    duration: number;
    velocity: number;
    synthType: MelodySynthType;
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

interface ActiveHatVoice {
  source: AudioBufferSourceNode;
  gain: GainNode;
  startedAt: number;
  envelopeEndAt: number;
  stopAt: number;
  peakGain: number;
  isOpen: boolean;
}

interface ActiveBassVoice {
  cleanOsc: OscillatorNode;
  satOsc: OscillatorNode;
  outputGain: GainNode;
  stopAt: number;
}

export class SampleAccurateAudioEngine {
  private ctx: AudioContext | null = null;
  private delayNode: DelayNode | null = null;
  private delayGain: GainNode | null = null;
  private masterGain: GainNode | null = null;
  private masterLimiter: DynamicsCompressorNode | null = null;
  private bassSidechainGain: GainNode | null = null;
  private hatBusGain: GainNode | null = null;
  private hatBusLimiter: DynamicsCompressorNode | null = null;

  // Per-track persistent GainNodes and Stereo Panners
  private trackGainNodes: Map<string, GainNode> = new Map();
  private trackPannerNodes: Map<string, StereoPannerNode> = new Map();
  private trackVolumes: Map<string, number> = new Map();
  private trackPans: Map<string, number> = new Map();

  // Pre-allocated noise buffers per AudioContext
  private snareNoiseBuffer: AudioBuffer | null = null;
  private hatNoiseBuffers: Map<DrumKitMode, AudioBuffer> = new Map();
  private openHatNoiseBuffers: Map<DrumKitMode, AudioBuffer> = new Map();

  // Waveshaper distortion curves
  private distWarmCurve: Float32Array | null = null;
  private distOverdriveCurve: Float32Array | null = null;

  // Active scheduled nodes for instant cleanup (using Set to avoid unbounded array growth or orphan nodes)
  private activeNodes: Set<{ stop: (time: number) => void; onended: ((this: AudioScheduledSourceNode, ev: Event) => void) | null }> = new Set();
  private activeHatVoices: Set<ActiveHatVoice> = new Set();
  private activeBassVoice: ActiveBassVoice | null = null;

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
  private wakeTimer: NodeJS.Timeout | number | null = null;
  private boundaryStopTimer: NodeJS.Timeout | number | null = null;

  // Pre-indexed step event map (steps 0..15)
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

      // Master Gain with Headroom
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.92; // -0.7 dBFS safe headroom

      // Master Brickwall Limiter to guarantee zero digital clipping
      if (typeof this.ctx.createDynamicsCompressor === "function") {
        this.masterLimiter = this.ctx.createDynamicsCompressor();
        this.masterLimiter.threshold.setValueAtTime(-1.0, this.ctx.currentTime);
        this.masterLimiter.knee.setValueAtTime(3.0, this.ctx.currentTime);
        this.masterLimiter.ratio.setValueAtTime(20.0, this.ctx.currentTime);
        this.masterLimiter.attack.setValueAtTime(0.002, this.ctx.currentTime);
        this.masterLimiter.release.setValueAtTime(0.050, this.ctx.currentTime);
        this.masterGain.connect(this.masterLimiter);
        this.masterLimiter.connect(this.ctx.destination);
      } else {
        this.masterGain.connect(this.ctx.destination);
      }

      // Bass Dedicated Sidechain Gain (Between Bass TrackGain and MasterGain)
      this.bassSidechainGain = this.ctx.createGain();
      this.bassSidechainGain.gain.value = 1.0;
      this.bassSidechainGain.connect(this.masterGain);

      // Delay Bus
      this.delayNode = this.ctx.createDelay();
      this.delayNode.delayTime.value = 0.24;
      this.delayGain = this.ctx.createGain();
      this.delayGain.gain.value = 0.22;
      this.delayNode.connect(this.delayGain);
      this.delayGain.connect(this.delayNode);
      this.delayGain.connect(this.masterGain);

      // Pre-allocate Noise Buffers
      this.initNoiseBuffers(this.ctx);

      // Pre-allocate WaveShaper Curves
      this.initDistortionCurves();
    }

    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }

    return this.ctx;
  }

  private initNoiseBuffers(ctx: AudioContext) {
    const sampleRate = ctx.sampleRate;

    // Deterministic PRNG matching dsp-renderer.ts SeededRandom(777)
    // Ensures noise buffers are identical across AudioContext re-initializations
    let noiseSeed = 777;
    const nextNoise = (): number => {
      noiseSeed = (1664525 * noiseSeed + 1013904223) % 4294967296;
      return (noiseSeed / 4294967296) * 2.0 - 1.0;
    };

    // Snare noise buffer (0.15s)
    const snareSamples = Math.ceil(sampleRate * 0.15);
    this.snareNoiseBuffer = ctx.createBuffer(1, snareSamples, sampleRate);
    const sData = this.snareNoiseBuffer.getChannelData(0);
    for (let i = 0; i < snareSamples; i++) sData[i] = nextNoise();

    // Build every kit once per AudioContext. Playback only selects a buffer,
    // avoiding waveform generation and large allocations in scheduler ticks.
    this.hatNoiseBuffers.clear();
    this.openHatNoiseBuffers.clear();
    const buildHatBuffer = (
      durationSec: number,
      inharmonicFreqs: number[],
      metalRatio: number,
      noiseRatio: number,
    ): AudioBuffer => {
      const sampleCount = Math.ceil(sampleRate * durationSec);
      const buffer = ctx.createBuffer(1, sampleCount, sampleRate);
      const data = buffer.getChannelData(0);
      const frequencyCount = Math.max(1, inharmonicFreqs.length);

      for (let i = 0; i < sampleCount; i++) {
        const t = i / sampleRate;
        let metal = 0;
        for (let f = 0; f < inharmonicFreqs.length; f++) {
          metal += Math.sin(2 * Math.PI * inharmonicFreqs[f] * t) >= 0 ? 1 : -1;
        }

        // Normalization keeps kits with a denser oscillator bank at the same
        // peak range and leaves headroom before the dedicated hat limiter.
        const normalizedMetal = (metal / frequencyCount) * 0.62;
        data[i] = normalizedMetal * metalRatio + nextNoise() * 0.62 * noiseRatio;
      }
      return buffer;
    };

    const drumKits = Object.keys(DRUM_KIT_SYNTH_CONFIGS) as DrumKitMode[];
    for (const kit of drumKits) {
      const config = DRUM_KIT_SYNTH_CONFIGS[kit];
      this.hatNoiseBuffers.set(
        kit,
        buildHatBuffer(
          HAT_MIX_CONFIG.closedMaxDurationSec + 0.01,
          config.hatInharmonicFreqs,
          config.hatMetalRatio,
          config.hatNoiseRatio,
        ),
      );

      const openMetalRatio = config.hatMetalRatio * 0.92;
      this.openHatNoiseBuffers.set(
        kit,
        buildHatBuffer(
          HAT_MIX_CONFIG.openDurationSec + 0.02,
          config.hatInharmonicFreqs,
          openMetalRatio,
          1 - openMetalRatio,
        ),
      );
    }
  }

  private initDistortionCurves() {
    const kWarm = 2;
    const kOverdrive = 40;
    this.distWarmCurve = new Float32Array(8192);
    this.distOverdriveCurve = new Float32Array(8192);

    for (let i = 0; i < 8192; i++) {
      const x = (i * 2) / 8192 - 1;
      this.distWarmCurve[i] = ((Math.PI + kWarm) * x) / (Math.PI + kWarm * Math.abs(x));
      this.distOverdriveCurve[i] = ((Math.PI + kOverdrive) * x) / (Math.PI + kOverdrive * Math.abs(x));
    }
  }

  public getContext(): AudioContext {
    return this.init();
  }

  /**
   * Get or create a persistent GainNode for a specific track ID.
   * Also wires a persistent StereoPannerNode for high fidelity spatial positioning.
   */
  public getOrCreateTrackGain(trackId: string): GainNode {
    const existing = this.trackGainNodes.get(trackId);
    if (existing) return existing;

    const ctx = this.init();
    const gain = ctx.createGain();
    gain.gain.value = 0.8; // default 80%

    // Persistent StereoPanner for all tracks (bass, drums, and melody layers)
    if (typeof ctx.createStereoPanner === "function") {
      const panner = ctx.createStereoPanner();
      let defaultPan = this.trackPans.get(trackId);
      if (defaultPan === undefined) {
        if (trackId.startsWith("layer-")) {
          const index = parseInt(trackId.replace("layer-", ""), 10);
          if (!isNaN(index)) {
            defaultPan = index === 0 ? 0 : (index % 2 === 1 ? -1 : 1) * Math.min(0.55, 0.22 + Math.floor((index - 1) / 2) * 0.15);
          } else {
            defaultPan = 0;
          }
        } else {
          defaultPan = 0; // Center for bass, drums
        }
      }
      panner.pan.value = Math.max(-1, Math.min(1, defaultPan));
      this.trackPannerNodes.set(trackId, panner);
      gain.connect(panner);

      // 808 Bass routes through bassSidechainGain before master
      if (trackId === "bass" && this.bassSidechainGain) {
        panner.connect(this.bassSidechainGain);
      } else {
        panner.connect(this.masterGain || ctx.destination);
      }
    } else {
      if (trackId === "bass" && this.bassSidechainGain) {
        gain.connect(this.bassSidechainGain);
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
    const safePan = Math.max(-1, Math.min(1, pan));
    this.trackPans.set(trackId, safePan);
    this.getOrCreateTrackGain(trackId);
    const panner = this.trackPannerNodes.get(trackId);
    if (!panner || !this.ctx) return;
    panner.pan.setTargetAtTime(safePan, this.ctx.currentTime, 0.015);
  }

  /**
   * Smoothly set volume for a track without pops/clicks.
   */
  public setTrackVolume(trackId: string, volume: number) {
    const gain = this.getOrCreateTrackGain(trackId);
    this.trackVolumes.set(trackId, volume);
    if (!this.ctx) return;
    gain.gain.setTargetAtTime(
      Math.max(0, Math.min(1, volume)),
      this.ctx.currentTime,
      0.015
    );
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
    const gain = this.getOrCreateTrackGain(trackId);
    if (!this.ctx) return;
    gain.gain.setTargetAtTime(
      muted ? 0 : Math.max(0, Math.min(1, savedVolume)),
      this.ctx.currentTime,
      0.015
    );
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
  }

  /**
   * Get the output node for a track (its GainNode).
   */
  public getTrackOutput(trackId: string): AudioNode {
    return this.getOrCreateTrackGain(trackId);
  }

  private getOrCreateHatBus(): GainNode {
    if (!this.ctx) throw new Error("AudioContext not initialized");
    if (this.hatBusGain) return this.hatBusGain;

    this.hatBusGain = this.ctx.createGain();
    this.hatBusGain.gain.value = 1.0;

    const trackGain = this.getOrCreateTrackGain("drums");

    if (typeof this.ctx.createDynamicsCompressor === "function") {
      this.hatBusLimiter = this.ctx.createDynamicsCompressor();
      this.hatBusLimiter.threshold.setValueAtTime(-10.0, this.ctx.currentTime);
      this.hatBusLimiter.knee.setValueAtTime(0.0, this.ctx.currentTime);
      this.hatBusLimiter.ratio.setValueAtTime(20.0, this.ctx.currentTime);
      this.hatBusLimiter.attack.setValueAtTime(0.001, this.ctx.currentTime);
      this.hatBusLimiter.release.setValueAtTime(0.030, this.ctx.currentTime);
      
      this.hatBusGain.connect(this.hatBusLimiter);
      this.hatBusLimiter.connect(trackGain);
    } else {
      this.hatBusGain.connect(trackGain);
    }

    return this.hatBusGain;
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
   * Pre-indexes the selected canonical arrangement into dense step structures.
   * This ensures ZERO .find() or .filter() allocations during audio scheduler ticks.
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

    const style = bass?.style ?? drums?.style ?? melodyLayers[0]?.style ?? "trap-br";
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

    const events: ScheduledStepEvent[] = Array.from({ length: this.patternLengthSteps }, (_, step) => ({
      step,
      melodyNotes: [],
      grooveEvents: [],
      drumKit,
    }));

    const melodyTrackCount = Math.max(
      1,
      timeline.tracks.filter((track) => track.role === "melody").length,
    );
    const volScale = melodyTrackCount > 1 ? 0.75 / melodyTrackCount : 1;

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
      drumKit !== undefined
      || blocks !== undefined
    ) {
      this.prepareStepEvents({
        melodyLayers: melodyLayers ?? this.lastParams.melodyLayers,
        bass: bass !== undefined ? bass : this.lastParams.bass,
        drums: drums !== undefined ? drums : this.lastParams.drums,
        muteBass: muteBass ?? this.lastParams.muteBass,
        muteDrums: muteDrums ?? this.lastParams.muteDrums,
        bassDrive: bassDrive ?? this.lastParams.bassDrive,
        drumKit: drumKit ?? this.lastParams.drumKit,
        blocks: blocks ?? this.lastParams.blocks,
      });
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

    // Schedule slightly ahead of currentTime to ensure perfect start
    this.transportStartTime = ctx.currentTime + 0.05;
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

    // 1. Melody Notes
    if (this.playbackMode === "all" || this.playbackMode === "melody") {
      for (let i = 0; i < event.melodyNotes.length; i++) {
        const m = event.melodyNotes[i];
        this.playMelodyNote(
          m.layerId,
          when,
          m.note,
          stepDuration * m.duration * 0.95,
          m.velocity,
          m.synthType,
          m.volScale
        );
      }
    }

    // 2. 808 Bass Note
    if ((this.playbackMode === "all" || this.playbackMode === "bass") && event.bassNote) {
      const b = event.bassNote;
      this.play808Bass(
        when,
        b.note,
        stepDuration * b.duration * 0.98,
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

        if (ev.instrument === "kick") {
          this.triggerSidechainDucking(hitTime);
          this.playKick(hitTime, ev.velocity, event.drumKit);
        } else if (ev.instrument === "clap") {
          this.playClap(hitTime, ev.velocity, event.drumKit);
        } else if (ev.instrument === "snare") {
          this.playSnare(hitTime, ev.velocity, event.drumKit);
        } else if (ev.instrument === "open-hat") {
          this.playOpenHat(hitTime, ev.velocity, event.drumKit);
        } else {
          this.playHat(hitTime, ev.velocity, event.drumKit, ev.pitchCents, ev.filterCurve, ev.durationSec);
        }
      }
    }
  }

  // --- AUDIO SYNTHESIS NODES WITH ACTIVE TRACKING ---

  private playKick(when: number, velocity = 90, kit: DrumKitMode = "trap-808") {
    if (!this.ctx) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    const vol = (velocity / 127) * (kit === "funk-tamborzao" ? 0.55 : 0.45);
    const config = DRUM_KIT_SYNTH_CONFIGS[kit] || DRUM_KIT_SYNTH_CONFIGS["trap-808"];
    const startFreq = config.kickTransientFreq;
    const endFreq = config.kickSubFreq;

    osc.type = kit === "funk-tamborzao" ? "triangle" : "sine";
    osc.frequency.setValueAtTime(startFreq * 2.5, when);
    osc.frequency.exponentialRampToValueAtTime(startFreq, when + 0.015);
    osc.frequency.exponentialRampToValueAtTime(endFreq, when + 0.08);

    const trackGain = this.getOrCreateTrackGain("drums");
    gain.gain.setValueAtTime(0.001, when);
    gain.gain.linearRampToValueAtTime(vol * 1.2, when + 0.003); // punchy attack
    gain.gain.exponentialRampToValueAtTime(vol * 0.5, when + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.001, when + 0.32);

    osc.connect(gain).connect(trackGain);
    osc.start(when);
    osc.stop(when + 0.35);

    this.trackNode(osc);
  }

  private playClap(when: number, velocity = 92, kit: DrumKitMode = "trap-808") {
    if (!this.ctx || !this.snareNoiseBuffer) return;
    const trackGain = this.getOrCreateTrackGain("drums");
    const vol = (velocity / 127) * 0.38;
    const config = DRUM_KIT_SYNTH_CONFIGS[kit] || DRUM_KIT_SYNTH_CONFIGS["trap-808"];

    const burstOffsets = [0, 0.011, 0.022];
    burstOffsets.forEach((offset, idx) => {
      if (!this.ctx || !this.snareNoiseBuffer) return;
      const noise = this.ctx.createBufferSource();
      noise.buffer = this.snareNoiseBuffer;
      const filter = this.ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.value = config.clapCenterFreq;
      filter.Q.value = 1.0; // Slightly wider for a fatter clap

      const hpFilter = this.ctx.createBiquadFilter();
      hpFilter.type = "highpass";
      hpFilter.frequency.value = 600;

      const gain = this.ctx.createGain();
      const burstVol = idx === 2 ? vol : vol * 0.55;
      gain.gain.setValueAtTime(0.001, when + offset);
      gain.gain.linearRampToValueAtTime(burstVol, when + offset + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.001, when + offset + (idx === 2 ? 0.22 : 0.015));

      noise.connect(filter).connect(hpFilter).connect(gain).connect(trackGain);
      noise.start(when + offset);
      noise.stop(when + offset + (idx === 2 ? 0.23 : 0.017));
      this.trackNode(noise);
    });
  }

  private playSnare(when: number, velocity = 90, kit: DrumKitMode = "trap-808") {
    if (!this.ctx) return;
    const vol = (velocity / 127) * 0.36;
    const dur = kit === "funk-tamborzao" ? 0.09 : 0.13;
    const config = DRUM_KIT_SYNTH_CONFIGS[kit] || DRUM_KIT_SYNTH_CONFIGS["trap-808"];

    if (this.snareNoiseBuffer) {
      const noise = this.ctx.createBufferSource();
      noise.buffer = this.snareNoiseBuffer;

      const filter = this.ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.value = config.snareNoiseCutoff;
      filter.Q.value = 0.8;

      const hpFilter = this.ctx.createBiquadFilter();
      hpFilter.type = "highpass";
      hpFilter.frequency.value = 800;

      const trackGain = this.getOrCreateTrackGain("drums");
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.001, when);
      gain.gain.linearRampToValueAtTime(vol, when + 0.002);
      gain.gain.exponentialRampToValueAtTime(vol * 0.2, when + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.001, when + dur * 1.5);

      noise.connect(filter).connect(hpFilter).connect(gain).connect(trackGain);
      noise.start(when);
      noise.stop(when + dur * 1.5 + 0.05);
      this.trackNode(noise);
    }

    // Body tone
    const osc = this.ctx.createOscillator();
    const tGain = this.ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(config.snareBodyFreq * 1.5, when);
    osc.frequency.exponentialRampToValueAtTime(config.snareBodyFreq, when + 0.01);
    osc.frequency.exponentialRampToValueAtTime(config.snareBodyFreq * 0.5, when + 0.08);

    const trackGain = this.getOrCreateTrackGain("drums");
    tGain.gain.setValueAtTime(0.001, when);
    tGain.gain.linearRampToValueAtTime(vol * 0.9, when + 0.002);
    tGain.gain.exponentialRampToValueAtTime(0.001, when + 0.1);

    osc.connect(tGain).connect(trackGain);
    osc.start(when);
    osc.stop(when + 0.12);
    this.trackNode(osc);
  }

  private chokeHats(when: number) {
    this.activeHatVoices.forEach((voice) => {
      try {
        voice.gain.gain.cancelScheduledValues(when);
        voice.gain.gain.setTargetAtTime(0, when, 0.015);
      } catch (e) {}
    });
    this.activeHatVoices.clear();
  }

  private playHat(
    when: number,
    velocity = 75,
    kit: DrumKitMode = "trap-808",
    pitchCents?: number,
    filterCurve?: { startHz: number; endHz: number; durationMs: number },
    durationSec?: number
  ) {
    const buffer = this.hatNoiseBuffers.get(kit);
    if (!this.ctx || !buffer) return;
    this.chokeHats(when);
    
    const noise = this.ctx.createBufferSource();
    noise.buffer = buffer;

    if (pitchCents !== undefined && pitchCents !== 0) {
      try {
        noise.playbackRate.setValueAtTime(Math.pow(2, pitchCents / 1200), when);
      } catch {}
    }

    // Highpass filter for clean transient definition
    const filter = this.ctx.createBiquadFilter();
    filter.type = "highpass";
    const nyquist = (this.ctx.sampleRate / 2) - 100;
    if (filterCurve) {
      filter.frequency.setValueAtTime(Math.min(nyquist, Math.max(100, filterCurve.startHz)), when);
      filter.frequency.exponentialRampToValueAtTime(
        Math.min(nyquist, Math.max(100, filterCurve.endHz)),
        when + Math.max(0.001, filterCurve.durationMs / 1000)
      );
    } else {
      filter.frequency.setValueAtTime(Math.min(nyquist, 6800), when);
    }

    // Lowpass filter to tame ultra-high frequencies (>13.5kHz) that cause harsh digital clipping
    const tameFilter = this.ctx.createBiquadFilter();
    tameFilter.type = "lowpass";
    tameFilter.frequency.setValueAtTime(Math.min(13500, (this.ctx.sampleRate / 2) - 100), when);
    tameFilter.Q.value = 0.707;

    const hatBus = this.getOrCreateHatBus();
    const gain = this.ctx.createGain();
    const dur = durationSec ? Math.max(0.015, Math.min(0.080, durationSec)) : 0.050;
    const startVol = Math.max(0.001, (velocity / 127) * 0.082);
    gain.gain.setValueAtTime(startVol, when);
    gain.gain.exponentialRampToValueAtTime(0.001, when + dur);

    noise.connect(filter).connect(tameFilter).connect(gain).connect(hatBus);
    noise.start(when);
    noise.stop(when + dur + 0.010);
    this.trackNode(noise);
    
    this.activeHatVoices.add({
      source: noise,
      gain: gain,
      startedAt: when,
      envelopeEndAt: when + dur,
      stopAt: when + dur + 0.010,
      peakGain: startVol,
      isOpen: false,
    });
  }

  private playOpenHat(when: number, velocity = 80, kit: DrumKitMode = "trap-808") {
    const buffer = this.openHatNoiseBuffers.get(kit);
    if (!this.ctx || !buffer) return;
    this.chokeHats(when);
    const dur = 0.20;
    const noise = this.ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = "highpass";
    filter.frequency.value = Math.min(5800, (this.ctx.sampleRate / 2) - 100);

    const tameFilter = this.ctx.createBiquadFilter();
    tameFilter.type = "lowpass";
    tameFilter.frequency.setValueAtTime(Math.min(14000, (this.ctx.sampleRate / 2) - 100), when);

    const hatBus = this.getOrCreateHatBus();
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(Math.max(0.001, (velocity / 127) * 0.11), when);
    gain.gain.exponentialRampToValueAtTime(0.001, when + dur);

    noise.connect(filter).connect(tameFilter).connect(gain).connect(hatBus);
    noise.start(when);
    noise.stop(when + dur + 0.005);
    this.trackNode(noise);
    
    this.activeHatVoices.add({
      source: noise,
      gain: gain,
      startedAt: when,
      envelopeEndAt: when + dur,
      stopAt: when + dur + 0.005,
      peakGain: Math.max(0.001, (velocity / 127) * 0.11),
      isOpen: true,
    });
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
    const freq = 440 * Math.pow(2, (midiNote - 69) / 12);
    const vol = (velocity / 127) * 0.65; // Synced with WAV without clipping
    const cfg = BASS_808_CONFIGS[drive] || BASS_808_CONFIGS.warm;

    const trackGain = this.getOrCreateTrackGain("bass");

    // 1. Clean Sub Oscillator (Preserves pure fundamental for deep warm bass)
    const cleanOsc = this.ctx.createOscillator();
    const cleanGain = this.ctx.createGain();
    cleanOsc.type = "sine";
    cleanOsc.frequency.setValueAtTime(freq * cfg.pitchDiveStartMultiplier, when);
    cleanOsc.frequency.exponentialRampToValueAtTime(freq, when + cfg.pitchDiveDurationSec);

    // 2. Parallel Saturated Oscillator (Warm low-mids without harsh high buzz)
    const satOsc = this.ctx.createOscillator();
    const satGain = this.ctx.createGain();
    const satDist = this.ctx.createWaveShaper();
    const satLowpass = this.ctx.createBiquadFilter();
    satLowpass.type = "lowpass";
    satLowpass.frequency.setValueAtTime(cfg.harmonicCutoffHz || 420, when);
    satLowpass.Q.value = 0.707;

    satOsc.type = "triangle";
    satOsc.frequency.setValueAtTime(freq * cfg.pitchDiveStartMultiplier, when);
    satOsc.frequency.exponentialRampToValueAtTime(freq, when + cfg.pitchDiveDurationSec);

    if (drive === "overdrive" && this.distOverdriveCurve) {
      satDist.curve = this.distOverdriveCurve as Float32Array<ArrayBuffer>;
    } else if (drive === "warm" && this.distWarmCurve) {
      satDist.curve = this.distWarmCurve as Float32Array<ArrayBuffer>;
    } else {
      satDist.curve = null;
    }

    if (isSlide) {
      cleanOsc.frequency.exponentialRampToValueAtTime(freq * 1.45, when + durationSec * 0.75);
      satOsc.frequency.exponentialRampToValueAtTime(freq * 1.45, when + durationSec * 0.75);
    }

    // Parallel Gain Envelopes with smooth sustain ("dum/pur" sound)
    const sustainHold = Math.min(1.5, durationSec * 0.95); // Extremely long hold for fundamental
    
    cleanGain.gain.setValueAtTime(Math.max(0.001, vol * cfg.cleanSubGain), when);
    cleanGain.gain.setValueAtTime(Math.max(0.001, vol * cfg.cleanSubGain), when + sustainHold);
    cleanGain.gain.linearRampToValueAtTime(0.001, when + durationSec); // Soft linear fade instead of sharp exp decay

    satGain.gain.setValueAtTime(Math.max(0.001, vol * cfg.parallelSatGain), when);
    satGain.gain.setValueAtTime(Math.max(0.001, vol * cfg.parallelSatGain), when + sustainHold);
    satGain.gain.linearRampToValueAtTime(0.001, when + durationSec);

    cleanOsc.connect(cleanGain).connect(trackGain);
    satOsc.connect(satDist).connect(satLowpass).connect(satGain).connect(trackGain);

    cleanOsc.start(when);
    satOsc.start(when);
    cleanOsc.stop(when + durationSec + 0.05);
    satOsc.stop(when + durationSec + 0.05);

    this.trackNode(cleanOsc);
    this.trackNode(satOsc);
  }

  private playMelodyNote(
    layerId: string,
    when: number,
    midiNote: number,
    durationSec: number,
    velocity = 90,
    synthType: MelodySynthType = "lead",
    volScale = 1.0
  ) {
    if (!this.ctx) return;
    const trackGain = this.getOrCreateTrackGain(layerId);
    const freq = 440 * Math.pow(2, (midiNote - 69) / 12);
    const cfg = getMelodySynthConfig(synthType);
    const vol = (velocity / 127) * cfg.baseVol * cfg.gainCompensation * volScale;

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
    filter.frequency.exponentialRampToValueAtTime(cfg.filterEndCutoff, when + durationSec * 0.92);
    filter.Q.value = cfg.filterQ;

    gain.gain.setValueAtTime(Math.max(0.001, vol), when);
    gain.gain.exponentialRampToValueAtTime(0.001, when + durationSec);

    osc1.connect(filter);
    osc2.connect(filter);
    filter.connect(gain);
    gain.connect(trackGain);

    if (this.delayNode) gain.connect(this.delayNode);

    osc1.start(when);
    osc2.start(when);
    osc1.stop(when + durationSec + 0.05);
    osc2.stop(when + durationSec + 0.05);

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
   * Immediately stops playback, cancels wake timer, and terminates all active audio nodes.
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
      for (const node of this.activeNodes) {
        try {
          node.stop(now);
          // Disconnect as a safety measure for faster garbage collection
          if ('disconnect' in node && typeof node.disconnect === 'function') {
             (node as unknown as AudioNode).disconnect();
          }
        } catch {
          // Ignore already stopped nodes
        }
      }
    }
    this.activeNodes.clear();
    this.nextAbsoluteStep = 0;
  }
}
