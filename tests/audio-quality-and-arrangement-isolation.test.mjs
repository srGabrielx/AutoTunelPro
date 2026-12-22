import test from "node:test";
import assert from "node:assert/strict";

import { renderDspAudio } from "../lib/export/dsp-renderer.ts";
import { generateBass } from "../lib/engines/bass.ts";
import { SampleAccurateAudioEngine } from "../lib/music/audio-transport.ts";
import { generateFullComposition } from "../lib/music/full-composition.ts";
import { ARTIST_PRESETS } from "../lib/music/styles.ts";
import {
  MASTER_BUS_CONFIG,
  clampPlaybackBassMidi,
} from "../lib/music/synthesis-presets.ts";

function createMockParam(initialValue = 1) {
  const calls = [];
  return {
    value: initialValue,
    calls,
    setValueAtTime(v, t) {
      this.value = v;
      calls.push({ op: "setValueAtTime", v, t });
    },
    linearRampToValueAtTime(v, t) {
      this.value = v;
      calls.push({ op: "linearRampToValueAtTime", v, t });
    },
    exponentialRampToValueAtTime(v, t) {
      this.value = v;
      calls.push({ op: "exponentialRampToValueAtTime", v, t });
    },
    setTargetAtTime(v, t, tc) {
      this.value = v;
      calls.push({ op: "setTargetAtTime", v, t, tc });
    },
    cancelScheduledValues(t) {
      calls.push({ op: "cancelScheduledValues", t });
    },
  };
}

function createMockAudioContext() {
  const createdOscillators = [];
  const createdGains = [];
  const createdFilters = [];

  const ctx = {
    currentTime: 1.0,
    sampleRate: 44100,
    state: "running",
    destination: { connect() {}, disconnect() {} },
    resume() {
      return Promise.resolve();
    },
    createGain() {
      const node = {
        gain: createMockParam(1),
        connect() { return this; },
        disconnect() {},
      };
      createdGains.push(node);
      return node;
    },
    createOscillator() {
      const node = {
        type: "sine",
        frequency: createMockParam(440),
        detune: createMockParam(0),
        startedAt: null,
        stoppedAt: null,
        onended: null,
        connect() { return this; },
        disconnect() {},
        start(t) { this.startedAt = t; },
        stop(t) { this.stoppedAt = t; },
      };
      createdOscillators.push(node);
      return node;
    },
    createBiquadFilter() {
      const node = {
        type: "lowpass",
        frequency: createMockParam(1000),
        Q: createMockParam(1),
        connect() { return this; },
        disconnect() {},
      };
      createdFilters.push(node);
      return node;
    },
    createWaveShaper() {
      return {
        curve: null,
        oversample: "none",
        connect() { return this; },
        disconnect() {},
      };
    },
    createDynamicsCompressor() {
      return {
        threshold: createMockParam(-1.5),
        knee: createMockParam(2.5),
        ratio: createMockParam(20),
        attack: createMockParam(0.001),
        release: createMockParam(0.06),
        connect() { return this; },
        disconnect() {},
      };
    },
    createDelay() {
      return {
        delayTime: createMockParam(0.3),
        connect() { return this; },
        disconnect() {},
      };
    },
    createBuffer(channels, length, sampleRate) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate,
        getChannelData(ch) { return data[ch]; },
      };
    },
    createBufferSource() {
      return {
        buffer: null,
        playbackRate: createMockParam(1),
        startedAt: null,
        stoppedAt: null,
        onended: null,
        connect() { return this; },
        disconnect() {},
        start(t) { this.startedAt = t; },
        stop(t) { this.stoppedAt = t; },
      };
    },
  };

  return { ctx, createdOscillators, createdGains, createdFilters };
}

