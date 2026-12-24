"use client";

import React, { useState, useEffect, useRef, useCallback, useMemo, memo, useSyncExternalStore } from "react";
import { AnimatePresence, motion } from "motion/react";
import { SlidersHorizontal, Snowflake, Sparkles, TreePine } from "lucide-react";
import { ChristmasGarland, ChristmasOverlay } from "./ChristmasOverlay";
import type {
  ArtistPresetId,
  BassDrive,
  BassOctave,
  BassResult,
  DrumKitMode,
  DrumPatternMode,
  DrumResult,
  HatFxMode,
  MasterProfileId,
  MelodyLayer,
  MelodySynthType,
  ScaleId,
  StyleId,
  TrackSettings,
} from "../lib/music/types";
import { downloadMidiBlob } from "../lib/export/midi";
import { downloadWavBlob } from "../lib/export/wav";
import { downloadZipBlob } from "../lib/export/zip-builder";
import { ARTIST_PRESETS, KEYS, SCALES, type ArtistPresetConfig } from "../lib/music/styles";
import {
  HAT_FX_CONFIGS,
  MASTER_PROFILES,
  normalizeBassMidi,
} from "../lib/music/synthesis-presets";
import {
  ArrangementBlockData,
  CompositionTimelineMetadata,
  FullCompositionIdentity,
} from "../lib/workers/protocol";
import {
  StudioWorkerClient,
  isSupersededWorkerRequest,
} from "../lib/workers/studio-worker-client";
import { SampleAccurateAudioEngine, type PlaybackMode } from "../lib/music/audio-transport";
import { TICKS_PER_STEP, buildCanonicalTimeline } from "../lib/music/canonical-timeline";
import { usePlayheadController } from "../lib/music/usePlayheadController";
import { deriveSeed } from "../lib/core/seeds/manager";
import {
  COMPOSITION_SNAPSHOT_VERSION,
  createCompositionContentId,
  deserializeCompositionSnapshot,
  serializeCompositionSnapshot,
  type CompositionSessionSnapshot,
} from "../lib/music/composition-snapshot";

// ==========================================
// SVG ICONS (Explicit dimensions & zero bugs)
// ==========================================
function IconPlay({ size = 16, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={`ui-icon ${className}`}>
      <path d="M8 5v14l11-7z" />
    </svg>
  );
}

function IconStop({ size = 16, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={`ui-icon ${className}`}>
      <path d="M6 6h12v12H6z" />
    </svg>
  );
}

function IconDice({ size = 16, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={`ui-icon ${className}`}>
      <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
      <circle cx="8.5" cy="8.5" r="1.5" fill="currentColor" />
      <circle cx="15.5" cy="8.5" r="1.5" fill="currentColor" />
      <circle cx="15.5" cy="15.5" r="1.5" fill="currentColor" />
      <circle cx="8.5" cy="15.5" r="1.5" fill="currentColor" />
      <circle cx="12" cy="12" r="1.5" fill="currentColor" />
    </svg>
  );
}

function IconDownload({ size = 16, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={`ui-icon ${className}`}>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  );
}

function IconMusic({ size = 22, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={`ui-icon ${className}`}>
      <path d="M9 18V5l12-2v13" />
      <circle cx="6" cy="18" r="3" fill="currentColor" fillOpacity="0.25" />
      <circle cx="18" cy="16" r="3" fill="currentColor" fillOpacity="0.25" />
    </svg>
  );
}

function IconMelody({ size = 24, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={`ui-icon ${className}`}>
      <rect x="2" y="4" width="20" height="16" rx="2" fill="currentColor" fillOpacity="0.15" />
      <line x1="6" y1="4" x2="6" y2="13" strokeWidth="2.2" />
      <line x1="10" y1="4" x2="10" y2="13" strokeWidth="2.2" />
      <line x1="14" y1="4" x2="14" y2="13" strokeWidth="2.2" />
      <line x1="18" y1="4" x2="18" y2="13" strokeWidth="2.2" />
    </svg>
  );
}

function IconLead({ size = 20, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={`ui-icon ${className}`}>
      <path d="M2 12c2.5-6 4.5-6 7 0s4.5 6 7 0 4.5-6 6 0" />
    </svg>
  );
}

function IconPluck({ size = 20, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={`ui-icon ${className}`}>
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    </svg>
  );
}

function IconPad({ size = 20, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={`ui-icon ${className}`}>
      <rect x="3" y="4" width="18" height="4" rx="1.5" fill="currentColor" fillOpacity="0.25" />
      <rect x="3" y="10" width="18" height="4" rx="1.5" fill="currentColor" fillOpacity="0.25" />
      <rect x="3" y="16" width="18" height="4" rx="1.5" fill="currentColor" fillOpacity="0.25" />
    </svg>
  );
}

function IconArp({ size = 20, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={`ui-icon ${className}`}>
      <path d="M3 18l4.5-6 4.5 4 4.5-7 4.5 3" />
      <circle cx="3" cy="18" r="1.5" fill="currentColor" />
      <circle cx="7.5" cy="12" r="1.5" fill="currentColor" />
      <circle cx="12" cy="16" r="1.5" fill="currentColor" />
      <circle cx="16.5" cy="9" r="1.5" fill="currentColor" />
      <circle cx="21" cy="12" r="1.5" fill="currentColor" />
    </svg>
  );
}

function IconBass({ size = 24, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={`ui-icon ${className}`}>
      <path d="M2 12h3l2.5-7 5 14 4-9 3 5 2.5-3H22" />
    </svg>
  );
}

function IconDrums({ size = 24, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={`ui-icon ${className}`}>
      <ellipse cx="12" cy="8" rx="8" ry="4" fill="currentColor" fillOpacity="0.25" />
      <path d="M4 8v8c0 2.21 3.58 4 8 4s8-1.79 8-4V8" />
      <path d="m5 4 4 4" />
      <path d="m19 4-4 4" />
    </svg>
  );
}

