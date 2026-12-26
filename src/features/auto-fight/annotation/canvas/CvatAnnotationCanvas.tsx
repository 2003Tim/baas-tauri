import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  applyMoveRectDrag,
  applyResizeHandleDrag,
  canvasToImagePoint,
  clamp,
  computeCvat2PointPreviewRect,
  computeCvat4PointPreviewEnvelope,
  computeFitViewport,
  getGhostBoxKey,
  getResizeHandlesForRect,
  hitTestBoxesWithCycle,
  imageRectToCanvasRect,
  imageToCanvasPoint,
  isHpBarClassName,
  normalizedBoxToPixelRect,
  RESIZE_HANDLES,
  resolveGhostBoxVisualMeta,
  resolveYoloClassColor,
  zoomViewportAtCursor,
  type Cvat2PointDraft,
  type Cvat4PointDraft,
} from "@/features/auto-fight/annotation/canvas/cvatBoxMath";
import {
  resolveCanvasFocusTarget,
  resolveCanvasPointerDownAction,
  resolveGhostBoxRenderStyle,
  resolveHoverCanvasState,
  resolveIdleCanvasCursor,
  resolveRealBoxRenderStyle,
  shouldClearSelectionOnPanEnd,
  stepPanGestureMove,
  type ActiveCanvasDragGesture,
} from "@/features/auto-fight/annotation/canvas/cvatCanvasInteraction";
import {
  hasOpenAnnotationOverlay,
  isEditableEventTarget,
  isSpaceShortcutKey,
} from "@/features/auto-fight/annotation/perf/annotationShortcuts";
import {
  entityBitmapKey,
  frameBitmapKey,
  type FrameBitmapLike,
} from "@/features/auto-fight/annotation/perf/frameBitmapLoader";
import type {
  AnnotationBox,
  CanvasViewport,
  CvatCanvasLabels,
  GhostProposalBox,
  PixelRect,
  Point2D,
  YoloClassEntry,
} from "@/features/auto-fight/annotation/types";
import {
  canReviewFrame,
  clearAnnotationFramePresented,
  extractGhostBoxesForFrame,
  registerAnnotationCanvasMount,
  reportAnnotationFramePresented,
  useAutoFightAnnotationStore,
} from "@/store/useAutoFightAnnotationStore";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

export interface PresentedFrameSnapshot {
  readonly sampleId: string;
  readonly frameIdx: number;
  readonly entityId: number;
  readonly imageWidth: number;
  readonly imageHeight: number;
  readonly bitmap: FrameBitmapLike | null;
  readonly bitmapKey: string | null;
  readonly boxes: readonly AnnotationBox[];
  readonly ghostBoxes: readonly GhostProposalBox[];
}

export interface PresentedFrameTarget {
  readonly sampleId: string | null;
  readonly frameIdx: number;
  readonly entityId: number;
  readonly imageWidth: number;
  readonly imageHeight: number;
  readonly bitmap: FrameBitmapLike | null;
  readonly bitmapKey: string | null;
  readonly expectedBitmapKey: string | null;
  readonly bitmapFailed: boolean;
  readonly mcapCached: boolean | undefined;
  readonly frameLoaded: boolean;
  readonly boxes: readonly AnnotationBox[];
  readonly ghostBoxes: readonly GhostProposalBox[];
}

export function isPresentedFrameTargetReady(target: PresentedFrameTarget): boolean {
  if (!target.sampleId || !target.frameLoaded) return false;
  if (target.mcapCached === false || target.bitmapFailed) return true;
  if (!target.bitmap) return false;
  return target.bitmapKey === null || target.bitmapKey === target.expectedBitmapKey;
}

/**
 * Atomically double-buffers the canvas scene so image pixels and box overlays
 * always switch together. While the next frame's bitmap or window is still loading,
 * the previous fully-consistent frame remains displayed with zero blank/grid flicker.
 */
export function selectPresentedFrameSnapshot(
  previous: PresentedFrameSnapshot | null,
  target: PresentedFrameTarget
): PresentedFrameSnapshot | null {
  if (!target.sampleId) return null;
  if (!isPresentedFrameTargetReady(target)) {
    return previous && previous.sampleId === target.sampleId ? previous : null;
  }
  if (
    previous &&
    previous.sampleId === target.sampleId &&
    previous.frameIdx === target.frameIdx &&
    previous.entityId === target.entityId &&
    previous.imageWidth === target.imageWidth &&
    previous.imageHeight === target.imageHeight &&
    previous.bitmap === target.bitmap &&
    previous.bitmapKey === target.bitmapKey &&
    previous.boxes === target.boxes &&
    previous.ghostBoxes === target.ghostBoxes
  ) {
    return previous;
  }
  return {
    sampleId: target.sampleId,
    frameIdx: target.frameIdx,
    entityId: target.entityId,
    imageWidth: target.imageWidth,
    imageHeight: target.imageHeight,
    bitmap: target.bitmap,
    bitmapKey: target.bitmapKey,
    boxes: target.boxes,
    ghostBoxes: target.ghostBoxes,
  };
}

export interface CvatAnnotationCanvasHandle {
  readonly fitViewport: () => void;
  readonly zoomIn: () => void;
  readonly zoomOut: () => void;
  readonly setZoom: (scale: number) => void;
  readonly getZoom: () => number;
  readonly cancelDraft: () => void;
  readonly setSpacePanHeld: (held: boolean) => void;
}

export interface CvatAnnotationCanvasProps {
  readonly className?: string;
  readonly labels?: CvatCanvasLabels;
  readonly showHud?: boolean;
  readonly onZoomChange?: (scale: number) => void;
  readonly onSpacePanActivity?: () => void;
}

