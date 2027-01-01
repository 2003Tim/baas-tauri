import { beforeEach, describe, expect, it } from "vitest";

import {
  computeFitViewport,
  imageToCanvasPoint,
  zoomViewportAtCursor,
} from "@/features/auto-fight/annotation/canvas/cvatBoxMath";
import {
  resolveCanvasPointerDownAction,
  resolveHoverCanvasState,
  resolveIdleCanvasCursor,
  shouldClearSelectionOnPanEnd,
  stepPanGestureMove,
} from "@/features/auto-fight/annotation/canvas/cvatCanvasInteraction";
import {
  INITIAL_SPACE_HOLD_STATE,
  markSpaceHoldPanned,
  resolveAnnotationShortcutAction,
  transitionSpaceKeyDown,
  transitionSpaceKeyUp,
} from "@/features/auto-fight/annotation/perf/annotationShortcuts";
import {
  LABEL_SOURCE,
  type SampleDetailResponse,
  type SampleWindowResponse,
} from "@/features/auto-fight/annotation/types";
import {
  canReviewFrame,
  useAutoFightAnnotationStore,
} from "@/store/useAutoFightAnnotationStore";

function encodeBytesBase64(bytes: readonly number[]): string {
  return Buffer.from(Uint8Array.from(bytes)).toString("base64");
}

function buildPanFixture(): {
  readonly detail: SampleDetailResponse;
  readonly windowPayload: SampleWindowResponse;
} {
  const detail: SampleDetailResponse = {
    sample_id: "sample_canvas_pan_test",
    frame_count: 10,
    unique_png_count: 10,
    width: 1280,
    height: 720,
    target_fps: 30,
    battle_type: "normal",
    slot_count: 4,
    max_cost: 10,
    boss: "Yesod",
    server: "CN",
    mcap_cached: true,
    formation: ["Mika", "Hoshino (Swimsuit)"],
    formation_roles: [
      { name: "Mika", role: "main", cls_id: 9, schaledb_id: 10059 },
      { name: "Hoshino (Swimsuit)", role: "main", cls_id: 7, schaledb_id: 10045 },
    ],
    yolo_classes: [
      { id: 7, name: "Hoshino (Swimsuit)" },
      { id: 9, name: "Mika" },
    ],
    labels_sha256: "sha256-canvas-pan-fixture",
    review_sha256: "sha256-review-pan-fixture",
    writer_lease: "ui",
    timeline: {
      encoding: "u8_b64",
      label_source_b64: encodeBytesBase64(new Array(10).fill(LABEL_SOURCE.HUMAN_VERIFIED)),
      box_count_b64: encodeBytesBase64(new Array(10).fill(2)),
      ref_frame_rle: [[0, 10, 0]],
    },
  };

  const windowPayload: SampleWindowResponse = {
    sample_id: detail.sample_id,
    start: 0,
    end: 10,
    labels_sha256: detail.labels_sha256,
    frames: [
      {
        f: 0,
        e: 0,
        s: LABEL_SOURCE.HUMAN_VERIFIED,
        m: 0x10,
        boxes: [
          // Box #1: image rect x=[384..512], y=[288..432] (1280x720)
          { id: 1, cls: 9, cx: 0.35, cy: 0.5, w: 0.1, h: 0.2, conf: 1.0 },
          // Box #2: image rect x=[768..896], y=[288..432]
          { id: 2, cls: 7, cx: 0.65, cy: 0.5, w: 0.1, h: 0.2, conf: 1.0 },
        ],
      },
    ],
  };

  return { detail, windowPayload };
}

function hydrateReadyFrame() {
  const { detail, windowPayload } = buildPanFixture();
  const store = useAutoFightAnnotationStore.getState();
  store.hydrateSampleDirectly(detail, 0);
  store.hydrateWindowDirectly(windowPayload);
  useAutoFightAnnotationStore.setState({
    currentBitmap: { width: 1280, height: 720 },
    currentBitmapKey: "entity:sample_canvas_pan_test:0",
    currentBitmapFailed: false,
  });
  return useAutoFightAnnotationStore.getState();
}

