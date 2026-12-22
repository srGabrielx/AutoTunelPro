import { useEffect, useRef, useCallback } from "react";
import type { SampleAccurateAudioEngine } from "./audio-transport";

export interface PlayheadControllerOptions {
  audioEngineRef: React.RefObject<SampleAccurateAudioEngine | null>;
  isPlaying: boolean;
  onSectionChange?: (sectionIndex: number) => void;
}

export function usePlayheadController({
  audioEngineRef,
  isPlaying,
  onSectionChange,
}: PlayheadControllerOptions) {
  const containerRefs = useRef<Map<string, HTMLElement>>(new Map());
  const stepElementsRef = useRef<Map<string, HTMLElement[]>>(new Map());
  const playheadOverlayRefs = useRef<Map<string, HTMLElement>>(new Map());
  const stridesRef = useRef<Map<string, number>>(new Map());
  const rafIdRef = useRef<number | null>(null);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);

  const registerContainer = useCallback((id: string, el: HTMLElement | null) => {
    if (el) {
      containerRefs.current.set(id, el);
      // Cache step column elements once to eliminate per-step querySelectorAll reflow overhead
      stepElementsRef.current.set(id, Array.from(el.querySelectorAll<HTMLElement>(".step-col")));
      if (resizeObserverRef.current) {
        resizeObserverRef.current.observe(el);
      }
      const width = el.clientWidth;
      if (width > 0) {
        stridesRef.current.set(id, width / 16);
      }
    } else {
      const existing = containerRefs.current.get(id);
      if (existing && resizeObserverRef.current) {
        resizeObserverRef.current.unobserve(existing);
      }
      containerRefs.current.delete(id);
      stepElementsRef.current.delete(id);
      stridesRef.current.delete(id);
    }
  }, []);

  const registerPlayhead = useCallback((id: string, el: HTMLElement | null) => {
    if (el) {
      playheadOverlayRefs.current.set(id, el);
    } else {
      playheadOverlayRefs.current.delete(id);
    }
  }, []);

  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;

    resizeObserverRef.current = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const target = entry.target as HTMLElement;
        const id = target.getAttribute("data-sequencer-id");
        if (id) {
          const width = entry.contentRect.width;
          if (width > 0) {
            stridesRef.current.set(id, width / 16);
          }
        }
      }
    });

    containerRefs.current.forEach((el) => {
      resizeObserverRef.current?.observe(el);
    });

    return () => {
      resizeObserverRef.current?.disconnect();
      resizeObserverRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!isPlaying) {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      playheadOverlayRefs.current.forEach((el) => {
        el.style.opacity = "0";
        el.style.transform = "translate3d(0, 0, 0)";
      });
      stepElementsRef.current.forEach((steps) => {
        for (let i = 0; i < steps.length; i++) {
          steps[i].classList.remove("is-playing");
        }
      });
      return;
    }

    let lastDiscreteStep = -1;
    let lastSectionIndex = -1;

    const tick = () => {
      const engine = audioEngineRef.current;
      if (!engine || !engine.getIsPlaying()) {
        rafIdRef.current = null;
        return;
      }

      const ctx = engine.getContext();
      const startTime = engine.getTransportStartTime();
      const stepDuration = engine.getStepDuration();
      const currentTime = ctx.currentTime;

      if (currentTime >= startTime && stepDuration > 0) {
        const playhead = engine.getPlayheadPosition();
        const continuousPosition = playhead.localStep;
        const discreteStep = Math.floor(continuousPosition);

        if (playhead.sectionIndex !== lastSectionIndex) {
          lastSectionIndex = playhead.sectionIndex;
          onSectionChange?.(playhead.sectionIndex);
        }

        // 1. Update Continuous Overlay Playhead via transform: translate3d (zero layout read in hot loop)
        playheadOverlayRefs.current.forEach((el, id) => {
          const stride = stridesRef.current.get(id) ?? 0;
          if (stride > 0) {
            el.style.opacity = "1";
            el.style.transform = `translate3d(${continuousPosition * stride}px, 0, 0)`;
          }
        });

        // 2. O(1) discrete step highlight toggle using cached step nodes
        if (discreteStep !== lastDiscreteStep) {
          const prevStep = lastDiscreteStep;
          lastDiscreteStep = discreteStep;
          stepElementsRef.current.forEach((steps) => {
            if (prevStep >= 0 && prevStep < steps.length) {
              steps[prevStep].classList.remove("is-playing");
            }
            if (discreteStep >= 0 && discreteStep < steps.length) {
              steps[discreteStep].classList.add("is-playing");
            }
          });
        }
      }

      rafIdRef.current = requestAnimationFrame(tick);
    };

    rafIdRef.current = requestAnimationFrame(tick);

    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, [isPlaying, audioEngineRef, onSectionChange]);

  return {
    registerContainer,
    registerPlayhead,
  };
}
