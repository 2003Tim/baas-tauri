import { beforeEach, describe, expect, it } from "vitest";

import {
  isPresentedFrameTargetReady,
  selectPresentedFrameSnapshot,
  type PresentedFrameSnapshot,
} from "@/features/auto-fight/annotation/canvas/CvatAnnotationCanvas";
import {
  isEditableEventTarget,
  resolveAnnotationShortcutAction,
} from "@/features/auto-fight/annotation/perf/annotationShortcuts";
import {
  configureFrameBitmapLoader,
  entityBitmapKey,
  getCachedEntityBitmap,
  getFrameBitmapLoaderStats,
  loadEntityBitmap,
  resetFrameBitmapLoader,
  setPresentedBitmapKey,
  type FrameBitmapLike,
} from "@/features/auto-fight/annotation/perf/frameBitmapLoader";
import {
  collectAdjacentWindowStarts,
  collectBidirectionalEntityPrefetchTargets,
} from "@/features/auto-fight/annotation/perf/framePrefetch";
import {
  checkHeldScrubPresentation,
  isStaleQueuedScrubKeyDown,
  scrubDeltaForKeyEvent,
} from "@/features/auto-fight/annotation/perf/useHeldScrubbing";
import {
  ANNOTATION_WINDOW_SIZE,
  LABEL_SOURCE,
  type AnnotationBox,
  type SampleDetailResponse,
  type SampleWindowResponse,
  type WindowFrameEntry,
} from "@/features/auto-fight/annotation/types";
import {
  canRedoAnnotation,
  canUndoAnnotation,
  hasActiveAnnotationDraft,
  useAutoFightAnnotationStore,
} from "@/store/useAutoFightAnnotationStore";

function encodeBytesBase64(bytes: readonly number[]): string {
  return Buffer.from(Uint8Array.from(bytes)).toString("base64");
}

function buildSampleFixture(frameCount = 320): SampleDetailResponse {
  const sources = new Uint8Array(frameCount);
  const boxCounts = new Uint8Array(frameCount);
  const rle: [number, number, number][] = [];
  for (let f = 0; f < frameCount; f++) {
    sources[f] = LABEL_SOURCE.HUMAN_VERIFIED;
    boxCounts[f] = 1;
    rle.push([f, 1, f]);
  }
  return {
    sample_id: "sample_switch_undo_test",
    frame_count: frameCount,
    unique_png_count: frameCount,
    width: 1280,
    height: 720,
    target_fps: 30,
    battle_type: "total_assault",
    slot_count: 6,
    max_cost: 10,
    boss: "Yesod",
    server: "CN",
    mcap_cached: true,
    formation: ["Mika", "Hina (Dress)"],
    formation_roles: [
      { name: "Mika", role: "main", cls_id: 9, schaledb_id: 10059 },
      { name: "Hina (Dress)", role: "main", cls_id: 0, schaledb_id: 10086 },
    ],
    yolo_classes: [
      { id: 0, name: "Hina (Dress)" },
      { id: 9, name: "Mika" },
      { id: 12, name: "stu_h_bar" },
    ],
    labels_sha256: "sha256-switch-undo-fixture",
    review_sha256: "sha256-review-fixture",
    writer_lease: "ui",
    timeline: {
      encoding: "u8_b64",
      label_source_b64: encodeBytesBase64(Array.from(sources)),
      box_count_b64: encodeBytesBase64(Array.from(boxCounts)),
      ref_frame_rle: rle,
    },
  };
}

function buildWindow(sampleId: string, start: number, count: number): SampleWindowResponse {
  const frames: WindowFrameEntry[] = [];
  for (let f = start; f < start + count; f++) {
    frames.push({
      f,
      e: f,
      s: LABEL_SOURCE.HUMAN_VERIFIED,
      m: 0x10,
      boxes: [{ id: f + 1, cls: 9, cx: 0.4, cy: 0.5, w: 0.08, h: 0.16, conf: 1.0 }],
    });
  }
  return {
    sample_id: sampleId,
    start,
    end: start + count,
    labels_sha256: "sha256-switch-undo-fixture",
    frames,
  };
}