test("WAV DSP Master Quality: strict -1.0 dBFS ceiling, zero NaN, near-zero DC offset under heavy load", () => {
  const heavyMelodyNotes = [];
  for (let step = 0; step < 16; step++) {
    heavyMelodyNotes.push({ step, note: 60 + (step % 7) * 2, velocity: 127, duration: 2 });
    heavyMelodyNotes.push({ step, note: 67 + (step % 5) * 2, velocity: 120, duration: 2 });
  }

  const melodyLayers = [
    { id: "m1", label: "Lead", synthType: "lead", style: "trap-br", key: "C", scale: "natural-minor", muted: false, result: null },
    { id: "m2", label: "Arp", synthType: "arp", style: "trap-br", key: "C", scale: "natural-minor", muted: false, result: null },
    { id: "m3", label: "Pad", synthType: "pad", style: "trap-br", key: "C", scale: "natural-minor", muted: false, result: null },
    { id: "m4", label: "Pluck", synthType: "pluck", style: "trap-br", key: "C", scale: "natural-minor", muted: false, result: null },
  ];

  const heavyBlock = {
    id: "drop-heavy",
    type: "drop",
    startStep: 0,
    durationSteps: 16,
    energy: 1,
    attempt: 0,
    melodyResults: melodyLayers.map((layer, idx) => ({
      layerId: layer.id,
      result: {
        engine: "melody",
        seed: 100 + idx,
        style: "trap-br",
        bpm: 176,
        key: "C",
        scale: "natural-minor",
        notes: heavyMelodyNotes,
      },
    })),
    bass: {
      engine: "bass",
      seed: 200,
      style: "trap-br",
      bpm: 176,
      key: "C",
      notes: [
        { step: 0, note: 36, velocity: 127, duration: 4 },
        { step: 4, note: 39, velocity: 127, duration: 4, slide: true },
        { step: 8, note: 34, velocity: 127, duration: 4 },
        { step: 12, note: 31, velocity: 127, duration: 4 },
      ],
    },
    drums: {
      engine: "drums",
      seed: 300,
      style: "trap-br",
      bpm: 176,
      hits: [
        { step: 0, drum: "kick", velocity: 127 },
        { step: 2, drum: "hat", velocity: 120, roll: { count: 4, velocityCurve: "crescendo" } },
        { step: 4, drum: "snare", velocity: 127 },
        { step: 4, drum: "clap", velocity: 127 },
        { step: 6, drum: "openhat", velocity: 120 },
        { step: 8, drum: "kick", velocity: 127 },
        { step: 10, drum: "hat", velocity: 125, roll: { count: 6, velocityCurve: "crescendo" } },
        { step: 12, drum: "snare", velocity: 127 },
        { step: 14, drum: "openhat", velocity: 120 },
      ],
    },
  };

  const { left, right } = renderDspAudio({
    bpm: 176,
    melodyLayers,
    blocks: [heavyBlock],
    bassDrive: "overdrive",
    drumKit: "trap-808",
    loops: 1,
    tailSeconds: 0,
    sampleRate: 44100,
  });

  let maxPeak = 0;
  let sumL = 0;
  let sumR = 0;
  for (let i = 0; i < left.length; i++) {
    const l = left[i];
    const r = right[i];
    assert.ok(Number.isFinite(l) && Number.isFinite(r), `Non-finite sample at ${i}`);
    maxPeak = Math.max(maxPeak, Math.abs(l), Math.abs(r));
    sumL += l;
    sumR += r;
  }

  const dcL = Math.abs(sumL / left.length);
  const dcR = Math.abs(sumR / right.length);

  assert.ok(maxPeak > 0.15, `Expected audible mastered output, got peak ${maxPeak}`);
  assert.ok(
    maxPeak <= MASTER_BUS_CONFIG.peakCeiling + 1e-6,
    `Master peak (${maxPeak}) exceeded -1.0 dBFS ceiling (${MASTER_BUS_CONFIG.peakCeiling})`,
  );
  assert.ok(dcL < 0.002 && dcR < 0.002, `DC offset too high: L=${dcL}, R=${dcR}`);
});