function makeSpaceEvent(
  overrides: Partial<Parameters<typeof transitionSpaceKeyDown>[1]> = {}
): Parameters<typeof transitionSpaceKeyDown>[1] {
  return {
    key: " ",
    code: "Space",
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    repeat: false,
    defaultPrevented: false,
    isComposing: false,
    target: null,
    ...overrides,
  };
}

describe("Annotation Canvas Pan, Read-Only Drag, Mid-Draft Middle Pan & Space Hold vs Tap", () => {
  beforeEach(() => {
    useAutoFightAnnotationStore.getState().resetStore();
  });

  it("pans viewport and preserves selection when left-dragging blank canvas in select mode while keeping resize/move intact", () => {
    hydrateReadyFrame();
    const store = useAutoFightAnnotationStore.getState();
    store.setDrawMode("select");
    store.selectBox(1);

    const state = useAutoFightAnnotationStore.getState();
    expect(canReviewFrame(state)).toBe(true);

    const baseViewport = zoomViewportAtCursor(
      computeFitViewport(960, 540, state.imageWidth, state.imageHeight, 18),
      480,
      270,
      2
    );

    const blankCanvasPt = imageToCanvasPoint(120, 120, baseViewport);
    const boxCenterCanvasPt = imageToCanvasPoint(0.35 * 1280, 0.5 * 720, baseViewport);
    const boxNwHandleCanvasPt = imageToCanvasPoint(0.3 * 1280, 0.4 * 720, baseViewport);

    // Hover cursors in select mode: grab on blank, move inside box, nwse-resize on NW handle.
    expect(
      resolveHoverCanvasState({
        canvasPt: blankCanvasPt,
        viewport: baseViewport,
        boxes: state.currentBoxes,
        imageWidth: state.imageWidth,
        imageHeight: state.imageHeight,
        selectedBoxId: state.selectedBoxId,
        writerLease: state.writerLease,
        drawMode: state.drawMode,
        spaceDown: false,
        targetReady: true,
      }).cursor
    ).toBe("grab");

    expect(
      resolveHoverCanvasState({
        canvasPt: boxCenterCanvasPt,
        viewport: baseViewport,
        boxes: state.currentBoxes,
        imageWidth: state.imageWidth,
        imageHeight: state.imageHeight,
        selectedBoxId: state.selectedBoxId,
        writerLease: state.writerLease,
        drawMode: state.drawMode,
        spaceDown: false,
        targetReady: true,
      }).cursor
    ).toBe("move");

    expect(
      resolveHoverCanvasState({
        canvasPt: boxNwHandleCanvasPt,
        viewport: baseViewport,
        boxes: state.currentBoxes,
        imageWidth: state.imageWidth,
        imageHeight: state.imageHeight,
        selectedBoxId: state.selectedBoxId,
        writerLease: state.writerLease,
        drawMode: state.drawMode,
        spaceDown: false,
        targetReady: true,
      }).cursor
    ).toBe("nwse-resize");

    // Existing resize handle & interior move actions stay unchanged.
    const resizePlan = resolveCanvasPointerDownAction({
      button: 0,
      pointerId: 1,
      canvasPt: boxNwHandleCanvasPt,
      viewport: baseViewport,
      boxes: state.currentBoxes,
      imageWidth: state.imageWidth,
      imageHeight: state.imageHeight,
      selectedBoxId: state.selectedBoxId,
      drawMode: "select",
      writerLease: "ui",
      spaceDown: false,
      canEditFrame: true,
      awaitingTwoPointSecondClick: false,
    });
    expect(resizePlan.kind).toBe("start_resize");

    const movePlan = resolveCanvasPointerDownAction({
      button: 0,
      pointerId: 2,
      canvasPt: boxCenterCanvasPt,
      viewport: baseViewport,
      boxes: state.currentBoxes,
      imageWidth: state.imageWidth,
      imageHeight: state.imageHeight,
      selectedBoxId: state.selectedBoxId,
      drawMode: "select",
      writerLease: "ui",
      spaceDown: false,
      canEditFrame: true,
      awaitingTwoPointSecondClick: false,
    });
    expect(movePlan.kind).toBe("start_move");

    // Blank left-drag: enters select_blank pan gesture with clearSelectionOnClick=true.
    const blankDown = resolveCanvasPointerDownAction({
      button: 0,
      pointerId: 3,
      canvasPt: blankCanvasPt,
      viewport: baseViewport,
      boxes: state.currentBoxes,
      imageWidth: state.imageWidth,
      imageHeight: state.imageHeight,
      selectedBoxId: state.selectedBoxId,
      drawMode: "select",
      writerLease: "ui",
      spaceDown: false,
      canEditFrame: true,
      awaitingTwoPointSecondClick: false,
    });
    expect(blankDown.kind).toBe("start_pan");
    if (blankDown.kind !== "start_pan") return;
    expect(blankDown.gesture.source).toBe("select_blank");
    expect(blankDown.gesture.clearSelectionOnClick).toBe(true);
    expect(blankDown.cursor).toBe("grab");

    // Sub-threshold movement (< 2px) does not pan yet.
    const stepTiny = stepPanGestureMove(
      blankDown.gesture,
      { x: blankCanvasPt.x + 1, y: blankCanvasPt.y + 0.5 },
      baseViewport
    );
    expect(stepTiny.panned).toBe(false);
    expect(stepTiny.drag.moved).toBe(false);
    expect(stepTiny.viewport).toEqual(baseViewport);
    expect(stepTiny.cursor).toBe("grab");

    // Crossing >= 2px pans immediately from initial press point and switches cursor to grabbing.
    const stepDrag1 = stepPanGestureMove(
      stepTiny.drag,
      { x: blankCanvasPt.x + 42, y: blankCanvasPt.y - 26 },
      stepTiny.viewport
    );
    expect(stepDrag1.panned).toBe(true);
    expect(stepDrag1.drag.moved).toBe(true);
    expect(stepDrag1.cursor).toBe("grabbing");
    expect(stepDrag1.viewport.panX).toBeCloseTo(baseViewport.panX + 42, 6);
    expect(stepDrag1.viewport.panY).toBeCloseTo(baseViewport.panY - 26, 6);

    const stepDrag2 = stepPanGestureMove(
      stepDrag1.drag,
      { x: blankCanvasPt.x + 60, y: blankCanvasPt.y - 16 },
      stepDrag1.viewport
    );
    expect(stepDrag2.panned).toBe(true);
    expect(stepDrag2.viewport.panX).toBeCloseTo(baseViewport.panX + 60, 6);
    expect(stepDrag2.viewport.panY).toBeCloseTo(baseViewport.panY - 16, 6);

    // Releasing after panning preserves the selected box.
    expect(shouldClearSelectionOnPanEnd(stepDrag2.drag, false)).toBe(false);
    expect(useAutoFightAnnotationStore.getState().selectedBoxId).toBe(1);
  });

  it("clears selection without panning on a light blank-area click (< 2px) in select mode", () => {
    hydrateReadyFrame();
    const store = useAutoFightAnnotationStore.getState();
    store.setDrawMode("select");
    store.selectBox(1);

    const state = useAutoFightAnnotationStore.getState();
    const viewport = computeFitViewport(960, 540, state.imageWidth, state.imageHeight, 18);
    const blankPt = imageToCanvasPoint(100, 100, viewport);

    const down = resolveCanvasPointerDownAction({
      button: 0,
      pointerId: 11,
      canvasPt: blankPt,
      viewport,
      boxes: state.currentBoxes,
      imageWidth: state.imageWidth,
      imageHeight: state.imageHeight,
      selectedBoxId: state.selectedBoxId,
      drawMode: "select",
      writerLease: "ui",
      spaceDown: false,
      canEditFrame: true,
      awaitingTwoPointSecondClick: false,
    });
    expect(down.kind).toBe("start_pan");
    if (down.kind !== "start_pan") return;

    const jitter = stepPanGestureMove(
      down.gesture,
      { x: blankPt.x + 1.2, y: blankPt.y - 0.8 },
      viewport
    );
    expect(jitter.panned).toBe(false);
    expect(jitter.drag.moved).toBe(false);
    expect(jitter.viewport).toEqual(viewport);

    // Pointer cancel does not clear selection, while normal release clears selection.
    expect(shouldClearSelectionOnPanEnd(jitter.drag, true)).toBe(false);
    expect(shouldClearSelectionOnPanEnd(jitter.drag, false)).toBe(true);

    if (shouldClearSelectionOnPanEnd(jitter.drag, false)) {
      useAutoFightAnnotationStore.getState().selectBox(null);
    }
    expect(useAutoFightAnnotationStore.getState().selectedBoxId).toBeNull();
  });

  it("allows left-drag viewport pan in read-only mode (writerLease !== ui) across all draw modes with grab/grabbing cursor and zero box mutations", () => {
    hydrateReadyFrame();
    useAutoFightAnnotationStore.setState({ writerLease: "mcp", selectedBoxId: 1 });
    const initialState = useAutoFightAnnotationStore.getState();
    const viewport = computeFitViewport(960, 540, initialState.imageWidth, initialState.imageHeight, 18);
    const boxCenterPt = imageToCanvasPoint(0.35 * 1280, 0.5 * 720, viewport);

    for (const mode of ["select", "4points", "2points"] as const) {
      expect(resolveIdleCanvasCursor("mcp", mode, false)).toBe("grab");
      expect(
        resolveHoverCanvasState({
          canvasPt: boxCenterPt,
          viewport,
          boxes: initialState.currentBoxes,
          imageWidth: initialState.imageWidth,
          imageHeight: initialState.imageHeight,
          selectedBoxId: initialState.selectedBoxId,
          writerLease: "mcp",
          drawMode: mode,
          spaceDown: false,
          targetReady: true,
        }).cursor
      ).toBe("grab");

      // Pressing left button even directly over a box starts read-only pan, never edit/draw.
      const down = resolveCanvasPointerDownAction({
        button: 0,
        pointerId: 21,
        canvasPt: boxCenterPt,
        viewport,
        boxes: initialState.currentBoxes,
        imageWidth: initialState.imageWidth,
        imageHeight: initialState.imageHeight,
        selectedBoxId: initialState.selectedBoxId,
        drawMode: mode,
        writerLease: "mcp",
        spaceDown: false,
        canEditFrame: false,
        awaitingTwoPointSecondClick: false,
      });
      expect(down.kind).toBe("start_pan");
      if (down.kind !== "start_pan") continue;
      expect(down.gesture.source).toBe("readonly");
      expect(down.gesture.clearSelectionOnClick).toBe(false);
      expect(down.cursor).toBe("grabbing");

      const dragged = stepPanGestureMove(
        down.gesture,
        { x: boxCenterPt.x - 55, y: boxCenterPt.y + 35 },
        viewport
      );
      expect(dragged.panned).toBe(true);
      expect(dragged.cursor).toBe("grabbing");
      expect(dragged.viewport.panX).toBeCloseTo(viewport.panX - 55, 6);
      expect(dragged.viewport.panY).toBeCloseTo(viewport.panY + 35, 6);
      expect(shouldClearSelectionOnPanEnd(dragged.drag, false)).toBe(false);

      // Right click is also ignored in read-only mode.
      const rightClick = resolveCanvasPointerDownAction({
        button: 2,
        pointerId: 22,
        canvasPt: boxCenterPt,
        viewport,
        boxes: initialState.currentBoxes,
        imageWidth: initialState.imageWidth,
        imageHeight: initialState.imageHeight,
        selectedBoxId: initialState.selectedBoxId,
        drawMode: mode,
        writerLease: "mcp",
        spaceDown: false,
        canEditFrame: false,
        awaitingTwoPointSecondClick: false,
      });
      expect(rightClick.kind).toBe("ignore");
    }

    const afterState = useAutoFightAnnotationStore.getState();
    expect(afterState.currentBoxes).toEqual(initialState.currentBoxes);
    expect(afterState.pendingCount).toBe(0);
    expect(afterState.selectedBoxId).toBe(1);
    expect(afterState.fourPointDraft.points).toHaveLength(0);
    expect(afterState.twoPointDraft.anchor).toBeNull();
  });

  it("preserves in-progress 4-point and 2-point draft points during middle-button viewport panning", () => {
    hydrateReadyFrame();
    const store = useAutoFightAnnotationStore.getState();
    store.setDrawMode("4points");

    // Place 2 of 4 points.
    store.placeFourPointDraftPoint({ x: 200, y: 150 });
    store.placeFourPointDraftPoint({ x: 300, y: 220 });
    expect(useAutoFightAnnotationStore.getState().fourPointDraft.points).toHaveLength(2);

    const state4p = useAutoFightAnnotationStore.getState();
    const vp0 = computeFitViewport(960, 540, state4p.imageWidth, state4p.imageHeight, 18);

    // Middle-button pan mid-draft.
    const midDown = resolveCanvasPointerDownAction({
      button: 1,
      pointerId: 31,
      canvasPt: { x: 400, y: 250 },
      viewport: vp0,
      boxes: state4p.currentBoxes,
      imageWidth: state4p.imageWidth,
      imageHeight: state4p.imageHeight,
      selectedBoxId: null,
      drawMode: "4points",
      writerLease: "ui",
      spaceDown: false,
      canEditFrame: true,
      awaitingTwoPointSecondClick: false,
    });
    expect(midDown.kind).toBe("start_pan");
    if (midDown.kind !== "start_pan") return;
    expect(midDown.gesture.source).toBe("middle");
    expect(midDown.cursor).toBe("grabbing");

    const panned = stepPanGestureMove(midDown.gesture, { x: 480, y: 290 }, vp0);
    expect(panned.panned).toBe(true);
    expect(panned.viewport.panX).toBeCloseTo(vp0.panX + 80, 6);
    expect(panned.viewport.panY).toBeCloseTo(vp0.panY + 40, 6);

    // Both draft points remain intact after middle-drag panning.
    expect(useAutoFightAnnotationStore.getState().fourPointDraft.points).toEqual([
      { x: 200, y: 150 },
      { x: 300, y: 220 },
    ]);

    // Placing 3rd and 4th points on the panned viewport finalizes the box cleanly.
    const p3Canvas = imageToCanvasPoint(250, 120, panned.viewport);
    const p4Canvas = imageToCanvasPoint(260, 280, panned.viewport);
    const plan3 = resolveCanvasPointerDownAction({
      button: 0,
      pointerId: 32,
      canvasPt: p3Canvas,
      viewport: panned.viewport,
      boxes: useAutoFightAnnotationStore.getState().currentBoxes,
      imageWidth: state4p.imageWidth,
      imageHeight: state4p.imageHeight,
      selectedBoxId: null,
      drawMode: "4points",
      writerLease: "ui",
      spaceDown: false,
      canEditFrame: true,
      awaitingTwoPointSecondClick: false,
    });
    expect(plan3.kind).toBe("place_4point");
    if (plan3.kind === "place_4point") {
      useAutoFightAnnotationStore.getState().placeFourPointDraftPoint(plan3.imagePt);
    }

    const plan4 = resolveCanvasPointerDownAction({
      button: 0,
      pointerId: 33,
      canvasPt: p4Canvas,
      viewport: panned.viewport,
      boxes: useAutoFightAnnotationStore.getState().currentBoxes,
      imageWidth: state4p.imageWidth,
      imageHeight: state4p.imageHeight,
      selectedBoxId: null,
      drawMode: "4points",
      writerLease: "ui",
      spaceDown: false,
      canEditFrame: true,
      awaitingTwoPointSecondClick: false,
    });
    expect(plan4.kind).toBe("place_4point");
    if (plan4.kind === "place_4point") {
      const outcome = useAutoFightAnnotationStore.getState().placeFourPointDraftPoint(plan4.imagePt);
      expect(outcome.status).toBe("finalized");
    }
    expect(useAutoFightAnnotationStore.getState().currentBoxes).toHaveLength(3);

    // Middle-button pan also preserves 2-point awaitingSecondClick draft anchor.
    useAutoFightAnnotationStore.getState().setDrawMode("2points");
    useAutoFightAnnotationStore.getState().beginTwoPointDraft({ x: 500, y: 300 });
    useAutoFightAnnotationStore.getState().completeTwoPointDraftOnRelease({ x: 501, y: 300 });
    expect(useAutoFightAnnotationStore.getState().twoPointDraft.awaitingSecondClick).toBe(true);

    const mid2p = resolveCanvasPointerDownAction({
      button: 1,
      pointerId: 34,
      canvasPt: { x: 300, y: 200 },
      viewport: panned.viewport,
      boxes: useAutoFightAnnotationStore.getState().currentBoxes,
      imageWidth: state4p.imageWidth,
      imageHeight: state4p.imageHeight,
      selectedBoxId: null,
      drawMode: "2points",
      writerLease: "ui",
      spaceDown: false,
      canEditFrame: true,
      awaitingTwoPointSecondClick: true,
    });
    expect(mid2p.kind).toBe("start_pan");
    expect(useAutoFightAnnotationStore.getState().twoPointDraft.anchor).toEqual({ x: 500, y: 300 });
  });

  it("toggles playback on single Space tap (keyup) while suppressing playback after Space+left-drag pan and honoring focus/overlay guards", () => {
    hydrateReadyFrame();
    const store = useAutoFightAnnotationStore.getState();
    expect(store.isPlaying).toBe(false);

    // 1. Existing pure shortcut resolver stays backward compatible for Space.
    const shortcutCtx = {
      drawMode: "select" as const,
      writerLease: "ui" as const,
      selectedBoxId: null,
      hasActiveDraft: false,
      hasOpenOverlay: false,
    };
    expect(resolveAnnotationShortcutAction(makeSpaceEvent(), shortcutCtx)).toEqual({
      type: "toggle_playback",
    });
    expect(resolveAnnotationShortcutAction(makeSpaceEvent({ repeat: true }), shortcutCtx)).toBeNull();

    // 2. Single tap Space: keydown arms hold (no immediate playback!), keyup toggles playback.
    let spaceState = INITIAL_SPACE_HOLD_STATE;
    const tapDown = transitionSpaceKeyDown(spaceState, makeSpaceEvent(), { hasOpenOverlay: false });
    spaceState = tapDown.state;
    expect(tapDown.consumeEvent).toBe(true);
    expect(tapDown.spaceHeldChanged).toBe(true);
    expect(spaceState).toEqual({ held: true, panned: false });
    expect(resolveIdleCanvasCursor("ui", "4points", spaceState.held)).toBe("grab");
    expect(useAutoFightAnnotationStore.getState().isPlaying).toBe(false);

    // Repeated keydown while held consumes scroll without toggling playback.
    const tapRepeat = transitionSpaceKeyDown(spaceState, makeSpaceEvent({ repeat: true }), {
      hasOpenOverlay: false,
    });
    spaceState = tapRepeat.state;
    expect(tapRepeat.consumeEvent).toBe(true);
    expect(tapRepeat.spaceHeldChanged).toBe(false);
    expect(useAutoFightAnnotationStore.getState().isPlaying).toBe(false);

    // Keyup with panned=false toggles playback ON.
    const tapUp = transitionSpaceKeyUp(spaceState, makeSpaceEvent(), { hasOpenOverlay: false });
    spaceState = tapUp.state;
    expect(tapUp.consumeEvent).toBe(true);
    expect(tapUp.shouldTogglePlayback).toBe(true);
    expect(spaceState).toEqual(INITIAL_SPACE_HOLD_STATE);
    if (tapUp.shouldTogglePlayback) {
      useAutoFightAnnotationStore.getState().togglePlayback();
    }
    expect(useAutoFightAnnotationStore.getState().isPlaying).toBe(true);

    // Second tap toggles playback back OFF.
    const tap2Down = transitionSpaceKeyDown(spaceState, makeSpaceEvent(), { hasOpenOverlay: false });
    const tap2Up = transitionSpaceKeyUp(tap2Down.state, makeSpaceEvent(), { hasOpenOverlay: false });
    expect(tap2Up.shouldTogglePlayback).toBe(true);
    useAutoFightAnnotationStore.getState().togglePlayback();
    expect(useAutoFightAnnotationStore.getState().isPlaying).toBe(false);

    // 3. Space + Left Drag over a box in select mode pans canvas and does NOT toggle playback on keyup.
    const s = useAutoFightAnnotationStore.getState();
    const vp0 = computeFitViewport(960, 540, s.imageWidth, s.imageHeight, 18);
    const boxPt = imageToCanvasPoint(0.35 * 1280, 0.5 * 720, vp0);

    const holdDown = transitionSpaceKeyDown(INITIAL_SPACE_HOLD_STATE, makeSpaceEvent(), {
      hasOpenOverlay: false,
    });
    spaceState = holdDown.state;
    expect(spaceState).toEqual({ held: true, panned: false });

    const spacePanDown = resolveCanvasPointerDownAction({
      button: 0,
      pointerId: 41,
      canvasPt: boxPt,
      viewport: vp0,
      boxes: s.currentBoxes,
      imageWidth: s.imageWidth,
      imageHeight: s.imageHeight,
      selectedBoxId: 1,
      drawMode: "select",
      writerLease: "ui",
      spaceDown: spaceState.held,
      canEditFrame: true,
      awaitingTwoPointSecondClick: false,
    });
    expect(spacePanDown.kind).toBe("start_pan");
    if (spacePanDown.kind !== "start_pan") return;
    expect(spacePanDown.gesture.source).toBe("space");
    expect(spacePanDown.markSpacePanned).toBe(true);
    expect(spacePanDown.cursor).toBe("grabbing");

    spaceState = markSpaceHoldPanned(spaceState);
    expect(spaceState).toEqual({ held: true, panned: true });

    const spaceDragged = stepPanGestureMove(
      spacePanDown.gesture,
      { x: boxPt.x + 70, y: boxPt.y - 30 },
      vp0
    );
    expect(spaceDragged.panned).toBe(true);
    expect(spaceDragged.viewport.panX).toBeCloseTo(vp0.panX + 70, 6);
    expect(spaceDragged.viewport.panY).toBeCloseTo(vp0.panY - 30, 6);

    // Releasing Space after panning MUST NOT toggle playback (even if released before pointerup).
    const holdUp = transitionSpaceKeyUp(spaceState, makeSpaceEvent(), { hasOpenOverlay: false });
    expect(holdUp.consumeEvent).toBe(true);
    expect(holdUp.shouldTogglePlayback).toBe(false);
    expect(holdUp.state).toEqual(INITIAL_SPACE_HOLD_STATE);
    expect(useAutoFightAnnotationStore.getState().isPlaying).toBe(false);

    // 4. Input / overlay / modifier focus guards block Space hold and keyup playback toggle.
    const fakeInput = { tagName: "INPUT" } as unknown as EventTarget;
    const blockedInput = transitionSpaceKeyDown(
      INITIAL_SPACE_HOLD_STATE,
      makeSpaceEvent({ target: fakeInput }),
      { hasOpenOverlay: false }
    );
    expect(blockedInput.consumeEvent).toBe(false);
    expect(blockedInput.state.held).toBe(false);
    expect(
      transitionSpaceKeyUp(blockedInput.state, makeSpaceEvent({ target: fakeInput }), {
        hasOpenOverlay: false,
      }).shouldTogglePlayback
    ).toBe(false);

    const blockedOverlay = transitionSpaceKeyDown(INITIAL_SPACE_HOLD_STATE, makeSpaceEvent(), {
      hasOpenOverlay: true,
    });
    expect(blockedOverlay.consumeEvent).toBe(false);
    expect(blockedOverlay.state.held).toBe(false);

    // If an overlay opens after Space was pressed, keyup resets hold without toggling playback.
    const armedBeforeOverlay = transitionSpaceKeyDown(INITIAL_SPACE_HOLD_STATE, makeSpaceEvent(), {
      hasOpenOverlay: false,
    }).state;
    const upDuringOverlay = transitionSpaceKeyUp(armedBeforeOverlay, makeSpaceEvent(), {
      hasOpenOverlay: true,
    });
    expect(upDuringOverlay.shouldTogglePlayback).toBe(false);
    expect(upDuringOverlay.state).toEqual(INITIAL_SPACE_HOLD_STATE);
  });
});
