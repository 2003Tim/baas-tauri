import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { clamp } from "@/features/auto-fight/annotation/canvas/cvatBoxMath";
import {
  LABEL_SOURCE,
  type AiReviewIssue,
  type CanvasTimelineLabels,
} from "@/features/auto-fight/annotation/types";
import { useAutoFightAnnotationStore } from "@/store/useAutoFightAnnotationStore";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

export interface TimelineBucketInput {
  readonly labelSource: Uint8Array;
  readonly boxCount: Uint8Array;
  readonly pendingFrames?: ReadonlyMap<number, unknown> | ReadonlySet<number>;
  readonly issues?: readonly Pick<
    AiReviewIssue,
    "start_frame" | "end_frame" | "severity" | "status"
  >[];
  readonly viewStart: number;
  readonly viewEnd: number;
  readonly pixelWidth: number;
}

export interface TimelinePixelBuckets {
  readonly pixelWidth: number;
  readonly viewStart: number;
  readonly viewEnd: number;
  readonly spanFrames: number;
  /** Dominant label_source code (0..3) in pixel column `px`. */
  readonly dominantSource: Uint8Array;
  /** Bitmask (bit 0..3) of all label_source codes present in pixel column `px`. */
  readonly sourceMask: Uint8Array;
  /** 1 if column `px` contains any unverified/unlabeled frame alongside verified frames. */
  readonly hasUnverifiedGap: Uint8Array;
  /** Maximum box count across frames in pixel column `px`. */
  readonly maxBoxCount: Uint8Array;
  /** 1 if any unsaved pending edit falls in pixel column `px`. */
  readonly hasPending: Uint8Array;
  /** Highest open QA issue severity in column `px` (`0=none, 1=info, 2=warning, 3=error`). */
  readonly issueSeverity: Uint8Array;
}

function severityRank(severity: AiReviewIssue["severity"]): number {
  if (severity === "error") return 3;
  if (severity === "warning") return 2;
  return 1;
}

/**
 * Lossless O(viewSpan) pixel-bucketing engine for up to `T = 100,000+` frames (`< 0.4 ms` at 100k).
 * Every frame in `[viewStart..viewEnd]` is visited once so even a 1-frame unverified gap or
 * 1-frame box spike inside an 83-frame pixel column is preserved.
 */