test("WAV DSP Arrangement Isolation: zero lingering melody, 808, open-hat, or delay bleed across sections", () => {
  const bpm = 140;
  const sampleRate = 44100;
  const melodyLayers = [
    { id: "lead", label: "Lead", synthType: "pad", style: "trap-br", key: "C", scale: "natural-minor", muted: false, result: null },
  ];

  // Block 0 has loud sustained melody, sustained 808, and open-hat right up to the boundary (step 15)
  const loudIntro = {
    id: "intro-loud",
    type: "intro",
    startStep: 0,
    durationSteps: 16,
    energy: 0.9,
    attempt: 0,
    melodyResults: [
      {
        layerId: "lead",
        result: {
          engine: "melody",
          seed: 42,
          style: "trap-br",
          bpm,
          key: "C",
          scale: "natural-minor",
          notes: [
            { step: 12, note: 67, velocity: 125, duration: 8 },
            { step: 15, note: 72, velocity: 127, duration: 8 },
          ],
        },
      },
    ],
    bass: {
      engine: "bass",
      seed: 42,
      style: "trap-br",
      bpm,
      key: "C",
      notes: [{ step: 14, note: 36, velocity: 127, duration: 8 }],
    },
    drums: {
      engine: "drums",
      seed: 42,
      style: "trap-br",
      bpm,
      hits: [
        { step: 14, drum: "kick", velocity: 120 },
        { step: 15, drum: "openhat", velocity: 127 },
      ],
    },
  };

  // Block 1 is completely silent — any energy here would indicate legacy bleed from Block 0
  const silentVerse = {
    id: "verse-silent",
    type: "verse",
    startStep: 16,
    durationSteps: 16,
    energy: 0.5,
    attempt: 0,
    melodyResults: [
      {
        layerId: "lead",
        result: {
          engine: "melody",
          seed: 43,
          style: "trap-br",
          bpm,
          key: "C",
          scale: "natural-minor",
          notes: [],
        },
      },
    ],
    bass: {
      engine: "bass",
      seed: 43,
      style: "trap-br",
      bpm,
      key: "C",
      notes: [],
    },
    drums: {
      engine: "drums",
      seed: 43,
      style: "trap-br",
      bpm,
      hits: [],
    },
  };

  const { left, right } = renderDspAudio({
    bpm,
    melodyLayers,
    blocks: [loudIntro, silentVerse],
    bassDrive: "warm",
    drumKit: "trap-808",
    loops: 1,
    tailSeconds: 0,
    sampleRate,
  });

  const secPerStep = (60 / bpm) / 4;
  const block1StartSample = Math.round(16 * secPerStep * sampleRate);
  // Allow 18ms for the DC blocker filter impulse to settle after the hard boundary fade
  const settleOffset = Math.ceil(0.018 * sampleRate);

  let block0Peak = 0;
  for (let i = 0; i < block1StartSample; i++) {
    block0Peak = Math.max(block0Peak, Math.abs(left[i]), Math.abs(right[i]));
  }
  assert.ok(block0Peak > 0.1, `Expected strong audio in Block 0, got ${block0Peak}`);

  let block1BleedPeak = 0;
  for (let i = block1StartSample + settleOffset; i < left.length; i++) {
    block1BleedPeak = Math.max(block1BleedPeak, Math.abs(left[i]), Math.abs(right[i]));
  }

  assert.ok(
    block1BleedPeak < 0.003,
    `Detected legacy bleed into silent Block 1: peak=${block1BleedPeak}`,
  );
});

test("WAV DSP All 5 Drum Kits: deterministic & within master ceiling", () => {
  const kits = ["trap-808", "drill-punch", "funk-tamborzao", "boom-bap", "amapiano-log"];

  for (const drumKit of kits) {
    const opts = {
      bpm: 132,
      melodyLayers: [],
      blocks: [{
        id: `b-${drumKit}`,
        type: "drop",
        startStep: 0,
        durationSteps: 16,
        energy: 1,
        attempt: 0,
        melodyResults: [],
        bass: {
          engine: "bass",
          seed: 7,
          style: "trap-br",
          bpm: 132,
          key: "C",
          notes: [{ step: 0, note: 36, velocity: 115, duration: 4 }],
        },
        drums: {
          engine: "drums",
          seed: 7,
          style: "trap-br",
          bpm: 132,
          hits: [
            { step: 0, drum: "kick", velocity: 120 },
            { step: 2, drum: "hat", velocity: 100, roll: { count: 3, velocityCurve: "crescendo" } },
            { step: 4, drum: "snare", velocity: 115 },
            { step: 8, drum: "clap", velocity: 115 },
            { step: 12, drum: "openhat", velocity: 105 },
          ],
        },
      }],
      drumKit,
      bassDrive: "warm",
      loops: 1,
      tailSeconds: 0,
      sampleRate: 22050,
    };

    const r1 = renderDspAudio(opts);
    const r2 = renderDspAudio(opts);

    let peak = 0;
    for (let i = 0; i < r1.left.length; i++) {
      assert.equal(r1.left[i], r2.left[i], `Non-deterministic left sample for kit ${drumKit}`);
      assert.equal(r1.right[i], r2.right[i], `Non-deterministic right sample for kit ${drumKit}`);
      peak = Math.max(peak, Math.abs(r1.left[i]), Math.abs(r1.right[i]));
    }
    assert.ok(peak > 0.05 && peak <= MASTER_BUS_CONFIG.peakCeiling + 1e-6, `Kit ${drumKit} peak out of bounds: ${peak}`);
  }
});