describe("Annotation 4-Point Draft Undo/Redo, Shortcuts, Atomic Presentation & Bitmap Lifecycle", () => {
  beforeEach(() => {
    resetFrameBitmapLoader();
    useAutoFightAnnotationStore.getState().resetStore();
  });

  it("supports point-by-point 4-point draft undo/redo and seamlessly transitions into frame box history", () => {
    const detail = buildSampleFixture(20);
    const store = useAutoFightAnnotationStore.getState();
    store.hydrateSampleDirectly(detail, 0);
    store.hydrateWindowDirectly(buildWindow(detail.sample_id, 0, 20));
    store.setDrawMode("4points");

    expect(canUndoAnnotation(useAutoFightAnnotationStore.getState())).toBe(false);
    expect(canRedoAnnotation(useAutoFightAnnotationStore.getState())).toBe(false);

    // 1. Place 3 points of a 4-point box
    store.placeFourPointDraftPoint({ x: 300, y: 200 });
    store.placeFourPointDraftPoint({ x: 380, y: 260 });
    store.placeFourPointDraftPoint({ x: 340, y: 340 });

    let s = useAutoFightAnnotationStore.getState();
    expect(s.fourPointDraft.points).toHaveLength(3);
    expect(hasActiveAnnotationDraft(s)).toBe(true);
    expect(canUndoAnnotation(s)).toBe(true);
    expect(canRedoAnnotation(s)).toBe(false);
    expect(s.currentBoxes).toHaveLength(1); // Not finalized yet

    // 2. Undo point #3 and point #2 via unified undo()
    expect(store.undo()).toBe(true);
    s = useAutoFightAnnotationStore.getState();
    expect(s.fourPointDraft.points).toHaveLength(2);
    expect(s.draftRedoPoints).toHaveLength(1);
    expect(canRedoAnnotation(s)).toBe(true);

    expect(store.undo()).toBe(true);
    s = useAutoFightAnnotationStore.getState();
    expect(s.fourPointDraft.points).toHaveLength(1);
    expect(s.draftRedoPoints).toHaveLength(2);

    // 3. Redo point #2 and point #3 via unified redo()
    expect(store.redo()).toBe(true);
    s = useAutoFightAnnotationStore.getState();
    expect(s.fourPointDraft.points).toEqual([
      { x: 300, y: 200 },
      { x: 380, y: 260 },
    ]);
    expect(s.draftRedoPoints).toHaveLength(1);

    expect(store.redo()).toBe(true);
    s = useAutoFightAnnotationStore.getState();
    expect(s.fourPointDraft.points).toHaveLength(3);
    expect(s.draftRedoPoints).toHaveLength(0);

    // 4. Finalize 4th point -> box committed into frame history
    const fin = store.placeFourPointDraftPoint({ x: 260, y: 270 });
    expect(fin.status).toBe("finalized");
    s = useAutoFightAnnotationStore.getState();
    expect(s.fourPointDraft.points).toHaveLength(0);
    expect(s.currentBoxes).toHaveLength(2);
    expect(s.undoStack).toHaveLength(1);

    // 5. Place 2 points of a second box, undo both points, then seamlessly undo the committed box!
    store.placeFourPointDraftPoint({ x: 500, y: 220 });
    store.placeFourPointDraftPoint({ x: 560, y: 310 });
    expect(useAutoFightAnnotationStore.getState().currentBoxes).toHaveLength(2);

    // Undo #1 pops 2nd draft point, committed box stays intact
    expect(store.undo()).toBe(true);
    expect(useAutoFightAnnotationStore.getState().fourPointDraft.points).toHaveLength(1);
    expect(useAutoFightAnnotationStore.getState().currentBoxes).toHaveLength(2);

    // Undo #2 pops 1st draft point, committed box STILL stays intact
    expect(store.undo()).toBe(true);
    expect(useAutoFightAnnotationStore.getState().fourPointDraft.points).toHaveLength(0);
    expect(useAutoFightAnnotationStore.getState().draftRedoPoints).toHaveLength(2);
    expect(useAutoFightAnnotationStore.getState().currentBoxes).toHaveLength(2);

    // Redo right here restores point #1 back onto draft
    expect(store.redo()).toBe(true);
    expect(useAutoFightAnnotationStore.getState().fourPointDraft.points).toEqual([
      { x: 500, y: 220 },
    ]);

    // Placing a new point clears the stale draftRedoPoints branch
    store.placeFourPointDraftPoint({ x: 520, y: 250 });
    expect(useAutoFightAnnotationStore.getState().draftRedoPoints).toHaveLength(0);

    // Undo both draft points, then 3rd undo crosses seamlessly into committed box history
    expect(store.undo()).toBe(true);
    expect(store.undo()).toBe(true);
    expect(store.undo()).toBe(true);

    s = useAutoFightAnnotationStore.getState();
    expect(s.currentBoxes).toHaveLength(1);
    expect(s.undoStack).toHaveLength(0);
    expect(s.redoStack).toHaveLength(1);
    expect(s.draftRedoPoints).toHaveLength(0);

    // Redo now restores the committed box cleanly
    expect(store.redo()).toBe(true);
    expect(useAutoFightAnnotationStore.getState().currentBoxes).toHaveLength(2);
  });

  it("supports 2-point draft undo/redo, keyboard nudge undo/redo, and cross-frame focus restoration", () => {
    const detail = buildSampleFixture(20);
    const store = useAutoFightAnnotationStore.getState();
    store.hydrateSampleDirectly(detail, 0);
    store.hydrateWindowDirectly(buildWindow(detail.sample_id, 0, 20));

    // 2-point draft first corner undo & redo
    store.setDrawMode("2points");
    store.beginTwoPointDraft({ x: 100, y: 120 });
    expect(canUndoAnnotation(useAutoFightAnnotationStore.getState())).toBe(true);
    expect(store.undo()).toBe(true);
    expect(useAutoFightAnnotationStore.getState().twoPointDraft.anchor).toBeNull();
    expect(canRedoAnnotation(useAutoFightAnnotationStore.getState())).toBe(true);
    expect(store.redo()).toBe(true);
    expect(useAutoFightAnnotationStore.getState().twoPointDraft.anchor).toEqual({
      x: 100,
      y: 120,
    });
    store.cancelDraft();
    expect(useAutoFightAnnotationStore.getState().draftRedoPoints).toHaveLength(0);

    // Select box on frame 0 and nudge with keyboard -> recorded in undoStack
    store.setDrawMode("select");
    store.selectBox(1);
    const beforeCx = useAutoFightAnnotationStore.getState().currentBoxes[0]!.cx;
    const nudgeRes = store.nudgeSelectedBox(10, 0);
    expect(nudgeRes.ok).toBe(true);
    expect(useAutoFightAnnotationStore.getState().currentBoxes[0]!.cx).toBeGreaterThan(beforeCx);

    // Navigate to frame 5, then undo -> automatically jumps back to focus frame 0 and restores box
    store.setFrame(5);
    expect(useAutoFightAnnotationStore.getState().frameIdx).toBe(5);
    expect(store.undo()).toBe(true);
    expect(useAutoFightAnnotationStore.getState().frameIdx).toBe(0);
    expect(useAutoFightAnnotationStore.getState().currentBoxes[0]!.cx).toBeCloseTo(beforeCx, 6);

    // Navigate to frame 7, then redo -> automatically jumps back to focus frame 0 and re-applies nudge
    store.setFrame(7);
    expect(store.redo()).toBe(true);
    expect(useAutoFightAnnotationStore.getState().frameIdx).toBe(0);
    expect(useAutoFightAnnotationStore.getState().currentBoxes[0]!.cx).toBeGreaterThan(beforeCx);
  });

  it("matches data_cleanup_ui Undo/Redo shortcuts, IME fallback, and strict editable/overlay focus guards", () => {
    const baseCtx = {
      drawMode: "4points" as const,
      writerLease: "ui" as const,
      selectedBoxId: null,
      hasActiveDraft: true,
      hasOpenOverlay: false,
    };

    const mkEvt = (overrides: Partial<Parameters<typeof resolveAnnotationShortcutAction>[0]>) => ({
      key: "",
      code: "",
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      repeat: false,
      defaultPrevented: false,
      isComposing: false,
      target: null,
      ...overrides,
    });

    // Ctrl+Z / Cmd+Z -> undo
    expect(resolveAnnotationShortcutAction(mkEvt({ key: "z", ctrlKey: true }), baseCtx)).toEqual({
      type: "undo",
    });
    expect(resolveAnnotationShortcutAction(mkEvt({ key: "Z", metaKey: true }), baseCtx)).toEqual({
      type: "undo",
    });

    // Ctrl+Shift+Z / Cmd+Shift+Z / Ctrl+Y / Cmd+Y -> redo
    expect(
      resolveAnnotationShortcutAction(mkEvt({ key: "Z", ctrlKey: true, shiftKey: true }), baseCtx)
    ).toEqual({ type: "redo" });
    expect(
      resolveAnnotationShortcutAction(mkEvt({ key: "z", metaKey: true, shiftKey: true }), baseCtx)
    ).toEqual({ type: "redo" });
    expect(resolveAnnotationShortcutAction(mkEvt({ key: "y", ctrlKey: true }), baseCtx)).toEqual({
      type: "redo",
    });
    expect(resolveAnnotationShortcutAction(mkEvt({ key: "Y", metaKey: true }), baseCtx)).toEqual({
      type: "redo",
    });

    // IME resilience (`key: "Process"` with `code: "KeyZ"` / `"KeyY"` / `"KeyA"` / `"KeyD"`)
    expect(
      resolveAnnotationShortcutAction(
        mkEvt({ key: "Process", code: "KeyZ", ctrlKey: true }),
        baseCtx
      )
    ).toEqual({ type: "undo" });
    expect(
      resolveAnnotationShortcutAction(
        mkEvt({ key: "Process", code: "KeyY", ctrlKey: true }),
        baseCtx
      )
    ).toEqual({ type: "redo" });
    expect(
      scrubDeltaForKeyEvent({
        key: "Process",
        code: "KeyD",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
      })
    ).toEqual({ key: "next", delta: 1, direction: 1 });

    // Editable target & overlay guards block ALL shortcuts
    const fakeInput = { tagName: "INPUT" } as unknown as EventTarget;
    const fakeTextarea = { tagName: "TEXTAREA" } as unknown as EventTarget;
    const fakeContentEditableChild = {
      tagName: "SPAN",
      closest: (sel: string) => (sel.includes("contenteditable") ? {} : null),
    } as unknown as EventTarget;

    expect(isEditableEventTarget(fakeInput)).toBe(true);
    expect(isEditableEventTarget(fakeTextarea)).toBe(true);
    expect(isEditableEventTarget(fakeContentEditableChild)).toBe(true);
    expect(
      resolveAnnotationShortcutAction(
        mkEvt({ key: "z", ctrlKey: true, target: fakeInput }),
        baseCtx
      )
    ).toBeNull();
    expect(
      resolveAnnotationShortcutAction(
        mkEvt({ key: "y", ctrlKey: true, target: fakeContentEditableChild }),
        baseCtx
      )
    ).toBeNull();
    expect(
      resolveAnnotationShortcutAction(mkEvt({ key: "z", ctrlKey: true }), {
        ...baseCtx,
        hasOpenOverlay: true,
      })
    ).toBeNull();
    expect(
      resolveAnnotationShortcutAction(
        mkEvt({ key: "z", ctrlKey: true, isComposing: true }),
        baseCtx
      )
    ).toBeNull();

    // Backspace pops active draft point first, otherwise deletes selected box
    expect(resolveAnnotationShortcutAction(mkEvt({ key: "Backspace" }), baseCtx)).toEqual({
      type: "undo_draft_point",
    });
    expect(
      resolveAnnotationShortcutAction(mkEvt({ key: "Backspace" }), {
        ...baseCtx,
        drawMode: "select",
        selectedBoxId: 7,
        hasActiveDraft: false,
      })
    ).toEqual({ type: "delete_selected_box" });

    // Alt+Arrow nudges selected box in select mode without colliding with A/D/ArrowLeft/ArrowRight
    expect(
      resolveAnnotationShortcutAction(mkEvt({ key: "ArrowRight", altKey: true }), {
        ...baseCtx,
        drawMode: "select",
        selectedBoxId: 7,
        hasActiveDraft: false,
      })
    ).toEqual({ type: "nudge_selected_box", dx: 1, dy: 0 });
    expect(
      resolveAnnotationShortcutAction(mkEvt({ key: "ArrowUp", altKey: true, shiftKey: true }), {
        ...baseCtx,
        drawMode: "select",
        selectedBoxId: 7,
        hasActiveDraft: false,
      })
    ).toEqual({ type: "nudge_selected_box", dx: 0, dy: -5 });
  });

  it("atomically double-buffers presented frames without blank flashes or box/image mismatch across window boundaries", () => {
    const bmp0: FrameBitmapLike = { width: 1280, height: 720 };
    const bmp256: FrameBitmapLike = { width: 1280, height: 720 };
    const boxes0: readonly AnnotationBox[] = [
      { id: 1, cls: 9, cx: 0.3, cy: 0.5, w: 0.08, h: 0.16, conf: 1 },
    ];
    const boxes256: readonly AnnotationBox[] = [
      { id: 257, cls: 0, cx: 0.7, cy: 0.4, w: 0.07, h: 0.15, conf: 1 },
    ];

    // Frame 0 ready -> presents frame 0 atomically
    const snap0 = selectPresentedFrameSnapshot(null, {
      sampleId: "s1",
      frameIdx: 0,
      entityId: 0,
      imageWidth: 1280,
      imageHeight: 720,
      bitmap: bmp0,
      bitmapKey: entityBitmapKey("s1", 0),
      expectedBitmapKey: entityBitmapKey("s1", 0),
      bitmapFailed: false,
      mcapCached: true,
      frameLoaded: true,
      boxes: boxes0,
      ghostBoxes: [],
    });
    expect(snap0?.frameIdx).toBe(0);
    expect(snap0?.bitmap).toBe(bmp0);
    expect(snap0?.boxes).toBe(boxes0);

    // Step across 256-frame boundary: bitmap not yet decoded & window not yet loaded -> HOLDS frame 0!
    const snapLoadingBoth = selectPresentedFrameSnapshot(snap0, {
      sampleId: "s1",
      frameIdx: 256,
      entityId: 256,
      imageWidth: 1280,
      imageHeight: 720,
      bitmap: null,
      bitmapKey: null,
      expectedBitmapKey: entityBitmapKey("s1", 256),
      bitmapFailed: false,
      mcapCached: true,
      frameLoaded: false,
      boxes: [],
      ghostBoxes: [],
    });
    expect(snapLoadingBoth).toBe(snap0);

    // Bitmap 256 arrives BEFORE window 256 boxes -> STILL holds frame 0 (zero empty-box flash!)
    const snapBitmapOnly = selectPresentedFrameSnapshot(snap0, {
      sampleId: "s1",
      frameIdx: 256,
      entityId: 256,
      imageWidth: 1280,
      imageHeight: 720,
      bitmap: bmp256,
      bitmapKey: entityBitmapKey("s1", 256),
      expectedBitmapKey: entityBitmapKey("s1", 256),
      bitmapFailed: false,
      mcapCached: true,
      frameLoaded: false,
      boxes: [],
      ghostBoxes: [],
    });
    expect(snapBitmapOnly).toBe(snap0);

    // Boxes 256 arrive BEFORE bitmap 256 -> STILL holds frame 0 (zero old-image + new-box mismatch!)
    const snapBoxesOnly = selectPresentedFrameSnapshot(snap0, {
      sampleId: "s1",
      frameIdx: 256,
      entityId: 256,
      imageWidth: 1280,
      imageHeight: 720,
      bitmap: null,
      bitmapKey: null,
      expectedBitmapKey: entityBitmapKey("s1", 256),
      bitmapFailed: false,
      mcapCached: true,
      frameLoaded: true,
      boxes: boxes256,
      ghostBoxes: [],
    });
    expect(snapBoxesOnly).toBe(snap0);

    // Both bitmap 256 AND boxes 256 ready -> atomically swaps to frame 256!
    const snap256 = selectPresentedFrameSnapshot(snap0, {
      sampleId: "s1",
      frameIdx: 256,
      entityId: 256,
      imageWidth: 1280,
      imageHeight: 720,
      bitmap: bmp256,
      bitmapKey: entityBitmapKey("s1", 256),
      expectedBitmapKey: entityBitmapKey("s1", 256),
      bitmapFailed: false,
      mcapCached: true,
      frameLoaded: true,
      boxes: boxes256,
      ghostBoxes: [],
    });
    expect(snap256?.frameIdx).toBe(256);
    expect(snap256?.bitmap).toBe(bmp256);
    expect(snap256?.boxes).toBe(boxes256);

    // Switching to another sample never holds old sample's snapshot
    expect(
      isPresentedFrameTargetReady({
        sampleId: "s2",
        frameIdx: 0,
        entityId: 0,
        imageWidth: 1280,
        imageHeight: 720,
        bitmap: null,
        bitmapKey: null,
        expectedBitmapKey: entityBitmapKey("s2", 0),
        bitmapFailed: false,
        mcapCached: true,
        frameLoaded: false,
        boxes: [],
        ghostBoxes: [],
      })
    ).toBe(false);
    const snapOtherSample: PresentedFrameSnapshot | null = selectPresentedFrameSnapshot(snap256, {
      sampleId: "s2",
      frameIdx: 0,
      entityId: 0,
      imageWidth: 1280,
      imageHeight: 720,
      bitmap: null,
      bitmapKey: null,
      expectedBitmapKey: entityBitmapKey("s2", 0),
      bitmapFailed: false,
      mcapCached: true,
      frameLoaded: false,
      boxes: [],
      ghostBoxes: [],
    });
    expect(snapOtherSample).toBeNull();
  });

  it("converges deterministically under out-of-order async bitmap loads, pins presented bitmaps, and closes evicted bitmaps", async () => {
    const detail = buildSampleFixture(40);
    const pendingResolvers = new Map<string, (blob: Blob) => void>();
    const closedKeys: string[] = [];

    configureFrameBitmapLoader({
      cacheLimit: 4,
      maxTotalLoads: 8,
      maxPrefetchLoads: 4,
      fetchBlob: (url, signal) =>
        new Promise<Blob>((resolve, reject) => {
          if (signal.aborted) {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
            return;
          }
          signal.addEventListener(
            "abort",
            () => {
              const err = new Error("Aborted");
              err.name = "AbortError";
              reject(err);
            },
            { once: true }
          );
          pendingResolvers.set(url, resolve);
        }),
      decodeBitmap: async (_blob, url) => ({
        width: 1280,
        height: 720,
        close: () => {
          closedKeys.push(url);
        },
      }),
    });

    const store = useAutoFightAnnotationStore.getState();
    store.hydrateSampleDirectly(detail, 0);
    store.hydrateWindowDirectly(buildWindow(detail.sample_id, 0, 40));

    // Rapid switches: 0 -> 1 -> 2 -> 3 before any previous load finishes
    store.setFrame(1);
    store.setFrame(2);
    store.setFrame(3);

    // Resolve out of order: try resolving 1, then 3, then 2
    for (const eid of [1, 3, 2]) {
      const matchingUrl = [...pendingResolvers.keys()].find((u) => u.endsWith(`/${eid}.png`));
      if (matchingUrl) {
        pendingResolvers.get(matchingUrl)!(new Blob([String(eid)]));
      }
    }
    await new Promise((r) => setTimeout(r, 10));

    // Store MUST converge strictly to frame 3 (entity 3), never overwritten by stale 1 or 2!
    const afterRace = useAutoFightAnnotationStore.getState();
    expect(afterRace.frameIdx).toBe(3);
    expect(afterRace.currentBitmapKey).toBe(entityBitmapKey(detail.sample_id, 3));
    expect(afterRace.currentBitmap).not.toBeNull();

    // Pin presented bitmap entity 3 and load 6 more bitmaps into cacheLimit=4:
    // entity 3 MUST stay alive & unclosed while LRU evicts and closes unpinned bitmaps!
    const presentedKey = entityBitmapKey(detail.sample_id, 3);
    setPresentedBitmapKey(presentedKey);

    configureFrameBitmapLoader({
      cacheLimit: 4,
      fetchBlob: async (url) => new Blob([url]),
      decodeBitmap: async (_blob, url) => ({
        width: 1280,
        height: 720,
        close: () => {
          closedKeys.push(url);
        },
      }),
    });

    for (let eid = 10; eid < 16; eid++) {
      await loadEntityBitmap(detail.sample_id, eid, { supersedePreviousCurrent: false });
    }

    expect(getCachedEntityBitmap(detail.sample_id, 3)).not.toBeNull();
    expect(closedKeys.some((u) => u.endsWith("/3.png"))).toBe(false);
    expect(getFrameBitmapLoaderStats().cacheSize).toBeLessThanOrEqual(4);
    expect(getFrameBitmapLoaderStats().closedBitmaps).toBeGreaterThanOrEqual(3);

    // Unpinning presented bitmap and closing sample closes every remaining bitmap cleanly
    setPresentedBitmapKey(null);
    store.closeSample();
    expect(getFrameBitmapLoaderStats().cacheSize).toBe(0);
    expect(closedKeys.some((u) => u.endsWith("/3.png"))).toBe(true);
  });

  it("prefetches bidirectionally even on cache hits and gates held scrubbing on frame presentation", () => {
    const entities = new Int32Array(300);
    for (let i = 0; i < 300; i++) entities[i] = i;

    // Forward travel prefetches ahead AND keeps immediate look-behind warm
    const fwd = collectBidirectionalEntityPrefetchTargets({
      entityOfFrame: entities,
      frameIdx: 50,
      frameCount: 300,
      currentEntityId: 50,
      direction: 1,
      isScrubbing: false,
      isPlaying: false,
    });
    expect(fwd).toContain(51);
    expect(fwd).toContain(52);
    expect(fwd).toContain(49);

    // Backward travel prioritizes left neighbors AND keeps immediate right neighbor warm
    const bwd = collectBidirectionalEntityPrefetchTargets({
      entityOfFrame: entities,
      frameIdx: 50,
      frameCount: 300,
      currentEntityId: 50,
      direction: -1,
      isScrubbing: false,
      isPlaying: false,
    });
    expect(bwd[0]).toBe(49);
    expect(bwd).toContain(48);
    expect(bwd).toContain(51);

    // Adjacent window prefetch fires before crossing 256-frame boundary in both directions
    expect(collectAdjacentWindowStarts(220, 600, 1, ANNOTATION_WINDOW_SIZE, 64)).toEqual([0, 256]);
    expect(collectAdjacentWindowStarts(270, 600, -1, ANNOTATION_WINDOW_SIZE, 64)).toEqual([256, 0]);

    // Presentation gating requires canvas to confirm painting target frame before advancing
    expect(checkHeldScrubPresentation(10, 9, null, true)).toEqual({
      ready: false,
      confirmedFrameIdx: null,
    });
    expect(checkHeldScrubPresentation(10, 10, null, true)).toEqual({
      ready: false,
      confirmedFrameIdx: 10,
    });
    expect(checkHeldScrubPresentation(10, 10, 10, true)).toEqual({
      ready: true,
      confirmedFrameIdx: 10,
    });

    // Stale OS-queued keydown timestamped before keyup is dropped cleanly
    expect(
      isStaleQueuedScrubKeyDown(
        { isTrusted: true, timeStamp: 1000 },
        { key: "next", delta: 1, direction: 1 },
        1050,
        { key: "next", at: 1040, eventTimeStamp: 1020 },
        null
      )
    ).toBe(true);
  });
});
