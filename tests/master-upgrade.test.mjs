import test from "node:test";
import assert from "node:assert/strict";

import { generateDrums } from "../lib/engines/drums.ts";
import { runMelodyPipeline } from "../lib/engines/melody-pipeline.ts";
import { rng } from "../lib/music/random.ts";
import { SampleAccurateAudioEngine } from "../lib/music/audio-transport.ts";
import { renderDspAudio } from "../lib/export/dsp-renderer.ts";
import {
  HAT_FX_CONFIGS,
  MASTER_BUS_CONFIG,
  MASTER_PROFILES,
} from "../lib/music/synthesis-presets.ts";

function measureFreqMag(samples, startIdx, length, targetFreq, sampleRate) {
  let re = 0;
  let im = 0;
  const omega = (2 * Math.PI * targetFreq) / sampleRate;
  for (let i = 0; i < length; i++) {
    const s = samples[startIdx + i] ?? 0;
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (length - 1)));
    const angle = omega * i;
    re += s * w * Math.cos(angle);
    im -= s * w * Math.sin(angle);
  }
  return Math.hypot(re, im) / length;
}

test("Master Upgrade - Drums generate expressive hi-hat rolls with velocity, pitch, and filter curves deterministically", () => {
  const d1 = generateDrums({
    style: "trap-uk",
    bpm: 142,
    seed: 90210,
    complexity: 5,
    rollDensity: 95,
  });
  const d2 = generateDrums({
    style: "trap-uk",
    bpm: 142,
    seed: 90210,
    complexity: 5,
    rollDensity: 95,
  });

  assert.deepEqual(d1, d2, "Same seed must produce identical upgraded drum rolls");

  const rolls = d1.hits.filter((h) => h.drum === "hat" && h.roll && h.roll.count > 1);
  assert.ok(rolls.length > 0, "Expected hi-hat rolls with high rollDensity");

  const hasDynamicVel = rolls.some(
    (h) => h.roll.velocityCurve === "crescendo" || h.roll.velocityCurve === "decrescendo"
  );
  const hasFilterSweep = rolls.some((h) => Boolean(h.roll.filterCurve));
  const hasPitchCurve = rolls.some((h) => Boolean(h.roll.pitchCurve));

  assert.ok(hasDynamicVel, "Hi-hat rolls should use expressive crescendo/decrescendo velocity curves");
  assert.ok(hasFilterSweep, "Hi-hat rolls should include dynamic filter sweep curves");
  assert.ok(hasPitchCurve, "UK Drill / Trap rolls should include pitch drop/bounce curves");
});

test("Master Upgrade - Melody pipeline produces deterministic, collision-free musical hooks across genres", () => {
  const styles = ["trap-br", "trap-uk", "funk", "amapiano", "boombap-default"];
  for (const style of styles) {
    const m1 = runMelodyPipeline(
      { style, bpm: 140, key: "G#", scale: "natural-minor", complexity: 4, seed: 31415 },
      rng(31415),
    );
    const m2 = runMelodyPipeline(
      { style, bpm: 140, key: "G#", scale: "natural-minor", complexity: 4, seed: 31415 },
      rng(31415),
    );
    assert.deepEqual(m1, m2, `Melody pipeline must be deterministic for ${style}`);
    assert.ok(m1.length >= 4, `Expected musical hook notes for ${style}, got ${m1.length}`);

    const uniqueSteps = new Set(m1.map((n) => n.step));
    assert.equal(uniqueSteps.size, m1.length, `Duplicate steps found in ${style}`);
  }
});

test("Master Upgrade - AudioTransport recovers O(1) from tab-sleep lag spikes without freezing or bursting", () => {
  const engine = new SampleAccurateAudioEngine();
  let scheduledSteps = 0;

  // Minimal mock context with jumpable clock
  const mockCtx = {
    currentTime: 1.0,
    sampleRate: 44100,
    state: "running",
  };
  engine.ctx = mockCtx;
  engine.isPlaying = true;
  engine.isLooping = true;
  engine.bpm = 140;
  engine.patternLengthSteps = 48;
  engine.transportStartTime = 1.0;
  engine.nextAbsoluteStep = 0;
  engine.scheduleStepEvents = () => {
    scheduledSteps += 1;
  };

  // Simulate browser tab frozen for 45 seconds (~420 steps behind!)
  mockCtx.currentTime = 46.0;
  engine.scheduleTick();

  const stepDuration = 60 / 140 / 4;
  const nextScheduledTime = engine.transportStartTime + engine.nextAbsoluteStep * stepDuration;

  // Must recover in O(1) and only schedule the active lookahead window (<= 4 steps), never 400+ stale steps!
  assert.ok(
    scheduledSteps >= 1 && scheduledSteps <= 4,
    `Lag-spike recovery scheduled unexpected step count (${scheduledSteps}) — risk of audio burst/freeze`,
  );
  assert.ok(
    nextScheduledTime >= mockCtx.currentTime + 0.14,
    `Scheduler clock must catch up past lookahead window (got ${nextScheduledTime} vs ${mockCtx.currentTime})`,
  );
});

