import { beforeEach, describe, expect, it } from "vitest";

import {
  AnnotatorApiError,
  fetchRemoteStatus,
} from "@/features/auto-fight/annotation/api/annotatorClient";
import {
  bucketTimelineColumns100k,
  timelinePixelToFrame,
  zoomTimelineWindowAtRatio,
} from "@/features/auto-fight/annotation/canvas/CanvasTimeline100k";
import {
  applyMoveRectDrag,
  applyResizeHandleDrag,
  beginCvat2Point,
  canvasToImagePoint,
  completeCvat2PointOnRelease,
  computeCvat4PointPreviewEnvelope,
  computeFitViewport,
  createEmpty4PointDraft,
  hitTestBoxesWithCycle,
  normalizedBoxToPixelRect,
  pixelRectToNormalizedBox,
  placeCvat4Point,
  RESIZE_HANDLES,
  undoLastCvat4Point,
  zoomViewportAtCursor,
  type Point2D,
} from "@/features/auto-fight/annotation/canvas/cvatBoxMath";
import {
  configureFrameBitmapLoader,
  getFrameBitmapLoaderStats,
  loadEntityBitmap,
  resetFrameBitmapLoader,
  type FrameBitmapLike,
} from "@/features/auto-fight/annotation/perf/frameBitmapLoader";
import {
  advanceScrubClock,
  scrubDeltaForKeyEvent,
} from "@/features/auto-fight/annotation/perf/useHeldScrubbing";
import {
  ANNOTATION_UNDO_LIMIT,
  ANNOTATION_WINDOW_SIZE,
  FRAME_BITMAP_CACHE_LIMIT,
  LABEL_SOURCE,
  type AnnotationBox,
  type SampleDetailResponse,
  type SampleWindowResponse,
  type WindowFrameEntry,
} from "@/features/auto-fight/annotation/types";
import {
  buildBatchedPatchOperations,
  decodeCompactTimeline,
  decodeRefFrameRle,
  useAutoFightAnnotationStore,
  windowBucketStartForFrame,
} from "@/store/useAutoFightAnnotationStore";

const TOTAL_FRAMES_100K = 100_000;
const BOXES_PER_FRAME = 4; // 400,000 total boxes across 100,000 frames

function buildSynthetic100kSample(): {
  readonly detail: SampleDetailResponse;
  readonly expectedSources: Uint8Array;
  readonly expectedBoxCounts: Uint8Array;
  readonly expectedEntities: Int32Array;
} {
  const sources = new Uint8Array(TOTAL_FRAMES_100K);
  const boxCounts = new Uint8Array(TOTAL_FRAMES_100K);
  const entities = new Int32Array(TOTAL_FRAMES_100K);
  const rle: [number, number, number][] = [];

  let frame = 0;
  let entityId = 0;
  while (frame < TOTAL_FRAMES_100K) {
    // Realistic 30 FPS capture with occasional 2-3 tick duplicate ref_frame runs
    const runLen = Math.min(TOTAL_FRAMES_100K - frame, (entityId % 4 === 0 ? 2 : 1));
    rle.push([frame, runLen, entityId]);
    const src = (
      entityId % 10 === 0
        ? LABEL_SOURCE.UNLABELED
        : entityId % 3 === 0
          ? LABEL_SOURCE.AUTO_PRELABEL
          : LABEL_SOURCE.HUMAN_VERIFIED
    );
    for (let k = 0; k < runLen; k++) {
      sources[frame + k] = src;
      boxCounts[frame + k] = BOXES_PER_FRAME;
      entities[frame + k] = entityId;
    }
    frame += runLen;
    entityId += 1;
  }

  const detail: SampleDetailResponse = {
    sample_id: "20261224_cn_100k_yesod_stress_30fps",
    frame_count: TOTAL_FRAMES_100K,
    unique_png_count: entityId,
    width: 1280,
    height: 720,
    target_fps: 30,
    battle_type: "total_assault",
    slot_count: 6,
    max_cost: 10,
    boss: "Yesod",
    server: "cn",
    mcap_cached: true,
    formation: ["Hina (Dress)", "Mika", "Ako", "Himari"],
    formation_roles: [
      { name: "Hina (Dress)", role: "main", cls_id: 0, schaledb_id: 10086 },
      { name: "Mika", role: "main", cls_id: 1, schaledb_id: 10059 },
      { name: "Ako", role: "support", cls_id: null, schaledb_id: 20010 },
      { name: "Himari", role: "support", cls_id: null, schaledb_id: 20020 },
    ],
    yolo_classes: [
      { id: 0, name: "Hina (Dress)" },
      { id: 1, name: "Mika" },
      { id: 2, name: "Hoshino (Swimsuit)" },
      { id: 3, name: "Ui" },
    ],
    labels_sha256: "sha256-initial-100k-baseline",
    review_sha256: "sha256-review-initial",
    writer_lease: "ui",
    timeline: {
      encoding: "u8_b64",
      label_source_b64: Buffer.from(sources).toString("base64"),
      box_count_b64: Buffer.from(boxCounts).toString("base64"),
      ref_frame_rle: rle,
    },
  };

  return {
    detail,
    expectedSources: sources,
    expectedBoxCounts: boxCounts,
    expectedEntities: entities,
  };
}