test("SampleAccurateAudioEngine: section boundary clamps durations, flushes transient tails, and skips redundant rebuilds", () => {
  const { ctx, createdOscillators } = createMockAudioContext();
  const engine = new SampleAccurateAudioEngine();
  engine.ctx = ctx;

  // Trigger internal master/delay/sidechain setup by wiring the transport nodes
  engine.masterGain = ctx.createGain();
  engine.delayNode = ctx.createDelay();
  engine.delayGain = ctx.createGain();
  engine.delayGain.gain.value = 0.24;
  engine.delayReturnGain = ctx.createGain();
  engine.delayReturnGain.gain.value = 0.65;
  engine.bassSidechainGain = ctx.createGain();
  engine.bassSidechainGain.gain.value = 1.0;

  const layer = {
    id: "lead",
    label: "Lead",
    synthType: "pad",
    style: "trap-br",
    key: "C",
    scale: "natural-minor",
    muted: false,
    result: null,
  };

  const blocks = [
    {
      id: "sec-0",
      type: "intro",
      startStep: 0,
      durationSteps: 16,
      energy: 0.5,
      attempt: 0,
      melodyResults: [{
        layerId: "lead",
        result: {
          engine: "melody",
          seed: 1,
          style: "trap-br",
          bpm: 120,
          key: "C",
          scale: "natural-minor",
          // Note at step 15 with huge duration (8 steps) — must be clamped to section 0 end (step 16)
          notes: [{ step: 15, note: 60, velocity: 100, duration: 8 }],
        },
      }],
      bass: {
        engine: "bass",
        seed: 1,
        style: "trap-br",
        bpm: 120,
        key: "C",
        notes: [{ step: 15, note: 36, velocity: 110, duration: 8 }],
      },
      drums: { engine: "drums", seed: 1, style: "trap-br", bpm: 120, hits: [] },
    },
    {
      id: "sec-1",
      type: "drop",
      startStep: 16,
      durationSteps: 16,
      energy: 1,
      attempt: 0,
      melodyResults: [{
        layerId: "lead",
        result: {
          engine: "melody",
          seed: 2,
          style: "trap-br",
          bpm: 120,
          key: "C",
          scale: "natural-minor",
          notes: [{ step: 0, note: 67, velocity: 100, duration: 2 }],
        },
      }],
      bass: { engine: "bass", seed: 2, style: "trap-br", bpm: 120, key: "C", notes: [] },
      drums: { engine: "drums", seed: 2, style: "trap-br", bpm: 120, hits: [] },
    },
  ];

  const params = {
    bpm: 120,
    melodyLayers: [layer],
    bass: blocks[0].bass,
    drums: blocks[0].drums,
    muteBass: false,
    muteDrums: false,
    bassDrive: "warm",
    drumKit: "trap-808",
    blocks,
  };

  engine.prepareStepEvents(params);
  const firstRef = engine.indexedEvents;
  assert.equal(firstRef.length, 32);
  assert.equal(firstRef[15].sectionIndex, 0);
  assert.equal(firstRef[15].sectionEndStep, 16);
  assert.equal(firstRef[16].sectionIndex, 1);
  assert.equal(firstRef[16].sectionStartStep, 16);

  // Calling prepareStepEvents again with identical inputs must skip redundant re-indexing
  engine.prepareStepEvents(params);
  assert.strictEqual(engine.indexedEvents, firstRef, "Identical prepareStepEvents call should skip redundant rebuild");

  // Schedule step 15 (last step of section 0) at t=2.0s; 1 step at 120 BPM = 0.125s
  const stepDuration = (60 / 120) / 4; // 0.125s
  engine.bpm = 120;
  engine.playbackMode = "all";
  engine.lastScheduledSectionIndex = 0;
  engine.scheduleStepEvents(15, 2.0, stepDuration);

  // Every oscillator started at step 15 must stop at or near the section 0 boundary (<= 2.0 + 0.125 + 0.06s)
  assert.ok(createdOscillators.length > 0, "Expected oscillators scheduled for step 15");
  for (const osc of createdOscillators) {
    assert.ok(
      osc.stoppedAt !== null && Number.isFinite(osc.stoppedAt) && osc.stoppedAt <= 2.0 + stepDuration + 0.06,
      `Oscillator stopped too late (${osc.stoppedAt}) — would bleed into next arrangement block`,
    );
  }

  // Schedule step 16 (first step of section 1) at t=2.125s — must flush transient tails (delay feedback & return damped)
  const feedbackCallsBefore = engine.delayGain.gain.calls.length;
  engine.scheduleStepEvents(16, 2.125, stepDuration);
  const feedbackCallsAfter = engine.delayGain.gain.calls.slice(feedbackCallsBefore);
  const dampedToNearZero = feedbackCallsAfter.some(
    (c) => (c.op === "linearRampToValueAtTime" || c.op === "setValueAtTime") && c.v <= 0.001,
  );
  assert.ok(dampedToNearZero, "Section boundary transition must damp delay feedback to ~0");

  // Stop must flush delay without leaving lingering active voices and restore sidechain to 1.0
  engine.stop();
  assert.equal(engine.activeNodes.size, 0);
  assert.equal(engine.bassSidechainGain.gain.value, 1.0);
});

