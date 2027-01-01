import {
  MIN_CVAT_BOX_HEIGHT_PX,
  MIN_CVAT_BOX_PX,
  STU_H_BAR_CLASS_NAME,
  STU_H_BAR_COLOR,
  type AnnotationBox,
  type CanvasViewport,
  type GhostProposalBox,
  type PixelRect,
  type Point2D,
  type ResizeHandle,
  type YoloClassEntry,
} from "@/features/auto-fight/annotation/types";

export const RESIZE_HANDLES: readonly ResizeHandle[] = [
  "nw",
  "n",
  "ne",
  "e",
  "se",
  "s",
  "sw",
  "w",
] as const;

/**
 * Perceptually separated 14-color dark-UI palette:
 * - Every pair maintains CIE Lab dE >= 26 and Euclidean RGB >= 60 (no near-duplicate hues)
 * - Every swatch maintains WCAG AA contrast (>= 4.5:1) on `#0b101b` label pills
 * - Excludes the lime-green zone around `STU_H_BAR_COLOR` (`#a3e635`, min Lab dE >= 54)
 */
export const CLASS_PALETTE: readonly string[] = [
  "#22d3ee",
  "#f97316",
  "#fbbf24",
  "#3b82f6",
  "#a855f7",
  "#5eead4",
  "#f472b6",
  "#0284c7",
  "#e879f9",
  "#ef4444",
  "#c4b5fd",
  "#fdba74",
  "#e2e8f0",
  "#10b981",
];

export function classColorForId(clsId: number): string {
  if (!Number.isFinite(clsId) || clsId < 0) return "#94a3b8";
  return CLASS_PALETTE[Math.floor(clsId) % CLASS_PALETTE.length]!;
}