function IconPlus({ size = 16, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={`ui-icon ${className}`}>
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}

function IconChevronDown({ size = 16, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={`ui-icon ${className}`}>
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
}

function IconTrash({ size = 16, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={`ui-icon ${className}`}>
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  );
}

function IconVolume({ size = 16, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={`ui-icon ${className}`}>
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
    </svg>
  );
}

function IconRefresh({ size = 16, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={`ui-icon ${className}`}>
      <polyline points="23 4 23 10 17 10" />
      <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
    </svg>
  );
}



// ==========================================
// CONSTANTS & HELPERS
// ==========================================
const STYLE_OPTIONS: [StyleId, string][] = [
  ["trap-br", "Trap BR"],
  ["trap-uk", "Trap UK (Drill)"],
  ["trap-usa", "Trap EUA"],
  ["hip-hop", "Hip Hop Anos 90"],
  ["hiphop-default", "Modern Hip Hop"],
  ["funk", "Funk"],
  ["amapiano", "Amapiano"],
  ["reggae-default", "Reggae Roots"],
  ["boombap-default", "Boom Bap Classic"],
  ["dubstep-default", "Dubstep Heavy"],
];

const SYNTH_OPTIONS: [MelodySynthType, string][] = [
  ["lead", "Lead (Synth Lead)"],
  ["pad", "Pad (Warm Chords)"],
  ["pluck", "Pluck (Dark Bells)"],
  ["arp", "Arpeggio (Fast Notes)"],
];

const KEYS_LIST = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const MAX_MELODY_LAYERS = 4;
const COMPOSITION_STORAGE_KEY = "autotunel_composition_snapshot_v1";

function createUnlockedSeed(): number {
  if (typeof crypto === "undefined" || !crypto.getRandomValues) {
    throw new Error("Web Crypto indisponível para criar uma seed desbloqueada");
  }
  const values = new Uint32Array(1);
  crypto.getRandomValues(values);
  return values[0] >>> 0;
}

function deterministicIndex(
  seed: number,
  variation: number,
  namespace: string,
  length: number,
): number {
  if (length <= 0) return 0;
  return deriveSeed(String(seed), `${variation}:${namespace}`) % length;
}

const CHRISTMAS_STORAGE_KEY = "autotunel_christmas_mode";
const CHRISTMAS_CHANGE_EVENT = "autotunel-christmas-change";
const USER_PRESETS_STORAGE_KEY = "autotunel_user_presets";
const USER_PRESETS_CHANGE_EVENT = "autotunel-user-presets-change";

function subscribeChristmasMode(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("storage", onStoreChange);
  window.addEventListener(CHRISTMAS_CHANGE_EVENT, onStoreChange);
  return () => {
    window.removeEventListener("storage", onStoreChange);
    window.removeEventListener(CHRISTMAS_CHANGE_EVENT, onStoreChange);
  };
}

function getChristmasModeSnapshot(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(CHRISTMAS_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function getChristmasModeServerSnapshot(): boolean {
  return false;
}

function subscribeUserPresets(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("storage", onStoreChange);
  window.addEventListener(USER_PRESETS_CHANGE_EVENT, onStoreChange);
  return () => {
    window.removeEventListener("storage", onStoreChange);
    window.removeEventListener(USER_PRESETS_CHANGE_EVENT, onStoreChange);
  };
}

function getUserPresetsSnapshot(): string {
  if (typeof window === "undefined") return "{}";
  try {
    return window.localStorage.getItem(USER_PRESETS_STORAGE_KEY) || "{}";
  } catch {
    return "{}";
  }
}

function getUserPresetsServerSnapshot(): string {
  return "{}";
}

function createLayerId(existingIds: readonly string[] = []): string {
  let index = 1;
  while (existingIds.includes(`layer-${index}`)) {
    index += 1;
  }
  return `layer-${index}`;
}

function createDefaultLayer(
  style: StyleId,
  key: string,
  scale: ScaleId,
  synthType: MelodySynthType = "lead",
  existingIds: readonly string[] = [],
): MelodyLayer {
  const labelMap: Record<MelodySynthType, string> = {
    lead: "Lead Principal",
    pad: "Pad / Harmonia",
    pluck: "Pluck / Sinos",
    arp: "Arp / Variação",
  };
  return {
    id: createLayerId(existingIds),
    label: labelMap[synthType] || "Melodia",
    synthType,
    style,
    key,
    scale,
    muted: false,
    result: null,
  };
}

// ==========================================
// ISOLATED SEQUENCER GRID (Zero React Re-renders on Playback)
// ==========================================
interface InteractiveSequencerProps {
  sequencerId: string;
  active: Set<number>;
  heights?: Record<number, number>;
  labels?: Record<number, string>;
  colorTheme: "acid" | "cyan" | "violet";
  onStepClick: (stepIndex: number) => void;
  muted?: boolean;
  registerContainer?: (id: string, el: HTMLElement | null) => void;
  registerPlayhead?: (id: string, el: HTMLElement | null) => void;
}

const InteractiveSequencer = memo(function InteractiveSequencer({
  sequencerId,
  active,
  heights,
  labels,
  colorTheme,
  onStepClick,
  muted = false,
  registerContainer,
  registerPlayhead,
}: InteractiveSequencerProps) {
  return (
    <div
      ref={(el) => registerContainer?.(sequencerId, el)}
      data-sequencer-id={sequencerId}
      className={`sequence ${colorTheme} ${muted ? "is-muted" : ""}`}
      aria-label="Sequenciador Interativo de 16 passos"
    >
      {/* 60FPS Hardware-Accelerated Continuous Playhead Line */}
      <div
        ref={(el) => registerPlayhead?.(sequencerId, el)}
        className="playhead-line"
      />

      <div className="grid16">
        {Array.from({ length: 16 }, (_, step) => {
          const isHit = active.has(step);
          const height = heights?.[step] ?? (isHit ? 64 : 14);
          const label = labels?.[step];
          return (
            <button
              type="button"
              key={step}
              data-step-index={step}
              className={`step-col ${isHit ? "has-hit" : ""}`}
              onClick={() => onStepClick(step)}
              title={`Passo ${step + 1}${label ? `: ${label}` : ""} (Clique para editar)`}
            >
              <div className="step-bar-wrap">
                <span className={`step ${isHit ? "on" : ""}`} style={{ height: `${height}px` }} />
              </div>
              <span className="step-num">{step + 1}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
});

// ==========================================
// MELODY LAYER CARD COMPONENT
// ==========================================
interface MelodyLayerCardProps {
  layer: MelodyLayer;
  index: number;
  totalLayers: number;
  busy: string | null;
  onUpdate: (id: string, patch: Partial<MelodyLayer>) => void;
  onGenerate: (layerId: string, customSeed?: number) => void;
  onRemove: (id: string) => void;
  onToggleStep: (layerId: string, step: number) => void;
  trackSettings: TrackSettings | undefined;
  onVolumeChange: (id: string, vol: number) => void;
  registerContainer?: (id: string, el: HTMLElement | null) => void;
  registerPlayhead?: (id: string, el: HTMLElement | null) => void;
}

const MelodyLayerCard = memo(function MelodyLayerCard({
  layer,
  index,
  totalLayers,
  busy,
  onUpdate,
  onGenerate,
  onRemove,
  onToggleStep,
  trackSettings,
  onVolumeChange,
  registerContainer,
  registerPlayhead,
}: MelodyLayerCardProps) {
  const steps = new Set(layer.result?.notes.map((n) => n.step) ?? []);
  const heights: Record<number, number> = {};
  const labels: Record<number, string> = {};
  layer.result?.notes.forEach((n) => {
    heights[n.step] = Math.max(22, Math.min(84, 28 + (n.note - 48) * 2.2));
    labels[n.step] = `Nota ${n.note}`;
  });

  const layerNum = String(index + 1).padStart(2, "0");

  return (
    <div className={`melody-layer-card melody ${layer.muted ? "muted-track" : ""}`}>
      <div className="layer-header">
        <div className="layer-identity">
          <span className="engine-icon-badge acid">
            <IconMusic size={24} />
          </span>
          <div className="layer-info">
            <span className="layer-label">
              <span className="layer-pill">#{layerNum}</span> {layer.label}
            </span>
            <span className="layer-sub">{SCALES[layer.scale]?.label || "Escala Personalizada"}</span>
          </div>
        </div>
        <div className="layer-actions-head">
          <button
            type="button"
            className={`btn-mute ${layer.muted ? "active" : ""}`}
            onClick={() => onUpdate(layer.id, { muted: !layer.muted })}
          >
            {layer.muted ? "MUTADO" : "MUTE"}
          </button>
          {totalLayers > 1 && (
            <button
              type="button"
              className="btn-remove-layer"
              onClick={() => onRemove(layer.id)}
              title="Remover camada"
            >
              <IconTrash size={14} />
            </button>
          )}
        </div>
      </div>

      <div className="track-volume-row">
        <IconVolume className="vol-icon" />
        <input
          type="range"
          min="0"
          max="1"
          step="0.01"
          value={trackSettings?.volume ?? 0.8}
          onChange={(e) => onVolumeChange(layer.id, Number(e.target.value))}
        />
        <span className="vol-pct">{Math.round((trackSettings?.volume ?? 0.8) * 100)}%</span>
      </div>

      <div className="controls controls-4col">
        <label>
          Estilo
          <select value={layer.style} onChange={(e) => onUpdate(layer.id, { style: e.target.value as StyleId })}>
            {STYLE_OPTIONS.map(([val, lbl]) => (
              <option key={val} value={val}>
                {lbl}
              </option>
            ))}
          </select>
        </label>
        <label>
          Tom
          <select value={layer.key} onChange={(e) => onUpdate(layer.id, { key: e.target.value })}>
            {KEYS_LIST.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          Escala
          <select value={layer.scale} onChange={(e) => onUpdate(layer.id, { scale: e.target.value as ScaleId })}>
            {Object.entries(SCALES).map(([id, info]) => (
              <option key={id} value={id}>
                {info.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Timbre
          <select
            value={layer.synthType}
            onChange={(e) => {
              const synthType = e.target.value as MelodySynthType;
              const labelMap: Record<MelodySynthType, string> = {
                lead: "Lead Principal",
                pad: "Pad / Harmonia",
                pluck: "Pluck / Sinos",
                arp: "Arp / Variação",
              };
              onUpdate(layer.id, { synthType, label: labelMap[synthType] });
            }}
          >
            {SYNTH_OPTIONS.map(([val, lbl]) => (
              <option key={val} value={val}>
                {lbl}
              </option>
            ))}
          </select>
        </label>
      </div>

      <InteractiveSequencer
        sequencerId={layer.id}
        active={steps}
        heights={heights}
        labels={labels}
        colorTheme="acid"
        onStepClick={(step) => onToggleStep(layer.id, step)}
        muted={layer.muted}
        registerContainer={registerContainer}
        registerPlayhead={registerPlayhead}
      />

      <div className="actions">
        <button className="primary" disabled={busy !== null} onClick={() => onGenerate(layer.id)}>
          {busy === layer.id ? (
            <span>Gerando...</span>
          ) : (
            <span className="flex items-center justify-center gap-2">
              <IconDice className="w-4 h-4" /> Gerar {layer.label}
            </span>
          )}
        </button>
      </div>

      <div className="message">
        {layer.result ? (
          <span>
            <SeedInput key={layer.result.seed} seed={layer.result.seed} onApply={(s) => onGenerate(layer.id, s)} /> · <b>{layer.result.notes.length}</b> notas ativas · Clique nos passos para editar.
          </span>
        ) : (
          "Aguardando geração da camada."
        )}
      </div>
    </div>
  );
});

// ==========================================
// MAIN STUDIO COMPONENT
// ==========================================
function SeedInput({ seed, onApply, label = "Seed" }: { seed: number | string; onApply: (val: number) => void; label?: string }) {
  const [val, setVal] = useState(String(seed));

  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
      {label} <input 
        type="text"
        value={val}
        onChange={(e) => setVal(e.target.value.replace(/\D/g, ''))}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            const n = parseInt(val, 10);
            if (!isNaN(n)) onApply(n);
          }
        }}
        onBlur={() => {
          const n = parseInt(val, 10);
          if (!isNaN(n) && n !== seed) onApply(n);
        }}
        className="seed-input"
      />
    </span>
  );
}

export default function BeatStudio() {

  // Global settings (Default to Preset 1: Matuê Kenny G Trap BR)
  const [bpm, setBpm] = useState(134);
  const [bpmInput, setBpmInput] = useState("134");
  const [key, setKey] = useState("G#");
  const [globalScale, setGlobalScale] = useState<ScaleId>("natural-minor");
  const [artistPreset, setArtistPreset] = useState<ArtistPresetId>("1-matue-kennyg");
  const [complexity, setComplexity] = useState(4);
  const [isTransportOpen, setIsTransportOpen] = useState(false);
  
  // Preset Browser Modal State
  const [isPresetBrowserOpen, setIsPresetBrowserOpen] = useState(false);
  const [presetCategory, setPresetCategory] = useState<string>("Trap");
  const userPresetsJson = useSyncExternalStore(
    subscribeUserPresets,
    getUserPresetsSnapshot,
    getUserPresetsServerSnapshot,
  );
  const userPresets = useMemo<Record<string, ArtistPresetConfig>>(() => {
    try {
      const parsed = JSON.parse(userPresetsJson);
      return parsed && typeof parsed === "object" ? (parsed as Record<string, ArtistPresetConfig>) : {};
    } catch {
      return {};
    }
  }, [userPresetsJson]);
  const saveUserPresets = useCallback((next: Record<string, ArtistPresetConfig>) => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(USER_PRESETS_STORAGE_KEY, JSON.stringify(next));
      window.dispatchEvent(new Event(USER_PRESETS_CHANGE_EVENT));
    } catch {}
  }, []);

  // Draggable FAB state
  const [fabPos, setFabPos] = useState<{ x: number; y: number } | null>(null);
  const dragState = useRef({
    active: false,
    startX: 0,
    startY: 0,
    initialPosX: 0,
    initialPosY: 0,
    hasMoved: false,
  });

  const handlePointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const el = e.currentTarget as HTMLElement;
    const rect = el.getBoundingClientRect();
    const currentX = fabPos?.x ?? rect.left;
    const currentY = fabPos?.y ?? rect.top;

    dragState.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      initialPosX: currentX,
      initialPosY: currentY,
      hasMoved: false,
    };

    try {
      el.setPointerCapture(e.pointerId);
    } catch {}
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragState.current.active) return;
    const dx = e.clientX - dragState.current.startX;
    const dy = e.clientY - dragState.current.startY;

    if (Math.abs(dx) > 5 || Math.abs(dy) > 5) {
      dragState.current.hasMoved = true;
    }

    if (dragState.current.hasMoved) {
      const maxX = typeof window !== "undefined" ? window.innerWidth - 80 : 800;
      const maxY = typeof window !== "undefined" ? window.innerHeight - 80 : 800;
      const newX = Math.max(20, Math.min(maxX, dragState.current.initialPosX + dx));
      const newY = Math.max(20, Math.min(maxY, dragState.current.initialPosY + dy));
      setFabPos({ x: newX, y: newY });
    }
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (!dragState.current.active) return;
    dragState.current.active = false;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {}
    // We explicitly DO NOT trigger the toggle here. 
    // The native onClick event will handle it to avoid event bubbling / ghost clicks.
  };

  const handleFabClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!dragState.current.hasMoved) {
      setIsTransportOpen((prev) => !prev);
    }
    dragState.current.hasMoved = false;
  };

  // Multi-Layer Melody State (Default to Pluck / Sinos for Matuê Kenny G)
  const [melodyLayers, setMelodyLayers] = useState<MelodyLayer[]>(() => [
    createDefaultLayer("trap-br", "G#", "natural-minor", "pluck"),
  ]);

  // Per-track settings (Volume/Mute)
  const [trackSettings, setTrackSettings] = useState<Record<string, TrackSettings>>({});
  const [isAddTrackMenuOpen, setIsAddTrackMenuOpen] = useState(false);

  // 808 Bass Engine State
  const [bassStyle, setBassStyle] = useState<StyleId>("trap-br");
  const [bassOctave, setBassOctave] = useState<BassOctave>(-24); // C1 default
  const [bassDrive, setBassDrive] = useState<BassDrive>("warm");
  const [bass, setBass] = useState<BassResult | null>(null);
  const [muteBass, setMuteBass] = useState(false);

  // Drum Engine State
  const [drumStyle, setDrumStyle] = useState<StyleId>("trap-br");
  const [drumPattern, setDrumPattern] = useState<DrumPatternMode>("standard");
  const [drumKit, setDrumKit] = useState<DrumKitMode>("trap-808");
  const [drumSwing, setDrumSwing] = useState(30);
  const [drumRollDensity, setDrumRollDensity] = useState(65);
  const [drumHumanize, setDrumHumanize] = useState(50);
  const [drums, setDrums] = useState<DrumResult | null>(null);
  const [muteDrums, setMuteDrums] = useState(false);

  // Arrangement State
  const [arrangementBlocks, setArrangementBlocks] = useState<ArrangementBlockData[]>([]);
  const [currentBlockIndex, setCurrentBlockIndex] = useState(0);
  const [isAutoArrangement, setIsAutoArrangement] = useState(true);
  const [compositionSeed, setCompositionSeed] = useState(0);
  const [seedLocked, setSeedLocked] = useState(false);
  const [variationIndex, setVariationIndex] = useState(0);
  const [generationIdentity, setGenerationIdentity] = useState<FullCompositionIdentity | null>(null);
  const [compositionTimeline, setCompositionTimeline] = useState<CompositionTimelineMetadata | null>(null);
  const [compositionId, setCompositionId] = useState<string | null>(null);

  // UI / Export state
  const [busy, setBusy] = useState<string | null>(null);
  const [exportingWav, setExportingWav] = useState(false);
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [error, setError] = useState("");
  const christmasMode = useSyncExternalStore(
    subscribeChristmasMode,
    getChristmasModeSnapshot,
    getChristmasModeServerSnapshot,
  );

  const toggleChristmasMode = useCallback(() => {
    if (typeof window === "undefined") return;
    const current = getChristmasModeSnapshot();
    try {
      window.localStorage.setItem(CHRISTMAS_STORAGE_KEY, current ? "0" : "1");
      window.dispatchEvent(new Event(CHRISTMAS_CHANGE_EVENT));
    } catch {}
  }, []);

  // Master FX & Sound Engine State (Live Web Audio + WAV DSP Parity)
  const [masterProfile, setMasterProfile] = useState<MasterProfileId>("studio-punch");
  const [reverbAmount, setReverbAmount] = useState<number>(MASTER_PROFILES["studio-punch"].reverbSend);
  const [delayAmount, setDelayAmount] = useState<number>(MASTER_PROFILES["studio-punch"].delaySend);
  const [hatFxMode, setHatFxMode] = useState<HatFxMode>("trap-rolls");

  // Playback state
  const [playbackMode, setPlaybackMode] = useState<PlaybackMode | null>(null);
  const [isLooping, setIsLooping] = useState(true);

  // Audio Engine & Web Worker RPC Client References
  const audioEngineRef = useRef<SampleAccurateAudioEngine>(new SampleAccurateAudioEngine());
  const workerClientRef = useRef<StudioWorkerClient | null>(null);
  const mutationEpochRef = useRef(0);
  const generationEpochRef = useRef(0);
  const selectiveEpochRef = useRef<Record<string, number>>({});
  const sessionHydratedRef = useRef(false);
  const isPlaybackSectionSyncRef = useRef(false);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const vuLeftRef = useRef<HTMLDivElement | null>(null);
  const vuRightRef = useRef<HTMLDivElement | null>(null);

  // Keep state refs for immediate access
  const stateRef = useRef({
    bpm,
    key,
    globalScale,
    complexity,
    melodyLayers,
    bass,
    drums,
    muteBass,
    muteDrums,
    bassDrive,
    drumKit,
    bassStyle,
    bassOctave,
    drumStyle,
    drumPattern,
    drumSwing,
    drumRollDensity,
    drumHumanize,
    isLooping,
    playbackMode,
    trackSettings,
    arrangementBlocks,
    currentBlockIndex,
    isAutoArrangement,
    compositionSeed,
    seedLocked,
    variationIndex,
    generationIdentity,
    compositionTimeline,
    artistPreset,
    masterProfile,
    reverbAmount,
    delayAmount,
    hatFxMode,
  });

  useEffect(() => {
    stateRef.current = {
      bpm,
      key,
      globalScale,
      complexity,
      melodyLayers,
      bass,
      drums,
      muteBass,
      muteDrums,
      bassDrive,
      drumKit,
      bassStyle,
      bassOctave,
      drumStyle,
      drumPattern,
      drumSwing,
      drumRollDensity,
      drumHumanize,
      isLooping,
      playbackMode,
      trackSettings,
      arrangementBlocks,
      currentBlockIndex,
      isAutoArrangement,
      compositionSeed,
      seedLocked,
      variationIndex,
      generationIdentity,
      compositionTimeline,
      artistPreset,
      masterProfile,
      reverbAmount,
      delayAmount,
      hatFxMode,
    };
  }, [
    bpm,
    key,
    globalScale,
    complexity,
    melodyLayers,
    bass,
    drums,
    muteBass,
    muteDrums,
    bassDrive,
    drumKit,
    bassStyle,
    bassOctave,
    drumStyle,
    drumPattern,
    drumSwing,
    drumRollDensity,
    drumHumanize,
    isLooping,
    playbackMode,
    trackSettings,
    arrangementBlocks,
    currentBlockIndex,
    isAutoArrangement,
    compositionSeed,
    seedLocked,
    variationIndex,
    generationIdentity,
    compositionTimeline,
    artistPreset,
    masterProfile,
    reverbAmount,
    delayAmount,
    hatFxMode,
  ]);

  const resolvePlaybackBlocks = useCallback((
    mode: PlaybackMode,
    blocks: ArrangementBlockData[],
    blockIndex: number,
    autoArrangement: boolean,
  ): ArrangementBlockData[] | undefined => {
    if (mode !== "all" || blocks.length === 0) return undefined;
    if (autoArrangement) return blocks;
    const selected = blocks[blockIndex] ?? blocks[0];
    if (!selected) return undefined;
    return [{ ...selected, startStep: 0 }];
  }, []);

  const syncVisiblePlaybackSection = useCallback((sectionIndex: number) => {
    const state = stateRef.current;
    if (
      state.playbackMode !== "all"
      || !state.isAutoArrangement
      || state.currentBlockIndex === sectionIndex
    ) return;
    const block = state.arrangementBlocks[sectionIndex];
    if (!block) return;
    // Mark as passive UI display sync so live-params & persistence effects never stutter audio on bar transitions
    isPlaybackSectionSyncRef.current = true;
    setCurrentBlockIndex(sectionIndex);
    setBass(block.bass);
    setDrums(block.drums);
    setMelodyLayers((previous) => previous.map((layer) => ({
      ...layer,
      result: block.melodyResults.find((entry) => entry.layerId === layer.id)?.result ?? null,
    })));
  }, []);

  // The RAF playhead reads the canonical transport clock and keeps the
  // visible section synchronized with Intro/Verse/Drop during full playback.
  const { registerContainer, registerPlayhead } = usePlayheadController({
    audioEngineRef,
    isPlaying: playbackMode !== null,
    onSectionChange: syncVisiblePlaybackSection,
  });

  // Stop playback helper
  const stopPlayback = useCallback(() => {
    audioEngineRef.current.stop();
    setPlaybackMode(null);
  }, []);

  const handleVolumeChange = useCallback((id: string, vol: number) => {
    setTrackSettings((prev) => ({
      ...prev,
      [id]: { volume: vol, muted: prev[id]?.muted ?? false },
    }));
    audioEngineRef.current.setTrackVolume(id, vol);
  }, []);

  const handleMasterProfileChange = useCallback((profile: MasterProfileId) => {
    setMasterProfile(profile);
    const cfg = MASTER_PROFILES[profile] ?? MASTER_PROFILES["studio-punch"];
    setReverbAmount(cfg.reverbSend);
    setDelayAmount(cfg.delaySend);
    audioEngineRef.current.setMasterProfile(profile);
  }, []);

  // Sync live Master FX parameters smoothly without stopping audio
  useEffect(() => {
    audioEngineRef.current.setMasterProfile(masterProfile);
  }, [masterProfile]);

  useEffect(() => {
    audioEngineRef.current.setReverbAmount(reverbAmount);
  }, [reverbAmount]);

  useEffect(() => {
    audioEngineRef.current.setDelayAmount(delayAmount);
  }, [delayAmount]);

  useEffect(() => {
    audioEngineRef.current.setHatFxMode(hatFxMode);
  }, [hatFxMode]);

  // Adaptive Stereo Master VU Meter (60fps desktop, throttled ~18fps on mobile to keep audio buttery smooth)
  useEffect(() => {
    const leftEl = vuLeftRef.current;
    const rightEl = vuRightRef.current;

    if (!playbackMode) {
      if (leftEl) leftEl.style.transform = "scaleX(0)";
      if (rightEl) rightEl.style.transform = "scaleX(0)";
      return;
    }

    const isMobileViewport =
      typeof window !== "undefined" &&
      (window.innerWidth <= 768 ||
        (typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches));
    const minFrameIntervalMs = isMobileViewport ? 55 : 0;

    let rafId: number | null = null;
    let smoothL = 0;
    let smoothR = 0;
    let lastDrawTime = 0;

    const tick = (now: number) => {
      if (minFrameIntervalMs === 0 || now - lastDrawTime >= minFrameIntervalMs) {
        lastDrawTime = now;
        const levels = audioEngineRef.current.getMasterLevels();
        smoothL = levels.left > smoothL ? levels.left : smoothL * 0.84 + levels.left * 0.16;
        smoothR = levels.right > smoothR ? levels.right : smoothR * 0.84 + levels.right * 0.16;

        if (leftEl) {
          leftEl.style.transform = `scaleX(${Math.min(1, Math.max(0, smoothL)).toFixed(3)})`;
        }
        if (rightEl) {
          rightEl.style.transform = `scaleX(${Math.min(1, Math.max(0, smoothR)).toFixed(3)})`;
        }
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (leftEl) leftEl.style.transform = "scaleX(0)";
      if (rightEl) rightEl.style.transform = "scaleX(0)";
    };
  }, [playbackMode]);

  // Start playback helper with sample-accurate lookahead
  const startPlayback = useCallback((mode: PlaybackMode) => {
    stopPlayback();
    setPlaybackMode(mode);

    const s = stateRef.current;
    // Apply current track volumes, mute states, and Master FX before playback start
    if (s.trackSettings) {
      Object.entries(s.trackSettings).forEach(([id, cfg]) => {
        if (cfg.muted) {
          audioEngineRef.current.setTrackMuted(id, true, cfg.volume);
        } else {
          audioEngineRef.current.setTrackVolume(id, cfg.volume);
        }
      });
    }

    const activeBlocks = resolvePlaybackBlocks(
      mode,
      s.arrangementBlocks,
      s.currentBlockIndex,
      s.isAutoArrangement,
    );

    audioEngineRef.current.start({
      bpm: s.bpm,
      isLooping: s.isLooping,
      playbackMode: mode,
      melodyLayers: s.melodyLayers,
      bass: s.bass,
      drums: s.drums,
      muteBass: s.muteBass,
      muteDrums: s.muteDrums,
      bassDrive: s.bassDrive,
      drumKit: s.drumKit,
      masterProfile: s.masterProfile,
      reverbAmount: s.reverbAmount,
      delayAmount: s.delayAmount,
      hatFxMode: s.hatFxMode,
      blocks: activeBlocks,
      onStop: () => {
        setPlaybackMode(null);
      },
    });
    if (mode === "all" && activeBlocks && activeBlocks.length > 0) {
      const expectedTimeline = buildCanonicalTimeline({
        bpm: s.bpm,
        melodyLayers: s.melodyLayers,
        blocks: activeBlocks,
        muteBass: s.muteBass,
        muteDrums: s.muteDrums,
      });
      const prepared = audioEngineRef.current.getPreparedTimelineSummary();
      if (prepared.timelineHash !== expectedTimeline.timelineHash) {
        audioEngineRef.current.stop();
        setPlaybackMode(null);
        setError("O player não corresponde ao snapshot canônico atual.");
      }
    }
  }, [stopPlayback, resolvePlaybackBlocks]);

  // Keyboard shortcuts (Spacebar play/stop, Escape closes menus) & Export outside-click
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setIsExportOpen(false);
        setIsAddTrackMenuOpen(false);
        setIsPresetBrowserOpen(false);
        return;
      }
      if (e.code === "Space" && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName;
        if (
          tag === "INPUT"
          || tag === "TEXTAREA"
          || tag === "SELECT"
          || tag === "BUTTON"
          || target?.isContentEditable
          || isPresetBrowserOpen
        ) {
          return;
        }
        const s = stateRef.current;
        const hasAudio = s.melodyLayers.some((l) => l.result) || s.bass !== null || s.drums !== null;
        if (!hasAudio) return;
        e.preventDefault();
        if (s.playbackMode !== null) {
          stopPlayback();
        } else {
          startPlayback("all");
        }
      }
    };

    const handleOutsideClick = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setIsExportOpen(false);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handleOutsideClick);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handleOutsideClick);
    };
  }, [isPresetBrowserOpen, startPlayback, stopPlayback]);

  // BPM Input Handler (Live Tempo Update Without Stopping Music)
  const handleBpmChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setBpmInput(val);
    if (val !== "") {
      const num = Number(val);
      if (!isNaN(num) && num >= 40 && num <= 300) {
        setBpm(num);
      }
    }
  };

  const handleBpmBlur = () => {
    let num = Number(bpmInput);
    if (isNaN(num) || num < 40 || num > 300 || bpmInput.trim() === "") {
      num = 140;
    }
    setBpm(num);
    setBpmInput(String(num));
  };

  // Sync any live changes to playing audio smoothly without stopping playback
  useEffect(() => {
    if (isPlaybackSectionSyncRef.current) {
      isPlaybackSectionSyncRef.current = false;
      return;
    }
    if (playbackMode && audioEngineRef.current.getIsPlaying()) {
      audioEngineRef.current.updateLiveParams({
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
        blocks: resolvePlaybackBlocks(
          playbackMode,
          arrangementBlocks,
          currentBlockIndex,
          isAutoArrangement,
        ),
      });
    }
  }, [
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
    playbackMode,
    arrangementBlocks,
    currentBlockIndex,
    isAutoArrangement,
    resolvePlaybackBlocks,
  ]);

  // Artist Preset Handler
  // Artist Preset Handler (Loads Hit Vibe & Automatically Generates Full Beat)
  const applyArtistPreset = useCallback(
    async (presetId: string, customConfig?: ArtistPresetConfig) => {
      setArtistPreset(presetId as ArtistPresetId);
      if (presetId === "custom" && !customConfig) return;
      const config = customConfig || ARTIST_PRESETS[presetId as ArtistPresetId];
      if (!config) return;

      setKey(config.key);
      setGlobalScale(config.scale);
      setBpm(config.bpm);
      setBpmInput(String(config.bpm));
      setComplexity(config.complexity);
      setBassStyle(config.style);
      setDrumStyle(config.style);

      // Sync drum kit, hi-hat FX & roll density with the preset style so presets stay clean and authentic
      const presetDrumKit: DrumKitMode =
        config.style === "trap-uk"
          ? "drill-punch"
          : config.style === "funk"
            ? "funk-tamborzao"
            : config.style === "amapiano"
              ? "amapiano-log"
              : config.style === "boombap-default" || config.style === "hip-hop" || config.style === "reggae-default"
                ? "boom-bap"
                : "trap-808";
      const isTrapOrDrill =
        config.style === "trap-br" || config.style === "trap-uk" || config.style === "trap-usa";
      const presetHatFx: HatFxMode = isTrapOrDrill ? "trap-rolls" : "classic";
      const presetRollDensity =
        config.style === "trap-uk"
          ? 65
          : isTrapOrDrill
            ? 55
            : config.style === "amapiano" || config.style === "hiphop-default"
              ? 35
              : 10;
      const presetDrumPattern: DrumPatternMode = "standard";

      setDrumKit(presetDrumKit);
      setHatFxMode(presetHatFx);
      setDrumRollDensity(presetRollDensity);
      setDrumPattern(presetDrumPattern);

      const labelMap: Record<MelodySynthType, string> = {
        lead: "Lead Principal",
        pad: "Pad / Harmonia",
        pluck: "Pluck / Sinos",
        arp: "Arp / Variação",
      };
      const preferred = config.preferredSynths ?? ["pluck", "pad", "lead"];

      const updatedLayers = stateRef.current.melodyLayers.map((l, idx) => {
        const synthType = preferred[idx % preferred.length];
        return {
          ...l,
          key: config.key,
          scale: config.scale,
          style: config.style,
          synthType,
          label: labelMap[synthType as keyof typeof labelMap] || l.label,
        };
      });
      setMelodyLayers(updatedLayers);

      if (workerClientRef.current) {
        stopPlayback();
        const mutationEpoch = ++mutationEpochRef.current;
        const requestEpoch = ++generationEpochRef.current;
        const seed = stateRef.current.seedLocked
          ? stateRef.current.compositionSeed
          : createUnlockedSeed();
        const nextVariation = stateRef.current.seedLocked
          ? stateRef.current.variationIndex + 1
          : 0;
        setCompositionSeed(seed);
        setBusy("all");
        setError("");
        try {
          const allData = await workerClientRef.current.generateAll({
            presetId,
            bpm: config.bpm,
            key: config.key,
            globalScale: config.scale,
            complexity: config.complexity,
            bassStyle: config.style,
            bassOctave: stateRef.current.bassOctave,
            drumStyle: config.style,
            drumPattern: presetDrumPattern,
            swing: stateRef.current.drumSwing,
            rollDensity: presetRollDensity,
            humanize: stateRef.current.drumHumanize,
            melodyLayers: updatedLayers.map((l) => ({
              id: l.id,
              style: l.style,
              key: l.key,
              scale: l.scale,
              muted: l.muted,
              label: l.label,
              synthType: l.synthType,
            })),
            seed,
            variationIndex: nextVariation,
            candidateCount: 3,
          });

          if (
            requestEpoch !== generationEpochRef.current
            || mutationEpoch !== mutationEpochRef.current
          ) return;
          if (allData.blocks.length > 0) {
            setArrangementBlocks(allData.blocks);
            setGenerationIdentity(allData.identity);
            setCompositionTimeline(allData.timeline);
            setCompositionId(`composition-${allData.timeline.hash}`);
            setVariationIndex(allData.identity.variationIndex);
            const firstBlock = allData.blocks[0];
            setCurrentBlockIndex(0);
            setBass(firstBlock.bass);
            setDrums(firstBlock.drums);
            setMelodyLayers((prev) =>
              prev.map((l) => {
                const found = firstBlock.melodyResults.find((m) => m.layerId === l.id);
                return { ...l, result: found?.result ?? null };
              })
            );
          }
        } catch (err: unknown) {
          if (
            !isSupersededWorkerRequest(err)
            && requestEpoch === generationEpochRef.current
            && mutationEpoch === mutationEpochRef.current
          ) {
            setError(err instanceof Error ? err.message : "Erro ao carregar preset.");
          }
        } finally {
          if (
            requestEpoch === generationEpochRef.current
            && mutationEpoch === mutationEpochRef.current
          ) setBusy(null);
        }
      }
    },
    [stopPlayback]
  );

  const selectArrangementBlock = useCallback((index: number, blocks?: ArrangementBlockData[]) => {
    const sourceBlocks = blocks ?? stateRef.current.arrangementBlocks;
    if (!sourceBlocks[index]) return;
    const block = sourceBlocks[index];
    setCurrentBlockIndex(index);
    setBass(block.bass);
    setDrums(block.drums);
    setMelodyLayers((prev) =>
      prev.map((l) => {
        const found = block.melodyResults.find((m) => m.layerId === l.id);
        return { ...l, result: found?.result ?? null };
      })
    );
  }, []);

  const patchBlockById = useCallback((blockId: string, patch: Partial<ArrangementBlockData>) => {
    setArrangementBlocks((prev) => prev.map((block) =>
      block.id === blockId ? { ...block, ...patch } : block
    ));
  }, []);

  const patchActiveBlock = useCallback((patch: Partial<ArrangementBlockData>) => {
    const state = stateRef.current;
    const blockId = state.arrangementBlocks[state.currentBlockIndex]?.id;
    if (blockId) patchBlockById(blockId, patch);
  }, [patchBlockById]);

  const publishMelodyResult = useCallback((
    blockId: string,
    layerId: string,
    result: NonNullable<MelodyLayer["result"]>,
  ) => {
    setArrangementBlocks((prev) => prev.map((block) => {
      if (block.id !== blockId) return block;
      const retained = block.melodyResults.filter((entry) => entry.layerId !== layerId);
      return { ...block, melodyResults: [...retained, { layerId, result }] };
    }));

    const state = stateRef.current;
    if (state.arrangementBlocks[state.currentBlockIndex]?.id === blockId) {
      setMelodyLayers((prev) => prev.map((layer) =>
        layer.id === layerId ? { ...layer, result } : layer
      ));
    }
  }, []);

  // Layer CRUD
  const updateLayer = useCallback((id: string, patch: Partial<MelodyLayer>) => {
    setMelodyLayers((prev) => {
      const next = prev.map((l) => (l.id === id ? { ...l, ...patch } : l));
      const melodyResults = next.map(l => ({ layerId: l.id, result: l.result! })).filter(m => !!m.result);
      patchActiveBlock({ melodyResults });
      return next;
    });
  }, [patchActiveBlock]);

  const addExtraLayer = useCallback(
    async (synthType: MelodySynthType) => {
      if (melodyLayers.length >= MAX_MELODY_LAYERS) return;
      const currentStyle = stateRef.current.melodyLayers[0]?.style ?? "trap-br";
      const newLayer = createDefaultLayer(
        currentStyle,
        key,
        globalScale,
        synthType,
        stateRef.current.melodyLayers.map((layer) => layer.id),
      );
      const newLayerId = newLayer.id;

      setMelodyLayers((prev) => [...prev, newLayer]);
      setIsAddTrackMenuOpen(false);

      if (workerClientRef.current) {
        const targetBlock = stateRef.current.arrangementBlocks[stateRef.current.currentBlockIndex];
        if (!targetBlock) return;
        const operationKey = `melody:${newLayerId}`;
        const mutationEpoch = ++mutationEpochRef.current;
        const requestEpoch = (selectiveEpochRef.current[operationKey] ?? 0) + 1;
        selectiveEpochRef.current[operationKey] = requestEpoch;
        const seed = deriveSeed(
          String(stateRef.current.compositionSeed),
          `${stateRef.current.variationIndex}:${targetBlock.id}:${operationKey}:${requestEpoch}`,
        );
        setBusy(newLayerId);
        try {
          const result = await workerClientRef.current.generateMelody({
            layerId: newLayerId,
            style: newLayer.style,
            bpm,
            key: newLayer.key,
            scale: newLayer.scale,
            complexity,
            seed,
          });
          if (
            selectiveEpochRef.current[operationKey] !== requestEpoch
            || mutationEpoch !== mutationEpochRef.current
          ) return;
          publishMelodyResult(targetBlock.id, newLayerId, result);
        } catch (err: unknown) {
          if (!isSupersededWorkerRequest(err) && mutationEpoch === mutationEpochRef.current) {
            setError(err instanceof Error ? err.message : "Erro ao gerar nova camada.");
          }
        } finally {
          if (
            selectiveEpochRef.current[operationKey] === requestEpoch
            && mutationEpoch === mutationEpochRef.current
          ) setBusy(null);
        }
      }
    },
    [key, globalScale, bpm, complexity, melodyLayers.length, publishMelodyResult]
  );

  const removeMelodyLayer = useCallback((id: string) => {
    setMelodyLayers((prev) => {
      if (prev.length <= 1) return prev;
      const next = prev.filter((l) => l.id !== id);
      const melodyResults = next.map(l => ({ layerId: l.id, result: l.result! })).filter(m => !!m.result);
      patchActiveBlock({ melodyResults });
      return next;
    });
  }, [patchActiveBlock]);

  const toggleMelodyStep = useCallback((layerId: string, stepIdx: number) => {
    let previewInfo: { note: number; synthType: MelodySynthType; style: StyleId } | null = null;
    setMelodyLayers((prev) => {
      const next = prev.map((layer) => {
        if (layer.id !== layerId || !layer.result) return layer;
        const exists = layer.result.notes.find((n) => n.step === stepIdx);
        const root = KEYS[layer.key] ?? 60;
        const scaleIntervals = SCALES[layer.scale]?.intervals || [0, 2, 3, 5, 7, 8, 10];
        const activeBlockId = stateRef.current.arrangementBlocks[stateRef.current.currentBlockIndex]?.id ?? "active";
        const degreeIndex = deterministicIndex(
          stateRef.current.compositionSeed,
          stateRef.current.variationIndex,
          `manual:melody:${activeBlockId}:${layerId}:${stepIdx}`,
          scaleIntervals.length,
        );
        const randomDegree = scaleIntervals[degreeIndex] || 0;
        const notePitch = root + randomDegree;
        if (!exists && !layer.muted) {
          previewInfo = { note: notePitch, synthType: layer.synthType, style: layer.style };
        }

        const updatedNotes = exists
          ? layer.result.notes.filter((n) => n.step !== stepIdx)
          : [...layer.result.notes, { step: stepIdx, note: notePitch, velocity: 90, duration: 1 }].sort(
              (a, b) => a.step - b.step
            );
        return { ...layer, result: { ...layer.result, notes: updatedNotes } };
      });
      const melodyResults = next.map(l => ({ layerId: l.id, result: l.result! })).filter(m => !!m.result);
      patchActiveBlock({ melodyResults });
      return next;
    });
    if (previewInfo && !stateRef.current.playbackMode) {
      const info = previewInfo as { note: number; synthType: MelodySynthType; style: StyleId };
      audioEngineRef.current.previewMelodyNote(layerId, info.note, info.synthType, info.style);
    }
  }, [patchActiveBlock]);

  // Worker-Powered Generator: Single Melody Layer
  const generateMelodyLayer = useCallback(
    async (layerId: string, customSeed?: number) => {
      const layer = stateRef.current.melodyLayers.find((l) => l.id === layerId);
      const targetBlock = stateRef.current.arrangementBlocks[stateRef.current.currentBlockIndex];
      if (!layer || !targetBlock || !workerClientRef.current) return;
      const operationKey = `melody:${layerId}`;
      const mutationEpoch = ++mutationEpochRef.current;
      const requestEpoch = (selectiveEpochRef.current[operationKey] ?? 0) + 1;
      selectiveEpochRef.current[operationKey] = requestEpoch;
      const seed = customSeed ?? deriveSeed(
        String(stateRef.current.compositionSeed),
        `${stateRef.current.variationIndex}:${targetBlock.id}:${operationKey}:${requestEpoch}`,
      );
      stopPlayback();
      setBusy(layerId);
      setError("");
      try {
        const result = await workerClientRef.current.generateMelody({
          layerId,
          style: layer.style,
          bpm,
          key: layer.key,
          scale: layer.scale,
          complexity,
          seed,
        });
        if (
          selectiveEpochRef.current[operationKey] !== requestEpoch
          || mutationEpoch !== mutationEpochRef.current
        ) return;
        publishMelodyResult(targetBlock.id, layerId, result);
      } catch (err: unknown) {
        if (
          !isSupersededWorkerRequest(err)
          && selectiveEpochRef.current[operationKey] === requestEpoch
          && mutationEpoch === mutationEpochRef.current
        ) {
          setError(err instanceof Error ? err.message : "Erro ao gerar camada de melodia.");
        }
      } finally {
        if (
          selectiveEpochRef.current[operationKey] === requestEpoch
          && mutationEpoch === mutationEpochRef.current
        ) setBusy(null);
      }
    },
    [bpm, complexity, publishMelodyResult, stopPlayback]
  );

  // Worker-Powered Generator: Bass / Drums
  const generateEngine = useCallback(
    async (engine: "bass" | "drums", customSeed?: number) => {
      const targetBlock = stateRef.current.arrangementBlocks[stateRef.current.currentBlockIndex];
      if (!targetBlock || !workerClientRef.current) return;
      const mutationEpoch = ++mutationEpochRef.current;
      const requestEpoch = (selectiveEpochRef.current[engine] ?? 0) + 1;
      selectiveEpochRef.current[engine] = requestEpoch;
      const seed = customSeed ?? deriveSeed(
        String(stateRef.current.compositionSeed),
        `${stateRef.current.variationIndex}:${targetBlock.id}:${engine}:${requestEpoch}`,
      );
      stopPlayback();
      setBusy(engine);
      setError("");
      try {
        if (engine === "bass") {
          const bassData = await workerClientRef.current.generateBass({
            style: bassStyle,
            bpm,
            key,
            scale: globalScale,
            bassOctave,
            complexity,
            seed,
          });
          if (
            selectiveEpochRef.current[engine] !== requestEpoch
            || mutationEpoch !== mutationEpochRef.current
          ) return;
          patchBlockById(targetBlock.id, { bass: bassData });
          const state = stateRef.current;
          if (state.arrangementBlocks[state.currentBlockIndex]?.id === targetBlock.id) {
            setBass(bassData);
          }
        } else {
          const drumsData = await workerClientRef.current.generateDrums({
            style: drumStyle,
            bpm,
            drumPattern,
            complexity,
            swing: drumSwing,
            rollDensity: drumRollDensity,
            humanize: drumHumanize,
            seed,
          });
          if (
            selectiveEpochRef.current[engine] !== requestEpoch
            || mutationEpoch !== mutationEpochRef.current
          ) return;
          patchBlockById(targetBlock.id, { drums: drumsData });
          const state = stateRef.current;
          if (state.arrangementBlocks[state.currentBlockIndex]?.id === targetBlock.id) {
            setDrums(drumsData);
          }
        }
      } catch (err: unknown) {
        if (
          !isSupersededWorkerRequest(err)
          && selectiveEpochRef.current[engine] === requestEpoch
          && mutationEpoch === mutationEpochRef.current
        ) {
          setError(err instanceof Error ? err.message : `Erro ao gerar ${engine}.`);
        }
      } finally {
        if (
          selectiveEpochRef.current[engine] === requestEpoch
          && mutationEpoch === mutationEpochRef.current
        ) setBusy(null);
      }
    },
    [bassStyle, drumStyle, bpm, key, globalScale, bassOctave, drumPattern, complexity, drumSwing, drumRollDensity, drumHumanize, stopPlayback, patchBlockById]
  );

  // Worker-Powered Generator: Full Beat (Simultaneous Promise.all Orchestrated in Worker)
  const generateFullBeat = useCallback(async () => {
    if (!workerClientRef.current) return;
    stopPlayback();
    const mutationEpoch = ++mutationEpochRef.current;
    const requestEpoch = ++generationEpochRef.current;
    const seed = stateRef.current.seedLocked
      ? stateRef.current.compositionSeed
      : createUnlockedSeed();
    const nextVariation = stateRef.current.seedLocked
      ? stateRef.current.variationIndex + 1
      : 0;
    setCompositionSeed(seed);
    setBusy("all");
    setError("");
    try {
      const synthCycle: MelodySynthType[] = ["pluck", "lead", "pad", "arp"];
      const labelMap: Record<MelodySynthType, string> = {
        lead: "Lead Principal",
        pad: "Pad / Harmonia",
        pluck: "Pluck / Sinos",
        arp: "Arp / Variação",
      };

      const preferred = artistPreset !== "custom" && ARTIST_PRESETS[artistPreset]?.preferredSynths
        ? ARTIST_PRESETS[artistPreset].preferredSynths
        : synthCycle;

      const refreshedLayers = stateRef.current.melodyLayers.map((l, idx) => {
        const synthType = preferred[idx % preferred.length];
        return {
          ...l,
          synthType,
          label: labelMap[synthType as keyof typeof labelMap] || l.label,
        };
      });
      setMelodyLayers(refreshedLayers);

      const allData = await workerClientRef.current.generateAll({
        presetId: artistPreset,
        bpm,
        key,
        globalScale,
        complexity,
        bassStyle,
        bassOctave,
        drumStyle,
        drumPattern,
        swing: drumSwing,
        rollDensity: drumRollDensity,
        humanize: drumHumanize,
        melodyLayers: refreshedLayers.map((l) => ({
          id: l.id,
          style: l.style,
          key: l.key,
          scale: l.scale,
          muted: l.muted,
          label: l.label,
          synthType: l.synthType,
        })),
        seed,
        variationIndex: nextVariation,
        candidateCount: 3,
      });

      if (
        requestEpoch !== generationEpochRef.current
        || mutationEpoch !== mutationEpochRef.current
      ) return;
      if (allData.blocks.length > 0) {
        setArrangementBlocks(allData.blocks);
        setGenerationIdentity(allData.identity);
        setCompositionTimeline(allData.timeline);
        setCompositionId(`composition-${allData.timeline.hash}`);
        setVariationIndex(allData.identity.variationIndex);
        selectArrangementBlock(0, allData.blocks);
      }
    } catch (err: unknown) {
      if (
        !isSupersededWorkerRequest(err)
        && requestEpoch === generationEpochRef.current
        && mutationEpoch === mutationEpochRef.current
      ) {
        setError(err instanceof Error ? err.message : "Erro ao gerar beat completo.");
      }
    } finally {
      if (
        requestEpoch === generationEpochRef.current
        && mutationEpoch === mutationEpochRef.current
      ) setBusy(null);
    }
  }, [artistPreset, bassStyle, drumStyle, bpm, key, globalScale, bassOctave, drumPattern, complexity, drumSwing, drumRollDensity, drumHumanize, stopPlayback, selectArrangementBlock]);

  // Bass step edit
  const toggleBassStep = (stepIdx: number) => {
    if (!bass) return;
    const exists = bass.notes.find((n) => n.step === stepIdx);
    const root = (KEYS[key] ?? 60) + bassOctave;
    const scaleIntervals = SCALES[globalScale]?.intervals || [0, 2, 3, 5, 7, 8, 10];
    const activeBlockId = stateRef.current.arrangementBlocks[stateRef.current.currentBlockIndex]?.id ?? "active";
    const degreeIndex = deterministicIndex(
      stateRef.current.compositionSeed,
      stateRef.current.variationIndex,
      `manual:bass:${activeBlockId}:${stepIdx}`,
      Math.min(3, scaleIntervals.length),
    );
    const degree = scaleIntervals[degreeIndex] || 0;

    const deepNote = normalizeBassMidi(root + degree, bassOctave);
    const updatedNotes = exists
      ? bass.notes.filter((n) => n.step !== stepIdx)
      : [...bass.notes, { step: stepIdx, note: deepNote, velocity: 105, duration: 3 }].sort(
          (a, b) => a.step - b.step
        );
    const newBass = { ...bass, notes: updatedNotes };
    setBass(newBass);
    patchActiveBlock({ bass: newBass });
    if (!exists && !muteBass && !stateRef.current.playbackMode) {
      audioEngineRef.current.previewBassNote(deepNote, bassDrive);
    }
  };

  // Drum step edit
  const toggleDrumStep = (stepIdx: number) => {
    if (!drums) return;
    const currentHits = drums.hits.filter((h) => h.step === stepIdx);
    const updatedHits = drums.hits.filter((h) => h.step !== stepIdx);
    let addedDrum: "kick" | "snare" | "hat" | null = null;
    if (currentHits.length === 0) {
      updatedHits.push({ step: stepIdx, drum: "kick", velocity: 95 });
      addedDrum = "kick";
    } else if (currentHits.some((h) => h.drum === "kick")) {
      updatedHits.push({ step: stepIdx, drum: "snare", velocity: 95 });
      addedDrum = "snare";
    } else if (currentHits.some((h) => h.drum === "snare")) {
      updatedHits.push({ step: stepIdx, drum: "hat", velocity: 78 });
      addedDrum = "hat";
    }
    const newDrums = { ...drums, hits: updatedHits.sort((a, b) => a.step - b.step) };
    setDrums(newDrums);
    patchActiveBlock({ drums: newDrums });
    if (addedDrum && !muteDrums && !stateRef.current.playbackMode) {
      audioEngineRef.current.previewDrumHit(addedDrum, drumKit);
    }
  };

  // Export MIDI / ZIP Stems (Processed in Worker with Zero-Copy ArrayBuffer Transfer)
  const handleExportMidi = async (format: "zip" | "multitrack" = "zip") => {
    if (!workerClientRef.current) return;
    setError("");
    try {
      const expectedTimeline = buildCanonicalTimeline({
        bpm,
        melodyLayers: stateRef.current.melodyLayers,
        blocks: stateRef.current.arrangementBlocks,
        muteBass,
        muteDrums,
      });
      const safeKey = key.replace(/#/g, "s");
      const filename = format === "zip"
        ? `AutoTunel-${safeKey}-${globalScale}-${bpm}BPM-Stems.zip`
        : `AutoTunel-${safeKey}-${globalScale}-${bpm}BPM.mid`;

      const result = await workerClientRef.current.exportMidi({
        bpm,
        melodyLayers: stateRef.current.melodyLayers,
        blocks: stateRef.current.arrangementBlocks,
        muteBass,
        muteDrums,
        format,
        filename,
      });
      if (result.timelineHash !== expectedTimeline.timelineHash) {
        throw new Error("O MIDI não corresponde ao snapshot canônico atual.");
      }
      if (format === "zip") {
        downloadZipBlob(result.buffer, result.filename);
      } else {
        downloadMidiBlob(result.buffer, result.filename);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Erro ao gerar arquivo no worker.");
    }
  };

  // Export WAV (Pure Float32 DSP Processed in Worker with Zero-Copy ArrayBuffer Transfer)
  const handleExportWav = async () => {
    if (!workerClientRef.current) return;
    setExportingWav(true);
    setError("");
    try {
      const expectedTimeline = buildCanonicalTimeline({
        bpm,
        melodyLayers: stateRef.current.melodyLayers,
        blocks: stateRef.current.arrangementBlocks,
        muteBass,
        muteDrums,
      });
      const result = await workerClientRef.current.exportWav({
        bpm,
        melodyLayers: stateRef.current.melodyLayers,
        blocks: stateRef.current.arrangementBlocks,
        muteBass,
        muteDrums,
        loops: 1,
        tailSeconds: 0,
        bassDrive,
        drumKit,
        masterProfile: stateRef.current.masterProfile,
        reverbAmount: stateRef.current.reverbAmount,
        delayAmount: stateRef.current.delayAmount,
        hatFxMode: stateRef.current.hatFxMode,
        trackSettings: stateRef.current.trackSettings,
        filename: `AutoTunel-${key}-${bpm}BPM-Master.wav`,
      });
      if (result.timelineHash !== expectedTimeline.timelineHash) {
        throw new Error("O WAV não corresponde ao snapshot canônico atual.");
      }
      downloadWavBlob(result.buffer, result.filename);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Erro ao renderizar áudio WAV no worker.");
    } finally {
      setExportingWav(false);
    }
  };

  // Lifecycle Initialization & Worker Cleanup (Runs ONLY ONCE on mount)
  useEffect(() => {
    const engine = audioEngineRef.current;
    const workerClient = new StudioWorkerClient();
    workerClientRef.current = workerClient;

    const restored = deserializeCompositionSnapshot(
      localStorage.getItem(COMPOSITION_STORAGE_KEY) ?? "",
    );
    if (restored) {
      const controls = restored.controls;
      const restoredBlockIndex = Math.max(
        0,
        restored.blocks.findIndex((block) => block.id === restored.currentBlockId),
      );
      const restoredBlock = restored.blocks[restoredBlockIndex] ?? restored.blocks[0];

      setBpm(controls.bpm);
      setArtistPreset(controls.artistPreset as ArtistPresetId);
      setBpmInput(String(controls.bpm));
      setKey(controls.key);
      setGlobalScale(controls.globalScale);
      setComplexity(controls.complexity);
      setBassStyle(controls.bassStyle);
      setBassOctave(controls.bassOctave);
      setBassDrive(controls.bassDrive);
      setDrumStyle(controls.drumStyle);
      setDrumPattern(controls.drumPattern);
      setDrumKit(controls.drumKit);
      setDrumSwing(controls.swing);
      setDrumRollDensity(controls.rollDensity);
      setDrumHumanize(controls.humanize);
      setMuteBass(controls.muteBass);
      setMuteDrums(controls.muteDrums);
      setIsLooping(controls.isLooping);
      setCompositionSeed(restored.seed);
      setSeedLocked(restored.seedLocked);
      setVariationIndex(restored.variationIndex);
      setGenerationIdentity(restored.identity);
      setCompositionTimeline(restored.timeline);
      setCompositionId(restored.compositionId);
      setTrackSettings(restored.trackSettings);
      setArrangementBlocks(restored.blocks);
      setCurrentBlockIndex(restoredBlockIndex);
      setBass(restoredBlock.bass);
      setDrums(restoredBlock.drums);
      setMelodyLayers(restored.melodyLayers.map((layer) => ({
        ...layer,
        result: restoredBlock.melodyResults.find((entry) => entry.layerId === layer.id)?.result ?? null,
      })));
      sessionHydratedRef.current = true;
    } else {
      const seed = createUnlockedSeed();
      const mutationEpoch = ++mutationEpochRef.current;
      const requestEpoch = ++generationEpochRef.current;
      setCompositionSeed(seed);
      setBusy("all");
      sessionHydratedRef.current = true;

      workerClient.generateAll({
        presetId: stateRef.current.artistPreset,
        bpm: stateRef.current.bpm,
        key: stateRef.current.key,
        globalScale: stateRef.current.globalScale,
        complexity: stateRef.current.complexity,
        bassStyle: stateRef.current.bassStyle,
        bassOctave: stateRef.current.bassOctave,
        drumStyle: stateRef.current.drumStyle,
        drumPattern: stateRef.current.drumPattern,
        swing: stateRef.current.drumSwing,
        rollDensity: stateRef.current.drumRollDensity,
        humanize: stateRef.current.drumHumanize,
        melodyLayers: stateRef.current.melodyLayers.map((layer) => ({
          id: layer.id,
          style: layer.style,
          key: layer.key,
          scale: layer.scale,
          muted: layer.muted,
          label: layer.label,
          synthType: layer.synthType,
        })),
        seed,
        variationIndex: 0,
        candidateCount: 3,
      }).then((allData) => {
        if (
          requestEpoch !== generationEpochRef.current
          || mutationEpoch !== mutationEpochRef.current
          || allData.blocks.length === 0
        ) return;
        setArrangementBlocks(allData.blocks);
        setGenerationIdentity(allData.identity);
        setCompositionTimeline(allData.timeline);
        setCompositionId(`composition-${allData.timeline.hash}`);
        setVariationIndex(allData.identity.variationIndex);
        selectArrangementBlock(0, allData.blocks);
      }).catch((err: unknown) => {
        if (
          !isSupersededWorkerRequest(err)
          && requestEpoch === generationEpochRef.current
          && mutationEpoch === mutationEpochRef.current
        ) {
          setError(err instanceof Error ? err.message : "Erro ao gerar composição inicial.");
        }
      }).finally(() => {
        if (
          requestEpoch === generationEpochRef.current
          && mutationEpoch === mutationEpochRef.current
        ) setBusy(null);
      });
    }

    return () => {
      generationEpochRef.current += 1;
      mutationEpochRef.current += 1;
      engine.stop();
      if (workerClientRef.current) {
        workerClientRef.current.terminate();
        workerClientRef.current = null;
      }
    };
  }, [selectArrangementBlock]);

  useEffect(() => {
    if (
      !sessionHydratedRef.current
      || !generationIdentity
      || !compositionTimeline
      || arrangementBlocks.length === 0
    ) return;

    // Debounce snapshot serialization & localStorage writes so real-time audio playback & sliders never stutter
    const timer = window.setTimeout(() => {
      const currentBlock = arrangementBlocks[currentBlockIndex] ?? arrangementBlocks[0];
      const canonicalTimeline = buildCanonicalTimeline({
        bpm,
        melodyLayers,
        blocks: arrangementBlocks,
        muteBass,
        muteDrums,
      });
      const resolvedTimeline: CompositionTimelineMetadata = {
        ppq: 960,
        totalSteps: canonicalTimeline.arrangementEndTick / TICKS_PER_STEP,
        endTick: canonicalTimeline.arrangementEndTick,
        arrangementEndTick: canonicalTimeline.arrangementEndTick,
        hash: canonicalTimeline.timelineHash,
      };
      if (
        compositionTimeline.hash !== resolvedTimeline.hash
        || compositionTimeline.endTick !== resolvedTimeline.endTick
      ) {
        setCompositionTimeline(resolvedTimeline);
      }
      const snapshot: CompositionSessionSnapshot = {
        snapshotVersion: COMPOSITION_SNAPSHOT_VERSION,
        seed: compositionSeed,
        seedLocked,
        variationIndex,
        compositionId: generationIdentity.generationId,
        identity: generationIdentity,
        timeline: resolvedTimeline,
        controls: {
          artistPreset: "custom",
          bpm,
          key,
          globalScale,
          complexity,
          bassStyle,
          bassOctave,
          bassDrive,
          drumStyle,
          drumPattern,
          drumKit,
          swing: drumSwing,
          rollDensity: drumRollDensity,
          humanize: drumHumanize,
          muteBass,
          muteDrums,
          isLooping,
        },
        melodyLayers,
        trackSettings,
        blocks: arrangementBlocks,
        currentBlockId: currentBlock.id,
      };

      try {
        localStorage.setItem(COMPOSITION_STORAGE_KEY, serializeCompositionSnapshot(snapshot));
      } catch {
        setError("Não foi possível persistir a composição neste navegador.");
      }
    }, 350);

    return () => window.clearTimeout(timer);
  }, [
    generationIdentity,
    compositionTimeline,
    arrangementBlocks,
    currentBlockIndex,
    compositionSeed,
    seedLocked,
    variationIndex,
    bpm,
    key,
    globalScale,
    complexity,
    bassStyle,
    bassOctave,
    bassDrive,
    drumStyle,
    drumPattern,
    drumKit,
    drumSwing,
    drumRollDensity,
    drumHumanize,
    muteBass,
    muteDrums,
    isLooping,
    melodyLayers,
    trackSettings,
  ]);

  // Visualizations
  const bassSteps = new Set(bass?.notes.map((n) => n.step) ?? []);
  const bassHeights: Record<number, number> = {};
  const bassLabels: Record<number, string> = {};
  bass?.notes.forEach((n) => {
    bassHeights[n.step] = Math.max(26, Math.min(84, 34 + (n.note - 24) * 2.5));
    bassLabels[n.step] = `808 (${n.note})${n.slide ? " [Slide]" : ""}`;
  });

  const drumSteps = new Set(drums?.hits.map((h) => h.step) ?? []);
  const drumHeights: Record<number, number> = {};
  const drumLabels: Record<number, string> = {};
  drums?.hits.forEach((h) => {
    drumHeights[h.step] = h.drum === "kick" ? 78 : h.drum === "snare" ? 64 : h.drum === "clap" ? 68 : h.drum === "open-hat" ? 52 : 40;
    drumLabels[h.step] = h.drum.toUpperCase();
  });

  const hasAnyData = melodyLayers.some((l) => l.result) || bass !== null || drums !== null;

  return (
    <main className={`shell ${christmasMode ? "christmas-edition" : ""} ${playbackMode ? "is-playing" : ""}`}>
      <ChristmasOverlay enabled={christmasMode} />
      {/* ==========================================
          1. TOPBAR
          ========================================== */}
      <nav className="topbar">
        <div className="topbar-brand">
          <img src="/logo.png" alt="AutoTunel" className="brand-logo-img" />
          <span className="brand-text">AutoTunel</span>
          <span className="version-pill">{christmasMode ? "EDIÇÃO NATAL" : "STUDIO"}</span>
        </div>

        <div className="topbar-right-group">
          <button
            type="button"
            className={`christmas-toggle-btn ${christmasMode ? "active" : ""}`}
            onClick={toggleChristmasMode}
            aria-pressed={christmasMode}
            title={christmasMode ? "Desativar Versão Natal" : "Ativar Versão Natal"}
          >
            <Snowflake size={13} />
            <span>Natal</span>
          </button>

          <div className="topbar-status" aria-live="polite">
            {playbackMode && (
              <span className="status-eq" aria-hidden="true">
                <span className="status-eq-bar" />
                <span className="status-eq-bar" />
                <span className="status-eq-bar" />
              </span>
            )}
            <span className="status-text">{key} {SCALES[globalScale]?.label.split(" ")[0]} · {bpm} BPM</span>
          </div>
        </div>

        <ChristmasGarland enabled={christmasMode} />
      </nav>

      {/* ==========================================
          2. HERO & ARTIST PRESETS HUB
          ========================================== */}
      <section className="hero">
        <motion.div
          className="hero-head"
          initial={{ opacity: 0.94, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
        >
          <div className="kicker">
            {christmasMode
              ? "AutoTunel Studio · Edição Especial de Natal"
              : "AutoTunel Studio · Escalas Harmônicas & Artist Presets"}
          </div>
          <h1>
            {christmasMode ? (
              <>
                Clima de Natal no estúdio.<br />
                <span className="hero-accent">Dos sinos ao 808 perfeito.</span>
              </>
            ) : (
              <>
                Produção musical fluida.<br />
                <span className="hero-accent">Do acorde ao 808 perfeito.</span>
              </>
            )}
          </h1>
          <p className="intro">
            Gere até <b>4 camadas de melodia independentes</b>, afine seu <b>808 Sub-Bass</b> e crie batidas em 6 gêneros com referências de <b>Akon</b>, <b>Travis Scott</b>, <b>Drake</b> e <b>Metro Boomin</b>.
          </p>
        </motion.div>

        {/* Master Control Bar */}
        <motion.div
          className={`master-bar ${playbackMode ? "is-playing" : ""}`}
          initial={{ opacity: 0.95, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.36, delay: 0.04, ease: [0.22, 1, 0.36, 1] }}
        >
          {/* Main Action Group */}
          <div className="master-action-group">
            <motion.button
              whileHover={{ y: -1.5 }}
              whileTap={{ scale: 0.97 }}
              transition={{ duration: 0.14 }}
              className="btn-generate-all"
              onClick={generateFullBeat}
              disabled={busy !== null}
            >
              {busy === "all" ? (
                <span className="flex items-center gap-2">
                  <IconRefresh className="w-4 h-4 animate-spin" /> Gerando 3 Motores...
                </span>
              ) : (
                <span className="flex items-center gap-2">
                  <IconDice className="w-4 h-4" /> Gerar Beat Completo
                </span>
              )}
            </motion.button>

            {christmasMode && (
              <button
                type="button"
                className="christmas-preset-btn"
                onClick={() => applyArtistPreset("17-natal-trapbell")}
                disabled={busy !== null}
                title="Carregar preset natalino com sinos brilhantes e 808 profundo"
              >
                <TreePine size={15} />
                <span>Beat de Natal</span>
              </button>
            )}

            <button
              className={`master-btn ${playbackMode === "all" ? "playing" : ""}`}
              onClick={() => (playbackMode === "all" ? stopPlayback() : startPlayback("all"))}
              disabled={!hasAnyData}
              title={playbackMode === "all" ? "Parar Reprodução do Mix" : "Reproduzir Mix Completo"}
            >
              {playbackMode === "all" ? (
                <span className="flex items-center gap-2">
                  <IconStop className="w-4 h-4" /> Parar
                </span>
              ) : (
                <span className="flex items-center gap-2">
                  <IconPlay className="w-4 h-4" /> Reproduzir
                </span>
              )}
            </button>

            <button
              className={`btn-loop ${isLooping ? "active" : ""}`}
              onClick={() => setIsLooping(!isLooping)}
              title={isLooping ? "Loop Contínuo Ativo" : "Tocar apenas 1 ciclo"}
            >
              <IconRefresh className="w-3.5 h-3.5" /> Loop: {isLooping ? "ON" : "OFF"}
            </button>

            {/* EXPORT BUTTONS */}
            <div ref={exportMenuRef} className="export-hub">
              <button
                className="btn-export-midi"
                onClick={() => setIsExportOpen(!isExportOpen)}
                title="Opções de Exportação"
              >
                <span>Exportar</span> <IconChevronDown />
              </button>

              <AnimatePresence>
                {isExportOpen && (
                  <motion.div
                    className="export-dropdown"
                    initial={{ opacity: 0, y: -6, scale: 0.97 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -6, scale: 0.97 }}
                    transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                  >
                    <button
                      className="btn-export-midi"
                      onClick={() => {
                        handleExportMidi("zip");
                        setIsExportOpen(false);
                      }}
                      disabled={!hasAnyData}
                      title="Exportar pacote ZIP com todas as trilhas e peças MIDI separadas individualmente"
                    >
                      <IconMusic className="w-3.5 h-3.5 text-cyan" /> Exportar MIDI Stems (.zip)
                    </button>
                    <button
                      className="btn-export-midi"
                      onClick={() => {
                        handleExportMidi("multitrack");
                        setIsExportOpen(false);
                      }}
                      disabled={!hasAnyData}
                      title="Exportar arquivo único .mid com todas as trilhas"
                    >
                      <IconMusic className="w-3.5 h-3.5 text-coral" /> Exportar MIDI Único (.mid)
                    </button>
                    <button
                      className="btn-export-wav"
                      onClick={() => {
                        handleExportWav();
                        setIsExportOpen(false);
                      }}
                      disabled={exportingWav || !hasAnyData}
                      title="Renderizar e baixar áudio WAV Master em alta qualidade"
                    >
                      <IconDownload className="w-3.5 h-3.5 text-acid" />
                      {exportingWav ? "Renderizando..." : "Exportar WAV (.wav)"}
                    </button>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>

          {/* Master Parameters Group */}
          <div className="master-params-group">
            <label className="param-field">
              <span className="param-label">Preset de Artista (Vibe)</span>
              <button
                type="button"
                className="param-select artist-select"
                onClick={() => setIsPresetBrowserOpen(true)}
              >
                <span className="truncate">{ARTIST_PRESETS[artistPreset]?.label || "Selecione uma Vibe..."}</span>
                <IconChevronDown size={14} />
              </button>
            </label>

            {arrangementBlocks.length > 0 && (
              <div className="arrangement-inline-bar" aria-label="Estrutura do Arranjo">
                <span className="arrangement-inline-label">Arranjo</span>
                <div className="arrangement-inline-pills">
                  {arrangementBlocks.map((block, idx) => {
                    const isActive = currentBlockIndex === idx;
                    return (
                      <button
                        key={block.id || idx}
                        type="button"
                        className={`arr-pill ${isActive ? "active" : ""}`}
                        onClick={() => {
                          if (playbackMode !== null) {
                            audioEngineRef.current.flushTransientAudio();
                            stopPlayback();
                          }
                          setIsAutoArrangement(false);
                          selectArrangementBlock(idx);
                        }}
                      >
                        {block.type}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    className={`arr-auto-pill ${isAutoArrangement ? "active" : ""}`}
                    onClick={() => {
                      const next = !isAutoArrangement;
                      if (playbackMode !== null) {
                        audioEngineRef.current.flushTransientAudio();
                        stopPlayback();
                      }
                      setIsAutoArrangement(next);
                    }}
                    title="Alternar modo de arranjo completo automático (Intro → Verse → Drop)"
                  >
                    Auto
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Studio Master Console Strip (Live Sound Engine + Reverb/Delay + Hi-Hat FX + Stereo VU) */}
          <div className="master-console-strip">
            <div className="master-console-title">
              <SlidersHorizontal size={14} className="master-console-icon" />
              <span>Master FX</span>
            </div>

            <label className="console-select-field">
              <span className="console-field-label">Master EQ</span>
              <select
                className="console-select"
                value={masterProfile}
                onChange={(e) => handleMasterProfileChange(e.target.value as MasterProfileId)}
                aria-label="Perfil de Masterização EQ"
              >
                {(Object.entries(MASTER_PROFILES) as [MasterProfileId, typeof MASTER_PROFILES["studio-punch"]][]).map(
                  ([id, cfg]) => (
                    <option key={id} value={id}>
                      {cfg.label}
                    </option>
                  )
                )}
              </select>
            </label>

            <label className="console-select-field">
              <span className="console-field-label">
                <Sparkles size={11} /> Hi-Hat FX
              </span>
              <select
                className="console-select"
                value={hatFxMode}
                onChange={(e) => setHatFxMode(e.target.value as HatFxMode)}
                aria-label="Modo de Efeito Hi-Hat"
              >
                {(Object.entries(HAT_FX_CONFIGS) as [HatFxMode, typeof HAT_FX_CONFIGS["trap-rolls"]][]).map(
                  ([id, cfg]) => (
                    <option key={id} value={id}>
                      {cfg.label}
                    </option>
                  )
                )}
              </select>
            </label>

            <label className="console-slider-field">
              <span className="console-slider-head">
                <span>Reverb</span>
                <span className="console-slider-val">{Math.round((reverbAmount / 0.85) * 100)}%</span>
              </span>
              <input
                type="range"
                min="0"
                max="0.85"
                step="0.01"
                value={reverbAmount}
                onChange={(e) => setReverbAmount(Number(e.target.value))}
                aria-label="Nível de Reverb de Estúdio"
              />
            </label>

            <label className="console-slider-field">
              <span className="console-slider-head">
                <span>Delay</span>
                <span className="console-slider-val">{Math.round((delayAmount / 0.75) * 100)}%</span>
              </span>
              <input
                type="range"
                min="0"
                max="0.75"
                step="0.01"
                value={delayAmount}
                onChange={(e) => setDelayAmount(Number(e.target.value))}
                aria-label="Nível de Delay Estéreo"
              />
            </label>

            <div className="vu-meter-wrap" aria-hidden="true">
              <div className="vu-row">
                <span className="vu-ch">L</span>
                <div className="vu-bar-track">
                  <div ref={vuLeftRef} className="vu-bar-fill" />
                </div>
              </div>
              <div className="vu-row">
                <span className="vu-ch">R</span>
                <div className="vu-bar-track">
                  <div ref={vuRightRef} className="vu-bar-fill" />
                </div>
              </div>
            </div>
          </div>
        </motion.div>
      </section>

      {/* ==========================================
          3. MELODY LAYERS SECTION
          ========================================== */}
      <section className="section-block">
        <div className="section-header">
          <div className="section-title">
            <span className="engine-icon-badge acid">
              <IconMelody size={24} />
            </span>
            <div>
              <b>Melody Engine (Multi-Camadas)</b>
              <span>
                {melodyLayers.length} camada{melodyLayers.length > 1 ? "s" : ""} melódica{melodyLayers.length > 1 ? "s" : ""} ativa{melodyLayers.length > 1 ? "s" : ""} · Edição e timbres individuais
              </span>
            </div>
          </div>
        </div>

        <div className="melody-layers-grid">
          {melodyLayers.map((layer, idx) => (
            <MelodyLayerCard
              key={layer.id}
              layer={layer}
              index={idx}
              totalLayers={melodyLayers.length}
              busy={busy}
              onUpdate={updateLayer}
              onGenerate={generateMelodyLayer}
              onRemove={removeMelodyLayer}
              onToggleStep={toggleMelodyStep}
              registerContainer={registerContainer}
              registerPlayhead={registerPlayhead}
              trackSettings={trackSettings[layer.id]}
              onVolumeChange={handleVolumeChange}
            />
          ))}
        </div>
      </section>

      {/* ==========================================
          4. 808 BASS & DRUMS (Active Controls)
          ========================================== */}
      <section className="engines-two">
        {/* 808 Sub-Bass Engine */}
        <article className={`engine bass ${muteBass ? "muted-track" : ""}`}>
          <header className="engine-head">
            <div className="engine-title">
              <span className="engine-icon-badge cyan">
                <IconBass size={24} />
              </span>
              <div>
                <b>808 & Sub-Bass Engine</b>
                <span>Afinador de sub-bass, peso e saturação</span>
              </div>
            </div>
            <div className="track-controls">
              <button
                type="button"
                className={`btn-mute ${muteBass ? "active" : ""}`}
                onClick={() => setMuteBass(!muteBass)}
                title="Mutar 808"
              >
                {muteBass ? "MUTADO" : "MUTE"}
              </button>

            </div>
          </header>

          <div className="track-volume-row">
            <IconVolume className="vol-icon" />
            <input
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={trackSettings["bass"]?.volume ?? 0.8}
              onChange={(e) => handleVolumeChange("bass", Number(e.target.value))}
            />
            <span className="vol-pct">{Math.round((trackSettings["bass"]?.volume ?? 0.8) * 100)}%</span>
          </div>

          <div className="controls controls-3col">
            <label>
              Estilo 808
              <select value={bassStyle} onChange={(e) => setBassStyle(e.target.value as StyleId)}>
                {STYLE_OPTIONS.map(([val, lbl]) => (
                  <option key={val} value={val}>
                    {lbl}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Afinador de Oitava
              <select value={bassOctave} onChange={(e) => setBassOctave(Number(e.target.value) as BassOctave)}>
                <option value={-36}>Deep Sub (C0 / -36st)</option>
                <option value={-24}>Punch Sub (C1 / -24st)</option>
                <option value={-12}>Mid Bass (C2 / -12st)</option>
              </select>
            </label>
            <label>
              Saturação / Drive
              <select value={bassDrive} onChange={(e) => setBassDrive(e.target.value as BassDrive)}>
                <option value="clean">Clean Sub (Puro)</option>
                <option value="warm">Tape Warmth (Quente)</option>
                <option value="overdrive">Hard Distort (Grave)</option>
              </select>
            </label>
          </div>

          <InteractiveSequencer
            sequencerId="bass-sequencer"
            active={bassSteps}
            heights={bassHeights}
            labels={bassLabels}
            colorTheme="cyan"
            onStepClick={toggleBassStep}
            muted={muteBass}
            registerContainer={registerContainer}
            registerPlayhead={registerPlayhead}
          />

          <div className="actions">
            <button className="primary" disabled={busy !== null} onClick={() => generateEngine("bass")}>
              {busy === "bass" ? (
                "Gerando 808..."
              ) : (
                <span className="flex items-center justify-center gap-2">
                  <IconDice size={16} /> Gerar 808 Bass ({key})
                </span>
              )}
            </button>
          </div>

          <div className="message">
            {bass ? (
              <span>
                <SeedInput key={bass.seed} seed={bass.seed} onApply={(s) => generateEngine("bass", s)} /> · Afinado em <b>{key}</b> ({bassOctave === -36 ? "C0" : bassOctave === -24 ? "C1" : "C2"}) · <b>{bass.notes.length}</b> ataques
              </span>
            ) : (
              "Motor 808 autônomo com afinação procedural."
            )}
          </div>
        </article>

        {/* Drums Engine */}
        <article className={`engine drums ${muteDrums ? "muted-track" : ""}`}>
          <header className="engine-head">
            <div className="engine-title">
              <span className="engine-icon-badge violet">
                <IconDrums size={24} />
              </span>
              <div>
                <b>Drum Engine</b>
                <span>Kick, snare, rolls e padrões de compasso</span>
              </div>
            </div>
            <div className="track-controls">
              <button
                type="button"
                className={`btn-mute ${muteDrums ? "active" : ""}`}
                onClick={() => setMuteDrums(!muteDrums)}
                title="Mutar Bateria"
              >
                {muteDrums ? "MUTADO" : "MUTE"}
              </button>
            </div>
          </header>

          <div className="track-volume-row">
            <IconVolume className="vol-icon" />
            <input
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={trackSettings["drums"]?.volume ?? 0.8}
              onChange={(e) => handleVolumeChange("drums", Number(e.target.value))}
            />
            <span className="vol-pct">{Math.round((trackSettings["drums"]?.volume ?? 0.8) * 100)}%</span>
          </div>

          <div className="controls controls-3col">
            <label>
              Gênero Rítmico
              <select value={drumStyle} onChange={(e) => setDrumStyle(e.target.value as StyleId)}>
                {STYLE_OPTIONS.map(([val, lbl]) => (
                  <option key={val} value={val}>
                    {lbl}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Padrão / Compasso
              <select value={drumPattern} onChange={(e) => setDrumPattern(e.target.value as DrumPatternMode)}>
                <option value="standard">1 Compasso (16 Passos)</option>
                <option value="half-time">Half-Time Groove</option>
                <option value="double-time">Double-Time Trap</option>
                <option value="triplet-rolls">Rolls & Triplets (Hats)</option>
              </select>
            </label>
            <label>
              Kit de Bateria
              <select value={drumKit} onChange={(e) => setDrumKit(e.target.value as DrumKitMode)}>
                <option value="trap-808">808 Trap Standard</option>
                <option value="drill-punch">UK Drill Tight</option>
                <option value="funk-tamborzao">Funk Mandelão SP</option>
                <option value="boom-bap">Boom Bap Vintage</option>
                <option value="amapiano-log">Amapiano Shaker</option>
              </select>
            </label>
          </div>

          <div className="groove-controls-row">
            <label className="groove-control-item">
              <span className="groove-label">
                <span>Swing & Groove</span>
                <span className="groove-val">{drumSwing}%</span>
              </span>
              <input
                type="range"
                min="0"
                max="100"
                value={drumSwing}
                onChange={(e) => setDrumSwing(Number(e.target.value))}
                title="Atraso e balanço rítmico dos offbeats"
              />
            </label>
            <label className="groove-control-item">
              <span className="groove-label">
                <span>Rolls & Triplets</span>
                <span className="groove-val">{drumRollDensity}%</span>
              </span>
              <input
                type="range"
                min="0"
                max="100"
                value={drumRollDensity}
                onChange={(e) => setDrumRollDensity(Number(e.target.value))}
                title="Frequência de rolls rápidos 1/32 e triplets 1/24"
              />
            </label>
            <label className="groove-control-item">
              <span className="groove-label">
                <span>Humanize Velocity</span>
                <span className="groove-val">{drumHumanize}%</span>
              </span>
              <input
                type="range"
                min="0"
                max="100"
                value={drumHumanize}
                onChange={(e) => setDrumHumanize(Number(e.target.value))}
                title="Dinâmica de toques, ghost notes e variações de força"
              />
            </label>
          </div>

          <InteractiveSequencer
            sequencerId="drums-sequencer"
            active={drumSteps}
            heights={drumHeights}
            labels={drumLabels}
            colorTheme="violet"
            onStepClick={toggleDrumStep}
            muted={muteDrums}
            registerContainer={registerContainer}
            registerPlayhead={registerPlayhead}
          />

          <div className="actions">
            <button className="primary" disabled={busy !== null} onClick={() => generateEngine("drums")}>
              {busy === "drums" ? (
                "Gerando Drums..."
              ) : (
                <span className="flex items-center justify-center gap-2">
                  <IconDice className="w-4 h-4" /> Gerar Drums ({drumPattern})
                </span>
              )}
            </button>
          </div>

          <div className="message">
            {drums ? (
              <span>
                <SeedInput key={drums.seed} seed={drums.seed} onApply={(s) => generateEngine("drums", s)} /> · Padrão <b>{drumPattern}</b> · <b>{drums.hits.length}</b> peças rítmicas
              </span>
            ) : (
              "Motor rítmico autônomo."
            )}
          </div>
        </article>
      </section>

      {/* ==========================================
          5. FOOTER
          ========================================== */}
      {/* ==========================================
          TRANSPORT BAR POPUP (BOTTOM)
          ========================================== */}
      {hasAnyData && (
        <>
          {!isTransportOpen && (
            <button
              className={`transport-fab ${playbackMode ? "pulse-glow" : ""}`}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onClick={handleFabClick}
              style={fabPos ? { left: `${fabPos.x}px`, top: `${fabPos.y}px`, bottom: "auto", right: "auto", position: "fixed" } : undefined}
              title="Arraste para mover ou clique para abrir controles"
            >
              <img src="/logo.png" alt="AutoTunel" className="w-9 h-9 object-contain pointer-events-none" />
            </button>
          )}

          <AnimatePresence>
            {isTransportOpen && (
              <motion.div
                className="transport-drawer-container"
                initial={{ opacity: 0, y: 14, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 12, scale: 0.96 }}
                transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                style={
                  fabPos
                    ? {
                        left: typeof window !== "undefined" && fabPos.x + 320 > window.innerWidth ? "auto" : `${fabPos.x}px`,
                        right: typeof window !== "undefined" && fabPos.x + 320 > window.innerWidth ? "20px" : "auto",
                        top: typeof window !== "undefined" && fabPos.y + 500 > window.innerHeight ? "auto" : `${fabPos.y}px`,
                        bottom: typeof window !== "undefined" && fabPos.y + 500 > window.innerHeight ? "20px" : "auto",
                        position: "fixed",
                      }
                    : undefined
                }
              >
                <div className="transport-drawer">
                  <label className="param-field">
                    <span className="param-label">BPM Geral</span>
                    <input
                      type="text"
                      className="param-input bpm-input"
                      value={bpmInput}
                      onChange={handleBpmChange}
                      onBlur={handleBpmBlur}
                      placeholder="140"
                    />
                  </label>

                  <label className="param-field">
                    <span className="param-label">Tom Geral</span>
                    <select
                      className="param-select"
                      value={key}
                      onChange={(e) => {
                        const newKey = e.target.value;
                        setKey(newKey);
                        setMelodyLayers((prev) => prev.map((l) => ({ ...l, key: newKey })));
                      }}
                    >
                      {KEYS_LIST.map((v) => (
                        <option key={v} value={v}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="param-field">
                    <span className="param-label">Escala (FL Scale)</span>
                    <select
                      className="param-select"
                      value={globalScale}
                      onChange={(e) => {
                        const newScale = e.target.value as ScaleId;
                        setGlobalScale(newScale);
                        setMelodyLayers((prev) => prev.map((l) => ({ ...l, scale: newScale })));
                      }}
                    >
                      {Object.entries(SCALES).map(([id, info]) => (
                        <option key={id} value={id}>
                          {info.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="param-field">
                    <span className="param-label">Complexidade</span>
                    <select
                      className="param-select"
                      value={complexity}
                      onChange={(e) => setComplexity(Number(e.target.value))}
                    >
                      {[1, 2, 3, 4, 5].map((v) => (
                        <option key={v} value={v}>
                          Nível {v} / 5
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="transport-popup">
                  <button
                    className="solo-btn active btn-transport-close"
                    onClick={() => setIsTransportOpen(false)}
                    title="Ocultar Painel"
                  >
                    <img src="/logo.png" alt="AutoTunel Logo" className="btn-logo-inline" />
                    <span>Fechar</span>
                  </button>
                  <div className="transport-divider" />

                  {arrangementBlocks.length > 0 && (
                    <div className="transport-arr-wrap">
                      <span className="transport-arr-label">Arranjo</span>
                      <div className="transport-arr-pills">
                        {arrangementBlocks.map((block, idx) => (
                          <button
                            key={idx}
                            onClick={() => {
                              if (playbackMode !== null) {
                                audioEngineRef.current.flushTransientAudio();
                                stopPlayback();
                              }
                              setIsAutoArrangement(false);
                              selectArrangementBlock(idx);
                            }}
                            className={`transport-arr-btn ${!isAutoArrangement && currentBlockIndex === idx ? "active" : ""}`}
                          >
                            {block.type}
                          </button>
                        ))}
                        <div className="transport-arr-auto">
                          <span className={`transport-arr-auto-label ${isAutoArrangement ? "active" : ""}`}>Auto</span>
                          <button
                            onClick={() => {
                              const next = !isAutoArrangement;
                              if (playbackMode !== null) {
                                audioEngineRef.current.flushTransientAudio();
                                stopPlayback();
                              }
                              setIsAutoArrangement(next);
                            }}
                            className={`transport-arr-switch ${isAutoArrangement ? "active" : ""}`}
                            title="Tocar arranjo completo girando entre os blocos"
                          >
                            <span className="transport-arr-thumb" />
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="transport-divider" />
                  <button
                    className={`master-btn ${playbackMode === "all" ? "playing" : ""}`}
                    onClick={() => (playbackMode === "all" ? stopPlayback() : startPlayback("all"))}
                  >
                    {playbackMode === "all" ? <IconStop size={18} /> : <IconPlay size={18} />} Tocar Mix
                  </button>
                  <div className="transport-divider" />
                  <div className="transport-solos">
                    <button
                      className={`solo-btn ${playbackMode === "melody" ? "active" : ""}`}
                      onClick={() => (playbackMode === "melody" ? stopPlayback() : startPlayback("melody"))}
                      disabled={!melodyLayers.some((l) => l.result)}
                    >
                      {playbackMode === "melody" ? <IconStop size={14} /> : <IconPlay size={14} />} Melodias
                    </button>
                    <button
                      className={`solo-btn ${playbackMode === "bass" ? "active" : ""}`}
                      onClick={() => (playbackMode === "bass" ? stopPlayback() : startPlayback("bass"))}
                      disabled={!bass}
                    >
                      {playbackMode === "bass" ? <IconStop size={14} /> : <IconPlay size={14} />} 808
                    </button>
                    <button
                      className={`solo-btn ${playbackMode === "drums" ? "active" : ""}`}
                      onClick={() => (playbackMode === "drums" ? stopPlayback() : startPlayback("drums"))}
                      disabled={!drums}
                    >
                      {playbackMode === "drums" ? <IconStop size={14} /> : <IconPlay size={14} />} Baterias
                    </button>
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
    </>
  )}

      {/* ==========================================
          ADD-TRACK FAB (BOTTOM RIGHT)
          ========================================== */}
      <button
        className={`add-track-fab ${isAddTrackMenuOpen ? "is-open" : ""}`}
        onClick={(e) => {
          e.stopPropagation();
          e.preventDefault();
          setIsAddTrackMenuOpen(!isAddTrackMenuOpen);
        }}
        title="Adicionar Faixa"
      >
        <IconPlus size={24} />
      </button>

      <AnimatePresence>
        {isAddTrackMenuOpen && (
          <>
            <div
              className="add-track-menu-overlay"
              onClick={(e) => {
                e.stopPropagation();
                e.preventDefault();
                setIsAddTrackMenuOpen(false);
              }}
            />
            <motion.div
              className="add-track-menu"
              initial={{ opacity: 0, y: 10, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.96 }}
              transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            >
              <div className="add-track-menu-header">
                <span>Adicionar Camada Extra</span>
                <small>({melodyLayers.length}/{MAX_MELODY_LAYERS})</small>
              </div>
              <button
                className="add-track-menu-item"
                onClick={() => addExtraLayer("lead")}
                disabled={melodyLayers.length >= MAX_MELODY_LAYERS}
              >
                <span className="menu-icon"><IconLead /></span>
                + Melodia Lead (Principal)
              </button>
              <button
                className="add-track-menu-item"
                onClick={() => addExtraLayer("pluck")}
                disabled={melodyLayers.length >= MAX_MELODY_LAYERS}
              >
                <span className="menu-icon"><IconPluck /></span>
                + Camada Pluck / Sinos (Bells)
              </button>
              <button
                className="add-track-menu-item"
                onClick={() => addExtraLayer("pad")}
                disabled={melodyLayers.length >= MAX_MELODY_LAYERS}
              >
                <span className="menu-icon"><IconPad /></span>
                + Camada Pad (Acordes & Harmonia)
              </button>
              <button
                className="add-track-menu-item"
                onClick={() => addExtraLayer("arp")}
                disabled={melodyLayers.length >= MAX_MELODY_LAYERS}
              >
                <span className="menu-icon"><IconArp /></span>
                + Camada Arp / Contra-Melodia
              </button>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* ==========================================
          PRESET BROWSER MODAL (PAGINATED)
          ========================================== */}
      <AnimatePresence>
        {isPresetBrowserOpen && (
          <motion.div
            className="preset-modal-overlay"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => setIsPresetBrowserOpen(false)}
          >
            <motion.div
              className="preset-modal"
              initial={{ opacity: 0, scale: 0.96, y: 16 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 12 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="preset-modal-header">
                <h2>Biblioteca de Vibes (Presets)</h2>
                <div className="preset-modal-header-actions">
                  <button
                    className="save-preset-btn"
                    onClick={() => {
                      const name = prompt("Nome do seu Preset:", `Meu Preset ${Object.keys(userPresets).length + 1}`);
                      if (!name || !name.trim()) return;
                      const id = `user-${Date.now()}`;
                      const newConfig: ArtistPresetConfig = {
                        label: name.trim(),
                        artist: "Produtor",
                        songRef: `${key} ${globalScale} · ${bpm} BPM`,
                        key,
                        scale: globalScale,
                        bpm,
                        style: bassStyle,
                        complexity,
                        description: `Preset personalizado criado por você (${melodyLayers.length} camadas).`,
                        preferredSynths: melodyLayers.map((l) => l.synthType),
                      };
                      const updated = { ...userPresets, [id]: newConfig };
                      saveUserPresets(updated);
                      setPresetCategory("Meus Presets");
                    }}
                  >
                    <span>+</span> Salvar
                  </button>
                  <button className="close-btn" onClick={() => setIsPresetBrowserOpen(false)}>
                    Fechar
                  </button>
                </div>
              </div>

              <div className="preset-tabs">
                {["Trap", "Drill", "Funk", "R&B / Pop", "Hip Hop / Boom Bap", "Reggae", "Dubstep", "Natal", "Meus Presets"].map((tab) => (
                  <button
                    key={tab}
                    className={`preset-tab ${presetCategory === tab ? "active" : ""}`}
                    onClick={() => setPresetCategory(tab)}
                  >
                    {tab} {tab === "Meus Presets" && Object.keys(userPresets).length > 0 && `(${Object.keys(userPresets).length})`}
                  </button>
                ))}
              </div>

              <div className="preset-grid">
                {presetCategory === "Meus Presets" ? (
                  Object.keys(userPresets).length === 0 ? (
                    <div className="preset-empty-state">
                      Nenhum preset salvo ainda. Clique no botão <b>+ Salvar</b> acima para salvar a vibe e timbres que você acabou de criar.
                    </div>
                  ) : (
                    Object.entries(userPresets).map(([id, info]) => (
                      <div
                        key={id}
                        className={`preset-card ${artistPreset === id ? "active" : ""}`}
                        onClick={() => {
                          applyArtistPreset(id, info);
                          setIsPresetBrowserOpen(false);
                        }}
                      >
                        <div className="preset-card-title">{info.label}</div>
                        <div className="preset-card-tags">
                          <span className="tag scale">{SCALES[info.scale]?.label || info.scale}</span>
                          <span className="tag bpm">· {info.bpm} BPM</span>
                        </div>
                        <div className="preset-card-desc">{info.description}</div>
                        <button
                          className="delete-user-preset-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (confirm(`Excluir o preset "${info.label}"?`)) {
                              const copy = { ...userPresets };
                              delete copy[id];
                              saveUserPresets(copy);
                            }
                          }}
                        >
                          Excluir
                        </button>
                      </div>
                    ))
                  )
                ) : (
                  Object.entries(ARTIST_PRESETS)
                    .filter(([id, info]) => {
                      if (id === "custom") return false;
                      if (presetCategory === "Natal") return id.includes("natal");
                      if (id.includes("natal")) return false;
                      if (presetCategory === "Trap") return info.style.includes("trap") && !info.style.includes("uk");
                      if (presetCategory === "Drill") return info.style.includes("uk") || info.label.toLowerCase().includes("drill");
                      if (presetCategory === "Funk") return info.style.includes("funk");
                      if (presetCategory === "R&B / Pop") return info.style.includes("rnb") || info.style.includes("pop") || info.style.includes("amapiano");
                      if (presetCategory === "Hip Hop / Boom Bap") return info.style.includes("hip") || info.style.includes("boom");
                      if (presetCategory === "Reggae") return info.style.includes("reggae");
                      if (presetCategory === "Dubstep") return info.style.includes("dubstep");
                      return true;
                    })
                    .map(([id, info]) => (
                      <button
                        key={id}
                        className={`preset-card ${artistPreset === id ? "active" : ""}`}
                        onClick={() => {
                          applyArtistPreset(id as ArtistPresetId);
                          setIsPresetBrowserOpen(false);
                        }}
                      >
                        <div className="preset-card-title">{info.label.replace(/^\d+\.\s*/, "")}</div>
                        <div className="preset-card-tags">
                          <span className="tag scale">{SCALES[info.scale]?.label || info.scale}</span>
                          <span className="tag bpm">· {info.bpm} BPM</span>
                        </div>
                        <div className="preset-card-desc">{info.description}</div>
                      </button>
                    ))
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <footer className="footer-note">
        {error ? (
          <span className="error-text">{error}</span>
        ) : (
          <span>
            AutoTunel Studio · Multi-Layer · Escalas Harmônicas · Afinador 808 · Exportação MIDI & WAV nativa no navegador
          </span>
        )}
      </footer>
    </main>
  );
}