export function bucketTimelineColumns100k(input: TimelineBucketInput): TimelinePixelBuckets {
  const totalFrames = input.labelSource.length;
  const cols = Math.max(1, Math.floor(input.pixelWidth));

  const dominantSource = new Uint8Array(cols);
  const sourceMask = new Uint8Array(cols);
  const hasUnverifiedGap = new Uint8Array(cols);
  const maxBoxCount = new Uint8Array(cols);
  const hasPending = new Uint8Array(cols);
  const issueSeverity = new Uint8Array(cols);

  if (totalFrames <= 0) {
    return {
      pixelWidth: cols,
      viewStart: 0,
      viewEnd: 0,
      spanFrames: 0,
      dominantSource,
      sourceMask,
      hasUnverifiedGap,
      maxBoxCount,
      hasPending,
      issueSeverity,
    };
  }

  const vStart = clamp(Math.floor(input.viewStart), 0, totalFrames - 1);
  const vEnd = clamp(Math.floor(input.viewEnd), vStart, totalFrames - 1);
  const span = vEnd - vStart + 1;

  const srcTrack = input.labelSource;
  const boxTrack = input.boxCount;

  if (span >= cols) {
    // Multi-frame-per-pixel overview (e.g. 100,000 frames -> 1,200 columns)
    for (let px = 0; px < cols; px++) {
      const f0 = vStart + Math.floor((px * span) / cols);
      const f1 = Math.min(vEnd + 1, Math.max(f0 + 1, vStart + Math.floor(((px + 1) * span) / cols)));

      let c0 = 0;
      let c1 = 0;
      let c2 = 0;
      let c3 = 0;
      let mask = 0;
      let maxB = 0;

      for (let f = f0; f < f1; f++) {
        const s = srcTrack[f]! & 3;
        mask |= 1 << s;
        if (s === 2) c2 += 1;
        else if (s === 1) c1 += 1;
        else if (s === 3) c3 += 1;
        else c0 += 1;

        const bc = boxTrack[f] ?? 0;
        if (bc > maxB) maxB = bc;
      }

      sourceMask[px] = mask;
      maxBoxCount[px] = maxB;

      let dom = 0;
      let best = c0;
      if (c1 > best) {
        best = c1;
        dom = 1;
      }
      if (c2 > best) {
        best = c2;
        dom = 2;
      }
      if (c3 > best) {
        dom = 3;
      }
      dominantSource[px] = dom;

      if ((c0 > 0 || c1 > 0) && c2 > 0) {
        hasUnverifiedGap[px] = 1;
      }
    }
  } else {
    // Zoomed-in sub-pixel mode (`span < cols`, multiple pixels per frame)
    for (let px = 0; px < cols; px++) {
      const f = Math.min(vEnd, vStart + Math.floor((px * span) / cols));
      const s = srcTrack[f]! & 3;
      dominantSource[px] = s;
      sourceMask[px] = 1 << s;
      maxBoxCount[px] = boxTrack[f] ?? 0;
    }
  }

  // Project pending dirty frames in O(pending.size)
  if (input.pendingFrames) {
    const markFrame = (f: number) => {
      if (f < vStart || f > vEnd) return;
      const px0 = Math.floor(((f - vStart) * cols) / span);
      const px1 = Math.max(px0, Math.floor(((f - vStart + 1) * cols) / span) - 1);
      const lo = clamp(px0, 0, cols - 1);
      const hi = clamp(px1, 0, cols - 1);
      for (let p = lo; p <= hi; p++) {
        hasPending[p] = 1;
      }
    };
    if ("get" in input.pendingFrames) {
      for (const f of input.pendingFrames.keys()) markFrame(f);
    } else {
      for (const f of input.pendingFrames) markFrame(f);
    }
  }

  // Project open QA review issues in O(issues.length)
  if (input.issues && input.issues.length > 0) {
    for (let i = 0; i < input.issues.length; i++) {
      const issue = input.issues[i]!;
      if (issue.status !== "open") continue;
      if (issue.end_frame < vStart || issue.start_frame > vEnd) continue;

      const sFrame = Math.max(vStart, issue.start_frame);
      const eFrame = Math.min(vEnd, issue.end_frame);
      const px0 = clamp(Math.floor(((sFrame - vStart) * cols) / span), 0, cols - 1);
      const px1 = clamp(
        Math.max(px0, Math.floor(((eFrame - vStart + 1) * cols) / span) - 1),
        0,
        cols - 1
      );
      const rank = severityRank(issue.severity);
      for (let p = px0; p <= px1; p++) {
        if (rank > issueSeverity[p]!) {
          issueSeverity[p] = rank;
        }
      }
    }
  }

  return {
    pixelWidth: cols,
    viewStart: vStart,
    viewEnd: vEnd,
    spanFrames: span,
    dominantSource,
    sourceMask,
    hasUnverifiedGap,
    maxBoxCount,
    hasPending,
    issueSeverity,
  };
}

export function timelinePixelToFrame(
  offsetX: number,
  width: number,
  viewStart: number,
  viewEnd: number,
  frameCount: number
): number {
  if (frameCount <= 1 || width <= 0) return 0;
  const ratio = clamp(offsetX / width, 0, 0.999999);
  const span = Math.max(1, viewEnd - viewStart + 1);
  return clamp(viewStart + Math.floor(ratio * span), 0, frameCount - 1);
}

export function zoomTimelineWindowAtRatio(
  viewStart: number,
  viewEnd: number,
  frameCount: number,
  cursorRatio: number,
  zoomFactor: number,
  minWindowFrames = 32
): { readonly viewStart: number; readonly viewEnd: number } {
  if (frameCount <= 1) return { viewStart: 0, viewEnd: 0 };
  const safeRatio = clamp(cursorRatio, 0, 1);
  const curSpan = Math.max(1, viewEnd - viewStart + 1);
  const minSpan = Math.min(frameCount, Math.max(8, minWindowFrames));
  const nextSpan = clamp(Math.round(curSpan / zoomFactor), minSpan, frameCount);

  if (nextSpan >= frameCount) {
    return { viewStart: 0, viewEnd: frameCount - 1 };
  }

  const anchorFrame = viewStart + safeRatio * (curSpan - 1);
  const rawStart = Math.round(anchorFrame - safeRatio * (nextSpan - 1));
  const nextStart = clamp(rawStart, 0, frameCount - nextSpan);
  return {
    viewStart: nextStart,
    viewEnd: nextStart + nextSpan - 1,
  };
}