export function stableStringPaletteColor(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return CLASS_PALETTE[0]!;
  let hash = 2166136261;
  for (let i = 0; i < trimmed.length; i++) {
    hash ^= trimmed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return CLASS_PALETTE[(hash >>> 0) % CLASS_PALETTE.length]!;
}

export function isHpBarClassName(name?: string | null): boolean {
  return typeof name === "string" && name.trim() === STU_H_BAR_CLASS_NAME;
}

export function resolveYoloClassColor(
  clsId: number,
  clsInfo?: Pick<YoloClassEntry, "name" | "color"> | null
): string {
  if (clsInfo?.color) return clsInfo.color;
  if (isHpBarClassName(clsInfo?.name)) return STU_H_BAR_COLOR;
  return classColorForId(clsId);
}

export interface GhostBoxVisualMeta {
  readonly clsId: number | null;
  readonly className: string;
  readonly isHpBar: boolean;
  readonly color: string;
  readonly badgeText: string;
}

export function getGhostBoxKey(ghost: GhostProposalBox, index: number): string {
  const trimmedName = ghost.clsName?.trim();
  const clsPart =
    ghost.cls !== null
      ? String(ghost.cls)
      : trimmedName && trimmedName.length > 0
        ? trimmedName
        : ghost.ruleId || "unknown";
  return `${ghost.issueId}:${index}:${clsPart}`;
}

export function resolveGhostBoxVisualMeta(
  ghost: GhostProposalBox,
  classById: ReadonlyMap<number, YoloClassEntry>,
  classByName?: ReadonlyMap<string, YoloClassEntry>
): GhostBoxVisualMeta {
  const byId = ghost.cls !== null ? classById.get(ghost.cls) : undefined;
  const trimmedName = ghost.clsName?.trim();
  const byName = !byId && trimmedName && classByName ? classByName.get(trimmedName) : undefined;
  const clsInfo = byId ?? byName;
  const clsId = ghost.cls !== null ? ghost.cls : (clsInfo?.id ?? null);
  const className =
    trimmedName && trimmedName.length > 0
      ? trimmedName
      : (clsInfo?.name ?? (clsId !== null ? `#${clsId}` : ghost.ruleId));
  const isHpBar = isHpBarClassName(trimmedName) || isHpBarClassName(clsInfo?.name);

  let color: string;
  if (clsInfo?.color) {
    color = clsInfo.color;
  } else if (isHpBar) {
    color = STU_H_BAR_COLOR;
  } else if (clsId !== null) {
    color = resolveYoloClassColor(clsId, clsInfo ?? { name: className });
  } else if (trimmedName && trimmedName.length > 0) {
    color = stableStringPaletteColor(trimmedName);
  } else {
    color = stableStringPaletteColor(ghost.ruleId || "ghost");
  }

  const badgeText = isHpBar
    ? `[HP] ${ghost.ruleId}: ${className}`
    : `${ghost.ruleId}: ${className}`;

  return {
    clsId,
    className,
    isHpBar,
    color,
    badgeText,
  };
}

export function resolveGhostBoxColor(
  ghost: GhostProposalBox,
  yoloClasses: readonly YoloClassEntry[]
): string {
  const classById = new Map<number, YoloClassEntry>();
  const classByName = new Map<string, YoloClassEntry>();
  for (let i = 0; i < yoloClasses.length; i++) {
    const entry = yoloClasses[i]!;
    classById.set(entry.id, entry);
    classByName.set(entry.name, entry);
  }
  return resolveGhostBoxVisualMeta(ghost, classById, classByName).color;
}

export function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function clampPointToImage(
  point: Point2D,
  imageWidth: number,
  imageHeight: number
): Point2D {
  return {
    x: clamp(point.x, 0, Math.max(1, imageWidth)),
    y: clamp(point.y, 0, Math.max(1, imageHeight)),
  };
}

export function normalizePixelRect(
  rect: PixelRect,
  imageWidth?: number,
  imageHeight?: number
): PixelRect {
  let x1 = Math.min(rect.x1, rect.x2);
  let y1 = Math.min(rect.y1, rect.y2);
  let x2 = Math.max(rect.x1, rect.x2);
  let y2 = Math.max(rect.y1, rect.y2);
  if (typeof imageWidth === "number" && imageWidth > 0) {
    x1 = clamp(x1, 0, imageWidth);
    x2 = clamp(x2, 0, imageWidth);
  }
  if (typeof imageHeight === "number" && imageHeight > 0) {
    y1 = clamp(y1, 0, imageHeight);
    y2 = clamp(y2, 0, imageHeight);
  }
  return { x1, y1, x2, y2 };
}

export function isNonDegenerateRect(
  rect: PixelRect,
  minWidthPx: number = MIN_CVAT_BOX_PX,
  minHeightPx: number = Math.min(minWidthPx, MIN_CVAT_BOX_HEIGHT_PX)
): boolean {
  const width = rect.x2 - rect.x1;
  const height = rect.y2 - rect.y1;
  return width >= minWidthPx && height >= minHeightPx;
}

export function computeFitViewport(
  canvasWidth: number,
  canvasHeight: number,
  imageWidth: number,
  imageHeight: number,
  paddingPx = 16
): CanvasViewport {
  const safeCw = Math.max(1, canvasWidth);
  const safeCh = Math.max(1, canvasHeight);
  const safeIw = Math.max(1, imageWidth);
  const safeIh = Math.max(1, imageHeight);

  const availW = Math.max(32, safeCw - paddingPx * 2);
  const availH = Math.max(32, safeCh - paddingPx * 2);
  const scale = clamp(Math.min(availW / safeIw, availH / safeIh), 0.1, 8);

  return {
    scale,
    panX: (safeCw - safeIw * scale) * 0.5,
    panY: (safeCh - safeIh * scale) * 0.5,
  };
}

export function zoomViewportAtCursor(
  viewport: CanvasViewport,
  cursorCanvasX: number,
  cursorCanvasY: number,
  zoomFactor: number,
  minScale = 0.5,
  maxScale = 8
): CanvasViewport {
  const prevScale = Math.max(0.01, viewport.scale);
  const nextScale = clamp(prevScale * zoomFactor, minScale, maxScale);
  if (Math.abs(nextScale - prevScale) < 1e-6) {
    return viewport;
  }
  const imageX = (cursorCanvasX - viewport.panX) / prevScale;
  const imageY = (cursorCanvasY - viewport.panY) / prevScale;
  return {
    scale: nextScale,
    panX: cursorCanvasX - imageX * nextScale,
    panY: cursorCanvasY - imageY * nextScale,
  };
}

export function panViewport(
  viewport: CanvasViewport,
  deltaCanvasX: number,
  deltaCanvasY: number
): CanvasViewport {
  return {
    scale: viewport.scale,
    panX: viewport.panX + deltaCanvasX,
    panY: viewport.panY + deltaCanvasY,
  };
}

export function canvasToImagePoint(
  canvasX: number,
  canvasY: number,
  viewport: CanvasViewport
): Point2D {
  const safeScale = Math.max(0.0001, viewport.scale);
  return {
    x: (canvasX - viewport.panX) / safeScale,
    y: (canvasY - viewport.panY) / safeScale,
  };
}

export function imageToCanvasPoint(
  imageX: number,
  imageY: number,
  viewport: CanvasViewport
): Point2D {
  return {
    x: viewport.panX + imageX * viewport.scale,
    y: viewport.panY + imageY * viewport.scale,
  };
}

export function imageRectToCanvasRect(rect: PixelRect, viewport: CanvasViewport): PixelRect {
  return {
    x1: viewport.panX + rect.x1 * viewport.scale,
    y1: viewport.panY + rect.y1 * viewport.scale,
    x2: viewport.panX + rect.x2 * viewport.scale,
    y2: viewport.panY + rect.y2 * viewport.scale,
  };
}

export function normalizedBoxToPixelRect(
  box: Pick<AnnotationBox, "cx" | "cy" | "w" | "h">,
  imageWidth: number,
  imageHeight: number
): PixelRect {
  const halfW = (box.w * imageWidth) * 0.5;
  const halfH = (box.h * imageHeight) * 0.5;
  const cxPx = box.cx * imageWidth;
  const cyPx = box.cy * imageHeight;
  return normalizePixelRect(
    {
      x1: cxPx - halfW,
      y1: cyPx - halfH,
      x2: cxPx + halfW,
      y2: cyPx + halfH,
    },
    imageWidth,
    imageHeight
  );
}

export function pixelRectToNormalizedBox(
  rect: PixelRect,
  imageWidth: number,
  imageHeight: number,
  meta: { readonly id: number; readonly cls: number; readonly conf?: number }
): AnnotationBox {
  const safeW = Math.max(1, imageWidth);
  const safeH = Math.max(1, imageHeight);
  const clamped = normalizePixelRect(rect, safeW, safeH);
  const wPx = clamped.x2 - clamped.x1;
  const hPx = clamped.y2 - clamped.y1;
  const cx = clamp((clamped.x1 + wPx * 0.5) / safeW, 0, 1);
  const cy = clamp((clamped.y1 + hPx * 0.5) / safeH, 0, 1);
  const w = clamp(wPx / safeW, 0, 1);
  const h = clamp(hPx / safeH, 0, 1);
  return {
    id: meta.id,
    cls: meta.cls,
    cx,
    cy,
    w,
    h,
    conf: typeof meta.conf === "number" ? clamp(meta.conf, 0, 1) : 1.0,
  };
}

// ---------------------------------------------------------------------------
// CVAT.ai 4-Point Bounding Box State Machine (`drawBoxBy4Points`)
// ---------------------------------------------------------------------------

export interface Cvat4PointDraft {
  readonly points: readonly Point2D[];
}

export type Cvat4PointPlacementOutcome =
  | {
      readonly status: "collecting";
      readonly draft: Cvat4PointDraft;
    }
  | {
      readonly status: "finalized";
      readonly draft: Cvat4PointDraft;
      readonly rect: PixelRect;
    }
  | {
      readonly status: "rejected_degenerate";
      readonly draft: Cvat4PointDraft;
      readonly rect: PixelRect;
    };

export function createEmpty4PointDraft(): Cvat4PointDraft {
  return { points: [] };
}

export function envelopeFromPoints(
  points: readonly Point2D[],
  imageWidth?: number,
  imageHeight?: number
): PixelRect | null {
  if (points.length === 0) return null;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }

  return normalizePixelRect({ x1: minX, y1: minY, x2: maxX, y2: maxY }, imageWidth, imageHeight);
}

