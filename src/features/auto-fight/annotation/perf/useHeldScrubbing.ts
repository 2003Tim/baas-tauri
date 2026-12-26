import { useCallback, useEffect, useRef, useState } from "react";

import {
  hasOpenAnnotationOverlay,
  isEditableEventTarget,
  normalizeShortcutLetter,
} from "@/features/auto-fight/annotation/perf/annotationShortcuts";
import {
  getPresentedAnnotationFrame,
  isAnnotationCanvasMounted,
  useAutoFightAnnotationStore,
} from "@/store/useAutoFightAnnotationStore";

export { isEditableEventTarget };

export interface ScrubKeySpec {
  readonly key: "prev" | "next";
  readonly delta: number;
  readonly direction: -1 | 1;
}

export interface HeldScrubState extends ScrubKeySpec {
  readonly code: string;
  readonly rawKey: string;
  lastStepAt: number;
  scrubActivated: boolean;
  confirmedFrameIdx: number | null;
  waitingSince: number | null;
}

export interface HeldScrubStopRecord {
  readonly key: ScrubKeySpec["key"];
  readonly at: number;
  readonly eventTimeStamp: number;
}

export interface HeldScrubStepRecord {
  readonly key: ScrubKeySpec["key"];
  readonly at: number;
}

const DEFAULT_SCRUB_FPS = 30;
const INITIAL_HOLD_DELAY_MS = 200;
const STALE_QUEUED_KEYDOWN_AGE_MS = 45;
const RECENT_HELD_STEP_WINDOW_MS = 400;
const MAX_PRESENTATION_WAIT_MS = 450;

export function scrubDeltaForKeyEvent(
  e: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">,
  options?: { readonly allowWasd?: boolean; readonly fastStep?: number }
): ScrubKeySpec | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  const stepSize = e.shiftKey ? (options?.fastStep ?? 10) : 1;

  if (e.key === "ArrowLeft" || e.code === "ArrowLeft") {
    return { key: "prev", delta: -stepSize, direction: -1 };
  }
  if (e.key === "ArrowRight" || e.code === "ArrowRight") {
    return { key: "next", delta: stepSize, direction: 1 };
  }
  if (options?.allowWasd !== false && !e.shiftKey) {
    const letter = normalizeShortcutLetter(e);
    if (letter === "a" && e.code !== "") {
      return { key: "prev", delta: -1, direction: -1 };
    }
    if (letter === "d" && e.code !== "") {
      return { key: "next", delta: 1, direction: 1 };
    }
  }
  return null;
}

export function matchesHeldScrubKeyUp(
  held: Pick<HeldScrubState, "key" | "code" | "rawKey">,
  e: Pick<KeyboardEvent, "key" | "code">,
  spec: ScrubKeySpec | null
): boolean {
  if (spec && spec.key === held.key) return true;
  if (held.code && e.code === held.code) return true;
  if (held.rawKey && e.key.toLowerCase() === held.rawKey) return true;
  return false;
}

/**
 * Drops stale OS-queued navigation keydowns that were timestamped before the user
 * released the held key or sat queued on the main thread during heavy decoding.
 */
export function isStaleQueuedScrubKeyDown(
  e: Pick<KeyboardEvent, "isTrusted" | "timeStamp">,
  spec: ScrubKeySpec,
  now: number,
  lastStopped: HeldScrubStopRecord | null,
  lastStepped: HeldScrubStepRecord | null
): boolean {
  if (!e.isTrusted || !Number.isFinite(e.timeStamp) || e.timeStamp <= 0) return false;
  if (
    lastStopped &&
    lastStopped.key === spec.key &&
    lastStopped.eventTimeStamp > 0 &&
    e.timeStamp <= lastStopped.eventTimeStamp
  ) {
    return true;
  }
  if (
    lastStepped &&
    lastStepped.key === spec.key &&
    now - lastStepped.at < RECENT_HELD_STEP_WINDOW_MS &&
    e.timeStamp <= now &&
    now - e.timeStamp > STALE_QUEUED_KEYDOWN_AGE_MS
  ) {
    return true;
  }
  return false;
}

