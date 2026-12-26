import {
  canvasToImagePoint,
  cursorForResizeHandle,
  getGhostBoxKey,
  hitTestBoxesWithCycle,
  hitTestGhostBoxes,
  hitTestResizeHandle,
  normalizedBoxToPixelRect,
  panViewport,
} from "@/features/auto-fight/annotation/canvas/cvatBoxMath";
import type {
  AnnotationBox,
  CanvasViewport,
  CvatDrawMode,
  GhostProposalBox,
  PixelRect,
  Point2D,
  ResizeHandle,
  WriterLease,
} from "@/features/auto-fight/annotation/types";

export const SELECT_BLANK_PAN_THRESHOLD_PX = 2;
export const DIMMED_NON_FOCUS_OPACITY = 0.3;

export type PanGestureSource = "middle" | "space" | "readonly" | "select_blank";

export interface PanDragGesture {
  readonly kind: "pan";
  readonly pointerId: number;
  readonly source: PanGestureSource;
  readonly startCanvasX: number;
  readonly startCanvasY: number;
  readonly lastCanvasX: number;
  readonly lastCanvasY: number;
  readonly moved: boolean;
  readonly clearSelectionOnClick: boolean;
}

export type ActiveCanvasDragGesture =
  | PanDragGesture
  | {
      readonly kind: "resize";
      readonly pointerId: number;
      readonly boxId: number;
      readonly handle: ResizeHandle;
      readonly initialRect: PixelRect;
      readonly previewRect: PixelRect;
      readonly moved: boolean;
    }
  | {
      readonly kind: "move";
      readonly pointerId: number;
      readonly boxId: number;
      readonly startImagePt: Point2D;
      readonly initialRect: PixelRect;
      readonly previewRect: PixelRect;
      readonly moved: boolean;
      readonly previousSelectedId: number | null;
    }
  | {
      readonly kind: "draw2p";
      readonly pointerId: number;
    };

export interface HoverCanvasInput {
  readonly canvasPt: Point2D | null;
  readonly viewport: CanvasViewport;
  readonly boxes: readonly AnnotationBox[];
  readonly ghostBoxes?: readonly GhostProposalBox[];
  readonly imageWidth: number;
  readonly imageHeight: number;
  readonly selectedBoxId: number | null;
  readonly writerLease: WriterLease;
  readonly drawMode: CvatDrawMode;
  readonly spaceDown: boolean;
  readonly targetReady: boolean;
  readonly hasActiveDraft?: boolean;
}

export interface HoverCanvasResult {
  readonly cursor: string;
  readonly hoveredBoxId: number | null;
  readonly hoveredGhostKey: string | null;
  readonly updateHover: boolean;
}

export type CanvasFocusTarget =
  | { readonly kind: "box"; readonly id: number }
  | { readonly kind: "ghost"; readonly key: string }
  | null;

export interface CanvasFocusInput {
  readonly boxes: readonly AnnotationBox[];
  readonly ghostBoxes: readonly GhostProposalBox[];
  readonly selectedBoxId: number | null;
  readonly hoveredBoxId: number | null;
  readonly hoveredGhostKey: string | null;
  readonly hasActiveDraft?: boolean;
}

export interface OverlayRenderStyle {
  readonly focused: boolean;
  readonly dimmed: boolean;
  readonly opacity: number;
  readonly labelOpacity: number;
  readonly haloLineWidth: number;
  readonly strokeLineWidth: number;
  readonly fillAlpha: number;
  readonly drawFocusOutline: boolean;
}

export interface CanvasPointerDownInput {
  readonly button: number;
  readonly pointerId: number;
  readonly canvasPt: Point2D;
  readonly viewport: CanvasViewport;
  readonly boxes: readonly AnnotationBox[];
  readonly imageWidth: number;
  readonly imageHeight: number;
  readonly selectedBoxId: number | null;
  readonly drawMode: CvatDrawMode;
  readonly writerLease: WriterLease;
  readonly spaceDown: boolean;
  readonly canEditFrame: boolean;
  readonly awaitingTwoPointSecondClick: boolean;
}