test("Master Upgrade - All 4 Master EQ profiles & 4 Hi-Hat FX modes stay within -1.0 dBFS with distinct sonic character", () => {
  const sampleRate = 22050;
  const baseBlock = {
    id: "master-test",
    type: "drop",
    startStep: 0,
    durationSteps: 16,
    energy: 1,
    attempt: 0,
    melodyResults: [
      {
        layerId: "bell",
        result: {
          engine: "melody",
          seed: 5,
          style: "trap-br",
          bpm: 140,
          key: "C",
          scale: "natural-minor",
          notes: [
            { step: 0, note: 60, velocity: 105, duration: 2 },
            { step: 3, note: 63, velocity: 95, duration: 2 },
            { step: 6, note: 67, velocity: 100, duration: 2 },
            { step: 10, note: 70, velocity: 98, duration: 2 },
          ],
        },
      },
    ],
    bass: {
      engine: "bass",
      seed: 5,
      style: "trap-br",
      bpm: 140,
      key: "C",
      notes: [
        { step: 0, note: 33, velocity: 118, duration: 6 },
        { step: 8, note: 36, velocity: 115, duration: 6 },
      ],
    },
    drums: {
      engine: "drums",
      seed: 5,
      style: "trap-br",
      bpm: 140,
      hits: [
        { step: 0, drum: "kick", velocity: 118 },
        {
          step: 2,
          drum: "hat",
          velocity: 110,
          roll: {
            count: 4,
            velocityCurve: "crescendo",
            pitchCurve: { startCents: 0, endCents: -500, durationMs: 140 },
            filterCurve: { startHz: 4500, endHz: 9200, durationMs: 140 },
          },
        },
        { step: 4, drum: "snare", velocity: 116 },
        { step: 8, drum: "clap", velocity: 112 },
        { step: 12, drum: "open-hat", velocity: 104 },
      ],
    },
  };

  const layers = [
    {
      id: "bell",
      label: "Pluck / Sinos",
      synthType: "pluck",
      style: "trap-br",
      key: "C",
      scale: "natural-minor",
      muted: false,
      result: null,
    },
  ];

  const rendersByProfile = {};
  for (const profile of Object.keys(MASTER_PROFILES)) {
    const res = renderDspAudio({
      bpm: 140,
      melodyLayers: layers,
      blocks: [baseBlock],
      masterProfile: profile,
      hatFxMode: "stereo-shimmer",
      sampleRate,
    });
    rendersByProfile[profile] = res;

    let maxPeak = 0;
    let stereoDiffSum = 0;
    for (let i = 0; i < res.left.length; i++) {
      assert.ok(Number.isFinite(res.left[i]) && Number.isFinite(res.right[i]));
      maxPeak = Math.max(maxPeak, Math.abs(res.left[i]), Math.abs(res.right[i]));
      stereoDiffSum += Math.abs(res.left[i] - res.right[i]);
    }
    assert.ok(maxPeak > 0.1, `Master profile ${profile} produced silent output`);
    assert.ok(
      maxPeak <= MASTER_BUS_CONFIG.peakCeiling + 1e-6,
      `Master profile ${profile} exceeded -1.0 dBFS ceiling: ${maxPeak}`,
    );
    assert.ok(
      stereoDiffSum > 1.0,
      `Expected stereo field (L !== R) from 3D hats, plate reverb & ping-pong delay in ${profile}`,
    );
  }

  // Verify real spectral EQ differences between mastering profiles:
  // airy-hifi (+2.8dB air shelf) must have more 7.5kHz sparkle than lofi-tape (-3.2dB air shelf)
  const startIdx = Math.floor(0.1 * sampleRate);
  const winLen = Math.floor(0.8 * sampleRate);
  const lofiHigh = measureFreqMag(rendersByProfile["lofi-tape"].left, startIdx, winLen, 7500, sampleRate);
  const airyHigh = measureFreqMag(rendersByProfile["airy-hifi"].left, startIdx, winLen, 7500, sampleRate);
  assert.ok(
    airyHigh > lofiHigh,
    `Expected airy-hifi (${airyHigh}) to have brighter top end than lofi-tape (${lofiHigh})`,
  );

  // club-bass (+3.1dB @ 58Hz) must have stronger 55Hz sub weight than airy-hifi (+1.1dB @ 65Hz)
  const clubSub = measureFreqMag(rendersByProfile["club-bass"].left, startIdx, winLen, 55, sampleRate);
  const airySub = measureFreqMag(rendersByProfile["airy-hifi"].left, startIdx, winLen, 55, sampleRate);
  assert.ok(
    clubSub > airySub,
    `Expected club-bass (${clubSub}) to have deeper sub punch than airy-hifi (${airySub})`,
  );

  // Test all 4 Hat FX modes render cleanly within ceiling
  for (const hatFxMode of Object.keys(HAT_FX_CONFIGS)) {
    const res = renderDspAudio({
      bpm: 140,
      melodyLayers: layers,
      blocks: [baseBlock],
      hatFxMode,
      sampleRate,
    });
    let maxPeak = 0;
    for (let i = 0; i < res.left.length; i++) {
      maxPeak = Math.max(maxPeak, Math.abs(res.left[i]), Math.abs(res.right[i]));
    }
    assert.ok(maxPeak <= MASTER_BUS_CONFIG.peakCeiling + 1e-6, `HatFX ${hatFxMode} exceeded ceiling`);
  }
});