/**
 * Ensures held scrubbing waits until the target frame has actually been painted to
 * the canvas at least once before advancing, preventing abort-starvation & jitter.
 */
export function checkHeldScrubPresentation(
  targetFrameIdx: number,
  displayedFrameIdx: number | null,
  confirmedFrameIdx: number | null,
  requirePresentation = false
): { readonly ready: boolean; readonly confirmedFrameIdx: number | null } {
  if (displayedFrameIdx === null) {
    return { ready: !requirePresentation, confirmedFrameIdx: null };
  }
  if (displayedFrameIdx !== targetFrameIdx) {
    return { ready: false, confirmedFrameIdx: null };
  }
  return confirmedFrameIdx === targetFrameIdx
    ? { ready: true, confirmedFrameIdx }
    : { ready: false, confirmedFrameIdx: targetFrameIdx };
}

export function advanceScrubClock(
  lastStepAt: number,
  now: number,
  intervalMs: number
): { readonly due: boolean; readonly nextLastStepAt: number } {
  const vsyncTolerance = Math.min(2.5, intervalMs * 0.12);
  if (now - lastStepAt + vsyncTolerance < intervalMs) {
    return { due: false, nextLastStepAt: lastStepAt };
  }
  const carried = lastStepAt + intervalMs;
  const nextLastStepAt = carried > now - intervalMs ? carried : now;
  return { due: true, nextLastStepAt };
}

export interface UseHeldScrubbingOptions {
  readonly enabled?: boolean;
  readonly targetFps?: number;
  readonly allowWasd?: boolean;
  readonly fastStep?: number;
  readonly onStep?: (delta: number) => boolean;
  readonly onScrubStateChange?: (scrubbing: boolean) => void;
}

export interface UseHeldScrubbingResult {
  readonly isScrubbing: boolean;
  readonly direction: -1 | 0 | 1;
  readonly stopScrubbing: () => void;
}