const SOURCE_COLORS: Readonly<Record<number, string>> = {
  [LABEL_SOURCE.UNLABELED]: "#334155",
  [LABEL_SOURCE.AUTO_PRELABEL]: "#3b82f6",
  [LABEL_SOURCE.HUMAN_VERIFIED]: "#10b981",
  [LABEL_SOURCE.HUMAN_SKIP]: "#64748b",
};

const SEVERITY_COLORS: Readonly<Record<number, string>> = {
  1: "#22d3ee",
  2: "#f59e0b",
  3: "#ef4444",
};

export interface CanvasTimeline100kProps {
  readonly className?: string;
  readonly height?: number;
  readonly labels?: CanvasTimelineLabels;
}

export const CanvasTimeline100k: React.FC<CanvasTimeline100kProps> = ({
  className,
  height = 58,
  labels,
}) => {
  const sampleId = useAutoFightAnnotationStore((s) => s.sampleId);
  const frameCount = useAutoFightAnnotationStore((s) => s.frameCount);
  const frameIdx = useAutoFightAnnotationStore((s) => s.frameIdx);
  const timelineVersion = useAutoFightAnnotationStore((s) => s.timelineVersion);
  const reviewReport = useAutoFightAnnotationStore((s) => s.reviewReport);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [widthPx, setWidthPx] = useState<number>(800);
  const [windowRange, setWindowRange] = useState<{
    readonly start: number;
    readonly end: number;
  }>({ start: 0, end: 0 });

  const scrubbingRef = useRef<boolean>(false);
  const panningRef = useRef<{
    readonly pointerId: number;
    readonly startX: number;
    readonly initStart: number;
    readonly initEnd: number;
  } | null>(null);

  // Reset timeline zoom window whenever sample or frameCount changes
  useEffect(() => {
    setWindowRange({
      start: 0,
      end: Math.max(0, frameCount - 1),
    });
  }, [sampleId, frameCount]);

  // Keep current frame visible during playback / keyboard stepping when zoomed in
  useEffect(() => {
    if (frameCount <= 0) return;
    setWindowRange((prev) => {
      const span = prev.end - prev.start + 1;
      if (span >= frameCount || (frameIdx >= prev.start && frameIdx <= prev.end)) {
        return prev;
      }
      const nextStart = clamp(
        frameIdx < prev.start ? frameIdx : frameIdx - span + 1,
        0,
        Math.max(0, frameCount - span)
      );
      return { start: nextStart, end: nextStart + span - 1 };
    });
  }, [frameIdx, frameCount]);

  const paintTimelineRef = useRef<() => void>(() => undefined);

  // ResizeObserver for crisp HiDPI timeline rendering without needless canvas-clear flicker
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;

    const updateWidth = (w: number) => {
      const safeW = Math.max(120, Math.floor(w));
      const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
      const targetW = Math.floor(safeW * dpr);
      const targetH = Math.floor(height * dpr);
      let resized = false;
      if (canvasRef.current) {
        if (canvasRef.current.width !== targetW) {
          canvasRef.current.width = targetW;
          resized = true;
        }
        if (canvasRef.current.height !== targetH) {
          canvasRef.current.height = targetH;
          resized = true;
        }
      }
      setWidthPx((prev) => (prev === safeW ? prev : safeW));
      if (resized) {
        paintTimelineRef.current();
      }
    };

    const rect = el.getBoundingClientRect();
    if (rect.width > 0) updateWidth(rect.width);

    const observer = new ResizeObserver((entries) => {
      const first = entries[0];
      if (first) updateWidth(first.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [height]);

  // Non-passive wheel listener for smooth timeline zoom around cursor
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;

    const onWheel = (e: WheelEvent) => {
      if (frameCount <= 1) return;
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const ratio = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0.5;
      const factor = e.deltaY < 0 ? 1.35 : 1 / 1.35;
      setWindowRange((prev) => {
        const next = zoomTimelineWindowAtRatio(
          prev.start,
          prev.end,
          frameCount,
          ratio,
          factor,
          32
        );
        return { start: next.viewStart, end: next.viewEnd };
      });
    };

    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [frameCount]);

  // Draw 100k timeline lanes
  const paintTimeline = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, widthPx, height);

    ctx.fillStyle = "#0f172a";
    ctx.fillRect(0, 0, widthPx, height);

    const state = useAutoFightAnnotationStore.getState();
    if (frameCount <= 0 || state.effectiveLabelSource.length === 0) {
      ctx.strokeStyle = "rgba(148, 163, 184, 0.2)";
      ctx.strokeRect(0.5, 0.5, widthPx - 1, height - 1);
      return;
    }

    const vStart = clamp(windowRange.start, 0, frameCount - 1);
    const vEnd = clamp(Math.max(vStart, windowRange.end), vStart, frameCount - 1);
    const buckets = bucketTimelineColumns100k({
      labelSource: state.effectiveLabelSource,
      boxCount: state.effectiveBoxCount,
      pendingFrames: state.pendingFrames,
      issues: reviewReport?.issues,
      viewStart: vStart,
      viewEnd: vEnd,
      pixelWidth: widthPx,
    });

    const rulerH = 14;
    const issueH = 5;
    const statusY = rulerH + issueH + 2;
    const statusH = Math.max(12, height - statusY - 13);
    const sparkY = statusY + statusH + 2;
    const sparkH = 7;

    // 1. Top frame ruler ticks
    ctx.fillStyle = "#0b1120";
    ctx.fillRect(0, 0, widthPx, rulerH);
    ctx.font = "500 9.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    ctx.fillStyle = "#94a3b8";
    const tickCount = Math.max(2, Math.min(10, Math.floor(widthPx / 110)));
    for (let t = 0; t <= tickCount; t++) {
      const ratio = t / tickCount;
      const x = Math.round(ratio * (widthPx - 1));
      const fNum = Math.min(vEnd, vStart + Math.round(ratio * (buckets.spanFrames - 1)));
      ctx.fillStyle = "rgba(148, 163, 184, 0.35)";
      ctx.fillRect(x, rulerH - 4, 1, 4);
      const txt = String(fNum);
      const tw = ctx.measureText(txt).width;
      const tx = clamp(x - tw * 0.5, 3, Math.max(3, widthPx - tw - 3));
      ctx.fillStyle = "#94a3b8";
      ctx.fillText(txt, tx, 10);
    }

    // 2. Lane render: coalesce horizontal runs for fast Canvas fillRect calls
    let px = 0;
    while (px < widthPx) {
      const dom = buckets.dominantSource[px]!;
      let runEnd = px + 1;
      while (runEnd < widthPx && buckets.dominantSource[runEnd] === dom) {
        runEnd += 1;
      }
      ctx.fillStyle = SOURCE_COLORS[dom] ?? SOURCE_COLORS[0]!;
      ctx.globalAlpha = dom === LABEL_SOURCE.UNLABELED ? 0.45 : 0.88;
      ctx.fillRect(px, statusY, runEnd - px, statusH);
      px = runEnd;
    }
    ctx.globalAlpha = 1;

    // 3. Per-column overlays: unverified gap ticks, QA issue lane, box-count sparkline, dirty marks
    for (let col = 0; col < widthPx; col++) {
      if (buckets.hasUnverifiedGap[col]) {
        ctx.fillStyle = "#fbbf24";
        ctx.fillRect(col, statusY, 1, Math.min(4, statusH));
      }

      const sev = buckets.issueSeverity[col]!;
      if (sev > 0) {
        ctx.fillStyle = SEVERITY_COLORS[sev] ?? "#22d3ee";
        ctx.fillRect(col, rulerH + 1, 1, issueH);
      }

      const maxBoxes = buckets.maxBoxCount[col]!;
      if (maxBoxes > 0) {
        const normH = Math.max(1, Math.min(sparkH, Math.round((Math.min(maxBoxes, 10) / 10) * sparkH)));
        ctx.fillStyle = "rgba(56, 189, 248, 0.75)";
        ctx.fillRect(col, sparkY + (sparkH - normH), 1, normH);
      }

      if (buckets.hasPending[col]) {
        ctx.fillStyle = "#f59e0b";
        ctx.fillRect(col, height - 2.5, 1, 2.5);
      }
    }

    // Sub-frame dividers when zoomed tightly (`pxPerFrame >= 6`)
    const pxPerFrame = widthPx / Math.max(1, buckets.spanFrames);
    if (pxPerFrame >= 6) {
      ctx.fillStyle = "rgba(15, 23, 42, 0.65)";
      for (let f = vStart + 1; f <= vEnd; f++) {
        const x = Math.round(((f - vStart) / buckets.spanFrames) * widthPx);
        ctx.fillRect(x, statusY, 1, statusH);
      }
    }

    // 4. Crisp current-frame playhead needle
    if (frameIdx >= vStart && frameIdx <= vEnd) {
      const headX =
        buckets.spanFrames <= 1
          ? widthPx * 0.5
          : ((frameIdx - vStart + 0.5) / buckets.spanFrames) * widthPx;
      const rx = clamp(headX, 1, widthPx - 1);

      ctx.fillStyle = "rgba(0, 0, 0, 0.75)";
      ctx.fillRect(rx - 1.5, 0, 3, height);
      ctx.fillStyle = "#f8fafc";
      ctx.fillRect(rx - 0.75, 0, 1.5, height);

      ctx.beginPath();
      ctx.moveTo(rx - 4.5, 0);
      ctx.lineTo(rx + 4.5, 0);
      ctx.lineTo(rx, 5.5);
      ctx.closePath();
      ctx.fillStyle = "#38bdf8";
      ctx.fill();
    }
  }, [frameCount, frameIdx, height, reviewReport, timelineVersion, widthPx, windowRange]);

  paintTimelineRef.current = paintTimeline;

  useIsomorphicLayoutEffect(() => {
    paintTimeline();
  }, [paintTimeline]);

  const scrubToClientX = (clientX: number, targetEl: HTMLCanvasElement) => {
    if (frameCount <= 0) return;
    const rect = targetEl.getBoundingClientRect();
    const targetFrame = timelinePixelToFrame(
      clientX - rect.left,
      rect.width,
      windowRange.start,
      windowRange.end,
      frameCount
    );
    useAutoFightAnnotationStore.getState().setFrame(targetFrame);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (frameCount <= 0) return;

    // Middle click or Shift + Left drag -> pan zoomed timeline window
    if (e.button === 1 || (e.button === 0 && e.shiftKey)) {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      panningRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        initStart: windowRange.start,
        initEnd: windowRange.end,
      };
      return;
    }

    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    scrubbingRef.current = true;
    useAutoFightAnnotationStore.getState().setPlaying(false);
    useAutoFightAnnotationStore.getState().setScrubbing(true);
    scrubToClientX(e.clientX, e.currentTarget);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pan = panningRef.current;
    if (pan && pan.pointerId === e.pointerId) {
      const span = pan.initEnd - pan.initStart + 1;
      if (span >= frameCount || widthPx <= 0) return;
      const deltaFrames = Math.round(((pan.startX - e.clientX) / widthPx) * span);
      const nextStart = clamp(pan.initStart + deltaFrames, 0, frameCount - span);
      setWindowRange({ start: nextStart, end: nextStart + span - 1 });
      return;
    }

    if (scrubbingRef.current) {
      scrubToClientX(e.clientX, e.currentTarget);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (panningRef.current?.pointerId === e.pointerId) {
      panningRef.current = null;
    }
    if (scrubbingRef.current) {
      scrubbingRef.current = false;
      useAutoFightAnnotationStore.getState().setScrubbing(false);
    }
  };

  const isZoomed = frameCount > 1 && windowRange.end - windowRange.start + 1 < frameCount;

  return (
    <div
      ref={containerRef}
      style={{ height }}
      className={`relative w-full overflow-hidden rounded border border-border/70 bg-slate-950 select-none ${className ?? ""}`}
      aria-label={labels?.timelineAriaLabel}
    >
      <canvas
        ref={canvasRef}
        className="block h-full w-full cursor-pointer touch-none"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={() => {
          if (frameCount > 0) {
            setWindowRange({ start: 0, end: frameCount - 1 });
          }
        }}
      />
      {isZoomed && labels?.zoomResetText ? (
        <button
          type="button"
          onClick={() => setWindowRange({ start: 0, end: Math.max(0, frameCount - 1) })}
          className="absolute right-1.5 top-0.5 rounded bg-slate-800/90 px-1.5 py-0.2 text-[10px] text-slate-200 hover:bg-slate-700"
        >
          {labels.zoomResetText}
        </button>
      ) : null}
    </div>
  );
};