export function placeCvat4Point(
  draft: Cvat4PointDraft,
  rawPoint: Point2D,
  imageWidth: number,
  imageHeight: number,
  minSizePx: number = MIN_CVAT_BOX_PX,
  minHeightPx: number = Math.min(minSizePx, MIN_CVAT_BOX_HEIGHT_PX)
): Cvat4PointPlacementOutcome {
  const clampedPoint = clampPointToImage(rawPoint, imageWidth, imageHeight);
  const nextPoints = [...draft.points, clampedPoint];

  if (nextPoints.length < 4) {
    return {
      status: "collecting",
      draft: { points: nextPoints },
    };
  }

  const rect = envelopeFromPoints(nextPoints, imageWidth, imageHeight)!;
  if (!isNonDegenerateRect(rect, minSizePx, minHeightPx)) {
    return {
      status: "rejected_degenerate",
      draft: createEmpty4PointDraft(),
      rect,
    };
  }

  return {
    status: "finalized",
    draft: createEmpty4PointDraft(),
    rect,
  };
}

export function undoLastCvat4Point(draft: Cvat4PointDraft): {
  readonly popped: boolean;
  readonly draft: Cvat4PointDraft;
} {
  if (draft.points.length === 0) {
    return { popped: false, draft };
  }
  return {
    popped: true,
    draft: { points: draft.points.slice(0, -1) },
  };
}