export function drawSceneCanvas(
  ctx: CanvasRenderingContext2D,
  canvasWidth: number,
  canvasHeight: number,
  dpr: number,
  viewport: CanvasViewport,
  imageWidth: number,
  imageHeight: number,
  bitmap: unknown,
  boxes: readonly AnnotationBox[],
  ghostBoxes: readonly GhostProposalBox[],
  yoloClasses: readonly YoloClassEntry[],
  selectedBoxId: number | null,
  hoveredBoxId: number | null,
  hoveredGhostKey: string | null,
  hasActiveDraft: boolean,
  outsideDim: boolean,
  activePreviewOverride: { readonly boxId: number; readonly rect: PixelRect } | null
): void {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, canvasWidth, canvasHeight);

  // Dark neutral workspace backdrop
  ctx.fillStyle = "#0b101b";
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);

  const frameRect = imageRectToCanvasRect(
    { x1: 0, y1: 0, x2: imageWidth, y2: imageHeight },
    viewport
  );
  const fw = frameRect.x2 - frameRect.x1;
  const fh = frameRect.y2 - frameRect.y1;

  // Frame surface background
  ctx.fillStyle = "#131b2e";
  ctx.fillRect(frameRect.x1, frameRect.y1, fw, fh);

  if (bitmap && typeof bitmap === "object" && "width" in bitmap && "height" in bitmap) {
    try {
      ctx.imageSmoothingEnabled = viewport.scale < 1.5;
      ctx.drawImage(bitmap as CanvasImageSource, frameRect.x1, frameRect.y1, fw, fh);
    } catch {
      // Fallback if mock/closed bitmap cannot be drawn
    }
  } else {
    // Subtle technical grid only before initial sample load or when MCAP is uncached
    ctx.strokeStyle = "rgba(148, 163, 184, 0.08)";
    ctx.lineWidth = 1;
    const step = Math.max(24, 64 * viewport.scale);
    ctx.beginPath();
    for (let x = frameRect.x1; x <= frameRect.x2; x += step) {
      ctx.moveTo(x, frameRect.y1);
      ctx.lineTo(x, frameRect.y2);
    }
    for (let y = frameRect.y1; y <= frameRect.y2; y += step) {
      ctx.moveTo(frameRect.x1, y);
      ctx.lineTo(frameRect.x2, y);
    }
    ctx.stroke();
  }

  // Frame border
  ctx.strokeStyle = "rgba(148, 163, 184, 0.28)";
  ctx.lineWidth = 1;
  ctx.strokeRect(frameRect.x1 - 0.5, frameRect.y1 - 0.5, fw + 1, fh + 1);

  const classMap = new Map<number, YoloClassEntry>();
  const classByName = new Map<string, YoloClassEntry>();
  for (let i = 0; i < yoloClasses.length; i++) {
    const c = yoloClasses[i]!;
    classMap.set(c.id, c);
    classByName.set(c.name, c);
  }

  const totalBoxCount = boxes.length + ghostBoxes.length;
  const focusTarget = resolveCanvasFocusTarget({
    boxes,
    ghostBoxes,
    selectedBoxId,
    hoveredBoxId,
    hoveredGhostKey,
    hasActiveDraft,
  });

  // Outside-dim focus overlay on selected or hovered real/ghost box
  if (outsideDim && focusTarget !== null) {
    let focusImgRect: PixelRect | null = null;
    if (focusTarget.kind === "box") {
      const focusBox = boxes.find((b) => b.id === focusTarget.id);
      if (focusBox) {
        focusImgRect =
          activePreviewOverride && activePreviewOverride.boxId === focusBox.id
            ? activePreviewOverride.rect
            : normalizedBoxToPixelRect(focusBox, imageWidth, imageHeight);
      }
    } else {
      for (let i = 0; i < ghostBoxes.length; i++) {
        const g = ghostBoxes[i]!;
        if (getGhostBoxKey(g, i) === focusTarget.key) {
          focusImgRect = normalizedBoxToPixelRect(g, imageWidth, imageHeight);
          break;
        }
      }
    }

    if (focusImgRect) {
      const cr = imageRectToCanvasRect(focusImgRect, viewport);
      ctx.fillStyle = "rgba(6, 10, 18, 0.52)";
      ctx.fillRect(frameRect.x1, frameRect.y1, fw, Math.max(0, cr.y1 - frameRect.y1));
      ctx.fillRect(frameRect.x1, cr.y2, fw, Math.max(0, frameRect.y2 - cr.y2));
      ctx.fillRect(
        frameRect.x1,
        cr.y1,
        Math.max(0, cr.x1 - frameRect.x1),
        Math.max(0, cr.y2 - cr.y1)
      );
      ctx.fillRect(cr.x2, cr.y1, Math.max(0, frameRect.x2 - cr.x2), Math.max(0, cr.y2 - cr.y1));
    }
  }

  const drawGhostBox = (g: GhostProposalBox, ghostKey: string) => {
    const meta = resolveGhostBoxVisualMeta(g, classMap, classByName);
    const style = resolveGhostBoxRenderStyle({
      ghostKey,
      isHpBar: meta.isHpBar,
      focusTarget,
      totalBoxCount,
    });
    const imgRect = normalizedBoxToPixelRect(g, imageWidth, imageHeight);
    const cr = imageRectToCanvasRect(imgRect, viewport);
    const bw = cr.x2 - cr.x1;
    const bh = cr.y2 - cr.y1;
    const dashPattern = style.focused ? [7, 4] : [6, 4];

    ctx.save();
    if (style.fillAlpha > 0) {
      ctx.globalAlpha = style.opacity * style.fillAlpha;
      ctx.fillStyle = meta.color;
      ctx.fillRect(cr.x1, cr.y1, bw, bh);
    }

    ctx.globalAlpha = style.opacity;
    ctx.setLineDash(dashPattern);

    ctx.strokeStyle = style.focused ? "rgba(0, 0, 0, 0.94)" : "rgba(0, 0, 0, 0.82)";
    ctx.lineWidth = style.haloLineWidth;
    ctx.strokeRect(cr.x1, cr.y1, bw, bh);

    ctx.strokeStyle = meta.color;
    ctx.lineWidth = style.strokeLineWidth;
    ctx.strokeRect(cr.x1, cr.y1, bw, bh);

    if (style.drawFocusOutline) {
      ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
      ctx.lineWidth = 1.2;
      ctx.strokeRect(cr.x1 - 1.5, cr.y1 - 1.5, bw + 3, bh + 3);
    }

    ctx.setLineDash([]);

    // Distinct left/right outer-rim endcap brackets on thin `stu_h_bar` ghost boxes
    if (meta.isHpBar && bw >= 12) {
      const capH = Math.max(bh + 4, 8);
      const capY = (cr.y1 + cr.y2) * 0.5 - capH * 0.5;
      ctx.fillStyle = meta.color;
      ctx.fillRect(cr.x1 - 1.5, capY, 2.2, capH);
      ctx.fillRect(cr.x2 - 0.7, capY, 2.2, capH);
    }

    ctx.globalAlpha = style.labelOpacity;
    ctx.font = style.focused
      ? "700 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
      : "600 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    const tw = ctx.measureText(meta.badgeText).width;
    const pillH = 17;
    const pillY = Math.max(frameRect.y1, cr.y1 - pillH - 1);
    ctx.fillStyle = meta.isHpBar
      ? "rgba(26, 46, 5, 0.94)"
      : style.focused
        ? "rgba(9, 14, 26, 0.96)"
        : "rgba(11, 16, 27, 0.9)";
    ctx.fillRect(cr.x1, pillY, tw + 13, pillH);
    ctx.fillStyle = meta.color;
    ctx.fillRect(cr.x1, pillY, 3.5, pillH);
    if (style.drawFocusOutline) {
      ctx.strokeStyle = meta.color;
      ctx.lineWidth = 1.1;
      ctx.strokeRect(cr.x1 + 0.5, pillY + 0.5, tw + 12, pillH - 1);
    }
    ctx.fillStyle = style.focused ? "#ffffff" : meta.isHpBar ? "#ecfccb" : meta.color;
    ctx.fillText(meta.badgeText, cr.x1 + 7, pillY + 12);
    ctx.restore();
  };

  const drawRealBox = (b: AnnotationBox) => {
    const isSelected = b.id === selectedBoxId;
    const isHovered = b.id === hoveredBoxId;
    const clsInfo = classMap.get(b.cls);
    const isHpBar = isHpBarClassName(clsInfo?.name);
    const color = resolveYoloClassColor(b.cls, clsInfo);
    const style = resolveRealBoxRenderStyle({
      boxId: b.id,
      isSelected,
      isHovered,
      isHpBar,
      focusTarget,
      totalBoxCount,
    });

    const imgRect =
      activePreviewOverride && activePreviewOverride.boxId === b.id
        ? activePreviewOverride.rect
        : normalizedBoxToPixelRect(b, imageWidth, imageHeight);
    const cr = imageRectToCanvasRect(imgRect, viewport);
    const bw = cr.x2 - cr.x1;
    const bh = cr.y2 - cr.y1;

    ctx.save();
    if (style.fillAlpha > 0) {
      ctx.globalAlpha = style.opacity * style.fillAlpha;
      ctx.fillStyle = color;
      ctx.fillRect(cr.x1, cr.y1, bw, bh);
    }

    ctx.globalAlpha = style.opacity;

    // Double-stroke: dark outer halo + vivid inner stroke
    ctx.strokeStyle = "rgba(0, 0, 0, 0.9)";
    ctx.lineWidth = style.haloLineWidth;
    ctx.strokeRect(cr.x1, cr.y1, bw, bh);

    ctx.strokeStyle = isSelected ? "#ffffff" : color;
    ctx.lineWidth = style.strokeLineWidth;
    ctx.strokeRect(cr.x1, cr.y1, bw, bh);

    // Distinct left/right outer-rim endcap brackets on thin `stu_h_bar` anchor boxes
    if (isHpBar && bw >= 12) {
      const capH = Math.max(bh + 4, 8);
      const capY = (cr.y1 + cr.y2) * 0.5 - capH * 0.5;
      ctx.fillStyle = color;
      ctx.fillRect(cr.x1 - 1.5, capY, 2.2, capH);
      ctx.fillRect(cr.x2 - 0.7, capY, 2.2, capH);
    }

    if (isSelected || style.drawFocusOutline) {
      ctx.strokeStyle = isSelected ? color : "rgba(255, 255, 255, 0.78)";
      ctx.lineWidth = 1.25;
      ctx.strokeRect(cr.x1 - 1.5, cr.y1 - 1.5, bw + 3, bh + 3);
    }

    // Crisp label pill (with dedicated `[HP]` badge tint for `stu_h_bar`)
    ctx.globalAlpha = style.labelOpacity;
    const clsName = clsInfo?.name ?? `cls_${b.cls}`;
    const confPct = b.conf < 0.999 ? ` ${Math.round(b.conf * 100)}%` : "";
    const tagText = isHpBar
      ? `[HP] #${b.id} ${clsName}${confPct}`
      : `#${b.id} ${clsName}${confPct}`;
    ctx.font = style.focused
      ? "700 11px ui-sans-serif, system-ui, -apple-system, sans-serif"
      : "600 11px ui-sans-serif, system-ui, -apple-system, sans-serif";
    const textW = ctx.measureText(tagText).width;
    const pillH = 17;
    const pillY = cr.y1 >= pillH + 2 ? cr.y1 - pillH - 1 : cr.y1 + 1;

    ctx.fillStyle = isHpBar ? "rgba(26, 46, 5, 0.92)" : "rgba(11, 16, 27, 0.88)";
    ctx.fillRect(cr.x1, pillY, textW + 12, pillH);
    ctx.fillStyle = color;
    ctx.fillRect(cr.x1, pillY, 3.5, pillH);
    if (style.drawFocusOutline) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.1;
      ctx.strokeRect(cr.x1 + 0.5, pillY + 0.5, textW + 11, pillH - 1);
    }
    ctx.fillStyle = isHpBar ? "#ecfccb" : "#f8fafc";
    ctx.fillText(tagText, cr.x1 + 6, pillY + 12.5);

    // 8 resize handles on selected box
    if (isSelected) {
      ctx.globalAlpha = style.opacity;
      const handles = getResizeHandlesForRect(imgRect);
      const handleSize = 7;
      const half = handleSize * 0.5;
      for (let hIdx = 0; hIdx < RESIZE_HANDLES.length; hIdx++) {
        const key = RESIZE_HANDLES[hIdx]!;
        const hCanvas = imageToCanvasPoint(handles[key].x, handles[key].y, viewport);
        ctx.fillStyle = "#0f172a";
        ctx.fillRect(hCanvas.x - half - 1, hCanvas.y - half - 1, handleSize + 2, handleSize + 2);
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(hCanvas.x - half, hCanvas.y - half, handleSize, handleSize);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.2;
        ctx.strokeRect(hCanvas.x - half, hCanvas.y - half, handleSize, handleSize);
      }
    }
    ctx.restore();
  };

  let focusedGhost: { readonly ghost: GhostProposalBox; readonly key: string } | null = null;
  let focusedRealBox: AnnotationBox | null = null;

  // 1. Draw non-focused AI proposal ghost boxes (per-class dashed colors)
  for (let i = 0; i < ghostBoxes.length; i++) {
    const g = ghostBoxes[i]!;
    const key = getGhostBoxKey(g, i);
    if (focusTarget?.kind === "ghost" && focusTarget.key === key) {
      focusedGhost = { ghost: g, key };
      continue;
    }
    drawGhostBox(g, key);
  }

  // 2. Draw non-focused committed / pending frame boxes
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i]!;
    if (focusTarget?.kind === "box" && focusTarget.id === b.id) {
      focusedRealBox = b;
      continue;
    }
    drawRealBox(b);
  }

  // 3. Draw focused real or ghost box last so its outline & label stay completely unobstructed
  if (focusedGhost) {
    drawGhostBox(focusedGhost.ghost, focusedGhost.key);
  } else if (focusedRealBox) {
    drawRealBox(focusedRealBox);
  }
}