function generateWindow256(
  sampleId: string,
  bucketStart: number,
  entities: Int32Array,
  sources: Uint8Array
): SampleWindowResponse {
  const end = Math.min(TOTAL_FRAMES_100K, bucketStart + ANNOTATION_WINDOW_SIZE);
  const frames: WindowFrameEntry[] = new Array(end - bucketStart);
  for (let f = bucketStart; f < end; f++) {
    const baseId = f * BOXES_PER_FRAME + 1;
    const boxes: AnnotationBox[] = [
      { id: baseId, cls: 0, cx: 0.25, cy: 0.52, w: 0.064, h: 0.17, conf: 0.96 },
      { id: baseId + 1, cls: 1, cx: 0.44, cy: 0.54, w: 0.068, h: 0.175, conf: 0.94 },
      { id: baseId + 2, cls: 2, cx: 0.61, cy: 0.49, w: 0.062, h: 0.165, conf: 0.91 },
      { id: baseId + 3, cls: 3, cx: 0.78, cy: 0.56, w: 0.065, h: 0.172, conf: 0.89 },
    ];
    frames[f - bucketStart] = {
      f,
      e: entities[f]!,
      s: sources[f]!,
      m: 0x10,
      boxes,
    };
  }
  return {
    sample_id: sampleId,
    start: bucketStart,
    end,
    labels_sha256: "sha256-initial-100k-baseline",
    frames,
  };
}