export type CanvasPointerDownPlan =
  | { readonly kind: "ignore" }
  | { readonly kind: "undo_draft_point" }
  | {
      readonly kind: "start_pan";
      readonly gesture: PanDragGesture;
      readonly cursor: "grab" | "grabbing";
      readonly markSpacePanned: boolean;
    }
  | { readonly kind: "place_4point"; readonly imagePt: Point2D }
  | { readonly kind: "complete_2point"; readonly imagePt: Point2D }
  | {
      readonly kind: "begin_2point";
      readonly imagePt: Point2D;
      readonly gesture: { readonly kind: "draw2p"; readonly pointerId: number };
    }
  | {
      readonly kind: "start_resize";
      readonly gesture: Extract<ActiveCanvasDragGesture, { readonly kind: "resize" }>;
      readonly cursor: string;
    }
  | {
      readonly kind: "start_move";
      readonly selectBoxId: number | null;
      readonly gesture: Extract<ActiveCanvasDragGesture, { readonly kind: "move" }>;
    };

export interface PanMoveStepResult {
  readonly drag: PanDragGesture;
  readonly viewport: CanvasViewport;
  readonly panned: boolean;
  readonly cursor: "grab" | "grabbing";
}

export function resolveIdleCanvasCursor(
  writerLease: WriterLease,
  drawMode: CvatDrawMode,
  spaceDown: boolean
): string {
  if (spaceDown || writerLease !== "ui" || drawMode === "select") {
    return "grab";
  }
  return "crosshair";
}

export function resolveHoverCanvasState(input: HoverCanvasInput): HoverCanvasResult {
  const {
    canvasPt,
    viewport,
    boxes,
    ghostBoxes = [],
    imageWidth,
    imageHeight,
    selectedBoxId,
    writerLease,
    drawMode,
    spaceDown,
    targetReady,
    hasActiveDraft = false,
  } = input;

  if (spaceDown) {
    return { cursor: "grab", hoveredBoxId: null, hoveredGhostKey: null, updateHover: false };
  }

  if (writerLease !== "ui") {
    if (!targetReady || !canvasPt) {
      return { cursor: "grab", hoveredBoxId: null, hoveredGhostKey: null, updateHover: false };
    }
    const imgPt = canvasToImagePoint(canvasPt.x, canvasPt.y, viewport);
    const hoverHit = hitTestBoxesWithCycle(boxes, imgPt, imageWidth, imageHeight, null);
    const ghostHit =
      hoverHit === null ? hitTestGhostBoxes(ghostBoxes, imgPt, imageWidth, imageHeight) : null;
    return {
      cursor: "grab",
      hoveredBoxId: hoverHit,
      hoveredGhostKey: ghostHit,
      updateHover: true,
    };
  }

  if (drawMode !== "select") {
    if (hasActiveDraft) {
      return {
        cursor: "crosshair",
        hoveredBoxId: null,
        hoveredGhostKey: null,
        updateHover: true,
      };
    }
    if (!targetReady || !canvasPt) {
      return {
        cursor: "crosshair",
        hoveredBoxId: null,
        hoveredGhostKey: null,
        updateHover: false,
      };
    }
    const imgPt = canvasToImagePoint(canvasPt.x, canvasPt.y, viewport);
    const hoverHit = hitTestBoxesWithCycle(boxes, imgPt, imageWidth, imageHeight, null);
    const ghostHit =
      hoverHit === null ? hitTestGhostBoxes(ghostBoxes, imgPt, imageWidth, imageHeight) : null;
    return {
      cursor: "crosshair",
      hoveredBoxId: hoverHit,
      hoveredGhostKey: ghostHit,
      updateHover: true,
    };
  }

  if (!targetReady || !canvasPt) {
    return { cursor: "grab", hoveredBoxId: null, hoveredGhostKey: null, updateHover: false };
  }

  const imgPt = canvasToImagePoint(canvasPt.x, canvasPt.y, viewport);
  if (selectedBoxId !== null) {
    const selBox = boxes.find((b) => b.id === selectedBoxId);
    if (selBox) {
      const selRect = normalizedBoxToPixelRect(selBox, imageWidth, imageHeight);
      const handle = hitTestResizeHandle(selRect, imgPt, 8 / Math.max(0.25, viewport.scale));
      if (handle) {
        return {
          cursor: cursorForResizeHandle(handle),
          hoveredBoxId: selectedBoxId,
          hoveredGhostKey: null,
          updateHover: false,
        };
      }
    }
  }

  const hoverHit = hitTestBoxesWithCycle(boxes, imgPt, imageWidth, imageHeight, null);
  if (hoverHit !== null) {
    return {
      cursor: "move",
      hoveredBoxId: hoverHit,
      hoveredGhostKey: null,
      updateHover: true,
    };
  }

  const ghostHit = hitTestGhostBoxes(ghostBoxes, imgPt, imageWidth, imageHeight);
  return {
    cursor: "grab",
    hoveredBoxId: null,
    hoveredGhostKey: ghostHit,
    updateHover: true,
  };
}