export function useHeldScrubbing(options?: UseHeldScrubbingOptions): UseHeldScrubbingResult {
  const enabled = options?.enabled ?? true;
  const targetFps = Math.max(1, options?.targetFps ?? DEFAULT_SCRUB_FPS);
  const intervalMs = 1000 / targetFps;

  const [direction, setDirection] = useState<-1 | 0 | 1>(0);
  const rafRef = useRef<number | null>(null);
  const heldRef = useRef<HeldScrubState | null>(null);
  const lastStoppedRef = useRef<HeldScrubStopRecord | null>(null);
  const lastSteppedRef = useRef<HeldScrubStepRecord | null>(null);
  const loopFnRef = useRef<() => void>(() => undefined);

  const performStep = useCallback(
    (delta: number): boolean => {
      if (options?.onStep) {
        return options.onStep(delta);
      }
      return useAutoFightAnnotationStore.getState().stepFrame(delta);
    },
    [options?.onStep]
  );

  const notifyScrubState = useCallback(
    (active: boolean) => {
      if (options?.onScrubStateChange) {
        options.onScrubStateChange(active);
      } else {
        useAutoFightAnnotationStore.getState().setScrubbing(active);
      }
    },
    [options?.onScrubStateChange]
  );

  const stopScrubbing = useCallback(
    (eventTimeStamp = 0) => {
      const prev = heldRef.current;
      const wasScrubActivated = Boolean(prev?.scrubActivated);
      if (rafRef.current !== null && typeof globalThis.cancelAnimationFrame === "function") {
        globalThis.cancelAnimationFrame(rafRef.current);
      }
      rafRef.current = null;
      heldRef.current = null;
      if (prev) {
        lastStoppedRef.current = {
          key: prev.key,
          at: performance.now(),
          eventTimeStamp,
        };
      }
      setDirection(0);
      if (wasScrubActivated) {
        notifyScrubState(false);
      }
    },
    [notifyScrubState]
  );

  const scheduleNextTick = useCallback(() => {
    if (typeof globalThis.requestAnimationFrame === "function") {
      rafRef.current = globalThis.requestAnimationFrame(() => loopFnRef.current());
    }
  }, []);

  const runTick = useCallback(() => {
    const held = heldRef.current;
    if (!held) {
      rafRef.current = null;
      return;
    }

    const now = performance.now();

    // Track canvas presentation every VSync so confirmation completes before the next clock tick,
    // preventing both wasted VSync frames and abort-starvation on slow decodes.
    let presentationReady = true;
    if (!options?.onStep && isAnnotationCanvasMounted()) {
      const store = useAutoFightAnnotationStore.getState();
      const presented = getPresentedAnnotationFrame();
      const displayedIdx =
        presented && presented.sampleId === store.sampleId ? presented.frameIdx : null;
      const requirePresentation =
        store.sampleDetail?.mcap_cached !== false && !store.currentBitmapFailed;
      const presentation = checkHeldScrubPresentation(
        store.frameIdx,
        displayedIdx,
        held.confirmedFrameIdx,
        requirePresentation
      );
      held.confirmedFrameIdx = presentation.confirmedFrameIdx;
      presentationReady = presentation.ready;
    }

    const clock = advanceScrubClock(held.lastStepAt, now, intervalMs);
    if (!clock.due) {
      scheduleNextTick();
      return;
    }

    if (!presentationReady) {
      held.waitingSince = held.waitingSince ?? now;
      if (now - held.waitingSince < MAX_PRESENTATION_WAIT_MS) {
        scheduleNextTick();
        return;
      }
    }

    held.waitingSince = null;
    if (!held.scrubActivated) {
      held.scrubActivated = true;
      setDirection(held.direction);
      notifyScrubState(true);
    }

    const moved = performStep(held.delta);
    held.lastStepAt = clock.nextLastStepAt;
    held.confirmedFrameIdx = null;
    if (!moved) {
      stopScrubbing();
      return;
    }
    lastSteppedRef.current = { key: held.key, at: now };
    scheduleNextTick();
  }, [intervalMs, notifyScrubState, options?.onStep, performStep, scheduleNextTick, stopScrubbing]);

  useEffect(() => {
    loopFnRef.current = runTick;
  }, [runTick]);

  useEffect(() => {
    if (!enabled || typeof globalThis.window === "undefined") {
      stopScrubbing();
      return undefined;
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || isEditableEventTarget(e.target) || hasOpenAnnotationOverlay()) return;
      const spec = scrubDeltaForKeyEvent(e, {
        allowWasd: options?.allowWasd,
        fastStep: options?.fastStep,
      });
      if (!spec) return;
      e.preventDefault();
      if (e.repeat) return;

      if (heldRef.current) {
        if (heldRef.current.key === spec.key && heldRef.current.delta === spec.delta) {
          return;
        }
        stopScrubbing();
      }

      const now = performance.now();
      if (
        isStaleQueuedScrubKeyDown(e, spec, now, lastStoppedRef.current, lastSteppedRef.current)
      ) {
        return;
      }

      // Single tap runs with isScrubbing=false so bidirectional bitmap & window prefetch stay active.
      const moved = performStep(spec.delta);
      if (!moved) {
        return;
      }
      lastSteppedRef.current = { key: spec.key, at: now };

      heldRef.current = {
        ...spec,
        code: e.code || "",
        rawKey: e.key.toLowerCase(),
        lastStepAt: now + INITIAL_HOLD_DELAY_MS - intervalMs,
        scrubActivated: false,
        confirmedFrameIdx: null,
        waitingSince: null,
      };
      scheduleNextTick();
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const held = heldRef.current;
      if (!held) return;
      const spec = scrubDeltaForKeyEvent(e, {
        allowWasd: options?.allowWasd,
        fastStep: options?.fastStep,
      });
      if (matchesHeldScrubKeyUp(held, e, spec)) {
        stopScrubbing(e.isTrusted ? e.timeStamp : 0);
      }
    };

    const onBlur = () => stopScrubbing();
    const onVisibility = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        stopScrubbing();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("contextmenu", onBlur, true);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }

    return () => {
      stopScrubbing();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("contextmenu", onBlur, true);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    };
  }, [
    enabled,
    intervalMs,
    options?.allowWasd,
    options?.fastStep,
    performStep,
    scheduleNextTick,
    stopScrubbing,
  ]);

  return {
    isScrubbing: direction !== 0,
    direction,
    stopScrubbing,
  };
}
