import { MASTER_BUS_CONFIG } from "../music/synthesis-presets.ts";

/**
 * Mixer
 * 
 * Responsável pelo gain staging, roteamento e controle de picos (Soft Clip / Peak Limiter).
 * Centraliza os barramentos (Buses) para evitar 'trackGainNodes' soltos.
 */
export class Mixer {
  private context: AudioContext;
  private masterGain: GainNode;
  private limiter: DynamicsCompressorNode;
  private delayFeedback: GainNode;
  private reverbSendGain: GainNode;
  
  // Barramentos Principais
  private buses = new Map<string, AudioNode>();
  
  // Analisadores para Metering
  private masterAnalyzer: AnalyserNode;
  private drumAnalyzer: AnalyserNode;

  constructor(context: AudioContext) {
    this.context = context;

    // --- Master Bus Chain ---
    this.masterGain = this.context.createGain();
    this.masterGain.gain.value = MASTER_BUS_CONFIG.peakCeiling;

    const dcBlocker = this.context.createBiquadFilter();
    dcBlocker.type = "highpass";
    dcBlocker.frequency.value = 22;
    dcBlocker.Q.value = 0.707;

    this.masterAnalyzer = this.context.createAnalyser();
    this.masterAnalyzer.fftSize = 256;

    this.limiter = this.context.createDynamicsCompressor();
    // Parâmetros de True Peak Limiter (-1.0 dBFS)
    this.limiter.threshold.value = -1.0;
    this.limiter.knee.value = 2.0;
    this.limiter.ratio.value = 20.0;
    this.limiter.attack.value = 0.001;
    this.limiter.release.value = 0.06;

    // Roteamento Master: MasterGain -> DC Blocker -> Limiter -> Analyzer -> Destination
    this.masterGain.connect(dcBlocker);
    dcBlocker.connect(this.limiter);
    this.limiter.connect(this.masterAnalyzer);
    this.masterAnalyzer.connect(this.context.destination);

    this.buses.set("master", this.masterGain);

    // --- Reverb Send Bus (Deterministic Algorithmic Impulse Response) ---
    const reverbConvolver = this.context.createConvolver();
    reverbConvolver.buffer = this.generateImpulseResponse(1.2, 2.5);
    this.reverbSendGain = this.context.createGain();
    this.reverbSendGain.gain.value = 0.16; // reverb wet amount
    const reverbPreDelay = this.context.createDelay();
    reverbPreDelay.delayTime.value = 0.012; // 12ms pre-delay for clarity
    const reverbHighpass = this.context.createBiquadFilter();
    reverbHighpass.type = "highpass";
    reverbHighpass.frequency.value = 260; // keep sub out of reverb
    const reverbLowpass = this.context.createBiquadFilter();
    reverbLowpass.type = "lowpass";
    reverbLowpass.frequency.value = 5500; // keep highs smooth

    // Chain: source → reverbSendGain → highpass → lowpass → preDelay → convolver → master
    this.reverbSendGain.connect(reverbHighpass);
    reverbHighpass.connect(reverbLowpass);
    reverbLowpass.connect(reverbPreDelay);
    reverbPreDelay.connect(reverbConvolver);
    reverbConvolver.connect(this.masterGain);

    this.buses.set("reverb_send", this.reverbSendGain);

    // --- Drums Bus Chain ---
    const drumsGain = this.context.createGain();
    drumsGain.gain.value = 1.0;
    
    // Soft Clipper para Drums (evita que transientes estalem antes do limiter)
    const softClipper = this.context.createWaveShaper();
    softClipper.curve = this.createSoftClipCurve();
    softClipper.oversample = "4x";

    this.drumAnalyzer = this.context.createAnalyser();
    this.drumAnalyzer.fftSize = 256;

    drumsGain.connect(softClipper);
    softClipper.connect(this.drumAnalyzer);
    this.drumAnalyzer.connect(this.masterGain);

    // Drums → subtle reverb send (snare/clap spatial width)
    const drumReverbSend = this.context.createGain();
    drumReverbSend.gain.value = 0.1;
    drumsGain.connect(drumReverbSend);
    drumReverbSend.connect(this.reverbSendGain);
    
    this.buses.set("drums", drumsGain);

    // --- Bass Bus Chain (com Ducking) ---
    // O Ducking (Sidechain) será aplicado via automação no gain do bassSidechainGain
    const bassGain = this.context.createGain();
    bassGain.gain.value = 1.0;
    const bassSidechainGain = this.context.createGain();
    bassSidechainGain.gain.value = 1.0;
    bassGain.connect(bassSidechainGain);
    bassSidechainGain.connect(this.masterGain);
    
    this.buses.set("bass", bassGain);
    this.buses.set("bass_sidechain", bassSidechainGain);

    // --- Melody Bus Chain (com Delay filtrado + Reverb) ---
    const melodyGain = this.context.createGain();
    melodyGain.gain.value = 1.0;
    
    // Send Effect: Damped Delay
    const delayNode = this.context.createDelay();
    delayNode.delayTime.value = 0.24;
    const delayFilter = this.context.createBiquadFilter();
    delayFilter.type = "bandpass";
    delayFilter.frequency.value = 1600;
    delayFilter.Q.value = 0.55;
    this.delayFeedback = this.context.createGain();
    this.delayFeedback.gain.value = 0.22;
    
    melodyGain.connect(this.masterGain); // dry
    melodyGain.connect(delayNode);       // delay send
    delayNode.connect(delayFilter);
    delayFilter.connect(this.delayFeedback);
    this.delayFeedback.connect(delayNode);
    this.delayFeedback.connect(this.masterGain); // wet delay

    // Melody → reverb send (spatial depth)
    const melodyReverbSend = this.context.createGain();
    melodyReverbSend.gain.value = 0.18;
    melodyGain.connect(melodyReverbSend);
    melodyReverbSend.connect(this.reverbSendGain);

    this.buses.set("melody", melodyGain);
    this.buses.set("delay", delayNode);
  }