export function resolveCanvasFocusTarget(input: CanvasFocusInput): CanvasFocusTarget {
  const {
    boxes,
    ghostBoxes,
    selectedBoxId,
    hoveredBoxId,
    hoveredGhostKey,
    hasActiveDraft = false,
  } = input;

  if (hasActiveDraft) {
    return null;
  }

  if (selectedBoxId !== null && boxes.some((b) => b.id === selectedBoxId)) {
    return { kind: "box", id: selectedBoxId };
  }

  if (hoveredBoxId !== null && boxes.some((b) => b.id === hoveredBoxId)) {
    return { kind: "box", id: hoveredBoxId };
  }

  if (hoveredGhostKey !== null) {
    for (let i = 0; i < ghostBoxes.length; i++) {
      if (getGhostBoxKey(ghostBoxes[i]!, i) === hoveredGhostKey) {
        return { kind: "ghost", key: hoveredGhostKey };
      }
    }
  }

  return null;
}

export function resolveRealBoxRenderStyle(params: {
  readonly boxId: number;
  readonly isSelected: boolean;
  readonly isHovered: boolean;
  readonly isHpBar: boolean;
  readonly focusTarget: CanvasFocusTarget;
  readonly totalBoxCount: number;
}): OverlayRenderStyle {
  const { boxId, isSelected, isHovered, isHpBar, focusTarget, totalBoxCount } = params;
  const isFocused = focusTarget !== null && focusTarget.kind === "box" && focusTarget.id === boxId;
  const isDimmed = focusTarget !== null && !isFocused && totalBoxCount > 1;

  if (isDimmed) {
    return {
      focused: false,
      dimmed: true,
      opacity: DIMMED_NON_FOCUS_OPACITY,
      labelOpacity: DIMMED_NON_FOCUS_OPACITY,
      haloLineWidth: isHpBar ? 3.0 : 2.8,
      strokeLineWidth: isHpBar ? 1.8 : 1.5,
      fillAlpha: 0,
      drawFocusOutline: false,
    };
  }

  if (isFocused) {
    return {
      focused: true,
      dimmed: false,
      opacity: 1,
      labelOpacity: 1,
      haloLineWidth: isSelected ? 4.8 : 4.6,
      strokeLineWidth: isSelected ? 2.6 : 2.5,
      fillAlpha: isSelected ? 0.2 : 0.16,
      drawFocusOutline: true,
    };
  }

  return {
    focused: false,
    dimmed: false,
    opacity: 1,
    labelOpacity: 1,
    haloLineWidth: isHpBar ? 3.4 : 3.2,
    strokeLineWidth: isHpBar ? 2.0 : 1.75,
    fillAlpha: isSelected ? 0.2 : isHovered ? 0.12 : isHpBar ? 0.08 : 0,
    drawFocusOutline: false,
  };
}