test("808 Bass Register: all 12 keys stay locked in deep sub-bass sweet spot with zero high-pitched notes", () => {
  const allKeys = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

  for (const key of allKeys) {
    const soloBass = generateBass({
      style: "trap-br",
      bpm: 140,
      key,
      scale: "natural-minor",
      complexity: 5,
      bassOctave: -24,
      seed: 777,
    });
    assert.ok(soloBass.notes.length > 0, `Expected bass notes for key ${key}`);
    for (const n of soloBass.notes) {
      assert.ok(
        n.note >= 28 && n.note <= 39,
        `Key ${key} solo bass note ${n.note} outside deep sub range [28..39]`,
      );
    }

    const deepSolo = generateBass({
      style: "trap-uk",
      bpm: 142,
      key,
      scale: "harmonic-minor",
      complexity: 5,
      bassOctave: -36,
      seed: 888,
    });
    for (const n of deepSolo.notes) {
      assert.ok(
        n.note >= 24 && n.note <= 35,
        `Key ${key} deep sub note ${n.note} outside [24..35]`,
      );
    }

    const composed = generateFullComposition({
      bpm: 140,
      key,
      globalScale: "natural-minor",
      complexity: 5,
      bassStyle: "trap-br",
      bassOctave: -24,
      drumStyle: "trap-br",
      drumPattern: "standard",
      melodyLayers: [{
        id: "lead",
        label: "Lead",
        synthType: "lead",
        style: "trap-br",
        key,
        scale: "natural-minor",
        muted: false,
      }],
      seed: 1234,
    });
    for (const block of composed.blocks) {
      for (const n of block.bass.notes) {
        assert.ok(
          n.note >= 28 && n.note <= 39,
          `Key ${key} block ${block.type} bass note ${n.note} outside deep sub range [28..39]`,
        );
      }
    }
  }

  // Legacy high bass notes (e.g. G3=55 or C4=60) are folded down while preserving pitch class
  assert.equal(clampPlaybackBassMidi(55) % 12, 55 % 12);
  assert.ok(clampPlaybackBassMidi(55) <= 43);
  assert.equal(clampPlaybackBassMidi(60) % 12, 60 % 12);
  assert.ok(clampPlaybackBassMidi(60) <= 43);
});

function measureFreqMagnitude(samples, startIdx, length, targetFreq, sampleRate) {
  let re = 0;
  let im = 0;
  const omega = (2 * Math.PI * targetFreq) / sampleRate;
  for (let i = 0; i < length; i++) {
    const s = samples[startIdx + i] ?? 0;
    // Hann window reduces spectral leakage
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (length - 1)));
    const angle = omega * i;
    re += s * w * Math.cos(angle);
    im -= s * w * Math.sin(angle);
  }
  return Math.hypot(re, im) / length;
}