function drawInteractionOverlay(
  ctx: CanvasRenderingContext2D,
  canvasWidth: number,
  canvasHeight: number,
  dpr: number,
  viewport: CanvasViewport,
  imageWidth: number,
  imageHeight: number,
  drawMode: "select" | "4points" | "2points",
  writerLease: "ui" | "mcp",
  activeColor: string,
  cursorCanvas: Point2D | null,
  fourPointDraft: Cvat4PointDraft,
  twoPointDraft: Cvat2PointDraft
): void {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, canvasWidth, canvasHeight);

  if (writerLease !== "ui") return;

  const cursorImg = cursorCanvas
    ? canvasToImagePoint(cursorCanvas.x, cursorCanvas.y, viewport)
    : null;

  // Full-canvas CVAT crosshair hairline guides in drawing modes (`4points` & `2points`)
  if ((drawMode === "4points" || drawMode === "2points") && cursorCanvas && cursorImg) {
    ctx.save();
    ctx.strokeStyle = "rgba(0, 0, 0, 0.65)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, cursorCanvas.y);
    ctx.lineTo(canvasWidth, cursorCanvas.y);
    ctx.moveTo(cursorCanvas.x, 0);
    ctx.lineTo(cursorCanvas.x, canvasHeight);
    ctx.stroke();

    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = "rgba(248, 250, 252, 0.82)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, cursorCanvas.y);
    ctx.lineTo(canvasWidth, cursorCanvas.y);
    ctx.moveTo(cursorCanvas.x, 0);
    ctx.lineTo(cursorCanvas.x, canvasHeight);
    ctx.stroke();
    ctx.restore();

    const clampedX = Math.round(clamp(cursorImg.x, 0, imageWidth));
    const clampedY = Math.round(clamp(cursorImg.y, 0, imageHeight));
    const coordLabel = `${clampedX}, ${clampedY}`;
    ctx.font = "500 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    const cw = ctx.measureText(coordLabel).width;
    const ox = Math.min(canvasWidth - cw - 14, cursorCanvas.x + 10);
    const oy = Math.max(6, cursorCanvas.y - 22);
    ctx.fillStyle = "rgba(15, 23, 42, 0.86)";
    ctx.fillRect(ox, oy, cw + 10, 16);
    ctx.fillStyle = "#e2e8f0";
    ctx.fillText(coordLabel, ox + 5, oy + 11.5);
  }

  // CVAT 4-Point mode: live bounding envelope + numbered anchor dots 1..3
  if (drawMode === "4points" && fourPointDraft.points.length > 0) {
    const envelope = computeCvat4PointPreviewEnvelope(
      fourPointDraft.points,
      cursorImg,
      imageWidth,
      imageHeight
    );
    if (envelope) {
      const cr = imageRectToCanvasRect(envelope, viewport);
      const bw = cr.x2 - cr.x1;
      const bh = cr.y2 - cr.y1;

      ctx.save();
      ctx.fillStyle = activeColor;
      ctx.globalAlpha = 0.14;
      ctx.fillRect(cr.x1, cr.y1, bw, bh);
      ctx.globalAlpha = 1;

      ctx.strokeStyle = "rgba(0, 0, 0, 0.85)";
      ctx.lineWidth = 3;
      ctx.strokeRect(cr.x1, cr.y1, bw, bh);

      ctx.setLineDash([6, 3]);
      ctx.strokeStyle = activeColor;
      ctx.lineWidth = 1.8;
      ctx.strokeRect(cr.x1, cr.y1, bw, bh);
      ctx.restore();

      const sizeText = `${Math.round(envelope.x2 - envelope.x1)} \u00d7 ${Math.round(envelope.y2 - envelope.y1)} (${fourPointDraft.points.length}/4)`;
      ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
      const sw = ctx.measureText(sizeText).width;
      const sy = Math.min(canvasHeight - 20, cr.y2 + 4);
      ctx.fillStyle = "rgba(15, 23, 42, 0.9)";
      ctx.fillRect(cr.x1, sy, sw + 10, 17);
      ctx.fillStyle = "#f8fafc";
      ctx.fillText(sizeText, cr.x1 + 5, sy + 12);
    }

    for (let i = 0; i < fourPointDraft.points.length; i++) {
      const pt = fourPointDraft.points[i]!;
      const cp = imageToCanvasPoint(pt.x, pt.y, viewport);
      ctx.beginPath();
      ctx.arc(cp.x, cp.y, 8, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(15, 23, 42, 0.94)";
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = activeColor;
      ctx.stroke();

      ctx.font = "700 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(i + 1), cp.x, cp.y + 0.5);
      ctx.textAlign = "start";
      ctx.textBaseline = "alphabetic";
    }
  }

  // CVAT 2-Point mode: live corner preview rect + anchor dot
  if (drawMode === "2points" && twoPointDraft.anchor) {
    const anchorCanvas = imageToCanvasPoint(
      twoPointDraft.anchor.x,
      twoPointDraft.anchor.y,
      viewport
    );
    ctx.beginPath();
    ctx.arc(anchorCanvas.x, anchorCanvas.y, 6, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(15, 23, 42, 0.94)";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = activeColor;
    ctx.stroke();

    if (cursorImg) {
      const rect = computeCvat2PointPreviewRect(twoPointDraft, cursorImg, imageWidth, imageHeight);
      if (rect) {
        const cr = imageRectToCanvasRect(rect, viewport);
        const bw = cr.x2 - cr.x1;
        const bh = cr.y2 - cr.y1;

        ctx.save();
        ctx.fillStyle = activeColor;
        ctx.globalAlpha = 0.14;
        ctx.fillRect(cr.x1, cr.y1, bw, bh);
        ctx.globalAlpha = 1;

        ctx.strokeStyle = "rgba(0, 0, 0, 0.85)";
        ctx.lineWidth = 3;
        ctx.strokeRect(cr.x1, cr.y1, bw, bh);

        ctx.strokeStyle = activeColor;
        ctx.lineWidth = 1.8;
        ctx.strokeRect(cr.x1, cr.y1, bw, bh);
        ctx.restore();

        const sizeText = `${Math.round(rect.x2 - rect.x1)} \u00d7 ${Math.round(rect.y2 - rect.y1)}`;
        ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
        const sw = ctx.measureText(sizeText).width;
        const sy = Math.min(canvasHeight - 20, cr.y2 + 4);
        ctx.fillStyle = "rgba(15, 23, 42, 0.9)";
        ctx.fillRect(cr.x1, sy, sw + 10, 17);
        ctx.fillStyle = "#f8fafc";
        ctx.fillText(sizeText, cr.x1 + 5, sy + 12);
      }
    }
  }
}

export const CvatAnnotationCanvas = forwardRef<
  CvatAnnotationCanvasHandle,
  CvatAnnotationCanvasProps
>(function CvatAnnotationCanvas(
  { className, labels, showHud = true, onZoomChange, onSpacePanActivity },
  ref
) {
  const sampleId = useAutoFightAnnotationStore((s) => s.sampleId);
  const frameIdx = useAutoFightAnnotationStore((s) => s.frameIdx);
  const frameCount = useAutoFightAnnotationStore((s) => s.frameCount);
  const currentEntityId = useAutoFightAnnotationStore((s) => s.currentEntityId);
  const imageWidth = useAutoFightAnnotationStore((s) => s.imageWidth);
  const imageHeight = useAutoFightAnnotationStore((s) => s.imageHeight);
  const currentBitmap = useAutoFightAnnotationStore((s) => s.currentBitmap);
  const currentBitmapKey = useAutoFightAnnotationStore((s) => s.currentBitmapKey);
  const currentBitmapFailed = useAutoFightAnnotationStore((s) => s.currentBitmapFailed);
  const currentFrameLoaded = useAutoFightAnnotationStore((s) => s.currentFrameLoaded);
  const currentBoxes = useAutoFightAnnotationStore((s) => s.currentBoxes);
  const yoloClasses = useAutoFightAnnotationStore((s) => s.yoloClasses);
  const reviewReport = useAutoFightAnnotationStore((s) => s.reviewReport);
  const drawMode = useAutoFightAnnotationStore((s) => s.drawMode);
  const activeClassId = useAutoFightAnnotationStore((s) => s.activeClassId);
  const selectedBoxId = useAutoFightAnnotationStore((s) => s.selectedBoxId);
  const hoveredBoxId = useAutoFightAnnotationStore((s) => s.hoveredBoxId);
  const outsideDim = useAutoFightAnnotationStore((s) => s.outsideDim);
  const writerLease = useAutoFightAnnotationStore((s) => s.writerLease);
  const isPlaying = useAutoFightAnnotationStore((s) => s.isPlaying);
  const playbackFps = useAutoFightAnnotationStore((s) => s.playbackFps);
  const mcapCached = useAutoFightAnnotationStore((s) => s.sampleDetail?.mcap_cached);
  const fourPointDraft = useAutoFightAnnotationStore((s) => s.fourPointDraft);
  const twoPointDraft = useAutoFightAnnotationStore((s) => s.twoPointDraft);
  const draftRedoPoints = useAutoFightAnnotationStore((s) => s.draftRedoPoints);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const sceneCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const interactionCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [surfaceSize, setSurfaceSize] = useState<{ readonly w: number; readonly h: number }>({
    w: 960,
    h: 540,
  });
  const [viewport, setViewport] = useState<CanvasViewport>(() =>
    computeFitViewport(960, 540, imageWidth, imageHeight)
  );
  const [cursorCss, setCursorCss] = useState<string>(() =>
    resolveIdleCanvasCursor(writerLease, drawMode, false)
  );
  const cursorCssRef = useRef<string>(cursorCss);
  const updateCursorCss = useCallback((next: string) => {
    if (cursorCssRef.current === next) return;
    cursorCssRef.current = next;
    setCursorCss(next);
  }, []);

  const ghostBoxes = useMemo(
    () => extractGhostBoxesForFrame(reviewReport, frameIdx, yoloClasses),
    [reviewReport, frameIdx, yoloClasses]
  );

  const expectedBitmapKey = useMemo(() => {
    if (!sampleId) return null;
    return currentEntityId >= 0
      ? entityBitmapKey(sampleId, currentEntityId)
      : frameBitmapKey(sampleId, frameIdx);
  }, [sampleId, currentEntityId, frameIdx]);

  const targetFrame = useMemo<PresentedFrameTarget>(
    () => ({
      sampleId,
      frameIdx,
      entityId: currentEntityId,
      imageWidth,
      imageHeight,
      bitmap: currentBitmap,
      bitmapKey: currentBitmapKey,
      expectedBitmapKey,
      bitmapFailed: currentBitmapFailed,
      mcapCached,
      frameLoaded: currentFrameLoaded,
      boxes: currentBoxes,
      ghostBoxes,
    }),
    [
      sampleId,
      frameIdx,
      currentEntityId,
      imageWidth,
      imageHeight,
      currentBitmap,
      currentBitmapKey,
      expectedBitmapKey,
      currentBitmapFailed,
      mcapCached,
      currentFrameLoaded,
      currentBoxes,
      ghostBoxes,
    ]
  );

  const targetReady = isPresentedFrameTargetReady(targetFrame);
  const presentedSnapshotRef = useRef<PresentedFrameSnapshot | null>(null);
  const presentedSnapshot = selectPresentedFrameSnapshot(
    presentedSnapshotRef.current,
    targetFrame
  );
  presentedSnapshotRef.current = presentedSnapshot;

  // Mutable interaction refs (0 React re-renders on pointermove!)
  const viewportRef = useRef<CanvasViewport>(viewport);
  const surfaceRef = useRef(surfaceSize);
  const imageSizeRef = useRef<{ readonly w: number; readonly h: number }>({
    w: imageWidth,
    h: imageHeight,
  });
  imageSizeRef.current = { w: imageWidth, h: imageHeight };

  const onZoomChangeRef = useRef(onZoomChange);
  onZoomChangeRef.current = onZoomChange;
  const onSpacePanActivityRef = useRef(onSpacePanActivity);
  onSpacePanActivityRef.current = onSpacePanActivity;

  const targetReadyRef = useRef<boolean>(targetReady);
  targetReadyRef.current = targetReady;

  const cursorCanvasRef = useRef<Point2D | null>(null);
  const ghostBoxesRef = useRef<readonly GhostProposalBox[]>(ghostBoxes);
  ghostBoxesRef.current = ghostBoxes;
  const hoveredGhostKeyRef = useRef<string | null>(null);
  const fourPointRef = useRef<Cvat4PointDraft>(fourPointDraft);
  fourPointRef.current = fourPointDraft;
  const twoPointRef = useRef<Cvat2PointDraft>(twoPointDraft);
  twoPointRef.current = twoPointDraft;
  const hasActiveDraft = fourPointDraft.points.length > 0 || Boolean(twoPointDraft.anchor);

  const dragRef = useRef<ActiveCanvasDragGesture | null>(null);
  const previewBoxOverrideRef = useRef<{ readonly boxId: number; readonly rect: PixelRect } | null>(
    null
  );
  const spaceDownRef = useRef<boolean>(false);
  const interactionRafRef = useRef<number | null>(null);
  const sceneRafRef = useRef<number | null>(null);

  const activeColor = useMemo(() => {
    const found = yoloClasses.find((c) => c.id === activeClassId);
    return resolveYoloClassColor(activeClassId, found);
  }, [yoloClasses, activeClassId]);

  const paintInteractionNow = useCallback(() => {
    interactionRafRef.current = null;
    const canvas = interactionCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const { w, h } = surfaceRef.current;
    drawInteractionOverlay(
      ctx,
      w,
      h,
      dpr,
      viewportRef.current,
      imageWidth,
      imageHeight,
      drawMode,
      writerLease,
      activeColor,
      cursorCanvasRef.current,
      fourPointRef.current,
      twoPointRef.current
    );
  }, [activeColor, drawMode, imageHeight, imageWidth, writerLease]);

  const scheduleInteractionPaint = useCallback(() => {
    if (interactionRafRef.current !== null) return;
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      interactionRafRef.current = window.requestAnimationFrame(paintInteractionNow);
    }
  }, [paintInteractionNow]);

  const paintSceneNow = useCallback(() => {
    sceneRafRef.current = null;
    const canvas = sceneCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const { w, h } = surfaceRef.current;
    const snap = presentedSnapshotRef.current;
    const isShowingTarget =
      snap !== null && snap.sampleId === sampleId && snap.frameIdx === frameIdx;

    drawSceneCanvas(
      ctx,
      w,
      h,
      dpr,
      viewportRef.current,
      snap ? snap.imageWidth : imageWidth,
      snap ? snap.imageHeight : imageHeight,
      snap ? snap.bitmap : null,
      snap ? snap.boxes : [],
      snap ? snap.ghostBoxes : [],
      yoloClasses,
      isShowingTarget ? selectedBoxId : null,
      isShowingTarget ? hoveredBoxId : null,
      isShowingTarget ? hoveredGhostKeyRef.current : null,
      isShowingTarget ? hasActiveDraft : false,
      outsideDim,
      isShowingTarget ? previewBoxOverrideRef.current : null
    );

    if (snap && isShowingTarget && targetReadyRef.current) {
      const seq = reportAnnotationFramePresented(
        snap.sampleId,
        snap.frameIdx,
        snap.entityId,
        snap.bitmapKey
      );
      canvas.dataset.renderSeq = String(seq);
    } else if (!snap) {
      clearAnnotationFramePresented();
    }
  }, [
    frameIdx,
    hasActiveDraft,
    hoveredBoxId,
    imageHeight,
    imageWidth,
    outsideDim,
    sampleId,
    selectedBoxId,
    yoloClasses,
  ]);

  const paintSceneNowRef = useRef(paintSceneNow);
  paintSceneNowRef.current = paintSceneNow;
  const paintInteractionNowRef = useRef(paintInteractionNow);
  paintInteractionNowRef.current = paintInteractionNow;

  const scheduleScenePaint = useCallback(() => {
    if (sceneRafRef.current !== null) return;
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      sceneRafRef.current = window.requestAnimationFrame(() => paintSceneNowRef.current());
    }
  }, []);

  const applyViewportUpdate = useCallback(
    (next: CanvasViewport) => {
      viewportRef.current = next;
      setViewport(next);
      onZoomChangeRef.current?.(next.scale);
      scheduleScenePaint();
      scheduleInteractionPaint();
    },
    [scheduleInteractionPaint, scheduleScenePaint]
  );

  const captureActivePointer = useCallback((el: HTMLCanvasElement, pointerId: number) => {
    try {
      if (typeof el.setPointerCapture === "function") {
        el.setPointerCapture(pointerId);
      }
    } catch {
      // Ignore synthetic or inactive pointer IDs.
    }
  }, []);

  const releaseActivePointerCapture = useCallback(
    (pointerId: number, el?: HTMLCanvasElement | null) => {
      const canvas = el ?? interactionCanvasRef.current;
      if (!canvas) return;
      try {
        if (typeof canvas.hasPointerCapture === "function" && canvas.hasPointerCapture(pointerId)) {
          canvas.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore already-released or synthetic pointer IDs.
      }
    },
    []
  );

  const syncHoverCursor = useCallback(
    (canvasPt: Point2D | null) => {
      const store = useAutoFightAnnotationStore.getState();
      const activeDraft =
        store.fourPointDraft.points.length > 0 || Boolean(store.twoPointDraft.anchor);
      const hover = resolveHoverCanvasState({
        canvasPt,
        viewport: viewportRef.current,
        boxes: store.currentBoxes,
        ghostBoxes: ghostBoxesRef.current,
        imageWidth: store.imageWidth,
        imageHeight: store.imageHeight,
        selectedBoxId: store.selectedBoxId,
        writerLease: store.writerLease,
        drawMode: store.drawMode,
        spaceDown: spaceDownRef.current,
        targetReady: targetReadyRef.current,
        hasActiveDraft: activeDraft,
      });
      updateCursorCss(hover.cursor);
      if (hover.updateHover) {
        if (hover.hoveredBoxId !== store.hoveredBoxId) {
          store.hoverBox(hover.hoveredBoxId);
        }
        if (hover.hoveredGhostKey !== hoveredGhostKeyRef.current) {
          hoveredGhostKeyRef.current = hover.hoveredGhostKey;
          scheduleScenePaint();
        }
      }
    },
    [scheduleScenePaint, updateCursorCss]
  );

  const setSpacePanHeld = useCallback(
    (held: boolean) => {
      if (spaceDownRef.current === held) return;
      spaceDownRef.current = held;
      if (dragRef.current !== null) return;
      if (held) {
        updateCursorCss("grab");
        if (hoveredGhostKeyRef.current !== null) {
          hoveredGhostKeyRef.current = null;
          scheduleScenePaint();
        }
      } else {
        syncHoverCursor(cursorCanvasRef.current);
      }
    },
    [scheduleScenePaint, syncHoverCursor, updateCursorCss]
  );

  const fitViewport = useCallback(() => {
    const { w, h } = surfaceRef.current;
    const { w: imgW, h: imgH } = imageSizeRef.current;
    const fitted = computeFitViewport(w, h, imgW, imgH, 18);
    applyViewportUpdate(fitted);
  }, [applyViewportUpdate]);

  const cancelDraft = useCallback(() => {
    const prevDrag = dragRef.current;
    dragRef.current = null;
    if (prevDrag) {
      releaseActivePointerCapture(prevDrag.pointerId);
    }
    previewBoxOverrideRef.current = null;
    useAutoFightAnnotationStore.getState().cancelDraft();
    syncHoverCursor(cursorCanvasRef.current);
    scheduleScenePaint();
    scheduleInteractionPaint();
  }, [releaseActivePointerCapture, scheduleInteractionPaint, scheduleScenePaint, syncHoverCursor]);

  useImperativeHandle(
    ref,
    () => ({
      fitViewport,
      zoomIn: () => {
        const { w, h } = surfaceRef.current;
        applyViewportUpdate(zoomViewportAtCursor(viewportRef.current, w * 0.5, h * 0.5, 1.25));
      },
      zoomOut: () => {
        const { w, h } = surfaceRef.current;
        applyViewportUpdate(zoomViewportAtCursor(viewportRef.current, w * 0.5, h * 0.5, 0.8));
      },
      setZoom: (scale: number) => {
        const { w, h } = surfaceRef.current;
        const factor = clamp(scale, 0.5, 8) / Math.max(0.01, viewportRef.current.scale);
        applyViewportUpdate(zoomViewportAtCursor(viewportRef.current, w * 0.5, h * 0.5, factor));
      },
      getZoom: () => viewportRef.current.scale,
      cancelDraft,
      setSpacePanHeld,
    }),
    [applyViewportUpdate, cancelDraft, fitViewport, setSpacePanHeld]
  );

  // Register mount with store so held-scrubbing presentation gating knows canvas is live.
  useEffect(() => registerAnnotationCanvasMount(), []);

  // ResizeObserver for HiDPI canvas backing dimensions: only assign width/height when changed
  // and immediately repaint synchronously so resize never causes a blank clear flash.
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;

    const syncSize = (w: number, h: number) => {
      const safeW = Math.max(64, Math.floor(w));
      const safeH = Math.max(64, Math.floor(h));
      const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
      const targetPixelW = Math.floor(safeW * dpr);
      const targetPixelH = Math.floor(safeH * dpr);

      let resized = false;
      for (const c of [sceneCanvasRef.current, interactionCanvasRef.current]) {
        if (c) {
          if (c.width !== targetPixelW) {
            c.width = targetPixelW;
            resized = true;
          }
          if (c.height !== targetPixelH) {
            c.height = targetPixelH;
            resized = true;
          }
        }
      }

      const prevSize = surfaceRef.current;
      const sizeChanged = prevSize.w !== safeW || prevSize.h !== safeH;
      if (!resized && !sizeChanged) return;

      const isInitial = prevSize.w === 960 && prevSize.h === 540;
      surfaceRef.current = { w: safeW, h: safeH };
      if (sizeChanged) {
        setSurfaceSize({ w: safeW, h: safeH });
      }
      if (isInitial) {
        const { w: imgW, h: imgH } = imageSizeRef.current;
        const fitted = computeFitViewport(safeW, safeH, imgW, imgH, 18);
        viewportRef.current = fitted;
        setViewport(fitted);
        onZoomChangeRef.current?.(fitted.scale);
      }
      if (resized) {
        paintSceneNowRef.current();
        paintInteractionNowRef.current();
      }
    };

    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      syncSize(rect.width, rect.height);
    }

    const observer = new ResizeObserver((entries) => {
      const first = entries[0];
      if (first) {
        syncSize(first.contentRect.width, first.contentRect.height);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Refit viewport strictly when sampleId or image resolution changes (never on hover/box/bitmap edits!).
  useEffect(() => {
    const prevDrag = dragRef.current;
    dragRef.current = null;
    if (prevDrag) {
      releaseActivePointerCapture(prevDrag.pointerId);
    }
    previewBoxOverrideRef.current = null;
    hoveredGhostKeyRef.current = null;
    const { w, h } = surfaceRef.current;
    const fitted = computeFitViewport(w, h, imageWidth, imageHeight, 18);
    viewportRef.current = fitted;
    setViewport(fitted);
    onZoomChangeRef.current?.(fitted.scale);
  }, [sampleId, imageWidth, imageHeight, releaseActivePointerCapture]);

  // Clear local box-edit previews & sync cursor when frame, drawMode, or lease changes.
  // Active viewport pan drags stay intact across frame steps (e.g. panning during playback).
  useEffect(() => {
    previewBoxOverrideRef.current = null;
    const hadGhostHover = hoveredGhostKeyRef.current !== null;
    hoveredGhostKeyRef.current = null;
    const prevDrag = dragRef.current;
    if (prevDrag) {
      if (prevDrag.kind === "pan") {
        if (prevDrag.clearSelectionOnClick) {
          dragRef.current = { ...prevDrag, clearSelectionOnClick: false };
        }
        if (hadGhostHover) {
          scheduleScenePaint();
        }
        return;
      }
      dragRef.current = null;
      releaseActivePointerCapture(prevDrag.pointerId);
    }
    if (hadGhostHover) {
      scheduleScenePaint();
    }
    syncHoverCursor(cursorCanvasRef.current);
  }, [
    drawMode,
    frameIdx,
    writerLease,
    releaseActivePointerCapture,
    scheduleScenePaint,
    syncHoverCursor,
  ]);

  // Re-evaluate hover focus when box selection, draft state, or ghost proposals update
  // without resetting viewport.
  useEffect(() => {
    if (dragRef.current === null) {
      syncHoverCursor(cursorCanvasRef.current);
    }
  }, [ghostBoxes, hasActiveDraft, selectedBoxId, syncHoverCursor]);

  // Synchronously paint atomic scene before browser composite so transitions never flash.
  useIsomorphicLayoutEffect(() => {
    viewportRef.current = viewport;
    surfaceRef.current = surfaceSize;
    paintSceneNow();
  }, [
    viewport,
    surfaceSize,
    presentedSnapshot,
    targetReady,
    selectedBoxId,
    hoveredBoxId,
    hasActiveDraft,
    outsideDim,
    yoloClasses,
    paintSceneNow,
  ]);

  // Synchronously paint interaction overlay when drafts, mode, lease, or viewport update.
  useIsomorphicLayoutEffect(() => {
    viewportRef.current = viewport;
    surfaceRef.current = surfaceSize;
    paintInteractionNow();
  }, [
    viewport,
    surfaceSize,
    drawMode,
    writerLease,
    activeColor,
    fourPointDraft,
    twoPointDraft,
    paintInteractionNow,
  ]);

  // Single presentation-gated rAF playback clock when `isPlaying` is active.
  useEffect(() => {
    if (!isPlaying || frameCount <= 1 || typeof window === "undefined") return undefined;
    let rafId: number | null = null;
    let lastTick = performance.now();
    let waitingSince: number | null = null;
    const interval = 1000 / Math.max(1, playbackFps);
    const maxPresentationWaitMs = 450;

    const tick = (now: number) => {
      if (now - lastTick >= interval) {
        const store = useAutoFightAnnotationStore.getState();
        const ready =
          targetReadyRef.current ||
          store.sampleDetail?.mcap_cached === false ||
          store.currentBitmapFailed;
        if (!ready) {
          waitingSince = waitingSince ?? now;
          if (now - waitingSince < maxPresentationWaitMs) {
            rafId = window.requestAnimationFrame(tick);
            return;
          }
        }
        waitingSince = null;
        lastTick = now - ((now - lastTick) % interval);
        const moved = store.stepFrame(1);
        if (!moved) {
          store.setPlaying(false);
          return;
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [isPlaying, playbackFps, frameCount]);

  // Cursor-centered non-passive wheel zoom (`0.5x .. 8x`)
  useEffect(() => {
    const canvas = interactionCanvasRef.current;
    if (!canvas) return undefined;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      const next = zoomViewportAtCursor(viewportRef.current, cx, cy, factor, 0.5, 8);
      applyViewportUpdate(next);
    };

    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [applyViewportUpdate]);

  // Fallback Space hold tracker only when mounted standalone without AnnotationWorkbench's controller.
  const hasExternalSpaceControl = Boolean(onSpacePanActivity);
  useEffect(() => {
    if (hasExternalSpaceControl || typeof window === "undefined") return undefined;

    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.defaultPrevented ||
        e.isComposing ||
        isEditableEventTarget(e.target) ||
        hasOpenAnnotationOverlay()
      ) {
        return;
      }
      if (isSpaceShortcutKey(e)) {
        setSpacePanHeld(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (isSpaceShortcutKey(e)) {
        setSpacePanHeld(false);
      }
    };
    const onBlur = () => {
      setSpacePanHeld(false);
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      setSpacePanHeld(false);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [hasExternalSpaceControl, setSpacePanHeld]);

  // Clean up pending rAF handles on unmount
  useEffect(() => {
    return () => {
      if (interactionRafRef.current !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(interactionRafRef.current);
      }
      if (sceneRafRef.current !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(sceneRafRef.current);
      }
    };
  }, []);

  const getLocalCanvasCoords = (e: React.PointerEvent<HTMLCanvasElement>): Point2D => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvasPt = getLocalCanvasCoords(e);
    cursorCanvasRef.current = canvasPt;

    if (
      (e.button === 0 || e.button === 1) &&
      typeof document !== "undefined" &&
      document.activeElement instanceof HTMLElement &&
      isEditableEventTarget(document.activeElement)
    ) {
      document.activeElement.blur();
    }

    const store = useAutoFightAnnotationStore.getState();
    const canEditFrame = targetReadyRef.current && canReviewFrame(store);
    const plan = resolveCanvasPointerDownAction({
      button: e.button,
      pointerId: e.pointerId,
      canvasPt,
      viewport: viewportRef.current,
      boxes: currentBoxes,
      imageWidth,
      imageHeight,
      selectedBoxId,
      drawMode,
      writerLease,
      spaceDown: spaceDownRef.current,
      canEditFrame,
      awaitingTwoPointSecondClick: Boolean(
        store.twoPointDraft.awaitingSecondClick && store.twoPointDraft.anchor
      ),
    });

    switch (plan.kind) {
      case "ignore":
        return;
      case "undo_draft_point":
        e.preventDefault();
        store.undoDraftPoint();
        return;
      case "start_pan":
        e.preventDefault();
        captureActivePointer(e.currentTarget, e.pointerId);
        dragRef.current = plan.gesture;
        updateCursorCss(plan.cursor);
        if (hoveredGhostKeyRef.current !== null) {
          hoveredGhostKeyRef.current = null;
          scheduleScenePaint();
        }
        if (plan.markSpacePanned) {
          onSpacePanActivityRef.current?.();
        }
        return;
      case "place_4point":
        if (hoveredGhostKeyRef.current !== null) {
          hoveredGhostKeyRef.current = null;
        }
        if (hoveredBoxId !== null) {
          store.hoverBox(null);
        }
        store.placeFourPointDraftPoint(plan.imagePt);
        return;
      case "complete_2point":
        store.completeTwoPointDraftOnRelease(plan.imagePt);
        return;
      case "begin_2point":
        if (hoveredGhostKeyRef.current !== null) {
          hoveredGhostKeyRef.current = null;
        }
        if (hoveredBoxId !== null) {
          store.hoverBox(null);
        }
        captureActivePointer(e.currentTarget, e.pointerId);
        store.beginTwoPointDraft(plan.imagePt);
        dragRef.current = plan.gesture;
        return;
      case "start_resize":
        if (hoveredGhostKeyRef.current !== null) {
          hoveredGhostKeyRef.current = null;
        }
        captureActivePointer(e.currentTarget, e.pointerId);
        dragRef.current = plan.gesture;
        updateCursorCss(plan.cursor);
        return;
      case "start_move":
        if (hoveredGhostKeyRef.current !== null) {
          hoveredGhostKeyRef.current = null;
        }
        if (plan.selectBoxId !== null) {
          store.selectBox(plan.selectBoxId);
        }
        captureActivePointer(e.currentTarget, e.pointerId);
        dragRef.current = plan.gesture;
        updateCursorCss("move");
        return;
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvasPt = getLocalCanvasCoords(e);
    cursorCanvasRef.current = canvasPt;

    const drag = dragRef.current;
    if (drag) {
      if (drag.kind === "pan") {
        const step = stepPanGestureMove(drag, canvasPt, viewportRef.current);
        dragRef.current = step.drag;
        updateCursorCss(step.cursor);
        if (step.panned) {
          if (spaceDownRef.current) {
            onSpacePanActivityRef.current?.();
          }
          applyViewportUpdate(step.viewport);
        }
        return;
      }

      const imgPt = canvasToImagePoint(canvasPt.x, canvasPt.y, viewportRef.current);

      if (drag.kind === "draw2p") {
        scheduleInteractionPaint();
        return;
      }

      if (drag.kind === "resize") {
        const nextRect = applyResizeHandleDrag(
          drag.initialRect,
          drag.handle,
          imgPt,
          imageWidth,
          imageHeight
        );
        dragRef.current = {
          ...drag,
          previewRect: nextRect,
          moved: true,
        };
        previewBoxOverrideRef.current = { boxId: drag.boxId, rect: nextRect };
        scheduleScenePaint();
        return;
      }

      if (drag.kind === "move") {
        const dx = imgPt.x - drag.startImagePt.x;
        const dy = imgPt.y - drag.startImagePt.y;
        const threshold = 2.5 / Math.max(0.25, viewportRef.current.scale);
        if (!drag.moved && Math.hypot(dx, dy) < threshold) {
          return;
        }
        const nextRect = applyMoveRectDrag(drag.initialRect, dx, dy, imageWidth, imageHeight);
        dragRef.current = {
          ...drag,
          previewRect: nextRect,
          moved: true,
        };
        previewBoxOverrideRef.current = { boxId: drag.boxId, rect: nextRect };
        updateCursorCss("move");
        scheduleScenePaint();
        return;
      }
    }

    const hover = resolveHoverCanvasState({
      canvasPt,
      viewport: viewportRef.current,
      boxes: currentBoxes,
      ghostBoxes: ghostBoxesRef.current,
      imageWidth,
      imageHeight,
      selectedBoxId,
      writerLease,
      drawMode,
      spaceDown: spaceDownRef.current,
      targetReady: targetReadyRef.current,
      hasActiveDraft,
    });
    updateCursorCss(hover.cursor);
    if (hover.updateHover) {
      if (hover.hoveredBoxId !== hoveredBoxId) {
        useAutoFightAnnotationStore.getState().hoverBox(hover.hoveredBoxId);
      }
      if (hover.hoveredGhostKey !== hoveredGhostKeyRef.current) {
        hoveredGhostKeyRef.current = hover.hoveredGhostKey;
        scheduleScenePaint();
      }
    }
    if (drawMode === "4points" || drawMode === "2points") {
      scheduleInteractionPaint();
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    dragRef.current = null;
    releaseActivePointerCapture(e.pointerId, e.currentTarget);

    const isCancelled = e.type === "pointercancel";
    const canvasPt = getLocalCanvasCoords(e);
    const imgPt = canvasToImagePoint(canvasPt.x, canvasPt.y, viewportRef.current);
    const store = useAutoFightAnnotationStore.getState();

    if (drag.kind === "pan") {
      if (shouldClearSelectionOnPanEnd(drag, isCancelled)) {
        store.selectBox(null);
      }
      syncHoverCursor(canvasPt);
      return;
    }

    if (isCancelled || !targetReadyRef.current || !canReviewFrame(store)) {
      cancelDraft();
      return;
    }

    if (drag.kind === "draw2p") {
      store.completeTwoPointDraftOnRelease(imgPt);
      syncHoverCursor(canvasPt);
      return;
    }

    if (drag.kind === "resize") {
      previewBoxOverrideRef.current = null;
      if (drag.moved) {
        store.updateBoxFromPixels(drag.boxId, drag.previewRect);
      }
      syncHoverCursor(canvasPt);
      scheduleScenePaint();
      return;
    }

    if (drag.kind === "move") {
      previewBoxOverrideRef.current = null;
      if (drag.moved) {
        store.updateBoxFromPixels(drag.boxId, drag.previewRect);
      } else if (drag.previousSelectedId === drag.boxId) {
        // Pure click without drag on an already-selected box -> cycle to next overlapping box!
        const cycled = hitTestBoxesWithCycle(
          currentBoxes,
          imgPt,
          imageWidth,
          imageHeight,
          drag.previousSelectedId
        );
        if (cycled !== null && cycled !== drag.boxId) {
          store.selectBox(cycled);
        }
      }
      syncHoverCursor(canvasPt);
      scheduleScenePaint();
    }
  };

  const handleLostPointerCapture = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    if (drag.kind === "resize" || drag.kind === "move") {
      previewBoxOverrideRef.current = null;
      scheduleScenePaint();
    }
    syncHoverCursor(cursorCanvasRef.current);
  };

  const handlePointerLeave = () => {
    cursorCanvasRef.current = null;
    if (hoveredBoxId !== null) {
      useAutoFightAnnotationStore.getState().hoverBox(null);
    }
    if (hoveredGhostKeyRef.current !== null) {
      hoveredGhostKeyRef.current = null;
      scheduleScenePaint();
    }
    if (dragRef.current === null) {
      updateCursorCss(resolveIdleCanvasCursor(writerLease, drawMode, spaceDownRef.current));
    }
    scheduleInteractionPaint();
  };

  const zoomPercent = Math.round(viewport.scale * 100);
  const modeBadgeText =
    drawMode === "4points"
      ? labels?.mode4PointsBadge
      : drawMode === "2points"
        ? labels?.mode2PointsBadge
        : labels?.modeSelectBadge;

  return (
    <div
      ref={containerRef}
      className={`relative h-full w-full overflow-hidden select-none bg-slate-950 ${className ?? ""}`}
      aria-label={labels?.canvasAriaLabel}
      onContextMenu={(e) => e.preventDefault()}
    >
      <canvas
        ref={sceneCanvasRef}
        data-sample-id={sampleId ?? ""}
        data-target-frame-idx={frameIdx}
        data-presented-frame-idx={presentedSnapshot ? String(presentedSnapshot.frameIdx) : ""}
        data-presented-entity-id={presentedSnapshot ? String(presentedSnapshot.entityId) : ""}
        data-target-ready={String(targetReady)}
        className="pointer-events-none absolute inset-0 h-full w-full"
      />
      <canvas
        ref={interactionCanvasRef}
        data-draft-points={fourPointDraft.points.length}
        data-draft-redo-points={draftRedoPoints.length}
        style={{ cursor: cursorCss }}
        className="absolute inset-0 h-full w-full touch-none"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onLostPointerCapture={handleLostPointerCapture}
        onPointerLeave={handlePointerLeave}
        onDoubleClick={(e) => {
          if (e.button === 1) fitViewport();
        }}
      />

      {mcapCached === false && labels?.mcapNotCachedHint ? (
        <div className="pointer-events-none absolute inset-x-0 top-12 flex justify-center px-4">
          <div className="rounded-md border border-amber-500/40 bg-slate-900/90 px-3 py-1.5 text-xs text-amber-200 shadow-md">
            {labels.mcapNotCachedHint}
          </div>
        </div>
      ) : null}

      {showHud ? (
        <div className="pointer-events-none absolute bottom-2.5 right-2.5 flex items-center gap-1.5">
          {writerLease === "mcp" && labels?.mcpLockedBadge ? (
            <span className="rounded border border-cyan-500/40 bg-cyan-950/85 px-2 py-0.5 text-[11px] font-medium text-cyan-200">
              {labels.mcpLockedBadge}
            </span>
          ) : modeBadgeText ? (
            <span className="rounded border border-border/60 bg-slate-900/85 px-2 py-0.5 text-[11px] font-medium text-slate-200">
              {modeBadgeText}
            </span>
          ) : null}

          <button
            type="button"
            onClick={fitViewport}
            className="pointer-events-auto rounded border border-border/70 bg-slate-900/90 px-2 py-0.5 font-mono text-[11px] text-slate-200 transition hover:bg-slate-800"
          >
            {zoomPercent}%{labels?.fitActionText ? ` \u00b7 ${labels.fitActionText}` : ""}
          </button>
        </div>
      ) : null}
    </div>
  );
});