export function computeCvat4PointPreviewEnvelope(
  placedPoints: readonly Point2D[],
  cursorPoint: Point2D | null,
  imageWidth: number,
  imageHeight: number
): PixelRect | null {
  if (placedPoints.length === 0) return null;
  const allPoints = cursorPoint
    ? [...placedPoints, clampPointToImage(cursorPoint, imageWidth, imageHeight)]
    : placedPoints;
  return envelopeFromPoints(allPoints, imageWidth, imageHeight);
}

// ---------------------------------------------------------------------------
// CVAT.ai 2-Point Bounding Box State Machine (click-move-click + drag-release)
// ---------------------------------------------------------------------------

export interface Cvat2PointDraft {
  readonly anchor: Point2D | null;
  readonly awaitingSecondClick: boolean;
}

export type Cvat2PointOutcome =
  | {
      readonly status: "awaiting_second_click";
      readonly draft: Cvat2PointDraft;
    }
  | {
      readonly status: "finalized";
      readonly draft: Cvat2PointDraft;
      readonly rect: PixelRect;
    }
  | {
      readonly status: "rejected_degenerate";
      readonly draft: Cvat2PointDraft;
      readonly rect: PixelRect;
    };

export function createEmpty2PointDraft(): Cvat2PointDraft {
  return { anchor: null, awaitingSecondClick: false };
}

export function beginCvat2Point(
  rawPoint: Point2D,
  imageWidth: number,
  imageHeight: number
): Cvat2PointDraft {
  return {
    anchor: clampPointToImage(rawPoint, imageWidth, imageHeight),
    awaitingSecondClick: false,
  };
}

export function completeCvat2PointOnRelease(
  draft: Cvat2PointDraft,
  rawReleasePoint: Point2D,
  imageWidth: number,
  imageHeight: number,
  minSizePx: number = MIN_CVAT_BOX_PX,
  minHeightPx: number = Math.min(minSizePx, MIN_CVAT_BOX_HEIGHT_PX)
): Cvat2PointOutcome {
  if (!draft.anchor) {
    return { status: "awaiting_second_click", draft: createEmpty2PointDraft() };
  }
  const endPt = clampPointToImage(rawReleasePoint, imageWidth, imageHeight);

  if (!draft.awaitingSecondClick) {
    const dx = Math.abs(endPt.x - draft.anchor.x);
    const dy = Math.abs(endPt.y - draft.anchor.y);
    if (dx < minSizePx && dy < minHeightPx) {
      // User clicked corner 1 without dragging -> stay armed for click-move-click corner 2!
      return {
        status: "awaiting_second_click",
        draft: { anchor: draft.anchor, awaitingSecondClick: true },
      };
    }
  }

  const rect = normalizePixelRect(
    { x1: draft.anchor.x, y1: draft.anchor.y, x2: endPt.x, y2: endPt.y },
    imageWidth,
    imageHeight
  );
  if (!isNonDegenerateRect(rect, minSizePx, minHeightPx)) {
    return {
      status: "rejected_degenerate",
      draft: createEmpty2PointDraft(),
      rect,
    };
  }

  return {
    status: "finalized",
    draft: createEmpty2PointDraft(),
    rect,
  };
}