test("808 Bass Timbre Spectral Balance: pure sub dominance, warm low-mid harmonics, zero harsh buzz", () => {
  const sampleRate = 44100;
  const drives = ["clean", "warm", "overdrive"];

  for (const bassDrive of drives) {
    const { left } = renderDspAudio({
      bpm: 120,
      melodyLayers: [],
      blocks: [{
        id: `bass-${bassDrive}`,
        type: "drop",
        startStep: 0,
        durationSteps: 16,
        energy: 1,
        attempt: 0,
        melodyResults: [],
        bass: {
          engine: "bass",
          seed: 1,
          style: "trap-br",
          bpm: 120,
          key: "A",
          // MIDI 33 = A1 = 55.0 Hz exact fundamental
          notes: [{ step: 0, note: 33, velocity: 120, duration: 8, slide: false }],
        },
        drums: { engine: "drums", seed: 1, style: "trap-br", bpm: 120, hits: [] },
      }],
      bassDrive,
      loops: 1,
      tailSeconds: 0,
      sampleRate,
    });

    // Analyze steady-state body (after 35ms pitch dive)
    const startIdx = Math.floor(0.04 * sampleRate);
    const windowLen = Math.floor(0.32 * sampleRate);
    const fund55 = measureFreqMagnitude(left, startIdx, windowLen, 55, sampleRate);
    const harm110 = measureFreqMagnitude(left, startIdx, windowLen, 110, sampleRate);
    const buzz1500 = measureFreqMagnitude(left, startIdx, windowLen, 1500, sampleRate);
    const buzz2400 = measureFreqMagnitude(left, startIdx, windowLen, 2400, sampleRate);

    assert.ok(fund55 > 0.06, `Drive ${bassDrive}: weak 55Hz sub fundamental (${fund55})`);
    assert.ok(fund55 > harm110, `Drive ${bassDrive}: sub fundamental (${fund55}) must dominate 2nd harmonic (${harm110})`);
    assert.ok(
      buzz1500 < fund55 * 0.04 && buzz2400 < fund55 * 0.03,
      `Drive ${bassDrive}: excessive harsh buzz (1500Hz=${buzz1500}, 2400Hz=${buzz2400}, fund=${fund55})`,
    );
  }
});

test("Versão Natal presets: all 3 Christmas presets generate valid deep-bass arrangements and clean WAV master", () => {
  const natalIds = ["17-natal-trapbell", "18-natal-lofi", "19-natal-funk"];

  for (const id of natalIds) {
    const preset = ARTIST_PRESETS[id];
    assert.ok(preset, `Missing Christmas preset ${id}`);

    const layers = (preset.preferredSynths ?? ["pluck", "pad"]).map((synthType, idx) => ({
      id: `layer-${idx + 1}`,
      label: `Layer ${idx + 1}`,
      synthType,
      style: preset.style,
      key: preset.key,
      scale: preset.scale,
      muted: false,
    }));

    const composed = generateFullComposition({
      presetId: id,
      bpm: preset.bpm,
      key: preset.key,
      globalScale: preset.scale,
      complexity: preset.complexity,
      bassStyle: preset.style,
      bassOctave: -24,
      drumStyle: preset.style,
      drumPattern: "standard",
      melodyLayers: layers,
      seed: 2512,
    });

    assert.equal(composed.blocks.length, 3, `Preset ${id} should build 3 arrangement blocks`);
    for (const block of composed.blocks) {
      assert.ok(block.bass.notes.length > 0, `Preset ${id} block ${block.type} must have bass notes`);
      for (const n of block.bass.notes) {
        assert.ok(n.note >= 28 && n.note <= 39, `Preset ${id} bass note ${n.note} out of deep sub range`);
      }
    }

    const { left, right } = renderDspAudio({
      bpm: preset.bpm,
      melodyLayers: layers,
      blocks: composed.blocks,
      bassDrive: "warm",
      drumKit: "trap-808",
      loops: 1,
      tailSeconds: 0,
      sampleRate: 22050,
    });

    let peak = 0;
    for (let i = 0; i < left.length; i++) {
      assert.ok(Number.isFinite(left[i]) && Number.isFinite(right[i]));
      peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
    }
    assert.ok(peak > 0.08 && peak <= MASTER_BUS_CONFIG.peakCeiling + 1e-6, `Preset ${id} peak out of ceiling: ${peak}`);
  }
});