test("Mobile Smoothness & Groove Tightness - Hi-hats stay pocketed (<=2 non-adjacent rolls/bar) and melody notes never overlap", async () => {
  const { getMelodySynthConfig } = await import("../lib/music/synthesis-presets.ts");
  const styles = ["trap-br", "trap-uk", "trap-usa", "funk", "amapiano", "boombap-default"];

  for (const style of styles) {
    const drums = generateDrums({
      style,
      bpm: 140,
      seed: 4242,
      complexity: 5,
      rollDensity: 90,
    });
    const rolls = drums.hits
      .filter((h) => h.drum === "hat" && h.roll && h.roll.count > 1)
      .sort((a, b) => a.step - b.step);
    const openHats = drums.hits.filter((h) => h.drum === "open-hat");

    assert.ok(rolls.length <= 2, `Expected <=2 hi-hat rolls per bar in ${style}, got ${rolls.length}`);
    assert.ok(openHats.length <= 2, `Expected <=2 open-hats per bar in ${style}, got ${openHats.length}`);
    for (let i = 1; i < rolls.length; i++) {
      assert.ok(
        rolls[i].step - rolls[i - 1].step >= 3,
        `Adjacent hi-hat rolls detected in ${style} at steps ${rolls[i - 1].step} and ${rolls[i].step}`,
      );
    }

    const melody = runMelodyPipeline(
      { style, bpm: 140, key: "C", scale: "natural-minor", complexity: 4, seed: 4242 },
      rng(4242),
    );
    for (let i = 0; i < melody.length - 1; i++) {
      assert.ok(
        melody[i].step + melody[i].duration <= melody[i + 1].step,
        `Overlapping melody note in ${style}: step ${melody[i].step} dur ${melody[i].duration} overlaps ${melody[i + 1].step}`,
      );
    }
  }

  // Verify alias-free FM carrier invariant across all synth types
  for (const synthType of ["lead", "pad", "pluck", "arp"]) {
    const cfg = getMelodySynthConfig(synthType, "trap-br");
    if (cfg.fmIndex > 0) {
      assert.equal(cfg.osc1Type, "sine", `FM synth ${synthType} must use pure sine carrier to avoid buzz`);
      assert.ok(cfg.fmIndex <= 1.1, `FM synth ${synthType} index (${cfg.fmIndex}) too high — risk of aliasing`);
    }
    assert.ok(cfg.voiceCount <= 2, `Synth ${synthType} voiceCount (${cfg.voiceCount}) should stay <=2 for mobile smoothness`);
  }
});