export function computeCvat2PointPreviewRect(
  draft: Cvat2PointDraft,
  cursorPoint: Point2D | null,
  imageWidth: number,
  imageHeight: number
): PixelRect | null {
  if (!draft.anchor || !cursorPoint) return null;
  const clampedCursor = clampPointToImage(cursorPoint, imageWidth, imageHeight);
  return normalizePixelRect(
    { x1: draft.anchor.x, y1: draft.anchor.y, x2: clampedCursor.x, y2: clampedCursor.y },
    imageWidth,
    imageHeight
  );
}

// ---------------------------------------------------------------------------
// Select / Edit Mode: 8 Resize Handles, Move Clamping & Click-Cycle Hit-Test
// ---------------------------------------------------------------------------

export function getResizeHandlesForRect(rect: PixelRect): Record<ResizeHandle, Point2D> {
  const midX = (rect.x1 + rect.x2) * 0.5;
  const midY = (rect.y1 + rect.y2) * 0.5;
  return {
    nw: { x: rect.x1, y: rect.y1 },
    n: { x: midX, y: rect.y1 },
    ne: { x: rect.x2, y: rect.y1 },
    e: { x: rect.x2, y: midY },
    se: { x: rect.x2, y: rect.y2 },
    s: { x: midX, y: rect.y2 },
    sw: { x: rect.x1, y: rect.y2 },
    w: { x: rect.x1, y: midY },
  };
}

export function hitTestResizeHandle(
  rect: PixelRect,
  imagePoint: Point2D,
  hitRadiusImagePx: number
): ResizeHandle | null {
  const handles = getResizeHandlesForRect(rect);
  const r2 = hitRadiusImagePx * hitRadiusImagePx;
  let bestHandle: ResizeHandle | null = null;
  let bestDist2 = r2;

  for (let i = 0; i < RESIZE_HANDLES.length; i++) {
    const key = RESIZE_HANDLES[i]!;
    const hPt = handles[key];
    const dx = imagePoint.x - hPt.x;
    const dy = imagePoint.y - hPt.y;
    const d2 = dx * dx + dy * dy;
    if (d2 <= bestDist2) {
      bestDist2 = d2;
      bestHandle = key;
    }
  }
  return bestHandle;
}

export function cursorForResizeHandle(handle: ResizeHandle | null): string {
  switch (handle) {
    case "nw":
    case "se":
      return "nwse-resize";
    case "ne":
    case "sw":
      return "nesw-resize";
    case "n":
    case "s":
      return "ns-resize";
    case "e":
    case "w":
      return "ew-resize";
    default:
      return "default";
  }
}

export function applyResizeHandleDrag(
  initialRect: PixelRect,
  handle: ResizeHandle,
  rawPoint: Point2D,
  imageWidth: number,
  imageHeight: number,
  minSizePx: number = MIN_CVAT_BOX_PX,
  minHeightPx: number = Math.min(minSizePx, MIN_CVAT_BOX_HEIGHT_PX)
): PixelRect {
  const pt = clampPointToImage(rawPoint, imageWidth, imageHeight);
  let { x1, y1, x2, y2 } = normalizePixelRect(initialRect, imageWidth, imageHeight);

  if (handle === "nw" || handle === "w" || handle === "sw") {
    x1 = pt.x;
  }
  if (handle === "ne" || handle === "e" || handle === "se") {
    x2 = pt.x;
  }
  if (handle === "nw" || handle === "n" || handle === "ne") {
    y1 = pt.y;
  }
  if (handle === "sw" || handle === "s" || handle === "se") {
    y2 = pt.y;
  }

  let norm = normalizePixelRect({ x1, y1, x2, y2 }, imageWidth, imageHeight);

  if (norm.x2 - norm.x1 < minSizePx) {
    if (handle.includes("w")) {
      const fixedRight = norm.x2;
      const nextLeft = Math.max(0, fixedRight - minSizePx);
      norm = { ...norm, x1: nextLeft, x2: Math.min(imageWidth, nextLeft + minSizePx) };
    } else {
      const fixedLeft = norm.x1;
      const nextRight = Math.min(imageWidth, fixedLeft + minSizePx);
      norm = { ...norm, x1: Math.max(0, nextRight - minSizePx), x2: nextRight };
    }
  }

  if (norm.y2 - norm.y1 < minHeightPx) {
    if (handle.includes("n")) {
      const fixedBottom = norm.y2;
      const nextTop = Math.max(0, fixedBottom - minHeightPx);
      norm = { ...norm, y1: nextTop, y2: Math.min(imageHeight, nextTop + minHeightPx) };
    } else {
      const fixedTop = norm.y1;
      const nextBottom = Math.min(imageHeight, fixedTop + minHeightPx);
      norm = { ...norm, y1: Math.max(0, nextBottom - minHeightPx), y2: nextBottom };
    }
  }

  return norm;
}