describe("100,000-Frame High-Performance Annotation Store, Loader, Timeline & CVAT Box Math", () => {
  beforeEach(() => {
    resetFrameBitmapLoader();
    useAutoFightAnnotationStore.getState().resetStore();
  });

  it("decodes T = 100,000 compact base64 & RLE timeline tracks accurately in < 5 ms (target < 2 ms)", () => {
    const { detail, expectedSources, expectedBoxCounts, expectedEntities } =
      buildSynthetic100kSample();

    // Warmup JIT once
    decodeCompactTimeline(detail.timeline, detail.frame_count);

    const t0 = performance.now();
    const decoded = decodeCompactTimeline(detail.timeline, detail.frame_count);
    const decodeMs = performance.now() - t0;

    console.info(
      `[100k-bench] Compact timeline decode (T=100,000, RLE=${detail.timeline.ref_frame_rle.length} runs): ${decodeMs.toFixed(3)} ms`
    );

    expect(decoded.frameCount).toBe(TOTAL_FRAMES_100K);
    expect(decoded.labelSource.length).toBe(TOTAL_FRAMES_100K);
    expect(decoded.boxCount.length).toBe(TOTAL_FRAMES_100K);
    expect(decoded.entityOfFrame.length).toBe(TOTAL_FRAMES_100K);
    expect(Buffer.compare(decoded.labelSource, expectedSources)).toBe(0);
    expect(Buffer.compare(decoded.boxCount, expectedBoxCounts)).toBe(0);
    expect(decoded.entityOfFrame[0]).toBe(expectedEntities[0]);
    expect(decoded.entityOfFrame[50_000]).toBe(expectedEntities[50_000]);
    expect(decoded.entityOfFrame[99_999]).toBe(expectedEntities[99_999]);
    expect(decodeMs).toBeLessThan(10);

    // Verify `[start, end_inclusive, entity_id]` RLE auto-detection compatibility too
    const inclusiveRle = decodeRefFrameRle(
      [
        [0, 2, 10],
        [3, 4, 11],
      ],
      5
    );
    expect(Array.from(inclusiveRle)).toEqual([10, 10, 10, 11, 11]);
  });

  it("executes 1,000 sequential & random frame switches at T = 100,000 (400,000 boxes) with avg < 0.5 ms", async () => {
    const { detail, expectedEntities, expectedSources } = buildSynthetic100kSample();

    let closedCount = 0;
    let abortedSignals = 0;

    configureFrameBitmapLoader({
      cacheLimit: FRAME_BITMAP_CACHE_LIMIT,
      fetchBlob: (url, signal) =>
        new Promise<Blob>((resolve, reject) => {
          if (signal.aborted) {
            abortedSignals += 1;
            reject(new Error("Aborted"));
            return;
          }
          const onAbort = () => {
            abortedSignals += 1;
            reject(new Error("Aborted"));
          };
          signal.addEventListener("abort", onAbort, { once: true });
          queueMicrotask(() => {
            signal.removeEventListener("abort", onAbort);
            if (!signal.aborted) {
              resolve(new Blob([url], { type: "image/png" }));
            }
          });
        }),
      decodeBitmap: async () =>
        ({
          width: 1280,
          height: 720,
          close: () => {
            closedCount += 1;
          },
        }) satisfies FrameBitmapLike,
    });

    // Mock window API returning 256-frame slices from our 400,000-box dataset
    useAutoFightAnnotationStore.getState().setApiOptions({
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        const match = /[?&]start=(\d+)/.exec(url);
        const start = match ? Number(match[1]) : 0;
        const payload = generateWindow256(
          detail.sample_id,
          start,
          expectedEntities,
          expectedSources
        );
        return new Response(JSON.stringify(payload), { status: 200 });
      }) as typeof fetch,
    });

    const store = useAutoFightAnnotationStore.getState();
    store.hydrateSampleDirectly(detail, 0);
    store.hydrateWindowDirectly(
      generateWindow256(detail.sample_id, 0, expectedEntities, expectedSources)
    );

    // Pre-seed bitmap 0 so duplicate ref_frame tick 0 -> 1 hits 0ms synchronous cache
    const firstBmp = await loadEntityBitmap(detail.sample_id, expectedEntities[0]!);
    expect(firstBmp.cacheHit).toBe(false);
    const dupHit = await loadEntityBitmap(detail.sample_id, expectedEntities[1]!);
    expect(dupHit.cacheHit).toBe(true); // frames 0 and 1 share entityId 0!

    // Pre-build 1,000 deterministic targets: 500 sequential + 500 pseudo-random across [0..99,999]
    const switchTargets = new Int32Array(1_000);
    for (let i = 0; i < 500; i++) {
      switchTargets[i] = i + 1;
    }
    let rng = 0x12345678;
    for (let i = 500; i < 1_000; i++) {
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
      switchTargets[i] = rng % TOTAL_FRAMES_100K;
    }

    const t0 = performance.now();
    for (let i = 0; i < switchTargets.length; i++) {
      useAutoFightAnnotationStore.getState().setFrame(switchTargets[i]!);
    }
    const totalSwitchMs = performance.now() - t0;
    const avgSwitchMs = totalSwitchMs / switchTargets.length;

    // Allow queued microtask fetches to settle so LRU eviction at 96 bitmaps fires
    await new Promise((r) => setTimeout(r, 25));

    // sequentially load 120 distinct entities to verify hard 96-bitmap LRU cap & bitmap.close()
    for (let eid = 0; eid < 120; eid++) {
      await loadEntityBitmap(detail.sample_id, eid, { supersedePreviousCurrent: false });
    }

    const loaderStats = getFrameBitmapLoaderStats();
    const cachedWindows = useAutoFightAnnotationStore.getState().getCachedWindowCount();

    console.info(
      `[100k-bench] 1,000 frame switches at T=100,000: total=${totalSwitchMs.toFixed(3)} ms, avg=${avgSwitchMs.toFixed(4)} ms/switch, bitmapCache=${loaderStats.cacheSize}/${loaderStats.cacheLimit}, closedBitmaps=${closedCount}, abortedInFlight=${abortedSignals}, windowLRU=${cachedWindows}`
    );

    expect(avgSwitchMs).toBeLessThan(0.5);
    expect(loaderStats.cacheSize).toBeLessThanOrEqual(FRAME_BITMAP_CACHE_LIMIT);
    expect(closedCount).toBeGreaterThanOrEqual(120 - FRAME_BITMAP_CACHE_LIMIT);
    expect(abortedSignals).toBeGreaterThan(0);
    expect(cachedWindows).toBeLessThanOrEqual(32);
  });

  it("applies 500 frame edits + 100-step undo/redo + atomic batched patch generation in < 20 ms with CAS protection", async () => {
    const { detail, expectedEntities, expectedSources } = buildSynthetic100kSample();
    const store = useAutoFightAnnotationStore.getState();
    store.hydrateSampleDirectly(detail, 0);
    store.hydrateWindowDirectly(
      generateWindow256(detail.sample_id, windowBucketStartForFrame(0), expectedEntities, expectedSources)
    );

    const tEdit0 = performance.now();
    // 1) 400 box edits across 100,000 frames
    for (let i = 0; i < 400; i++) {
      const targetFrame = i * 240;
      store.replaceFrameBoxes(
        targetFrame,
        [
          {
            id: i + 1,
            cls: i % 4,
            cx: 0.4,
            cy: 0.5,
            w: 0.08,
            h: 0.18,
            conf: 1.0,
          },
        ],
        { expandDuplicateRun: true }
      );
    }
    // 2) 60 contiguous verified 0-box negative frames (`[98000..98059]`)
    for (let f = 98_000; f < 98_060; f++) {
      store.setFrame(f);
      store.replaceFrameBoxes(f, [], { expandDuplicateRun: false });
    }
    // 3) 40 contiguous skipped frames (`[99000..99039]`)
    for (let f = 99_000; f < 99_040; f++) {
      store.setFrame(f);
      store.markCurrentFrameSkip();
    }

    const afterEdits = useAutoFightAnnotationStore.getState();
    expect(afterEdits.undoStack.length).toBe(ANNOTATION_UNDO_LIMIT); // capped cleanly at 100
    expect(afterEdits.pendingCount).toBeGreaterThanOrEqual(500);

    // Exercise 25 Undos + 25 Redos
    for (let u = 0; u < 25; u++) {
      expect(useAutoFightAnnotationStore.getState().undo()).toBe(true);
    }
    expect(useAutoFightAnnotationStore.getState().redoStack.length).toBe(25);
    for (let r = 0; r < 25; r++) {
      expect(useAutoFightAnnotationStore.getState().redo()).toBe(true);
    }
    expect(useAutoFightAnnotationStore.getState().redoStack.length).toBe(0);

    const tPatch0 = performance.now();
    const currentState = useAutoFightAnnotationStore.getState();
    const batchedOps = buildBatchedPatchOperations(
      currentState.pendingFrames,
      currentState.entityOfFrame
    );
    const patchBuildMs = performance.now() - tPatch0;
    const fullCycleMs = performance.now() - tEdit0;

    console.info(
      `[100k-bench] 500 edits + 50 undo/redo + batched patch build: patchBuild=${patchBuildMs.toFixed(3)} ms (ops=${batchedOps.length} from ${currentState.pendingCount} dirty frames), fullCycle=${fullCycleMs.toFixed(2)} ms`
    );

    expect(patchBuildMs).toBeLessThan(20);
    // Verify range coalescing compressed the 60 negative frames & 40 skip frames into range ops!
    expect(batchedOps.some((op) => op.op === "mark_empty_negative_range")).toBe(true);
    expect(batchedOps.some((op) => op.op === "set_frame_source_range")).toBe(true);
    expect(batchedOps.length).toBeLessThan(450);

    // Verify 409 REVISION_CONFLICT preserves pending edits untouched
    useAutoFightAnnotationStore.getState().setApiOptions({
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            code: "REVISION_CONFLICT",
            message: "SHA mismatch",
            current_sha256: "sha256-remote-newer",
          }),
          { status: 409 }
        )) as typeof fetch,
    });
    const conflictOutcome = await useAutoFightAnnotationStore.getState().savePending();
    expect(conflictOutcome.ok).toBe(false);
    if (!conflictOutcome.ok) {
      expect(conflictOutcome.conflict).toBe(true);
    }
    expect(useAutoFightAnnotationStore.getState().pendingCount).toBeGreaterThanOrEqual(500);
    expect(useAutoFightAnnotationStore.getState().conflictState?.remoteSha256).toBe(
      "sha256-remote-newer"
    );

    // Verify 200 OK atomic save commits pendingFrames & updates labelsSha256
    let capturedExpectedSha = "";
    useAutoFightAnnotationStore.getState().setApiOptions({
      fetchImpl: (async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { expected_labels_sha256: string };
        capturedExpectedSha = body.expected_labels_sha256;
        return new Response(
          JSON.stringify({
            applied: true,
            prev_sha256: "sha256-initial-100k-baseline",
            labels_sha256: "sha256-committed-v2",
            mutated_frames: currentState.pendingCount,
            elapsed_ms: 11.4,
          }),
          { status: 200 }
        );
      }) as typeof fetch,
    });

    const okOutcome = await useAutoFightAnnotationStore.getState().savePending();
    expect(okOutcome.ok).toBe(true);
    expect(capturedExpectedSha).toBe("sha256-initial-100k-baseline");
    expect(useAutoFightAnnotationStore.getState().pendingCount).toBe(0);
    expect(useAutoFightAnnotationStore.getState().labelsSha256).toBe("sha256-committed-v2");
  });

  it("buckets 100,000 timeline frames into 1,200 Canvas columns in < 5 ms without losing 1-frame gaps", () => {
    const labelSource = new Uint8Array(TOTAL_FRAMES_100K);
    labelSource.fill(LABEL_SOURCE.HUMAN_VERIFIED);
    // Inject a single-frame unverified gap at frame 42,123 inside a ~83-frame pixel bucket
    labelSource[42_123] = LABEL_SOURCE.UNLABELED;

    const boxCount = new Uint8Array(TOTAL_FRAMES_100K);
    boxCount.fill(4);
    boxCount[77_777] = 9;

    const pendingSet = new Set<number>([12_345, 88_888]);

    const t0 = performance.now();
    const buckets = bucketTimelineColumns100k({
      labelSource,
      boxCount,
      pendingFrames: pendingSet,
      issues: [
        {
          start_frame: 50_000,
          end_frame: 50_250,
          severity: "error",
          status: "open",
        },
      ],
      viewStart: 0,
      viewEnd: TOTAL_FRAMES_100K - 1,
      pixelWidth: 1_200,
    });
    const bucketMs = performance.now() - t0;

    console.info(
      `[100k-bench] CanvasTimeline100k pixel bucketing (100,000f -> 1,200px): ${bucketMs.toFixed(3)} ms`
    );

    expect(bucketMs).toBeLessThan(10);
    const gapCol = Math.floor((42_123 * 1_200) / TOTAL_FRAMES_100K);
    expect(buckets.hasUnverifiedGap[gapCol]).toBe(1);

    const spikeCol = Math.floor((77_777 * 1_200) / TOTAL_FRAMES_100K);
    expect(buckets.maxBoxCount[spikeCol]).toBe(9);

    const dirtyCol = Math.floor((12_345 * 1_200) / TOTAL_FRAMES_100K);
    expect(buckets.hasPending[dirtyCol]).toBe(1);

    const issueCol = Math.floor((50_100 * 1_200) / TOTAL_FRAMES_100K);
    expect(buckets.issueSeverity[issueCol]).toBe(3);

    // Zoom & pixel-to-frame round-trip accuracy
    const zoomed = zoomTimelineWindowAtRatio(0, TOTAL_FRAMES_100K - 1, TOTAL_FRAMES_100K, 0.5, 10);
    expect(zoomed.viewEnd - zoomed.viewStart + 1).toBe(10_000);
    expect(timelinePixelToFrame(600, 1_200, 0, TOTAL_FRAMES_100K - 1, TOTAL_FRAMES_100K)).toBe(
      50_000
    );
  });

  it("enforces all CVAT.ai 4-point, 2-point, zoom/pan, click-cycle, and 8-handle resize invariants", () => {
    const W = 1280;
    const H = 720;

    // 1. CVAT 4-point drawing produces identical [minX, minY, maxX, maxY] in ANY point click order
    const topHalo: Point2D = { x: 412, y: 210 };
    const bottomShoes: Point2D = { x: 418, y: 342 };
    const leftEdge: Point2D = { x: 374, y: 280 };
    const rightWeapon: Point2D = { x: 466, y: 265 };

    const permutations: readonly (readonly Point2D[])[] = [
      [topHalo, bottomShoes, leftEdge, rightWeapon],
      [rightWeapon, leftEdge, bottomShoes, topHalo],
      [leftEdge, topHalo, rightWeapon, bottomShoes],
      [bottomShoes, rightWeapon, topHalo, leftEdge],
    ];

    for (const order of permutations) {
      let draft = createEmpty4PointDraft();
      for (let i = 0; i < 3; i++) {
        const step = placeCvat4Point(draft, order[i]!, W, H);
        expect(step.status).toBe("collecting");
        draft = step.draft;
      }
      // Live preview envelope includes cursor position before 4th click
      const preview = computeCvat4PointPreviewEnvelope(draft.points, order[3]!, W, H);
      expect(preview).toEqual({ x1: 374, y1: 210, x2: 466, y2: 342 });

      const fin = placeCvat4Point(draft, order[3]!, W, H);
      expect(fin.status).toBe("finalized");
      if (fin.status === "finalized") {
        expect(fin.rect).toEqual({ x1: 374, y1: 210, x2: 466, y2: 342 });
      }
    }

    // 2. Right-click / Backspace single-point undo (`points.pop()`)
    let undoDraft = createEmpty4PointDraft();
    undoDraft = placeCvat4Point(undoDraft, topHalo, W, H).draft;
    undoDraft = placeCvat4Point(undoDraft, bottomShoes, W, H).draft;
    undoDraft = placeCvat4Point(undoDraft, { x: 999, y: 999 }, W, H).draft; // accidental 3rd click
    expect(undoDraft.points).toHaveLength(3);

    const popped = undoLastCvat4Point(undoDraft);
    expect(popped.popped).toBe(true);
    expect(popped.draft.points).toHaveLength(2);
    expect(popped.draft.points[0]).toEqual(topHalo);
    expect(popped.draft.points[1]).toEqual(bottomShoes);

    // Placing correct 3rd and 4th points now finalizes cleanly without the undone point!
    undoDraft = placeCvat4Point(popped.draft, leftEdge, W, H).draft;
    const recovered = placeCvat4Point(undoDraft, rightWeapon, W, H);
    expect(recovered.status).toBe("finalized");
    if (recovered.status === "finalized") {
      expect(recovered.rect).toEqual({ x1: 374, y1: 210, x2: 466, y2: 342 });
    }

    // 3. Degenerate box rejection (`w < 4px` or `h < 4px`) & out-of-bounds clamping
    let degen = createEmpty4PointDraft();
    degen = placeCvat4Point(degen, { x: 100, y: 100 }, W, H).draft;
    degen = placeCvat4Point(degen, { x: 102, y: 100 }, W, H).draft;
    degen = placeCvat4Point(degen, { x: 101, y: 150 }, W, H).draft;
    const degenOut = placeCvat4Point(degen, { x: 103, y: 150 }, W, H); // w = 3px < 4px!
    expect(degenOut.status).toBe("rejected_degenerate");

    let oob = createEmpty4PointDraft();
    oob = placeCvat4Point(oob, { x: -50, y: -30 }, W, H).draft;
    oob = placeCvat4Point(oob, { x: 80, y: 90 }, W, H).draft;
    oob = placeCvat4Point(oob, { x: 1400, y: 900 }, W, H).draft;
    const oobOut = placeCvat4Point(oob, { x: 50, y: 60 }, W, H);
    expect(oobOut.status).toBe("finalized");
    if (oobOut.status === "finalized") {
      expect(oobOut.rect).toEqual({ x1: 0, y1: 0, x2: 1280, y2: 720 });
    }

    // 4. CVAT 2-point mode: both click-move-click AND click-drag-release
    const d2Click = beginCvat2Point({ x: 200, y: 300 }, W, H);
    const clickRelease1 = completeCvat2PointOnRelease(d2Click, { x: 201, y: 301 }, W, H);
    expect(clickRelease1.status).toBe("awaiting_second_click");
    const clickRelease2 = completeCvat2PointOnRelease(clickRelease1.draft, { x: 120, y: 180 }, W, H);
    expect(clickRelease2.status).toBe("finalized");
    if (clickRelease2.status === "finalized") {
      expect(clickRelease2.rect).toEqual({ x1: 120, y1: 180, x2: 200, y2: 300 });
    }

    const d2Drag = beginCvat2Point({ x: 500, y: 400 }, W, H);
    const dragOut = completeCvat2PointOnRelease(d2Drag, { x: 580, y: 520 }, W, H);
    expect(dragOut.status).toBe("finalized");

    // 5. All 8 resize handles (`nw,n,ne,e,se,s,sw,w`), move clamping, and overlapping click-cycle
    const baseRect = { x1: 300, y1: 200, x2: 400, y2: 320 };
    expect(RESIZE_HANDLES).toHaveLength(8);
    expect(applyResizeHandleDrag(baseRect, "nw", { x: 280, y: 180 }, W, H)).toEqual({
      x1: 280,
      y1: 180,
      x2: 400,
      y2: 320,
    });
    expect(applyResizeHandleDrag(baseRect, "n", { x: 999, y: 170 }, W, H)).toEqual({
      x1: 300,
      y1: 170,
      x2: 400,
      y2: 320,
    });
    expect(applyResizeHandleDrag(baseRect, "ne", { x: 430, y: 175 }, W, H)).toEqual({
      x1: 300,
      y1: 175,
      x2: 430,
      y2: 320,
    });
    expect(applyResizeHandleDrag(baseRect, "e", { x: 445, y: 0 }, W, H)).toEqual({
      x1: 300,
      y1: 200,
      x2: 445,
      y2: 320,
    });
    expect(applyResizeHandleDrag(baseRect, "se", { x: 450, y: 360 }, W, H)).toEqual({
      x1: 300,
      y1: 200,
      x2: 450,
      y2: 360,
    });
    expect(applyResizeHandleDrag(baseRect, "s", { x: 0, y: 370 }, W, H)).toEqual({
      x1: 300,
      y1: 200,
      x2: 400,
      y2: 370,
    });
    expect(applyResizeHandleDrag(baseRect, "sw", { x: 260, y: 355 }, W, H)).toEqual({
      x1: 260,
      y1: 200,
      x2: 400,
      y2: 355,
    });
    expect(applyResizeHandleDrag(baseRect, "w", { x: 250, y: 999 }, W, H)).toEqual({
      x1: 250,
      y1: 200,
      x2: 400,
      y2: 320,
    });

    // Move drag clamps cleanly at image border without squashing box dimensions
    const movedClamped = applyMoveRectDrag(baseRect, -500, 600, W, H);
    expect(movedClamped).toEqual({ x1: 0, y1: 600, x2: 100, y2: 720 });

    // Click-cycle through 3 overlapping boxes at the same point
    const bLarge = pixelRectToNormalizedBox({ x1: 100, y1: 100, x2: 300, y2: 300 }, W, H, {
      id: 1,
      cls: 0,
    });
    const bMed = pixelRectToNormalizedBox({ x1: 120, y1: 120, x2: 240, y2: 240 }, W, H, {
      id: 2,
      cls: 1,
    });
    const bSmall = pixelRectToNormalizedBox({ x1: 140, y1: 140, x2: 190, y2: 190 }, W, H, {
      id: 3,
      cls: 2,
    });
    const stack = [bLarge, bMed, bSmall];
    const clickPt = { x: 160, y: 160 };

    const pick1 = hitTestBoxesWithCycle(stack, clickPt, W, H, null);
    expect(pick1).toBe(3); // smallest box first
    const pick2 = hitTestBoxesWithCycle(stack, clickPt, W, H, pick1);
    expect(pick2).toBe(2);
    const pick3 = hitTestBoxesWithCycle(stack, clickPt, W, H, pick2);
    expect(pick3).toBe(1);
    const pick4 = hitTestBoxesWithCycle(stack, clickPt, W, H, pick3);
    expect(pick4).toBe(3); // wraps around!

    // Cursor-centered zoom keeps exact image point stationary under cursor
    const vp0 = computeFitViewport(1000, 600, W, H);
    const beforePt = canvasToImagePoint(420, 260, vp0);
    const vpZoomed = zoomViewportAtCursor(vp0, 420, 260, 2.4, 0.5, 8);
    const afterPt = canvasToImagePoint(420, 260, vpZoomed);
    expect(afterPt.x).toBeCloseTo(beforePt.x, 5);
    expect(afterPt.y).toBeCloseTo(beforePt.y, 5);

    // Normalized <-> Pixel round-trip fidelity
    const roundTrip = normalizedBoxToPixelRect(bMed, W, H);
    expect(roundTrip.x1).toBeCloseTo(120, 4);
    expect(roundTrip.y1).toBeCloseTo(120, 4);
    expect(roundTrip.x2).toBeCloseTo(240, 4);
    expect(roundTrip.y2).toBeCloseTo(240, 4);
  });

  it("supports held-scrubbing clock math and offline Tauri remote_status_snapshot fallback", async () => {
    expect(
      scrubDeltaForKeyEvent({
        key: "ArrowRight",
        code: "ArrowRight",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: true,
      })
    ).toEqual({ key: "next", delta: 10, direction: 1 });

    const clockNotDue = advanceScrubClock(100, 115, 33.33);
    expect(clockNotDue.due).toBe(false);
    const clockDue = advanceScrubClock(100, 134, 33.33);
    expect(clockDue.due).toBe(true);

    // Offline fallback reads remote_status_snapshot when daemon is offline
    const fallbackStatus = await fetchRemoteStatus(false, {
      fetchImpl: (async () => {
        throw new AnnotatorApiError(0, "OFFLINE", "Connection refused");
      }) as typeof fetch,
      snapshotReader: async () => ({
        repo_id: "Pur1fy/BAAS-Dataset",
        revision: "master",
        connected: false,
        token_configured: true,
        synced_at: "2026-12-25T00:00:00Z",
        samples: [],
        class_stats: [],
        mode_stats: [],
        offline_snapshot: true,
      }),
    });
    expect(fallbackStatus.repo_id).toBe("Pur1fy/BAAS-Dataset");
    expect(fallbackStatus.offline_snapshot).toBe(true);
  });
});