export function resolveGhostBoxRenderStyle(params: {
  readonly ghostKey: string;
  readonly isHpBar: boolean;
  readonly focusTarget: CanvasFocusTarget;
  readonly totalBoxCount: number;
}): OverlayRenderStyle {
  const { ghostKey, isHpBar, focusTarget, totalBoxCount } = params;
  const isFocused =
    focusTarget !== null && focusTarget.kind === "ghost" && focusTarget.key === ghostKey;
  const isDimmed = focusTarget !== null && !isFocused && totalBoxCount > 1;

  if (isDimmed) {
    return {
      focused: false,
      dimmed: true,
      opacity: DIMMED_NON_FOCUS_OPACITY,
      labelOpacity: DIMMED_NON_FOCUS_OPACITY,
      haloLineWidth: 2.8,
      strokeLineWidth: 1.5,
      fillAlpha: 0.04,
      drawFocusOutline: false,
    };
  }

  if (isFocused) {
    return {
      focused: true,
      dimmed: false,
      opacity: 1,
      labelOpacity: 1,
      haloLineWidth: isHpBar ? 4.6 : 4.8,
      strokeLineWidth: isHpBar ? 2.6 : 2.8,
      fillAlpha: 0.16,
      drawFocusOutline: true,
    };
  }

  return {
    focused: false,
    dimmed: false,
    opacity: 1,
    labelOpacity: 1,
    haloLineWidth: isHpBar ? 3.4 : 3.2,
    strokeLineWidth: isHpBar ? 2.0 : 1.8,
    fillAlpha: 0.08,
    drawFocusOutline: false,
  };
}

export function createPanGesture(
  pointerId: number,
  source: PanGestureSource,
  canvasPt: Point2D,
  clearSelectionOnClick: boolean
): PanDragGesture {
  return {
    kind: "pan",
    pointerId,
    source,
    startCanvasX: canvasPt.x,
    startCanvasY: canvasPt.y,
    lastCanvasX: canvasPt.x,
    lastCanvasY: canvasPt.y,
    moved: false,
    clearSelectionOnClick,
  };
}