  /**
   * Momentarily flush delay/reverb send tails to prevent bleed across arrangement boundaries.
   */
  public flushEffectTails(atTime?: number) {
    const t = atTime ?? this.context.currentTime;
    try {
      this.delayFeedback.gain.cancelScheduledValues(t);
      this.delayFeedback.gain.setValueAtTime(0.0001, t);
      this.delayFeedback.gain.linearRampToValueAtTime(0.22, t + 0.03);
    } catch {}
  }

  /**
   * Generate deterministic algorithmic impulse response for ConvolverNode reverb.
   * Uses seeded LCG PRNG (zero Math.random) with exponential decay and stereo decorrelation.
   */
  private generateImpulseResponse(decaySec: number, damping: number): AudioBuffer {
    const sampleRate = this.context.sampleRate;
    const length = Math.ceil(sampleRate * decaySec);
    const buffer = this.context.createBuffer(2, length, sampleRate);
    const left = buffer.getChannelData(0);
    const right = buffer.getChannelData(1);

    let seedL = 1337;
    let seedR = 7331;
    const nextL = () => {
      seedL = (1664525 * seedL + 1013904223) % 4294967296;
      return (seedL / 4294967296) * 2.0 - 1.0;
    };
    const nextR = () => {
      seedR = (1664525 * seedR + 1013904223) % 4294967296;
      return (seedR / 4294967296) * 2.0 - 1.0;
    };

    for (let i = 0; i < length; i++) {
      const t = i / sampleRate;
      const envelope = Math.exp(-damping * t);
      left[i] = nextL() * envelope;
      right[i] = nextR() * envelope;
    }
    return buffer;
  }

  private createSoftClipCurve(): Float32Array<ArrayBuffer> {
    const n_samples = 8192;
    const buffer = new ArrayBuffer(n_samples * Float32Array.BYTES_PER_ELEMENT);
    const curve = new Float32Array(buffer);
    const k = 2;
    for (let i = 0; i < n_samples; i++) {
      const x = (i * 2) / n_samples - 1;
      curve[i] = ((Math.PI + k) * x) / (Math.PI + k * Math.abs(x));
    }
    return curve;
  }

  /**
   * Obtém o AudioNode de um barramento para conectar fontes de áudio.
   */
  public getBus(name: "master" | "drums" | "bass" | "bass_sidechain" | "melody" | "delay" | "reverb_send"): AudioNode {
    const bus = this.buses.get(name);
    if (!bus) {
      throw new Error(`Bus ${name} not found`);
    }
    return bus;
  }

  /**
   * Retorna os analisadores para medição de Peak/RMS (para a UI futura).
   */
  public getAnalyzers() {
    return {
      master: this.masterAnalyzer,
      drums: this.drumAnalyzer
    };
  }
}