test("Preset Hi-Hat Cleanliness - Zero same-step collisions, non-adjacent rolls, >=29ms sub-hit spacing & whistle-free spectrum across all 19 artist presets", async () => {
  const { ARTIST_PRESETS } = await import("../lib/music/styles.ts");
  const { generateFullComposition } = await import("../lib/music/full-composition.ts");
  const { buildGrooveEventPlan } = await import("../lib/music/groove-plan.ts");
  const { DRUM_KIT_SYNTH_CONFIGS } = await import("../lib/music/synthesis-presets.ts");

  // 1. Verify every drum kit keeps metallic partials strictly in upper cymbal shimmer band (>= 5kHz)
  for (const [kitId, cfg] of Object.entries(DRUM_KIT_SYNTH_CONFIGS)) {
    assert.ok(cfg.hatNoiseRatio >= 0.7, `Kit ${kitId} hatNoiseRatio (${cfg.hatNoiseRatio}) should stay noise-forward`);
    for (const freq of cfg.hatInharmonicFreqs) {
      assert.ok(freq >= 5000, `Kit ${kitId} partial ${freq}Hz is too low and risks mid-range metallic buzz`);
    }
  }

  // 2. Verify all 19 artist presets produce clean, pocketed, collision-free hi-hats across intro/verse/drop
  for (const [presetId, cfg] of Object.entries(ARTIST_PRESETS)) {
    if (presetId === "custom") continue;
    const comp = generateFullComposition({
      presetId,
      bpm: cfg.bpm,
      key: cfg.key,
      globalScale: cfg.scale,
      complexity: cfg.complexity,
      bassStyle: cfg.style,
      bassOctave: -24,
      drumStyle: cfg.style,
      drumPattern: "standard",
      swing: 25,
      rollDensity: 65,
      humanize: 45,
      melodyLayers: [
        {
          id: "l1",
          style: cfg.style,
          key: cfg.key,
          scale: cfg.scale,
          muted: false,
          label: "Lead",
          synthType: "pluck",
        },
      ],
      seed: 12345,
      variationIndex: 0,
      candidateCount: 3,
    });

    for (const block of comp.blocks) {
      const hats = block.drums.hits.filter((h) => h.drum === "hat" || h.drum === "open-hat");
      const seenSteps = new Set();
      for (const h of hats) {
        assert.ok(
          !seenSteps.has(h.step),
          `Preset ${presetId} [${block.type}] has same-step hat/open-hat collision at step ${h.step}`,
        );
        seenSteps.add(h.step);
      }

      const rolls = hats
        .filter((h) => h.roll && h.roll.count > 1)
        .sort((a, b) => a.step - b.step);
      assert.ok(
        rolls.length <= 2,
        `Preset ${presetId} [${block.type}] has too many rolls (${rolls.length})`,
      );
      for (let i = 1; i < rolls.length; i++) {
        assert.ok(
          rolls[i].step - rolls[i - 1].step >= 3,
          `Preset ${presetId} [${block.type}] has adjacent rolls at steps ${rolls[i - 1].step} and ${rolls[i].step}`,
        );
      }

      const plan = buildGrooveEventPlan({ hits: hats, bpm: cfg.bpm });
      for (let i = 1; i < plan.length; i++) {
        const gapMs = (plan[i].timeSeconds - plan[i - 1].timeSeconds) * 1000;
        assert.ok(
          gapMs >= 29,
          `Preset ${presetId} [${block.type}] has tangled hi-hat sub-hits ${gapMs.toFixed(1)}ms apart`,
        );
      }
    }
  }

  // 3. Verify WAV DSP hi-hat roll has crisp 9kHz air without 2.59kHz ring-mod whistle
  const sr = 44100;
  const rendered = renderDspAudio({
    bpm: 148,
    sampleRate: sr,
    drumKit: "drill-punch",
    hatFxMode: "trap-rolls",
    blocks: [
      {
        id: "hat-spec",
        type: "drop",
        startStep: 0,
        durationSteps: 16,
        bass: { engine: "bass", seed: 1, style: "trap-uk", bpm: 148, key: "C", notes: [] },
        melodyResults: [],
        drums: {
          engine: "drums",
          seed: 1,
          style: "trap-uk",
          bpm: 148,
          hits: [
            {
              step: 0,
              drum: "hat",
              velocity: 105,
              roll: {
                count: 3,
                velocityCurve: "crescendo",
                pitchCurve: { startCents: 90, endCents: -190, durationMs: 101 },
                filterCurve: { startHz: 10000, endHz: 6800, durationMs: 101 },
              },
            },
            { step: 2, drum: "hat", velocity: 95 },
            { step: 4, drum: "open-hat", velocity: 100 },
          ],
        },
      },
    ],
  });
  const whistleMag = measureFreqMag(rendered.left, 0, Math.floor(sr * 0.4), 2590, sr);
  const airMag = measureFreqMag(rendered.left, 0, Math.floor(sr * 0.4), 9000, sr);
  assert.ok(
    airMag > whistleMag * 5,
    `Expected clean hi-hat 9kHz air (${airMag}) to dominate 2.59kHz mid-whistle (${whistleMag}) by >5x`,
  );
});


