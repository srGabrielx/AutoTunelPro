"use client";

import React, { memo } from "react";

interface SnowflakeSpec {
  id: number;
  leftPct: number;
  sizePx: number;
  durationSec: number;
  delaySec: number;
  opacity: number;
  driftPx: number;
}

// Deterministic snowflake distribution (zero Math.random -> zero SSR hydration mismatch)
const SNOWFLAKES: SnowflakeSpec[] = Array.from({ length: 28 }, (_, i) => {
  const hash1 = ((i * 73 + 19) % 97) / 97;
  const hash2 = ((i * 41 + 11) % 89) / 89;
  const hash3 = ((i * 29 + 7) % 83) / 83;
  return {
    id: i,
    leftPct: Math.round((hash1 * 96 + 2) * 10) / 10,
    sizePx: Math.round((2.5 + hash2 * 3.5) * 10) / 10,
    durationSec: Math.round((10 + hash3 * 12) * 10) / 10,
    delaySec: Math.round((-hash2 * 18) * 10) / 10,
    opacity: Math.round((0.18 + hash1 * 0.34) * 100) / 100,
    driftPx: Math.round((hash3 - 0.5) * 56),
  };
});

const GARLAND_BULBS = [
  "#f5c84c",
  "#e63946",
  "#2ecc71",
  "#f5c84c",
  "#7de2ff",
  "#e63946",
  "#2ecc71",
  "#f5c84c",
  "#e63946",
  "#7de2ff",
  "#2ecc71",
  "#f5c84c",
];

export const ChristmasOverlay = memo(function ChristmasOverlay({
  enabled,
}: {
  enabled: boolean;
}) {
  if (!enabled) return null;

  return (
    <div className="christmas-snow-layer" aria-hidden="true">
      {SNOWFLAKES.map((flake) => (
        <span
          key={flake.id}
          className="christmas-snowflake"
          style={
            {
              left: `${flake.leftPct}%`,
              width: `${flake.sizePx}px`,
              height: `${flake.sizePx}px`,
              opacity: flake.opacity,
              animationDuration: `${flake.durationSec}s`,
              animationDelay: `${flake.delaySec}s`,
              "--snow-drift": `${flake.driftPx}px`,
            } as React.CSSProperties
          }
        />
      ))}
    </div>
  );
});

export const ChristmasGarland = memo(function ChristmasGarland({
  enabled,
}: {
  enabled: boolean;
}) {
  if (!enabled) return null;

  return (
    <div className="christmas-garland" aria-hidden="true">
      {GARLAND_BULBS.map((color, idx) => (
        <span
          key={idx}
          className="christmas-bulb"
          style={{
            backgroundColor: color,
            boxShadow: `0 0 8px ${color}`,
            animationDelay: `${((idx % 4) * 0.55).toFixed(2)}s`,
          }}
        />
      ))}
    </div>
  );
});