export function resolveCanvasPointerDownAction(
  input: CanvasPointerDownInput
): CanvasPointerDownPlan {
  const {
    button,
    pointerId,
    canvasPt,
    viewport,
    boxes,
    imageWidth,
    imageHeight,
    selectedBoxId,
    drawMode,
    writerLease,
    spaceDown,
    canEditFrame,
    awaitingTwoPointSecondClick,
  } = input;

  // Middle button OR Space + Left button -> pan viewport in any mode without disturbing drafts.
  if (button === 1 || (button === 0 && spaceDown)) {
    const source: PanGestureSource = button === 1 ? "middle" : "space";
    return {
      kind: "start_pan",
      gesture: createPanGesture(pointerId, source, canvasPt, false),
      cursor: "grabbing",
      markSpacePanned: spaceDown,
    };
  }

  // Right click pops the last draft point when the UI owns the writer lease.
  if (button === 2) {
    return writerLease === "ui" ? { kind: "undo_draft_point" } : { kind: "ignore" };
  }

  if (button !== 0) {
    return { kind: "ignore" };
  }

  // Read-only lease: left-drag always pans the viewport and never mutates annotations.
  if (writerLease !== "ui") {
    return {
      kind: "start_pan",
      gesture: createPanGesture(pointerId, "readonly", canvasPt, false),
      cursor: "grabbing",
      markSpacePanned: false,
    };
  }

  const imgPt = canvasToImagePoint(canvasPt.x, canvasPt.y, viewport);

  if (drawMode === "4points") {
    return canEditFrame ? { kind: "place_4point", imagePt: imgPt } : { kind: "ignore" };
  }

  if (drawMode === "2points") {
    if (!canEditFrame) return { kind: "ignore" };
    if (awaitingTwoPointSecondClick) {
      return { kind: "complete_2point", imagePt: imgPt };
    }
    return {
      kind: "begin_2point",
      imagePt: imgPt,
      gesture: { kind: "draw2p", pointerId },
    };
  }

  // Select / Edit mode: 1) check 8 resize handles on the currently selected box.
  if (canEditFrame) {
    if (selectedBoxId !== null) {
      const selBox = boxes.find((b) => b.id === selectedBoxId);
      if (selBox) {
        const selRect = normalizedBoxToPixelRect(selBox, imageWidth, imageHeight);
        const hitRadius = 8 / Math.max(0.25, viewport.scale);
        const handle = hitTestResizeHandle(selRect, imgPt, hitRadius);
        if (handle) {
          return {
            kind: "start_resize",
            gesture: {
              kind: "resize",
              pointerId,
              boxId: selBox.id,
              handle,
              initialRect: selRect,
              previewRect: selRect,
              moved: false,
            },
            cursor: cursorForResizeHandle(handle),
          };
        }
      }
    }

    // 2) Interior box hit-test (supports move-drag + click-cycle through overlapping boxes).
    const hitId = hitTestBoxesWithCycle(boxes, imgPt, imageWidth, imageHeight, selectedBoxId);
    if (hitId !== null) {
      const moveTargetId =
        selectedBoxId !== null &&
        boxes.some((b) => b.id === selectedBoxId) &&
        hitTestBoxesWithCycle(
          boxes.filter((b) => b.id === selectedBoxId),
          imgPt,
          imageWidth,
          imageHeight,
          null
        ) === selectedBoxId
          ? selectedBoxId
          : hitId;

      const targetBox = boxes.find((b) => b.id === moveTargetId);
      if (targetBox) {
        const initialRect = normalizedBoxToPixelRect(targetBox, imageWidth, imageHeight);
        return {
          kind: "start_move",
          selectBoxId:
            selectedBoxId === null || moveTargetId !== selectedBoxId ? moveTargetId : null,
          gesture: {
            kind: "move",
            pointerId,
            boxId: moveTargetId,
            startImagePt: imgPt,
            initialRect,
            previewRect: initialRect,
            moved: false,
            previousSelectedId: selectedBoxId,
          },
        };
      }
    }
  }

  // 3) Blank area in Select mode: drag >= 2px pans the viewport while preserving selection;
  //    releasing without dragging clears selection.
  return {
    kind: "start_pan",
    gesture: createPanGesture(pointerId, "select_blank", canvasPt, canEditFrame),
    cursor: "grab",
    markSpacePanned: false,
  };
}

export function stepPanGestureMove(
  drag: PanDragGesture,
  canvasPt: Point2D,
  viewport: CanvasViewport
): PanMoveStepResult {
  if (drag.source === "select_blank" && !drag.moved) {
    const dist = Math.hypot(canvasPt.x - drag.startCanvasX, canvasPt.y - drag.startCanvasY);
    if (dist < SELECT_BLANK_PAN_THRESHOLD_PX) {
      return {
        drag,
        viewport,
        panned: false,
        cursor: "grab",
      };
    }
  }

  const dx = canvasPt.x - drag.lastCanvasX;
  const dy = canvasPt.y - drag.lastCanvasY;
  const didMove = drag.moved || dx !== 0 || dy !== 0;
  const nextDrag: PanDragGesture = {
    ...drag,
    lastCanvasX: canvasPt.x,
    lastCanvasY: canvasPt.y,
    moved: didMove,
  };

  if (dx === 0 && dy === 0) {
    return {
      drag: nextDrag,
      viewport,
      panned: false,
      cursor: drag.source === "select_blank" && !didMove ? "grab" : "grabbing",
    };
  }

  return {
    drag: nextDrag,
    viewport: panViewport(viewport, dx, dy),
    panned: true,
    cursor: "grabbing",
  };
}

export function shouldClearSelectionOnPanEnd(drag: PanDragGesture, cancelled: boolean): boolean {
  return !cancelled && drag.clearSelectionOnClick && !drag.moved;
}