export function applyMoveRectDrag(
  initialRect: PixelRect,
  deltaImageX: number,
  deltaImageY: number,
  imageWidth: number,
  imageHeight: number
): PixelRect {
  const base = normalizePixelRect(initialRect, imageWidth, imageHeight);
  const w = base.x2 - base.x1;
  const h = base.y2 - base.y1;
  const nextX1 = clamp(base.x1 + deltaImageX, 0, Math.max(0, imageWidth - w));
  const nextY1 = clamp(base.y1 + deltaImageY, 0, Math.max(0, imageHeight - h));
  return {
    x1: nextX1,
    y1: nextY1,
    x2: Math.min(imageWidth, nextX1 + w),
    y2: Math.min(imageHeight, nextY1 + h),
  };
}

export function isPointInsideRect(point: Point2D, rect: PixelRect, tolerancePx = 0): boolean {
  return (
    point.x >= rect.x1 - tolerancePx &&
    point.x <= rect.x2 + tolerancePx &&
    point.y >= rect.y1 - tolerancePx &&
    point.y <= rect.y2 + tolerancePx
  );
}

export function hitTestBoxesWithCycle(
  boxes: readonly AnnotationBox[],
  imagePoint: Point2D,
  imageWidth: number,
  imageHeight: number,
  currentSelectedId: number | null,
  tolerancePx = 1.5
): number | null {
  if (boxes.length === 0) return null;

  const hits: { readonly id: number; readonly area: number; readonly order: number }[] = [];
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i]!;
    const rect = normalizedBoxToPixelRect(b, imageWidth, imageHeight);
    if (isPointInsideRect(imagePoint, rect, tolerancePx)) {
      const area = Math.max(1, (rect.x2 - rect.x1) * (rect.y2 - rect.y1));
      hits.push({ id: b.id, area, order: i });
    }
  }

  if (hits.length === 0) return null;

  // Sort smallest-area first so overlapping smaller boxes are immediately selectable,
  // and subsequent clicks at the same spot cycle deterministically through all overlapping boxes.
  hits.sort((a, b) => a.area - b.area || b.order - a.order);

  if (currentSelectedId !== null && hits.length > 1) {
    const idx = hits.findIndex((h) => h.id === currentSelectedId);
    if (idx >= 0) {
      return hits[(idx + 1) % hits.length]!.id;
    }
  }

  return hits[0]!.id;
}

export function hitTestGhostBoxes(
  ghostBoxes: readonly GhostProposalBox[],
  imagePoint: Point2D,
  imageWidth: number,
  imageHeight: number,
  tolerancePx = 1.5
): string | null {
  if (ghostBoxes.length === 0) return null;

  let bestKey: string | null = null;
  let bestArea = Number.POSITIVE_INFINITY;
  let bestOrder = -1;

  for (let i = 0; i < ghostBoxes.length; i++) {
    const g = ghostBoxes[i]!;
    const rect = normalizedBoxToPixelRect(g, imageWidth, imageHeight);
    if (isPointInsideRect(imagePoint, rect, tolerancePx)) {
      const area = Math.max(1, (rect.x2 - rect.x1) * (rect.y2 - rect.y1));
      if (area < bestArea || (area === bestArea && i > bestOrder)) {
        bestArea = area;
        bestOrder = i;
        bestKey = getGhostBoxKey(g, i);
      }
    }
  }

  return bestKey;
}

export function computeBoxIoU(a: PixelRect, b: PixelRect): number {
  const ix1 = Math.max(a.x1, b.x1);
  const iy1 = Math.max(a.y1, b.y1);
  const ix2 = Math.min(a.x2, b.x2);
  const iy2 = Math.min(a.y2, b.y2);
  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const areaA = Math.max(0, a.x2 - a.x1) * Math.max(0, a.y2 - a.y1);
  const areaB = Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}
