import { create } from "zustand";

import {
  AnnotatorApiError,
  connectAnnotatorWebSocket,
  fetchAnnotatorHealth,
  fetchDatasetOverview,
  fetchRemoteStatus,
  fetchSampleDetail,
  fetchSampleReview,
  fetchSampleWindow,
  mutateSampleReview,
  patchSampleLabels,
  registerYoloClass,
  setAnnotatorBaseUrl,
  setBattleRoot,
  setSampleWriterLease,
  type AnnotatorRequestOptions,
  type AnnotatorWsConnection,
} from "@/features/auto-fight/annotation/api/annotatorClient";
import {
  applyMoveRectDrag,
  beginCvat2Point,
  clamp,
  completeCvat2PointOnRelease,
  createEmpty2PointDraft,
  createEmpty4PointDraft,
  isNonDegenerateRect,
  normalizePixelRect,
  normalizedBoxToPixelRect,
  pixelRectToNormalizedBox,
  placeCvat4Point,
  type Cvat2PointDraft,
  type Cvat2PointOutcome,
  type Cvat4PointDraft,
  type Cvat4PointPlacementOutcome,
} from "@/features/auto-fight/annotation/canvas/cvatBoxMath";
import {
  clearFrameBitmapCache,
  entityBitmapKey,
  frameBitmapKey,
  getCachedEntityBitmap,
  getCachedFrameBitmap,
  isBitmapLoadAbortError,
  loadEntityBitmap,
  loadFrameFallbackBitmap,
  prefetchEntityBitmap,
  prefetchFrameFallbackBitmap,
  setPresentedBitmapKey,
  supersedeFrameBitmapLoadsExcept,
  trimFrameBitmapCacheForSample,
  type FrameBitmapLike,
} from "@/features/auto-fight/annotation/perf/frameBitmapLoader";
import {
  collectAdjacentWindowStarts,
  collectBidirectionalEntityPrefetchTargets,
} from "@/features/auto-fight/annotation/perf/framePrefetch";
import {
  ANNOTATION_UNDO_LIMIT,
  ANNOTATION_WINDOW_SIZE,
  DEFAULT_ANNOTATOR_HTTP_BASE,
  LABEL_SOURCE,
  MAX_CACHED_WINDOWS,
  STU_H_BAR_CLASS_NAME,
  VALID_MASK,
  type AiReviewIssue,
  type AiReviewReport,
  type AnnotationBox,
  type AnnotationRevisionConflict,
  type AnnotatorHealthResponse,
  type AnnotatorWsEvent,
  type CompactTimelinePayload,
  type CvatDrawMode,
  type DatasetOverviewResponse,
  type DecodedTimelineColumns,
  type FormationRoleEntry,
  type FrameSourceCounts,
  type GhostProposalBox,
  type LabelSourceCode,
  type PatchBoxInput,
  type PatchLabelsResponse,
  type PendingFrameEdit,
  type PixelRect,
  type Point2D,
  type RemoteStatusResponse,
  type SampleDetailResponse,
  type SampleWindowResponse,
  type SyncPullSampleProgress,
  type TypedLabelOperation,
  type WindowFrameEntry,
  type WriterLease,
  type YoloClassEntry,
} from "@/features/auto-fight/annotation/types";

const EMPTY_BOXES: readonly AnnotationBox[] = Object.freeze([]);
const EMPTY_UINT8 = new Uint8Array(0);
const EMPTY_INT32 = new Int32Array(0);
const EMPTY_4P_DRAFT: Cvat4PointDraft = Object.freeze({ points: Object.freeze([]) });
const EMPTY_2P_DRAFT: Cvat2PointDraft = Object.freeze({
  anchor: null,
  awaitingSecondClick: false,
});
const EMPTY_POINTS: readonly Point2D[] = Object.freeze([]);
const BITMAP_RETRY_DELAY_MS = 180;

// Precomputed 256-entry Base64 lookup table for < 0.3ms pure-JS decoding of 100,000 bytes.
const BASE64_LUT = (() => {
  const lut = new Int16Array(256);
  lut.fill(-1);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let i = 0; i < alphabet.length; i++) {
    lut[alphabet.charCodeAt(i)] = i;
  }
  lut["-".charCodeAt(0)] = 62;
  lut["_".charCodeAt(0)] = 63;
  return lut;
})();

export function decodeBase64ToUint8Array(b64: string, expectedLength?: number): Uint8Array {
  if (!b64) {
    return new Uint8Array(expectedLength ?? 0);
  }

  if (typeof Buffer !== "undefined") {
    const buf = Buffer.from(b64, "base64");
    if (typeof expectedLength === "number" && expectedLength >= 0) {
      const out = new Uint8Array(expectedLength);
      out.set(buf.subarray(0, expectedLength));
      return out;
    }
    return new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  }

  let cleanLen = b64.length;
  while (
    cleanLen > 0 &&
    (b64.charCodeAt(cleanLen - 1) === 61 || b64.charCodeAt(cleanLen - 1) <= 32)
  ) {
    cleanLen -= 1;
  }
  const estimatedBytes = Math.floor((cleanLen * 3) / 4);
  const outLen =
    typeof expectedLength === "number" && expectedLength >= 0 ? expectedLength : estimatedBytes;
  const out = new Uint8Array(outLen);

  let acc = 0;
  let bits = 0;
  let writeIdx = 0;
  for (let i = 0; i < cleanLen && writeIdx < outLen; i++) {
    const code = b64.charCodeAt(i);
    if (code > 255) continue;
    const val = BASE64_LUT[code]!;
    if (val < 0) continue;
    acc = (acc << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[writeIdx++] = (acc >> bits) & 0xff;
    }
  }
  return out;
}

/**
 * Decodes `ref_frame_rle` into `Int32Array(frameCount)` in `< 0.3 ms` for `T = 100,000`.
 * Primary format (`@ms-dataset` #19): `[start_frame, run_length, entity_id][]` (`run_length >= 1`).
 * Also auto-detects `[start_frame, end_frame_inclusive, entity_id][]` seamlessly.
 */
export function decodeRefFrameRle(
  rle: readonly (readonly [number, number, number])[],
  frameCount: number
): Int32Array {
  const safeCount = Math.max(0, Math.floor(frameCount));
  const out = new Int32Array(safeCount);
  if (safeCount === 0) return out;

  if (!rle || rle.length === 0) {
    for (let i = 0; i < safeCount; i++) out[i] = i;
    return out;
  }

  // Detect `[start, count, entityId]` vs `[start, endInclusive, entityId]` in O(1):
  let isEndInclusive = false;
  const first = rle[0]!;
  if (first[1] === 0) {
    isEndInclusive = true;
  } else if (rle.length >= 2) {
    const second = rle[1]!;
    if (first[0] + first[1] !== second[0] && first[1] + 1 === second[0]) {
      isEndInclusive = true;
    }
  } else if (safeCount > 1 && first[0] === 0 && first[1] === safeCount - 1) {
    isEndInclusive = true;
  }

  out.fill(-1);
  for (let i = 0; i < rle.length; i++) {
    const tuple = rle[i]!;
    const start = Math.max(0, tuple[0]);
    const endExclusive = isEndInclusive
      ? Math.min(safeCount, tuple[1] + 1)
      : Math.min(safeCount, tuple[0] + tuple[1]);
    if (endExclusive > start) {
      out.fill(tuple[2], start, endExclusive);
    }
  }
  return out;
}

export function decodeCompactTimeline(
  timeline: CompactTimelinePayload,
  frameCount: number
): DecodedTimelineColumns {
  const safeCount = Math.max(0, Math.floor(frameCount));
  const labelSource = decodeBase64ToUint8Array(timeline.label_source_b64, safeCount);
  const boxCount = decodeBase64ToUint8Array(timeline.box_count_b64, safeCount);
  const entityOfFrame = decodeRefFrameRle(timeline.ref_frame_rle, safeCount);
  return {
    frameCount: safeCount,
    labelSource,
    boxCount,
    entityOfFrame,
  };
}

export function computeFrameSourceCounts(labelSource: Uint8Array): FrameSourceCounts {
  let c0 = 0;
  let c1 = 0;
  let c2 = 0;
  let c3 = 0;
  for (let i = 0; i < labelSource.length; i++) {
    const s = labelSource[i]!;
    if (s === 2) c2 += 1;
    else if (s === 1) c1 += 1;
    else if (s === 3) c3 += 1;
    else c0 += 1;
  }
  return {
    unlabeled: c0,
    prelabeled: c1,
    verified: c2,
    skipped: c3,
  };
}

export function windowBucketStartForFrame(
  frameIdx: number,
  windowSize: number = ANNOTATION_WINDOW_SIZE
): number {
  const safeIdx = Math.max(0, Math.floor(frameIdx));
  return Math.floor(safeIdx / windowSize) * windowSize;
}

export function findDuplicateEntityRun(
  entityOfFrame: Int32Array,
  frameIdx: number
): readonly [number, number] {
  const n = entityOfFrame.length;
  if (frameIdx < 0 || frameIdx >= n) return [frameIdx, frameIdx];
  const entityId = entityOfFrame[frameIdx]!;
  if (entityId < 0) return [frameIdx, frameIdx];
  let start = frameIdx;
  while (start > 0 && entityOfFrame[start - 1] === entityId) {
    start -= 1;
  }
  let end = frameIdx;
  while (end + 1 < n && entityOfFrame[end + 1] === entityId) {
    end += 1;
  }
  return [start, end];
}

function areBoxArraysEqual(a: readonly AnnotationBox[], b: readonly AnnotationBox[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (
      x.cls !== y.cls ||
      Math.abs(x.cx - y.cx) > 1e-6 ||
      Math.abs(x.cy - y.cy) > 1e-6 ||
      Math.abs(x.w - y.w) > 1e-6 ||
      Math.abs(x.h - y.h) > 1e-6
    ) {
      return false;
    }
  }
  return true;
}

function toPatchBoxes(boxes: readonly AnnotationBox[]): PatchBoxInput[] {
  const out = new Array<PatchBoxInput>(boxes.length);
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i]!;
    out[i] = {
      cls_id: b.cls,
      cls: b.cls,
      cx: b.cx,
      cy: b.cy,
      w: b.w,
      h: b.h,
      conf: b.conf,
    };
  }
  return out;
}

/**
 * Compiles `pendingFrames` into a minimal atomic `TypedLabelOperation[]` batch in `< 2 ms` for 500 edits.
 */
export function buildBatchedPatchOperations(
  pendingFrames: ReadonlyMap<number, PendingFrameEdit>,
  entityOfFrame: Int32Array
): TypedLabelOperation[] {
  if (pendingFrames.size === 0) return [];

  const sortedIdxs = Array.from(pendingFrames.keys()).sort((a, b) => a - b);
  const ops: TypedLabelOperation[] = [];
  let i = 0;

  while (i < sortedIdxs.length) {
    const fStart = sortedIdxs[i]!;
    const firstEdit = pendingFrames.get(fStart)!;

    // 1. Coalesce contiguous 0-box verified/prelabeled negative ranges
    if (
      firstEdit.boxes.length === 0 &&
      (firstEdit.labelSource === LABEL_SOURCE.HUMAN_VERIFIED ||
        firstEdit.labelSource === LABEL_SOURCE.AUTO_PRELABEL) &&
      (firstEdit.validMask & VALID_MASK.YOLO_BOXES) !== 0
    ) {
      let fEnd = fStart;
      while (i + 1 < sortedIdxs.length && sortedIdxs[i + 1] === fEnd + 1) {
        const nextEdit = pendingFrames.get(fEnd + 1)!;
        if (
          nextEdit.boxes.length === 0 &&
          nextEdit.labelSource === firstEdit.labelSource &&
          (nextEdit.validMask & VALID_MASK.YOLO_BOXES) !== 0
        ) {
          fEnd += 1;
          i += 1;
        } else {
          break;
        }
      }
      ops.push({
        op: "mark_empty_negative_range",
        expand_duplicate_run: false,
        start_frame: fStart,
        end_frame: fEnd,
        target_label_source: firstEdit.labelSource,
      });
      i += 1;
      continue;
    }

    // 2. Coalesce contiguous HUMAN_SKIP ranges
    if (firstEdit.labelSource === LABEL_SOURCE.HUMAN_SKIP) {
      let fEnd = fStart;
      while (i + 1 < sortedIdxs.length && sortedIdxs[i + 1] === fEnd + 1) {
        const nextEdit = pendingFrames.get(fEnd + 1)!;
        if (nextEdit.labelSource === LABEL_SOURCE.HUMAN_SKIP) {
          fEnd += 1;
          i += 1;
        } else {
          break;
        }
      }
      ops.push({
        op: "set_frame_source_range",
        expand_duplicate_run: false,
        start_frame: fStart,
        end_frame: fEnd,
        label_source: LABEL_SOURCE.HUMAN_SKIP,
      });
      i += 1;
      continue;
    }

    // 3. Coalesce contiguous cleared UNLABELED ranges
    if (firstEdit.labelSource === LABEL_SOURCE.UNLABELED && firstEdit.boxes.length === 0) {
      let fEnd = fStart;
      while (i + 1 < sortedIdxs.length && sortedIdxs[i + 1] === fEnd + 1) {
        const nextEdit = pendingFrames.get(fEnd + 1)!;
        if (nextEdit.labelSource === LABEL_SOURCE.UNLABELED && nextEdit.boxes.length === 0) {
          fEnd += 1;
          i += 1;
        } else {
          break;
        }
      }
      ops.push({
        op: "clear_frames_unlabeled",
        expand_duplicate_run: false,
        start_frame: fStart,
        end_frame: fEnd,
      });
      i += 1;
      continue;
    }

    // 4. Deduplicate contiguous duplicate-entity runs if all ticks in the run match
    let useExpandRun = false;
    if (firstEdit.expandDuplicateRun && fStart < entityOfFrame.length) {
      const [runStart, runEnd] = findDuplicateEntityRun(entityOfFrame, fStart);
      if (runStart === fStart && runEnd > runStart) {
        let allMatch = true;
        for (let f = runStart + 1; f <= runEnd; f++) {
          const peer = pendingFrames.get(f);
          if (
            !peer ||
            peer.labelSource !== firstEdit.labelSource ||
            !areBoxArraysEqual(peer.boxes, firstEdit.boxes)
          ) {
            allMatch = false;
            break;
          }
        }
        if (allMatch) {
          useExpandRun = true;
          while (i + 1 < sortedIdxs.length && sortedIdxs[i + 1]! <= runEnd) {
            i += 1;
          }
        }
      }
    }

    ops.push({
      op: "replace_frame_boxes",
      frame_idx: fStart,
      boxes: toPatchBoxes(firstEdit.boxes),
      expand_duplicate_run: useExpandRun,
      target_label_source: firstEdit.labelSource,
    });
    i += 1;
  }

  return ops;
}

export function isActionableProposalIssue(issue: AiReviewIssue): boolean {
  return issue.status === "open" && !issue.stale && !!issue.proposed_patch;
}

export interface FrameReview {
  readonly frame: number;
  readonly entity: number;
  readonly sample: string;
  readonly labelsSha: string;
  readonly reviewSha: string;
  readonly issueId?: string;
  readonly preview?: boolean;
  readonly oldBoxes: readonly AnnotationBox[];
  readonly boxes: readonly AnnotationBox[];
}

function editableRun(
  s: AutoFightAnnotationState,
  frame: number,
  expand: boolean
): [number, number] {
  if (
    !expand ||
    s.entityOfFrame[frame] < 0 ||
    s.effectiveLabelSource[frame] === LABEL_SOURCE.AUTO_PRELABEL
  )
    return [frame, frame];
  const [start, end] = findDuplicateEntityRun(s.entityOfFrame, frame);
  for (let i = start; i <= end; i++) {
    if (i === frame) continue;
    if (
      s.effectiveLabelSource[i] !== s.effectiveLabelSource[frame] ||
      arena.baseLabelSource[i] !== arena.baseLabelSource[frame] ||
      s.effectiveLabelSource[i] === LABEL_SOURCE.HUMAN_SKIP ||
      s.effectiveLabelSource[i] === LABEL_SOURCE.HUMAN_VERIFIED
    )
      return [frame, frame];
  }
  return [start, end];
}

export function canReviewFrame(state: AutoFightAnnotationState): boolean {
  return Boolean(
    state.sampleId &&
    !state.saving &&
    !state.loadingSample &&
    !state.conflictState &&
    state.currentFrameLoaded &&
    state.currentBitmap &&
    state.currentEntityId >= 0 &&
    state.currentBitmap.width === state.imageWidth &&
    state.currentBitmap.height === state.imageHeight &&
    state.writerLease === "ui" &&
    !state.isPlaying &&
    !state.isScrubbing
  );
}

function validBox(b: AnnotationBox): boolean {
  return (
    b.w > 0 &&
    b.h > 0 &&
    b.cx - b.w / 2 >= -1e-6 &&
    b.cx + b.w / 2 <= 1.000001 &&
    b.cy - b.h / 2 >= -1e-6 &&
    b.cy + b.h / 2 <= 1.000001
  );
}

export function isSingleFrameProposal(issue: AiReviewIssue): boolean {
  return (
    isActionableProposalIssue(issue) &&
    issue.start_frame === issue.end_frame &&
    issue.proposed_patch?.op === "replace_frame_boxes" &&
    issue.proposed_patch.frame_idx === issue.start_frame
  );
}

function getReviewBoxes(state: AutoFightAnnotationState, issueId: string): AnnotationBox[] | null {
  const issue = state.reviewReport?.issues.find((it) => it.id === issueId);
  if (
    !issue ||
    !isSingleFrameProposal(issue) ||
    issue.proposed_patch?.op !== "replace_frame_boxes" ||
    issue.start_frame !== state.frameIdx ||
    state.pendingCount ||
    state.currentLabelSource === LABEL_SOURCE.HUMAN_SKIP
  )
    return null;
  return proposalBoxes(state, issue.proposed_patch.boxes);
}

function proposalBoxes(state: AutoFightAnnotationState, candidateBoxes: readonly PatchBoxInput[]) {
  const boxes: AnnotationBox[] = [];
  for (const b of candidateBoxes) {
    const id = b.cls_id ?? b.cls;
    const cls = state.yoloClasses.find((c) => (id != null ? c.id === id : c.name === b.cls_name));
    if (!cls || (b.cls_name && b.cls_name !== cls.name)) return null;
    const box: AnnotationBox = {
      id: boxes.length + 1,
      cls: cls.id,
      cx: b.cx,
      cy: b.cy,
      w: b.w,
      h: b.h,
      conf: b.conf ?? 1,
    };
    if (!validBox(box)) return null;
    boxes.push(box);
  }
  return boxes;
}

function matchesReview(state: AutoFightAnnotationState, review: FrameReview): boolean {
  return (
    state.frameReview === review &&
    state.sampleId === review.sample &&
    state.frameIdx === review.frame &&
    state.currentEntityId === review.entity &&
    state.currentBoxes === review.oldBoxes &&
    state.labelsSha256 === review.labelsSha &&
    state.reviewSha256 === review.reviewSha &&
    state.writerLease === "ui" &&
    !state.conflictState &&
    state.currentFrameLoaded &&
    !!state.currentBitmap &&
    (!review.issueId || (!!getReviewBoxes(state, review.issueId) && !state.pendingCount))
  );
}

export function extractGhostBoxesForFrame(
  reviewReport: AiReviewReport | null,
  frameIdx: number,
  yoloClasses: readonly YoloClassEntry[]
): readonly GhostProposalBox[] {
  if (!reviewReport || reviewReport.issues.length === 0) return [];
  const classIdByName = new Map<string, number>();
  for (let i = 0; i < yoloClasses.length; i++) {
    classIdByName.set(yoloClasses[i]!.name, yoloClasses[i]!.id);
  }

  const ghosts: GhostProposalBox[] = [];
  for (let i = 0; i < reviewReport.issues.length; i++) {
    const issue = reviewReport.issues[i]!;
    if (issue.status !== "open" || issue.stale) continue;
    if (frameIdx < issue.start_frame || frameIdx > issue.end_frame) continue;

    if (issue.proposed_boxes && issue.proposed_boxes.length > 0) {
      for (const b of issue.proposed_boxes) {
        const resolvedCls =
          typeof b.cls_id === "number"
            ? b.cls_id
            : b.cls_name
              ? (classIdByName.get(b.cls_name) ?? null)
              : null;
        ghosts.push({
          issueId: issue.id,
          ruleId: issue.rule_id,
          cls: resolvedCls,
          clsName: b.cls_name,
          cx: b.cx,
          cy: b.cy,
          w: b.w,
          h: b.h,
          conf: b.conf,
        });
      }
      continue;
    }

    const patch = issue.proposed_patch;
    if (!patch) continue;
    if (patch.op === "replace_frame_boxes" && patch.frame_idx === frameIdx) {
      for (const b of patch.boxes) {
        ghosts.push({
          issueId: issue.id,
          ruleId: issue.rule_id,
          cls: b.cls_id ?? b.cls ?? null,
          clsName: b.cls_name,
          cx: b.cx,
          cy: b.cy,
          w: b.w,
          h: b.h,
          conf: b.conf,
        });
      }
    } else if (patch.op === "upsert_box" && patch.frame_idx === frameIdx) {
      const b = patch.box;
      ghosts.push({
        issueId: issue.id,
        ruleId: issue.rule_id,
        cls: b.cls_id ?? b.cls ?? null,
        clsName: b.cls_name,
        cx: b.cx,
        cy: b.cy,
        w: b.w,
        h: b.h,
        conf: b.conf,
      });
    } else if (
      patch.op === "interpolate_box_gap" &&
      frameIdx >= patch.start_frame &&
      frameIdx <= patch.end_frame
    ) {
      const span = Math.max(1, patch.end_frame - patch.start_frame);
      const t = (frameIdx - patch.start_frame) / span;
      ghosts.push({
        issueId: issue.id,
        ruleId: issue.rule_id,
        cls: patch.cls_id ?? (patch.cls_name ? (classIdByName.get(patch.cls_name) ?? null) : null),
        clsName: patch.cls_name,
        cx: patch.box_start.cx + (patch.box_end.cx - patch.box_start.cx) * t,
        cy: patch.box_start.cy + (patch.box_end.cy - patch.box_start.cy) * t,
        w: patch.box_start.w + (patch.box_end.w - patch.box_start.w) * t,
        h: patch.box_start.h + (patch.box_end.h - patch.box_start.h) * t,
        conf: patch.conf,
      });
    }
  }
  return ghosts;
}

interface WindowBucket {
  readonly start: number;
  readonly end: number;
  readonly frames: (WindowFrameEntry | undefined)[];
}

interface UndoFrameDelta {
  readonly frameIdx: number;
  readonly prevPending: PendingFrameEdit | undefined;
  readonly nextPending: PendingFrameEdit | undefined;
  readonly prevSource: LabelSourceCode;
  readonly nextSource: LabelSourceCode;
  readonly prevBoxCount: number;
  readonly nextBoxCount: number;
}

export interface AnnotationUndoEntry {
  readonly kind: string;
  readonly focusFrameIdx: number;
  readonly deltas: readonly UndoFrameDelta[];
}

export type MutationOutcome =
  | { readonly ok: true; readonly mutatedFrames: number }
  | { readonly ok: false; readonly reason: "NO_SAMPLE" | "MCP_LEASE_ACTIVE" | "INVALID_BOX" };

export type ToggleLeaseOutcome =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: "DIRTY_DRAFT" | "REQUEST_FAILED";
      readonly message?: string;
    };

export type SavePendingOutcome =
  | {
      readonly ok: true;
      readonly mutatedFrames: number;
      readonly labelsSha256: string;
      readonly elapsedMs: number;
    }
  | {
      readonly ok: false;
      readonly conflict: boolean;
      readonly message: string;
    };

export interface PresentedAnnotationFrame {
  readonly sampleId: string;
  readonly frameIdx: number;
  readonly entityId: number;
  readonly renderSeq: number;
}

// Runtime caches kept outside immutable Zustand shallow clones so `setFrame(idx)` is strictly O(1).
const arena = {
  generation: 0,
  bitmapRequestSeq: 0,
  baseLabelSource: EMPTY_UINT8,
  baseBoxCount: EMPTY_UINT8,
  windowCache: new Map<number, WindowBucket>(),
  inFlightWindows: new Map<number, Promise<void>>(),
  windowAbortControllers: new Map<number, AbortController>(),
  deferredWindowFrame: null as number | null,
  presentedFrame: null as PresentedAnnotationFrame | null,
  presentedRenderSeq: 0,
  canvasMountedCount: 0,
  nextBoxIdSeq: 1,
  wsConn: null as AnnotatorWsConnection | null,
  apiOptions: undefined as AnnotatorRequestOptions | undefined,
};

export function getPresentedAnnotationFrame(): PresentedAnnotationFrame | null {
  return arena.presentedFrame;
}

export function isAnnotationCanvasMounted(): boolean {
  return arena.canvasMountedCount > 0;
}

export function registerAnnotationCanvasMount(): () => void {
  arena.canvasMountedCount += 1;
  return () => {
    arena.canvasMountedCount = Math.max(0, arena.canvasMountedCount - 1);
    if (arena.canvasMountedCount === 0) {
      arena.presentedFrame = null;
      setPresentedBitmapKey(null);
    }
  };
}

export function reportAnnotationFramePresented(
  sampleId: string,
  frameIdx: number,
  entityId: number,
  bitmapKey: string | null
): number {
  setPresentedBitmapKey(bitmapKey);
  const prev = arena.presentedFrame;
  if (
    prev &&
    prev.sampleId === sampleId &&
    prev.frameIdx === frameIdx &&
    prev.entityId === entityId
  ) {
    return prev.renderSeq;
  }
  arena.presentedRenderSeq += 1;
  arena.presentedFrame = {
    sampleId,
    frameIdx,
    entityId,
    renderSeq: arena.presentedRenderSeq,
  };
  return arena.presentedRenderSeq;
}

export function clearAnnotationFramePresented(): void {
  arena.presentedFrame = null;
  setPresentedBitmapKey(null);
}

function abortInFlightWindowRequests(): void {
  for (const controller of arena.windowAbortControllers.values()) {
    try {
      controller.abort();
    } catch {
      // Ignore already-aborted controller errors
    }
  }
  arena.windowAbortControllers.clear();
  arena.inFlightWindows.clear();
}

export function hasActiveAnnotationDraft(
  state: Pick<AutoFightAnnotationState, "drawMode" | "fourPointDraft" | "twoPointDraft">
): boolean {
  if (state.drawMode === "4points") {
    return state.fourPointDraft.points.length > 0;
  }
  if (state.drawMode === "2points") {
    return state.twoPointDraft.anchor !== null;
  }
  return false;
}

export function canUndoAnnotation(
  state: Pick<
    AutoFightAnnotationState,
    "writerLease" | "saving" | "drawMode" | "fourPointDraft" | "twoPointDraft" | "undoStack"
  >
): boolean {
  if (state.writerLease !== "ui" || state.saving) return false;
  return hasActiveAnnotationDraft(state) || state.undoStack.length > 0;
}

export function canRedoAnnotation(
  state: Pick<
    AutoFightAnnotationState,
    | "writerLease"
    | "saving"
    | "drawMode"
    | "fourPointDraft"
    | "twoPointDraft"
    | "draftRedoPoints"
    | "redoStack"
  >
): boolean {
  if (state.writerLease !== "ui" || state.saving) return false;
  const canRedoDraft =
    state.draftRedoPoints.length > 0 &&
    ((state.drawMode === "4points" && state.fourPointDraft.points.length < 3) ||
      (state.drawMode === "2points" && state.twoPointDraft.anchor === null));
  return canRedoDraft || state.redoStack.length > 0;
}

function touchWindowBucket(bucketStart: number): WindowBucket | undefined {
  const bucket = arena.windowCache.get(bucketStart);
  if (!bucket) return undefined;
  arena.windowCache.delete(bucketStart);
  arena.windowCache.set(bucketStart, bucket);
  return bucket;
}

function storeWindowBucket(win: SampleWindowResponse): WindowBucket {
  const start = Math.max(0, win.start);
  const length = Math.max(0, win.end - start);
  const frames = new Array<WindowFrameEntry | undefined>(Math.max(ANNOTATION_WINDOW_SIZE, length));
  for (let i = 0; i < win.frames.length; i++) {
    const entry = win.frames[i]!;
    const offset = entry.f - start;
    if (offset >= 0 && offset < frames.length) {
      frames[offset] = entry;
      for (let b = 0; b < entry.boxes.length; b++) {
        if (entry.boxes[b]!.id >= arena.nextBoxIdSeq) {
          arena.nextBoxIdSeq = entry.boxes[b]!.id + 1;
        }
      }
    }
  }
  const bucket: WindowBucket = { start, end: win.end, frames };
  if (arena.windowCache.has(start)) {
    arena.windowCache.delete(start);
  }
  arena.windowCache.set(start, bucket);
  while (arena.windowCache.size > MAX_CACHED_WINDOWS) {
    const oldestKey = arena.windowCache.keys().next().value as number | undefined;
    if (oldestKey === undefined) break;
    arena.windowCache.delete(oldestKey);
  }
  return bucket;
}

function adjustSourceCounts(
  counts: FrameSourceCounts,
  prevSource: LabelSourceCode,
  nextSource: LabelSourceCode
): FrameSourceCounts {
  if (prevSource === nextSource) return counts;
  let { unlabeled, prelabeled, verified, skipped } = counts;
  if (prevSource === 0) unlabeled = Math.max(0, unlabeled - 1);
  else if (prevSource === 1) prelabeled = Math.max(0, prelabeled - 1);
  else if (prevSource === 2) verified = Math.max(0, verified - 1);
  else if (prevSource === 3) skipped = Math.max(0, skipped - 1);

  if (nextSource === 0) unlabeled += 1;
  else if (nextSource === 1) prelabeled += 1;
  else if (nextSource === 2) verified += 1;
  else if (nextSource === 3) skipped += 1;

  return { unlabeled, prelabeled, verified, skipped };
}

export interface AutoFightAnnotationState {
  readonly baseUrl: string;
  readonly daemonOnline: boolean;
  readonly wsConnected: boolean;
  readonly health: AnnotatorHealthResponse | null;
  readonly overview: DatasetOverviewResponse | null;
  readonly remoteStatus: RemoteStatusResponse | null;
  readonly pullProgressBySample: Readonly<Record<string, SyncPullSampleProgress>>;

  readonly sampleId: string | null;
  readonly sampleDetail: SampleDetailResponse | null;
  readonly frameCount: number;
  readonly imageWidth: number;
  readonly imageHeight: number;
  readonly targetFps: number;
  readonly formationRoles: readonly FormationRoleEntry[];
  readonly yoloClasses: readonly YoloClassEntry[];
  readonly labelsSha256: string;
  readonly reviewSha256: string;

  readonly frameIdx: number;
  readonly currentEntityId: number;
  readonly currentBitmap: FrameBitmapLike | null;
  readonly currentBitmapKey: string | null;
  readonly currentBitmapFailed: boolean;
  readonly currentBoxes: readonly AnnotationBox[];
  readonly currentLabelSource: LabelSourceCode;
  readonly currentFrameLoaded: boolean;
  readonly lastNavDirection: -1 | 0 | 1;
  readonly lastNavStepSize: number;

  readonly effectiveLabelSource: Uint8Array;
  readonly effectiveBoxCount: Uint8Array;
  readonly entityOfFrame: Int32Array;
  readonly timelineVersion: number;
  readonly sourceCounts: FrameSourceCounts;

  readonly pendingFrames: Map<number, PendingFrameEdit>;
  readonly pendingCount: number;
  readonly undoStack: readonly AnnotationUndoEntry[];
  readonly redoStack: readonly AnnotationUndoEntry[];
  readonly fourPointDraft: Cvat4PointDraft;
  readonly twoPointDraft: Cvat2PointDraft;
  readonly draftRedoPoints: readonly Point2D[];

  readonly drawMode: CvatDrawMode;
  readonly lastBoxDrawMode: "4points" | "2points";
  readonly repeatDraw: boolean;
  readonly outsideDim: boolean;
  readonly expandDuplicateRun: boolean;
  readonly activeClassId: number;
  readonly selectedBoxId: number | null;
  readonly hoveredBoxId: number | null;

  readonly isPlaying: boolean;
  readonly playbackFps: number;
  readonly isScrubbing: boolean;

  readonly writerLease: WriterLease;
  readonly activeAiTool: string | null;
  readonly dirtyLeasePrompt: boolean;
  readonly conflictState: AnnotationRevisionConflict | null;
  readonly reviewReport: AiReviewReport | null;
  readonly frameReview: FrameReview | null;

  readonly loadingOverview: boolean;
  readonly loadingSample: boolean;
  readonly saving: boolean;
  readonly lastError: string | null;

  setApiOptions: (options?: AnnotatorRequestOptions) => void;
  setBaseUrl: (url: string) => void;
  refreshHealth: () => Promise<AnnotatorHealthResponse | null>;
  refreshOverview: () => Promise<DatasetOverviewResponse | null>;
  refreshRemoteStatus: (refresh?: boolean) => Promise<RemoteStatusResponse | null>;
  changeBattleRoot: (battleRoot: string) => Promise<boolean>;

  openSample: (sampleId: string, initialFrame?: number) => Promise<boolean>;
  hydrateSampleDirectly: (detail: SampleDetailResponse, initialFrame?: number) => void;
  hydrateWindowDirectly: (win: SampleWindowResponse) => void;
  closeSample: () => void;

  setFrame: (frameIdx: number) => boolean;
  stepFrame: (delta: number) => boolean;
  setScrubbing: (scrubbing: boolean) => void;
  setPlaying: (playing: boolean) => void;
  togglePlayback: () => void;
  setPlaybackFps: (fps: number) => void;
  jumpToNextUnverified: (direction?: -1 | 1) => boolean;
  jumpToNextKeyframe: (direction?: -1 | 1) => boolean;
  jumpToNextIssue: (direction?: -1 | 1) => boolean;

  setDrawMode: (mode: CvatDrawMode) => void;
  armDrawingShortcut: () => void;
  setRepeatDraw: (repeat: boolean) => void;
  setOutsideDim: (enabled: boolean) => void;
  setExpandDuplicateRun: (enabled: boolean) => void;
  setActiveClassId: (clsId: number) => void;
  selectBox: (boxId: number | null) => void;
  hoverBox: (boxId: number | null) => void;

  replaceFrameBoxes: (
    frameIdx: number,
    boxes: readonly AnnotationBox[],
    options?: {
      readonly labelSource?: LabelSourceCode;
      readonly expandDuplicateRun?: boolean;
      readonly kind?: string;
    }
  ) => MutationOutcome;
  addBoxFromPixels: (rect: PixelRect, clsId?: number) => MutationOutcome;
  updateBoxFromPixels: (boxId: number, rect: PixelRect) => MutationOutcome;
  nudgeSelectedBox: (dxPx: number, dyPx: number) => MutationOutcome;
  deleteBox: (boxId: number) => MutationOutcome;
  deleteSelectedBox: () => MutationOutcome;
  relabelBox: (boxId: number, nextClsId: number) => MutationOutcome;
  placeFourPointDraftPoint: (rawPoint: Point2D) => Cvat4PointPlacementOutcome;
  beginTwoPointDraft: (rawPoint: Point2D) => Cvat2PointDraft;
  completeTwoPointDraftOnRelease: (rawReleasePoint: Point2D) => Cvat2PointOutcome;
  undoDraftPoint: () => boolean;
  redoDraftPoint: () => boolean;
  cancelDraft: () => void;
  applySquadSlotHotkey: (
    slotIndexZeroBased: number
  ) => MutationOutcome | { readonly ok: true; readonly selectedClassId: number };
  applyHpBarHotkey: () =>
    | MutationOutcome
    | { readonly ok: true; readonly selectedClassId: number }
    | { readonly ok: false; readonly reason: "CLASS_NOT_FOUND" };
  registerAndSelectClass: (name: string) => Promise<YoloClassEntry | null>;

  verifyCurrentFrame: () => boolean;
  markCurrentFrameNegative: () => boolean;
  markCurrentFrameSkip: () => MutationOutcome;
  clearCurrentFrame: () => MutationOutcome;

  undo: () => boolean;
  redo: () => boolean;
  discardPending: () => void;
  savePending: () => Promise<SavePendingOutcome>;

  toggleWriterLease: (targetLease: WriterLease) => Promise<ToggleLeaseOutcome>;
  saveAndEnableMcp: () => Promise<boolean>;
  discardAndEnableMcp: () => Promise<boolean>;
  dismissDirtyLeasePrompt: () => void;
  dismissConflict: () => void;
  reloadFromServer: () => Promise<boolean>;

  refreshReviewReport: () => Promise<AiReviewReport | null>;
  openFrameReview: (issueId?: string, negative?: boolean) => boolean;
  previewFrameBoxes: (frame: number, boxes: readonly PatchBoxInput[], labelsSha: string) => boolean;
  closeFrameReview: () => void;
  confirmFrameReview: (
    review: FrameReview,
    boxes: readonly AnnotationBox[],
    bodyChecked: boolean,
    hpChecked: boolean
  ) => Promise<boolean>;
  dismissReviewIssue: (issueId: string) => Promise<boolean>;

  ingestWsEvent: (event: AnnotatorWsEvent) => void;
  connectLiveWs: () => void;
  disconnectLiveWs: () => void;
  getCachedWindowCount: () => number;
  resetStore: () => void;
}

const INITIAL_COUNTS: FrameSourceCounts = {
  unlabeled: 0,
  prelabeled: 0,
  verified: 0,
  skipped: 0,
};

export const useAutoFightAnnotationStore = create<AutoFightAnnotationState>((set, get) => {
  const resolveBoxesForFrame = (
    frameIdx: number,
    pendingMap: ReadonlyMap<number, PendingFrameEdit>
  ): { readonly boxes: readonly AnnotationBox[]; readonly loaded: boolean } => {
    const pending = pendingMap.get(frameIdx);
    if (pending) {
      return { boxes: pending.boxes, loaded: true };
    }
    const bucketStart = windowBucketStartForFrame(frameIdx);
    const bucket = touchWindowBucket(bucketStart);
    if (!bucket) {
      return { boxes: EMPTY_BOXES, loaded: false };
    }
    const entry = bucket.frames[frameIdx - bucket.start];
    if (!entry) {
      return { boxes: EMPTY_BOXES, loaded: false };
    }
    return { boxes: entry.boxes, loaded: true };
  };

  const requestWindowInBackground = (sampleId: string, bucketStart: number): Promise<void> => {
    const state = get();
    if (state.sampleId !== sampleId || bucketStart < 0 || bucketStart >= state.frameCount) {
      return Promise.resolve();
    }
    if (arena.windowCache.has(bucketStart)) {
      return Promise.resolve();
    }
    const existing = arena.inFlightWindows.get(bucketStart);
    if (existing) return existing;

    const gen = arena.generation;
    const count = Math.min(ANNOTATION_WINDOW_SIZE, state.frameCount - bucketStart);
    const controller = new AbortController();
    arena.windowAbortControllers.set(bucketStart, controller);
    const requestOptions: AnnotatorRequestOptions = {
      ...arena.apiOptions,
      signal: arena.apiOptions?.signal ?? controller.signal,
    };

    const promise = fetchSampleWindow(sampleId, bucketStart, count, requestOptions)
      .then((win) => {
        if (gen !== arena.generation || get().sampleId !== sampleId) return;
        get().hydrateWindowDirectly(win);
      })
      .catch(() => {
        // Silent background window miss (e.g. offline/skeleton-only or aborted on sample switch)
      })
      .finally(() => {
        if (arena.windowAbortControllers.get(bucketStart) === controller) {
          arena.windowAbortControllers.delete(bucketStart);
        }
        if (arena.inFlightWindows.get(bucketStart) === promise) {
          arena.inFlightWindows.delete(bucketStart);
        }
      });

    arena.inFlightWindows.set(bucketStart, promise);
    return promise;
  };

  const requestAdjacentWindows = (
    sampleId: string,
    frameIdx: number,
    frameCount: number,
    direction: -1 | 0 | 1
  ) => {
    const buckets = collectAdjacentWindowStarts(frameIdx, frameCount, direction);
    for (let i = 0; i < buckets.length; i++) {
      void requestWindowInBackground(sampleId, buckets[i]!);
    }
  };

  const scheduleBitmapLoadAndPrefetch = (
    sampleId: string,
    frameIdx: number,
    entityId: number,
    targetBitmapKey: string,
    cachedBitmap: FrameBitmapLike | null,
    mcapCached: boolean | undefined,
    direction: -1 | 0 | 1,
    stepSize: number,
    isScrubbing: boolean,
    isPlaying: boolean,
    baseUrl: string,
    reqSeq: number
  ) => {
    if (mcapCached === false) return;
    const gen = arena.generation;
    const stateNow = get();

    const prefetchEntities =
      entityId >= 0
        ? collectBidirectionalEntityPrefetchTargets({
            entityOfFrame: stateNow.entityOfFrame,
            frameIdx,
            frameCount: stateNow.frameCount,
            currentEntityId: entityId,
            direction,
            isScrubbing,
            isPlaying,
            stepSize,
          })
        : [];

    const keepPrefetchKeys = new Set<string>();
    for (let i = 0; i < prefetchEntities.length; i++) {
      keepPrefetchKeys.add(entityBitmapKey(sampleId, prefetchEntities[i]!));
    }

    if (cachedBitmap) {
      // Cancel superseded current loads while preserving valid nearby prefetches.
      supersedeFrameBitmapLoadsExcept(targetBitmapKey, keepPrefetchKeys);
    } else {
      const attemptLoad = (attempt: number) => {
        if (gen !== arena.generation || reqSeq !== arena.bitmapRequestSeq) return;
        const loaderPromise =
          entityId >= 0
            ? loadEntityBitmap(sampleId, entityId, {
                baseUrl,
                supersedePreviousCurrent: true,
                pin: true,
                keepPrefetchKeys,
              })
            : loadFrameFallbackBitmap(sampleId, frameIdx, {
                baseUrl,
                supersedePreviousCurrent: true,
                pin: true,
                keepPrefetchKeys,
              });

        void loaderPromise
          .then((res) => {
            if (gen !== arena.generation || reqSeq !== arena.bitmapRequestSeq) return;
            const cur = get();
            if (cur.sampleId !== sampleId) return;
            if (
              (entityId >= 0 && cur.currentEntityId === entityId) ||
              (entityId < 0 && cur.frameIdx === frameIdx)
            ) {
              set({
                currentBitmap: res.bitmap,
                currentBitmapKey: res.key,
                currentBitmapFailed: false,
              });
            }
          })
          .catch((err) => {
            if (gen !== arena.generation || reqSeq !== arena.bitmapRequestSeq) return;
            if (isBitmapLoadAbortError(err)) return;
            if (attempt < 1) {
              setTimeout(() => {
                attemptLoad(attempt + 1);
              }, BITMAP_RETRY_DELAY_MS);
              return;
            }
            const cur = get();
            if (cur.sampleId !== sampleId) return;
            if (
              (entityId >= 0 && cur.currentEntityId === entityId) ||
              (entityId < 0 && cur.frameIdx === frameIdx)
            ) {
              set({ currentBitmapFailed: true });
            }
          });
      };

      attemptLoad(0);
    }

    // Always schedule bidirectional prefetch even on cache hits so scrubbing never hits a cliff.
    if (entityId >= 0) {
      for (let i = 0; i < prefetchEntities.length; i++) {
        prefetchEntityBitmap(sampleId, prefetchEntities[i]!, baseUrl);
      }
    } else {
      const dir: -1 | 1 = direction === -1 ? -1 : 1;
      for (let offset = 1; offset <= 4; offset++) {
        const nextF = frameIdx + dir * offset;
        if (nextF >= 0 && nextF < stateNow.frameCount) {
          prefetchFrameFallbackBitmap(sampleId, nextF, baseUrl);
        }
      }
      const prevF = frameIdx - dir;
      if (prevF >= 0 && prevF < stateNow.frameCount) {
        prefetchFrameFallbackBitmap(sampleId, prevF, baseUrl);
      }
    }
  };

  const applyPendingMutation = (
    targetFrames: readonly number[],
    buildNextEdit: (frameIdx: number) => PendingFrameEdit,
    kind: string,
    focusFrameIdx: number
  ): MutationOutcome => {
    const state = get();
    if (!state.sampleId || state.frameCount <= 0) {
      return { ok: false, reason: "NO_SAMPLE" };
    }
    if (state.writerLease !== "ui" || state.saving) {
      return { ok: false, reason: "MCP_LEASE_ACTIVE" };
    }

    const deltas: UndoFrameDelta[] = [];
    let nextCounts = state.sourceCounts;
    const pendingMap = state.pendingFrames;
    const effSource = state.effectiveLabelSource;
    const effBoxes = state.effectiveBoxCount;

    for (let i = 0; i < targetFrames.length; i++) {
      const f = targetFrames[i]!;
      if (f < 0 || f >= state.frameCount) continue;

      const prevPending = pendingMap.get(f);
      const prevSource = (effSource[f] ?? 0) as LabelSourceCode;
      const prevBoxCount = effBoxes[f] ?? 0;

      const nextPending = buildNextEdit(f);
      const nextSource = nextPending.labelSource;
      const nextBoxCount = Math.min(255, nextPending.boxes.length);

      pendingMap.set(f, nextPending);
      effSource[f] = nextSource;
      effBoxes[f] = nextBoxCount;
      nextCounts = adjustSourceCounts(nextCounts, prevSource, nextSource);

      deltas.push({
        frameIdx: f,
        prevPending,
        nextPending,
        prevSource,
        nextSource,
        prevBoxCount,
        nextBoxCount,
      });
    }

    if (deltas.length === 0) {
      return { ok: true, mutatedFrames: 0 };
    }

    const entry: AnnotationUndoEntry = {
      kind,
      focusFrameIdx,
      deltas,
    };

    const nextUndo =
      state.undoStack.length >= ANNOTATION_UNDO_LIMIT
        ? [...state.undoStack.slice(state.undoStack.length - ANNOTATION_UNDO_LIMIT + 1), entry]
        : [...state.undoStack, entry];

    const curEdit = pendingMap.get(state.frameIdx);
    set({
      pendingCount: pendingMap.size,
      undoStack: nextUndo,
      redoStack: [],
      fourPointDraft: EMPTY_4P_DRAFT,
      twoPointDraft: EMPTY_2P_DRAFT,
      draftRedoPoints: EMPTY_POINTS,
      sourceCounts: nextCounts,
      timelineVersion: state.timelineVersion + 1,
      ...(curEdit
        ? {
            currentBoxes: curEdit.boxes,
            currentLabelSource: curEdit.labelSource,
            currentFrameLoaded: true,
          }
        : {}),
    });

    return { ok: true, mutatedFrames: deltas.length };
  };

  return {
    baseUrl: DEFAULT_ANNOTATOR_HTTP_BASE,
    daemonOnline: false,
    wsConnected: false,
    health: null,
    overview: null,
    remoteStatus: null,
    pullProgressBySample: {},

    sampleId: null,
    sampleDetail: null,
    frameCount: 0,
    imageWidth: 1280,
    imageHeight: 720,
    targetFps: 30,
    formationRoles: [],
    yoloClasses: [],
    labelsSha256: "",
    reviewSha256: "",

    frameIdx: 0,
    currentEntityId: -1,
    currentBitmap: null,
    currentBitmapKey: null,
    currentBitmapFailed: false,
    currentBoxes: EMPTY_BOXES,
    currentLabelSource: LABEL_SOURCE.UNLABELED,
    currentFrameLoaded: false,
    lastNavDirection: 0,
    lastNavStepSize: 1,

    effectiveLabelSource: EMPTY_UINT8,
    effectiveBoxCount: EMPTY_UINT8,
    entityOfFrame: EMPTY_INT32,
    timelineVersion: 0,
    sourceCounts: INITIAL_COUNTS,

    pendingFrames: new Map<number, PendingFrameEdit>(),
    pendingCount: 0,
    undoStack: [],
    redoStack: [],
    fourPointDraft: EMPTY_4P_DRAFT,
    twoPointDraft: EMPTY_2P_DRAFT,
    draftRedoPoints: EMPTY_POINTS,

    drawMode: "4points",
    lastBoxDrawMode: "4points",
    repeatDraw: true,
    outsideDim: false,
    expandDuplicateRun: true,
    activeClassId: 0,
    selectedBoxId: null,
    hoveredBoxId: null,

    isPlaying: false,
    playbackFps: 30,
    isScrubbing: false,

    writerLease: "ui",
    activeAiTool: null,
    dirtyLeasePrompt: false,
    conflictState: null,
    reviewReport: null,
    frameReview: null,

    loadingOverview: false,
    loadingSample: false,
    saving: false,
    lastError: null,

    setApiOptions: (options) => {
      arena.apiOptions = options;
    },

    setBaseUrl: (url) => {
      const normalized = setAnnotatorBaseUrl(url);
      set({ baseUrl: normalized });
    },

    refreshHealth: async () => {
      try {
        const health = await fetchAnnotatorHealth(arena.apiOptions);
        set({ health, daemonOnline: health.status === "ok", lastError: null });
        return health;
      } catch (err) {
        set({
          daemonOnline: false,
          lastError: err instanceof Error ? err.message : String(err),
        });
        return null;
      }
    },

    refreshOverview: async () => {
      set({ loadingOverview: true });
      try {
        const overview = await fetchDatasetOverview(arena.apiOptions);
        set({
          overview,
          daemonOnline: true,
          loadingOverview: false,
          lastError: null,
          ...(get().sampleId === null && overview.yolo_classes.length > 0
            ? { yoloClasses: overview.yolo_classes }
            : {}),
        });
        return overview;
      } catch (err) {
        set({
          daemonOnline: false,
          loadingOverview: false,
          lastError: err instanceof Error ? err.message : String(err),
        });
        return null;
      }
    },

    refreshRemoteStatus: async (refresh = false) => {
      try {
        const remoteStatus = await fetchRemoteStatus(refresh, arena.apiOptions);
        set({
          remoteStatus,
          ...(remoteStatus.offline_snapshot ? {} : { daemonOnline: true }),
        });
        return remoteStatus;
      } catch (err) {
        set({ lastError: err instanceof Error ? err.message : String(err) });
        return null;
      }
    },

    changeBattleRoot: async (battleRoot) => {
      try {
        await setBattleRoot(battleRoot, arena.apiOptions);
        await get().refreshOverview();
        return true;
      } catch (err) {
        set({ lastError: err instanceof Error ? err.message : String(err) });
        return false;
      }
    },

    hydrateSampleDirectly: (detail, initialFrame = 0) => {
      const sameSample = get().sampleId === detail.sample_id;
      arena.generation += 1;
      arena.bitmapRequestSeq += 1;
      arena.windowCache.clear();
      abortInFlightWindowRequests();
      arena.deferredWindowFrame = null;
      arena.nextBoxIdSeq = 1;
      if (!sameSample) {
        clearAnnotationFramePresented();
      }
      trimFrameBitmapCacheForSample(detail.sample_id);

      const decoded = decodeCompactTimeline(detail.timeline, detail.frame_count);
      arena.baseLabelSource = new Uint8Array(decoded.labelSource);
      arena.baseBoxCount = new Uint8Array(decoded.boxCount);

      const effectiveLabelSource = decoded.labelSource;
      const effectiveBoxCount = decoded.boxCount;
      const sourceCounts = computeFrameSourceCounts(effectiveLabelSource);

      const clampedFrame =
        detail.frame_count > 0 ? clamp(Math.floor(initialFrame), 0, detail.frame_count - 1) : 0;
      const entityId =
        detail.frame_count > 0 ? (decoded.entityOfFrame[clampedFrame] ?? clampedFrame) : -1;
      const currentSource = (
        detail.frame_count > 0 ? (effectiveLabelSource[clampedFrame] ?? 0) : 0
      ) as LabelSourceCode;

      const firstRegisteredSquadCls =
        detail.formation_roles.find((r) => typeof r.cls_id === "number")?.cls_id ??
        detail.yolo_classes[0]?.id ??
        0;

      const targetKey =
        detail.frame_count > 0
          ? entityId >= 0
            ? entityBitmapKey(detail.sample_id, entityId)
            : frameBitmapKey(detail.sample_id, clampedFrame)
          : null;
      const cachedBitmap =
        detail.frame_count > 0
          ? entityId >= 0
            ? getCachedEntityBitmap(detail.sample_id, entityId, { pin: true })
            : getCachedFrameBitmap(detail.sample_id, clampedFrame, { pin: true })
          : null;

      set({
        sampleId: detail.sample_id,
        sampleDetail: detail,
        frameCount: detail.frame_count,
        imageWidth: detail.width || 1280,
        imageHeight: detail.height || 720,
        targetFps: detail.target_fps || 30,
        playbackFps: detail.target_fps || 30,
        formationRoles: detail.formation_roles,
        yoloClasses: detail.yolo_classes,
        labelsSha256: detail.labels_sha256,
        reviewSha256: detail.review_sha256,
        writerLease: detail.writer_lease ?? "ui",

        frameIdx: clampedFrame,
        currentEntityId: entityId,
        currentBitmap: cachedBitmap,
        currentBitmapKey: cachedBitmap ? targetKey : null,
        currentBitmapFailed: false,
        currentBoxes: EMPTY_BOXES,
        currentLabelSource: currentSource,
        currentFrameLoaded: false,
        lastNavDirection: 0,
        lastNavStepSize: 1,

        effectiveLabelSource,
        effectiveBoxCount,
        entityOfFrame: decoded.entityOfFrame,
        timelineVersion: get().timelineVersion + 1,
        sourceCounts,

        pendingFrames: new Map<number, PendingFrameEdit>(),
        pendingCount: 0,
        undoStack: [],
        redoStack: [],
        fourPointDraft: EMPTY_4P_DRAFT,
        twoPointDraft: EMPTY_2P_DRAFT,
        draftRedoPoints: EMPTY_POINTS,
        activeClassId: firstRegisteredSquadCls,
        selectedBoxId: null,
        hoveredBoxId: null,
        isPlaying: false,
        isScrubbing: false,
        dirtyLeasePrompt: false,
        conflictState: null,
        reviewReport: null,
        frameReview: null,
        loadingSample: false,
        lastError: null,
      });
    },

    hydrateWindowDirectly: (win) => {
      const state = get();
      if (state.sampleId !== win.sample_id || win.labels_sha256 !== state.labelsSha256) return;
      const bucket = storeWindowBucket(win);
      if (
        state.frameIdx >= bucket.start &&
        state.frameIdx < bucket.end &&
        !state.pendingFrames.has(state.frameIdx)
      ) {
        const entry = bucket.frames[state.frameIdx - bucket.start];
        if (entry) {
          set({
            currentBoxes: entry.boxes,
            currentFrameLoaded: true,
          });
        }
      }
    },

    openSample: async (sampleId, initialFrame = 0) => {
      set({ loadingSample: true, lastError: null });
      const gen = arena.generation + 1;
      try {
        const detail = await fetchSampleDetail(sampleId, arena.apiOptions);
        get().hydrateSampleDirectly(detail, initialFrame);
        const cur = get();
        if (cur.frameCount > 0) {
          requestAdjacentWindows(sampleId, cur.frameIdx, cur.frameCount, 1);
          const targetKey =
            cur.currentEntityId >= 0
              ? entityBitmapKey(sampleId, cur.currentEntityId)
              : frameBitmapKey(sampleId, cur.frameIdx);
          scheduleBitmapLoadAndPrefetch(
            sampleId,
            cur.frameIdx,
            cur.currentEntityId,
            targetKey,
            cur.currentBitmap,
            detail.mcap_cached,
            1,
            1,
            false,
            false,
            cur.baseUrl,
            arena.bitmapRequestSeq
          );
        }
        void fetchSampleReview(sampleId, arena.apiOptions)
          .then((report) => {
            if (arena.generation === gen && get().sampleId === sampleId) {
              set({
                reviewReport: report,
                reviewSha256: report.review_sha256 ?? get().reviewSha256,
              });
            }
          })
          .catch(() => undefined);
        return true;
      } catch (err) {
        set({
          loadingSample: false,
          lastError: err instanceof Error ? err.message : String(err),
        });
        return false;
      }
    },

    closeSample: () => {
      arena.generation += 1;
      arena.bitmapRequestSeq += 1;
      arena.windowCache.clear();
      abortInFlightWindowRequests();
      arena.deferredWindowFrame = null;
      arena.baseLabelSource = EMPTY_UINT8;
      arena.baseBoxCount = EMPTY_UINT8;
      clearAnnotationFramePresented();
      clearFrameBitmapCache();
      set({
        sampleId: null,
        sampleDetail: null,
        frameCount: 0,
        frameIdx: 0,
        currentEntityId: -1,
        currentBitmap: null,
        currentBitmapKey: null,
        currentBitmapFailed: false,
        currentBoxes: EMPTY_BOXES,
        currentLabelSource: LABEL_SOURCE.UNLABELED,
        currentFrameLoaded: false,
        lastNavDirection: 0,
        lastNavStepSize: 1,
        effectiveLabelSource: EMPTY_UINT8,
        effectiveBoxCount: EMPTY_UINT8,
        entityOfFrame: EMPTY_INT32,
        sourceCounts: INITIAL_COUNTS,
        pendingFrames: new Map<number, PendingFrameEdit>(),
        pendingCount: 0,
        undoStack: [],
        redoStack: [],
        fourPointDraft: EMPTY_4P_DRAFT,
        twoPointDraft: EMPTY_2P_DRAFT,
        draftRedoPoints: EMPTY_POINTS,
        selectedBoxId: null,
        hoveredBoxId: null,
        isPlaying: false,
        isScrubbing: false,
        conflictState: null,
        reviewReport: null,
        frameReview: null,
      });
    },

    setFrame: (targetIdx) => {
      const state = get();
      if (state.frameCount <= 0 || !state.sampleId) return false;
      const nextIdx = clamp(Math.floor(targetIdx), 0, state.frameCount - 1);
      if (nextIdx === state.frameIdx) return false;

      const delta = nextIdx - state.frameIdx;
      const direction: -1 | 1 = delta < 0 ? -1 : 1;
      const stepSize = Math.max(1, Math.abs(delta));

      const entityId = state.entityOfFrame[nextIdx] ?? nextIdx;
      const labelSource = (state.effectiveLabelSource[nextIdx] ?? 0) as LabelSourceCode;
      const { boxes, loaded } = resolveBoxesForFrame(nextIdx, state.pendingFrames);

      const targetBitmapKey =
        entityId >= 0
          ? entityBitmapKey(state.sampleId, entityId)
          : frameBitmapKey(state.sampleId, nextIdx);

      const sameEntityAsCurrent =
        entityId >= 0 && entityId === state.currentEntityId && state.currentBitmap !== null;
      const cachedBitmap = sameEntityAsCurrent
        ? (getCachedEntityBitmap(state.sampleId, entityId, { pin: true }) ?? state.currentBitmap)
        : entityId >= 0
          ? getCachedEntityBitmap(state.sampleId, entityId, { pin: true })
          : getCachedFrameBitmap(state.sampleId, nextIdx, { pin: true });

      arena.bitmapRequestSeq += 1;
      const reqSeq = arena.bitmapRequestSeq;

      set({
        frameIdx: nextIdx,
        currentEntityId: entityId,
        currentBitmap: cachedBitmap,
        currentBitmapKey: cachedBitmap ? targetBitmapKey : null,
        currentBitmapFailed: false,
        frameReview: null,
        currentBoxes: boxes,
        currentLabelSource: labelSource,
        currentFrameLoaded: loaded,
        lastNavDirection: direction,
        lastNavStepSize: stepSize,
        selectedBoxId: null,
        hoveredBoxId: null,
        fourPointDraft: EMPTY_4P_DRAFT,
        twoPointDraft: EMPTY_2P_DRAFT,
        draftRedoPoints: EMPTY_POINTS,
      });

      scheduleBitmapLoadAndPrefetch(
        state.sampleId,
        nextIdx,
        entityId,
        targetBitmapKey,
        cachedBitmap,
        state.sampleDetail?.mcap_cached,
        direction,
        stepSize,
        state.isScrubbing,
        state.isPlaying,
        state.baseUrl,
        reqSeq
      );

      requestAdjacentWindows(state.sampleId, nextIdx, state.frameCount, direction);

      return true;
    },

    stepFrame: (delta) => {
      const state = get();
      if (state.frameCount <= 0) return false;
      return state.setFrame(state.frameIdx + delta);
    },

    setScrubbing: (scrubbing) => {
      const prev = get().isScrubbing;
      if (prev === scrubbing) return;
      set({ isScrubbing: scrubbing });
      if (!scrubbing) {
        const state = get();
        if (state.sampleId && state.frameCount > 0) {
          const target = arena.deferredWindowFrame ?? state.frameIdx;
          arena.deferredWindowFrame = null;
          requestAdjacentWindows(state.sampleId, target, state.frameCount, state.lastNavDirection);
          if (state.sampleDetail?.mcap_cached !== false) {
            const targetEntity = state.entityOfFrame[target] ?? target;
            const targetKey =
              targetEntity >= 0
                ? entityBitmapKey(state.sampleId, targetEntity)
                : frameBitmapKey(state.sampleId, target);
            scheduleBitmapLoadAndPrefetch(
              state.sampleId,
              target,
              targetEntity,
              targetKey,
              state.currentBitmap,
              state.sampleDetail?.mcap_cached,
              state.lastNavDirection,
              1,
              false,
              state.isPlaying,
              state.baseUrl,
              arena.bitmapRequestSeq
            );
          }
        }
      }
    },

    setPlaying: (playing) => {
      set({ isPlaying: playing });
    },

    togglePlayback: () => {
      set((s) => ({ isPlaying: !s.isPlaying }));
    },

    setPlaybackFps: (fps) => {
      set({ playbackFps: clamp(fps, 1, 120) });
    },

    jumpToNextUnverified: (direction = 1) => {
      const state = get();
      const n = state.frameCount;
      if (n <= 0) return false;
      const track = state.effectiveLabelSource;
      for (let step = 1; step < n; step++) {
        const idx = (state.frameIdx + direction * step + n) % n;
        const src = track[idx]!;
        if (src !== LABEL_SOURCE.HUMAN_VERIFIED && src !== LABEL_SOURCE.HUMAN_SKIP) {
          return state.setFrame(idx);
        }
      }
      return false;
    },

    jumpToNextKeyframe: (direction = 1) => {
      const state = get();
      const n = state.frameCount;
      if (n <= 0) return false;
      const eTrack = state.entityOfFrame;
      const curEntity = eTrack[state.frameIdx] ?? state.frameIdx;
      let idx = state.frameIdx + direction;
      while (idx >= 0 && idx < n) {
        if ((eTrack[idx] ?? idx) !== curEntity) {
          if (direction < 0) {
            const [runStart] = findDuplicateEntityRun(eTrack, idx);
            return state.setFrame(runStart);
          }
          return state.setFrame(idx);
        }
        idx += direction;
      }
      return false;
    },

    jumpToNextIssue: (direction = 1) => {
      const state = get();
      const issues = state.reviewReport?.issues.filter((it) => it.status === "open") ?? [];
      if (issues.length === 0) return false;
      const anchors = Array.from(new Set(issues.map((it) => it.anchor_frame))).sort(
        (a, b) => a - b
      );
      if (direction > 0) {
        const next = anchors.find((f) => f > state.frameIdx) ?? anchors[0]!;
        return state.setFrame(next);
      }
      const prev =
        [...anchors].reverse().find((f) => f < state.frameIdx) ?? anchors[anchors.length - 1]!;
      return state.setFrame(prev);
    },

    setDrawMode: (mode) => {
      set((s) => ({
        drawMode: mode,
        lastBoxDrawMode: mode === "4points" || mode === "2points" ? mode : s.lastBoxDrawMode,
        fourPointDraft: EMPTY_4P_DRAFT,
        twoPointDraft: EMPTY_2P_DRAFT,
        draftRedoPoints: EMPTY_POINTS,
      }));
    },

    armDrawingShortcut: () => {
      set((s) => ({
        drawMode: s.lastBoxDrawMode,
        selectedBoxId: null,
        fourPointDraft: EMPTY_4P_DRAFT,
        twoPointDraft: EMPTY_2P_DRAFT,
        draftRedoPoints: EMPTY_POINTS,
      }));
    },

    setRepeatDraw: (repeat) => set({ repeatDraw: repeat }),
    setOutsideDim: (enabled) => set({ outsideDim: enabled }),
    setExpandDuplicateRun: (enabled) => set({ expandDuplicateRun: enabled }),
    setActiveClassId: (clsId) => set({ activeClassId: clsId }),
    selectBox: (boxId) => set({ selectedBoxId: boxId }),
    hoverBox: (boxId) => set({ hoveredBoxId: boxId }),

    replaceFrameBoxes: (frameIdx, boxes, options) => {
      const state = get();
      const requestedSource = options?.labelSource ?? LABEL_SOURCE.HUMAN_VERIFIED;
      const shouldExpand =
        (options?.expandDuplicateRun ?? state.expandDuplicateRun) &&
        arena.baseLabelSource[frameIdx] !== LABEL_SOURCE.AUTO_PRELABEL &&
        state.effectiveLabelSource[frameIdx] !== LABEL_SOURCE.AUTO_PRELABEL;
      const [runStart, runEnd] = editableRun(state, frameIdx, shouldExpand);

      const targets: number[] = [];
      for (let f = runStart; f <= runEnd; f++) targets.push(f);

      const frozenBoxes = boxes.map((b) => ({ ...b }));
      return applyPendingMutation(
        targets,
        (f) => ({
          frameIdx: f,
          // A manual drag or relabel is not a review, including duplicate entities.
          labelSource:
            requestedSource === LABEL_SOURCE.HUMAN_VERIFIED &&
            (arena.baseLabelSource[f] === LABEL_SOURCE.AUTO_PRELABEL ||
              state.effectiveLabelSource[f] === LABEL_SOURCE.AUTO_PRELABEL ||
              (arena.baseLabelSource[f] === LABEL_SOURCE.UNLABELED &&
                state.reviewReport?.issues.some(
                  (issue) =>
                    isActionableProposalIssue(issue) &&
                    f >= issue.start_frame &&
                    f <= issue.end_frame
                )))
              ? LABEL_SOURCE.AUTO_PRELABEL
              : requestedSource,
          validMask: VALID_MASK.YOLO_BOXES,
          boxes: frozenBoxes,
          expandDuplicateRun: shouldExpand,
        }),
        options?.kind ?? "replace_boxes",
        frameIdx
      );
    },

    addBoxFromPixels: (rect, clsId) => {
      const state = get();
      if (!state.sampleId) return { ok: false, reason: "NO_SAMPLE" };
      if (state.writerLease !== "ui") return { ok: false, reason: "MCP_LEASE_ACTIVE" };
      if (!state.currentFrameLoaded) return { ok: false, reason: "INVALID_BOX" };

      const clampedRect = normalizePixelRect(rect, state.imageWidth, state.imageHeight);
      if (!isNonDegenerateRect(clampedRect)) {
        return { ok: false, reason: "INVALID_BOX" };
      }

      const targetCls = typeof clsId === "number" ? clsId : state.activeClassId;
      const newId = arena.nextBoxIdSeq++;
      const newBox = pixelRectToNormalizedBox(clampedRect, state.imageWidth, state.imageHeight, {
        id: newId,
        cls: targetCls,
        conf: 1.0,
      });
      if (newBox.w <= 0 || newBox.h <= 0) {
        return { ok: false, reason: "INVALID_BOX" };
      }

      const nextBoxes = [...state.currentBoxes, newBox];
      const res = state.replaceFrameBoxes(state.frameIdx, nextBoxes, {
        labelSource: LABEL_SOURCE.HUMAN_VERIFIED,
        kind: "add_box",
      });
      if (res.ok) {
        set({
          selectedBoxId: state.repeatDraw ? null : newId,
          drawMode: state.repeatDraw ? state.drawMode : "select",
        });
      }
      return res;
    },

    updateBoxFromPixels: (boxId, rect) => {
      const state = get();
      const idx = state.currentBoxes.findIndex((b) => b.id === boxId);
      if (idx < 0) return { ok: false, reason: "INVALID_BOX" };
      const clampedRect = normalizePixelRect(rect, state.imageWidth, state.imageHeight);
      if (!isNonDegenerateRect(clampedRect)) {
        return { ok: false, reason: "INVALID_BOX" };
      }
      const prev = state.currentBoxes[idx]!;
      const updated = pixelRectToNormalizedBox(clampedRect, state.imageWidth, state.imageHeight, {
        id: prev.id,
        cls: prev.cls,
        conf: 1.0,
      });
      const nextBoxes = state.currentBoxes.map((b, i) => (i === idx ? updated : b));
      return state.replaceFrameBoxes(state.frameIdx, nextBoxes, {
        labelSource: LABEL_SOURCE.HUMAN_VERIFIED,
        kind: "resize_or_move_box",
      });
    },

    nudgeSelectedBox: (dxPx, dyPx) => {
      const state = get();
      if (!state.sampleId) return { ok: false, reason: "NO_SAMPLE" };
      if (state.writerLease !== "ui" || state.saving) {
        return { ok: false, reason: "MCP_LEASE_ACTIVE" };
      }
      if (state.selectedBoxId === null) return { ok: false, reason: "INVALID_BOX" };
      const box = state.currentBoxes.find((b) => b.id === state.selectedBoxId);
      if (!box) return { ok: false, reason: "INVALID_BOX" };
      const rect = normalizedBoxToPixelRect(box, state.imageWidth, state.imageHeight);
      const nextRect = applyMoveRectDrag(rect, dxPx, dyPx, state.imageWidth, state.imageHeight);
      if (
        Math.abs(nextRect.x1 - rect.x1) < 1e-6 &&
        Math.abs(nextRect.y1 - rect.y1) < 1e-6 &&
        Math.abs(nextRect.x2 - rect.x2) < 1e-6 &&
        Math.abs(nextRect.y2 - rect.y2) < 1e-6
      ) {
        return { ok: true, mutatedFrames: 0 };
      }
      return state.updateBoxFromPixels(box.id, nextRect);
    },

    placeFourPointDraftPoint: (rawPoint) => {
      const state = get();
      if (
        !state.sampleId ||
        state.writerLease !== "ui" ||
        state.saving ||
        state.drawMode !== "4points" ||
        !state.currentFrameLoaded
      ) {
        return { status: "collecting", draft: state.fourPointDraft };
      }
      const outcome = placeCvat4Point(
        state.fourPointDraft,
        rawPoint,
        state.imageWidth,
        state.imageHeight
      );
      if (outcome.status === "collecting") {
        set({
          fourPointDraft: outcome.draft,
          draftRedoPoints: EMPTY_POINTS,
        });
        return outcome;
      }
      set({
        fourPointDraft: EMPTY_4P_DRAFT,
        draftRedoPoints: EMPTY_POINTS,
      });
      if (outcome.status === "finalized") {
        state.addBoxFromPixels(outcome.rect);
      }
      return outcome;
    },

    beginTwoPointDraft: (rawPoint) => {
      const state = get();
      const draft = beginCvat2Point(rawPoint, state.imageWidth, state.imageHeight);
      set({
        twoPointDraft: draft,
        draftRedoPoints: EMPTY_POINTS,
      });
      return draft;
    },

    completeTwoPointDraftOnRelease: (rawReleasePoint) => {
      const state = get();
      const outcome = completeCvat2PointOnRelease(
        state.twoPointDraft,
        rawReleasePoint,
        state.imageWidth,
        state.imageHeight
      );
      set({
        twoPointDraft: outcome.draft,
        draftRedoPoints: EMPTY_POINTS,
      });
      if (outcome.status === "finalized") {
        state.addBoxFromPixels(outcome.rect);
      }
      return outcome;
    },

    undoDraftPoint: () => {
      const state = get();
      if (state.saving || state.writerLease !== "ui") return false;
      if (state.drawMode === "4points" && state.fourPointDraft.points.length > 0) {
        const pts = state.fourPointDraft.points;
        const popped = pts[pts.length - 1]!;
        set({
          fourPointDraft: { points: pts.slice(0, -1) },
          draftRedoPoints: [...state.draftRedoPoints, popped],
        });
        return true;
      }
      if (state.drawMode === "2points" && state.twoPointDraft.anchor !== null) {
        set({
          twoPointDraft: createEmpty2PointDraft(),
          draftRedoPoints: [...state.draftRedoPoints, state.twoPointDraft.anchor],
        });
        return true;
      }
      return false;
    },

    redoDraftPoint: () => {
      const state = get();
      if (state.saving || state.writerLease !== "ui" || state.draftRedoPoints.length === 0) {
        return false;
      }
      const nextRedo = state.draftRedoPoints.slice(0, -1);
      const restored = state.draftRedoPoints[state.draftRedoPoints.length - 1]!;
      if (state.drawMode === "4points" && state.fourPointDraft.points.length < 3) {
        set({
          fourPointDraft: { points: [...state.fourPointDraft.points, restored] },
          draftRedoPoints: nextRedo,
        });
        return true;
      }
      if (state.drawMode === "2points" && state.twoPointDraft.anchor === null) {
        set({
          twoPointDraft: { anchor: restored, awaitingSecondClick: true },
          draftRedoPoints: nextRedo,
        });
        return true;
      }
      return false;
    },

    cancelDraft: () => {
      const state = get();
      if (
        state.fourPointDraft.points.length === 0 &&
        state.twoPointDraft.anchor === null &&
        state.draftRedoPoints.length === 0
      ) {
        return;
      }
      set({
        fourPointDraft: createEmpty4PointDraft(),
        twoPointDraft: createEmpty2PointDraft(),
        draftRedoPoints: EMPTY_POINTS,
      });
    },

    deleteBox: (boxId) => {
      const state = get();
      const nextBoxes = state.currentBoxes.filter((b) => b.id !== boxId);
      if (nextBoxes.length === state.currentBoxes.length) {
        return { ok: false, reason: "INVALID_BOX" };
      }
      const res = state.replaceFrameBoxes(state.frameIdx, nextBoxes, {
        labelSource: LABEL_SOURCE.HUMAN_VERIFIED,
        kind: "delete_box",
      });
      if (res.ok && state.selectedBoxId === boxId) {
        set({ selectedBoxId: null });
      }
      return res;
    },

    deleteSelectedBox: () => {
      const selected = get().selectedBoxId;
      if (selected === null) return { ok: false, reason: "INVALID_BOX" };
      return get().deleteBox(selected);
    },

    relabelBox: (boxId, nextClsId) => {
      const state = get();
      const idx = state.currentBoxes.findIndex((b) => b.id === boxId);
      if (idx < 0) return { ok: false, reason: "INVALID_BOX" };
      const nextBoxes = state.currentBoxes.map((b, i) =>
        i === idx ? { ...b, cls: nextClsId, conf: 1.0 } : b
      );
      set({ activeClassId: nextClsId });
      return state.replaceFrameBoxes(state.frameIdx, nextBoxes, {
        labelSource: LABEL_SOURCE.HUMAN_VERIFIED,
        kind: "relabel_box",
      });
    },

    applySquadSlotHotkey: (slotIndexZeroBased) => {
      const state = get();
      const role = state.formationRoles[slotIndexZeroBased];
      if (role && typeof role.cls_id === "number") {
        if (state.selectedBoxId !== null) {
          return state.relabelBox(state.selectedBoxId, role.cls_id);
        }
        set({ activeClassId: role.cls_id });
        return { ok: true, selectedClassId: role.cls_id };
      }
      const fallback = state.yoloClasses[slotIndexZeroBased];
      if (fallback) {
        if (state.selectedBoxId !== null) {
          return state.relabelBox(state.selectedBoxId, fallback.id);
        }
        set({ activeClassId: fallback.id });
        return { ok: true, selectedClassId: fallback.id };
      }
      return { ok: false, reason: "INVALID_BOX" };
    },

    applyHpBarHotkey: () => {
      const state = get();
      const classes =
        state.yoloClasses.length > 0 ? state.yoloClasses : (state.sampleDetail?.yolo_classes ?? []);
      const hpCls = classes.find((c) => c.name === STU_H_BAR_CLASS_NAME);
      if (!hpCls) {
        return { ok: false, reason: "CLASS_NOT_FOUND" };
      }
      if (state.selectedBoxId !== null) {
        return state.relabelBox(state.selectedBoxId, hpCls.id);
      }
      set({ activeClassId: hpCls.id });
      return { ok: true, selectedClassId: hpCls.id };
    },

    registerAndSelectClass: async (name) => {
      try {
        const res = await registerYoloClass(name, undefined, arena.apiOptions);
        const created: YoloClassEntry = { id: res.id, name: res.name };
        set((s) => ({
          yoloClasses: res.yolo_classes?.length ? res.yolo_classes : [...s.yoloClasses, created],
          formationRoles: s.formationRoles.map((r) =>
            r.name === res.name ? { ...r, cls_id: res.id } : r
          ),
          activeClassId: res.id,
        }));
        const selectedBox = get().selectedBoxId;
        if (selectedBox !== null) {
          get().relabelBox(selectedBox, res.id);
        }
        return created;
      } catch (err) {
        set({ lastError: err instanceof Error ? err.message : String(err) });
        return null;
      }
    },

    verifyCurrentFrame: () => get().openFrameReview(),

    markCurrentFrameNegative: () => get().openFrameReview(undefined, true),

    markCurrentFrameSkip: () => {
      const state = get();
      const [runStart, runEnd] = editableRun(state, state.frameIdx, state.expandDuplicateRun);
      const targets: number[] = [];
      for (let f = runStart; f <= runEnd; f++) targets.push(f);
      set({ selectedBoxId: null });
      return applyPendingMutation(
        targets,
        (f) => ({
          frameIdx: f,
          labelSource: LABEL_SOURCE.HUMAN_SKIP,
          validMask: 0,
          boxes: EMPTY_BOXES,
          expandDuplicateRun: state.expandDuplicateRun,
        }),
        "skip_frame",
        state.frameIdx
      );
    },

    clearCurrentFrame: () => {
      const state = get();
      const [runStart, runEnd] = editableRun(state, state.frameIdx, state.expandDuplicateRun);
      const targets: number[] = [];
      for (let f = runStart; f <= runEnd; f++) targets.push(f);
      set({ selectedBoxId: null });
      return applyPendingMutation(
        targets,
        (f) => ({
          frameIdx: f,
          labelSource: LABEL_SOURCE.UNLABELED,
          validMask: 0,
          boxes: EMPTY_BOXES,
          expandDuplicateRun: state.expandDuplicateRun,
        }),
        "clear_frame",
        state.frameIdx
      );
    },

    undo: () => {
      const state = get();
      if (state.saving || state.writerLease !== "ui") return false;
      if (get().undoDraftPoint()) return true;
      if (state.undoStack.length === 0) return false;
      const entry = state.undoStack[state.undoStack.length - 1]!;
      const nextUndo = state.undoStack.slice(0, -1);

      let nextCounts = state.sourceCounts;
      const pendingMap = state.pendingFrames;
      const effSource = state.effectiveLabelSource;
      const effBoxes = state.effectiveBoxCount;

      for (let i = entry.deltas.length - 1; i >= 0; i--) {
        const d = entry.deltas[i]!;
        const curSrc = (effSource[d.frameIdx] ?? 0) as LabelSourceCode;
        if (d.prevPending) {
          pendingMap.set(d.frameIdx, d.prevPending);
        } else {
          pendingMap.delete(d.frameIdx);
        }
        effSource[d.frameIdx] = d.prevSource;
        effBoxes[d.frameIdx] = d.prevBoxCount;
        nextCounts = adjustSourceCounts(nextCounts, curSrc, d.prevSource);
      }

      const { boxes, loaded } = resolveBoxesForFrame(state.frameIdx, pendingMap);
      set({
        undoStack: nextUndo,
        redoStack: [...state.redoStack, entry],
        pendingCount: pendingMap.size,
        sourceCounts: nextCounts,
        currentBoxes: boxes,
        currentLabelSource: (effSource[state.frameIdx] ?? 0) as LabelSourceCode,
        currentFrameLoaded: loaded,
        selectedBoxId: null,
        fourPointDraft: EMPTY_4P_DRAFT,
        twoPointDraft: EMPTY_2P_DRAFT,
        draftRedoPoints: EMPTY_POINTS,
        timelineVersion: state.timelineVersion + 1,
      });
      if (
        entry.focusFrameIdx !== state.frameIdx &&
        entry.focusFrameIdx >= 0 &&
        entry.focusFrameIdx < state.frameCount
      ) {
        get().setFrame(entry.focusFrameIdx);
      }
      return true;
    },

    redo: () => {
      const state = get();
      if (state.saving || state.writerLease !== "ui") return false;
      if (get().redoDraftPoint()) return true;
      if (state.redoStack.length === 0) return false;
      const entry = state.redoStack[state.redoStack.length - 1]!;
      const nextRedo = state.redoStack.slice(0, -1);

      let nextCounts = state.sourceCounts;
      const pendingMap = state.pendingFrames;
      const effSource = state.effectiveLabelSource;
      const effBoxes = state.effectiveBoxCount;

      for (let i = 0; i < entry.deltas.length; i++) {
        const d = entry.deltas[i]!;
        const curSrc = (effSource[d.frameIdx] ?? 0) as LabelSourceCode;
        if (d.nextPending) {
          pendingMap.set(d.frameIdx, d.nextPending);
        } else {
          pendingMap.delete(d.frameIdx);
        }
        effSource[d.frameIdx] = d.nextSource;
        effBoxes[d.frameIdx] = d.nextBoxCount;
        nextCounts = adjustSourceCounts(nextCounts, curSrc, d.nextSource);
      }

      const { boxes, loaded } = resolveBoxesForFrame(state.frameIdx, pendingMap);
      set({
        undoStack: [...state.undoStack, entry],
        redoStack: nextRedo,
        pendingCount: pendingMap.size,
        sourceCounts: nextCounts,
        currentBoxes: boxes,
        currentLabelSource: (effSource[state.frameIdx] ?? 0) as LabelSourceCode,
        currentFrameLoaded: loaded,
        selectedBoxId: null,
        fourPointDraft: EMPTY_4P_DRAFT,
        twoPointDraft: EMPTY_2P_DRAFT,
        draftRedoPoints: EMPTY_POINTS,
        timelineVersion: state.timelineVersion + 1,
      });
      if (
        entry.focusFrameIdx !== state.frameIdx &&
        entry.focusFrameIdx >= 0 &&
        entry.focusFrameIdx < state.frameCount
      ) {
        get().setFrame(entry.focusFrameIdx);
      }
      return true;
    },

    discardPending: () => {
      const state = get();
      if (state.pendingFrames.size === 0) return;
      for (const f of state.pendingFrames.keys()) {
        state.effectiveLabelSource[f] = arena.baseLabelSource[f] ?? 0;
        state.effectiveBoxCount[f] = arena.baseBoxCount[f] ?? 0;
      }
      state.pendingFrames.clear();
      const sourceCounts = computeFrameSourceCounts(state.effectiveLabelSource);
      const { boxes, loaded } = resolveBoxesForFrame(state.frameIdx, state.pendingFrames);
      set({
        pendingCount: 0,
        undoStack: [],
        redoStack: [],
        fourPointDraft: EMPTY_4P_DRAFT,
        twoPointDraft: EMPTY_2P_DRAFT,
        draftRedoPoints: EMPTY_POINTS,
        sourceCounts,
        currentBoxes: boxes,
        currentLabelSource: (state.effectiveLabelSource[state.frameIdx] ?? 0) as LabelSourceCode,
        currentFrameLoaded: loaded,
        selectedBoxId: null,
        timelineVersion: state.timelineVersion + 1,
      });
    },

    savePending: async () => {
      const state = get();
      if (!state.sampleId) {
        return { ok: false, conflict: false, message: "No active sample" };
      }
      if (state.saving || state.writerLease !== "ui") {
        return { ok: false, conflict: false, message: "WRITER_BUSY" };
      }
      if (state.pendingFrames.size === 0) {
        return {
          ok: true,
          mutatedFrames: 0,
          labelsSha256: state.labelsSha256,
          elapsedMs: 0,
        };
      }

      for (const [frame, edit] of state.pendingFrames) {
        const protectedBase =
          arena.baseLabelSource[frame] === LABEL_SOURCE.HUMAN_VERIFIED ||
          arena.baseLabelSource[frame] === LABEL_SOURCE.HUMAN_SKIP;
        if (protectedBase && edit.labelSource === LABEL_SOURCE.AUTO_PRELABEL) {
          return {
            ok: false,
            conflict: false,
            message: "FRAME_VERIFICATION_REQUIRED · " + (frame + 1),
          };
        }
      }
      set({ saving: true, lastError: null });
      const startedAt = performance.now();
      const operations = buildBatchedPatchOperations(state.pendingFrames, state.entityOfFrame);

      try {
        const res: PatchLabelsResponse = await patchSampleLabels(
          state.sampleId,
          {
            expected_labels_sha256: state.labelsSha256,
            actor: "human_ui",
            target_label_source: LABEL_SOURCE.HUMAN_VERIFIED,
            checked_frames: Array.from(state.pendingFrames.values())
              .filter((e) => e.checked)
              .map((e) => e.frameIdx),
            operations,
          },
          arena.apiOptions
        );

        // Commit pending edits into base tracks & cached windows in O(pendingFrames.size)
        for (const [f, edit] of state.pendingFrames.entries()) {
          arena.baseLabelSource[f] = edit.labelSource;
          arena.baseBoxCount[f] = Math.min(255, edit.boxes.length);
          const bStart = windowBucketStartForFrame(f);
          const bucket = arena.windowCache.get(bStart);
          if (bucket) {
            const offset = f - bucket.start;
            if (offset >= 0 && offset < bucket.frames.length) {
              bucket.frames[offset] = {
                f,
                e: state.entityOfFrame[f] ?? f,
                s: edit.labelSource,
                m: edit.validMask,
                boxes: edit.boxes,
              };
            }
          }
        }

        state.pendingFrames.clear();
        const elapsedMs = res.elapsed_ms ?? performance.now() - startedAt;

        set({
          saving: false,
          labelsSha256: res.labels_sha256,
          pendingCount: 0,
          undoStack: [],
          redoStack: [],
          fourPointDraft: EMPTY_4P_DRAFT,
          twoPointDraft: EMPTY_2P_DRAFT,
          draftRedoPoints: EMPTY_POINTS,
          conflictState: null,
          timelineVersion: get().timelineVersion + 1,
        });

        return {
          ok: true,
          mutatedFrames: res.mutated_frames,
          labelsSha256: res.labels_sha256,
          elapsedMs,
        };
      } catch (err) {
        const isConflict = err instanceof AnnotatorApiError && err.status === 409;
        const message = err instanceof Error ? err.message : String(err);
        if (isConflict) {
          const detailObj =
            err instanceof AnnotatorApiError && typeof err.detail === "object" && err.detail
              ? (err.detail as Record<string, unknown>)
              : {};
          const remoteSha =
            typeof detailObj.current_sha256 === "string"
              ? detailObj.current_sha256
              : typeof detailObj.labels_sha256 === "string"
                ? detailObj.labels_sha256
                : "";
          set({
            saving: false,
            lastError: message,
            conflictState: {
              sampleId: state.sampleId,
              expectedSha256: state.labelsSha256,
              remoteSha256: remoteSha,
              message,
            },
          });
        } else {
          set({ saving: false, lastError: message });
        }
        return { ok: false, conflict: isConflict, message };
      }
    },

    toggleWriterLease: async (targetLease) => {
      const state = get();
      if (targetLease === "mcp" && state.pendingFrames.size > 0) {
        set({ dirtyLeasePrompt: true });
        return { ok: false, reason: "DIRTY_DRAFT" };
      }
      if (!state.sampleId) {
        set({ writerLease: targetLease, dirtyLeasePrompt: false });
        return { ok: true };
      }
      try {
        const res = await setSampleWriterLease(state.sampleId, targetLease, arena.apiOptions);
        set({
          writerLease: res.writer_lease,
          dirtyLeasePrompt: false,
          lastError: null,
          ...(res.writer_lease === "mcp"
            ? {
                fourPointDraft: EMPTY_4P_DRAFT,
                twoPointDraft: EMPTY_2P_DRAFT,
                draftRedoPoints: EMPTY_POINTS,
              }
            : {}),
        });
        return { ok: true };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        set({ lastError: message });
        return { ok: false, reason: "REQUEST_FAILED", message };
      }
    },

    saveAndEnableMcp: async () => {
      const saved = await get().savePending();
      if (!saved.ok) return false;
      const toggled = await get().toggleWriterLease("mcp");
      return toggled.ok;
    },

    discardAndEnableMcp: async () => {
      get().discardPending();
      const toggled = await get().toggleWriterLease("mcp");
      return toggled.ok;
    },

    dismissDirtyLeasePrompt: () => set({ dirtyLeasePrompt: false }),
    dismissConflict: () => set({ conflictState: null }),

    reloadFromServer: async () => {
      const state = get();
      if (!state.sampleId) return false;
      return state.openSample(state.sampleId, state.frameIdx);
    },

    refreshReviewReport: async () => {
      const sampleId = get().sampleId;
      if (!sampleId) return null;
      try {
        const report = await fetchSampleReview(sampleId, arena.apiOptions);
        if (get().sampleId !== sampleId) return null;
        set({
          reviewReport: report,
          reviewSha256: report.review_sha256 ?? get().reviewSha256,
        });
        return report;
      } catch {
        return null;
      }
    },

    previewFrameBoxes: (frame, raw, labelsSha) => {
      const s = get();
      if (
        !s.sampleId ||
        !canReviewFrame(s) ||
        s.pendingCount ||
        labelsSha !== s.labelsSha256 ||
        frame !== s.frameIdx
      )
        return false;
      const boxes = proposalBoxes(s, raw);
      if (!boxes) return false;
      set({
        frameReview: {
          frame,
          entity: s.currentEntityId,
          sample: s.sampleId,
          labelsSha,
          reviewSha: s.reviewSha256,
          oldBoxes: s.currentBoxes,
          boxes,
          preview: true,
        },
      });
      return true;
    },

    openFrameReview: (issueId, negative = false) => {
      const s = get();
      if (!canReviewFrame(s) || !s.sampleId) return false;
      const boxes = issueId ? getReviewBoxes(s, issueId) : negative ? EMPTY_BOXES : s.currentBoxes;
      if (!boxes) return false;
      set({
        frameReview: {
          frame: s.frameIdx,
          entity: s.currentEntityId,
          sample: s.sampleId,
          labelsSha: s.labelsSha256,
          reviewSha: s.reviewSha256,
          issueId,
          oldBoxes: s.currentBoxes,
          boxes,
        },
      });
      return true;
    },

    closeFrameReview: () => set({ frameReview: null }),

    confirmFrameReview: async (review, boxes, bodyChecked, hpChecked) => {
      const s = get();
      if (
        review.preview ||
        !bodyChecked ||
        !hpChecked ||
        !canReviewFrame(s) ||
        !matchesReview(s, review) ||
        (review.boxes.length > 0 && boxes.length === 0) ||
        !boxes.every(validBox)
      )
        return false;
      // Changing an estimate never accepts the original proposal.
      if (!review.issueId || !areBoxArraysEqual(boxes, review.boxes)) {
        const draft = Boolean(review.issueId);
        const reviewed = boxes.map((box) => ({ ...box, id: arena.nextBoxIdSeq++ }));
        const result = applyPendingMutation(
          [s.frameIdx],
          (f) => ({
            frameIdx: f,
            boxes: reviewed,
            expandDuplicateRun: false,
            labelSource: draft ? LABEL_SOURCE.AUTO_PRELABEL : LABEL_SOURCE.HUMAN_VERIFIED,
            validMask: VALID_MASK.YOLO_BOXES,
            checked: !draft,
          }),
          "review_frame",
          s.frameIdx
        );
        if (result.ok) set({ frameReview: null, selectedBoxId: null });
        return result.ok;
      }

      const request = {
        actor: "human_ui" as const,
        issue_id: review.issueId,
        expected_labels_sha256: review.labelsSha,
        expected_review_sha256: review.reviewSha,
      };
      set({ saving: true, lastError: null });
      try {
        const verified = await mutateSampleReview(
          review.sample,
          {
            ...request,
            op: "verify_proposal",
            body_checked: true,
            hp_checked: true,
          },
          arena.apiOptions
        );
        if (
          !verified.verification_token ||
          verified.labels_sha256 !== review.labelsSha ||
          verified.review_sha256 !== review.reviewSha ||
          !matchesReview(get(), review)
        ) {
          throw new Error("REVIEW_CHANGED");
        }
        const result = await mutateSampleReview(
          review.sample,
          {
            ...request,
            op: "resolve",
            action: "accept",
            verification_token: verified.verification_token,
          },
          arena.apiOptions
        );
        if (
          result.ok === false ||
          !result.report?.issues.some((it) => it.id === review.issueId && it.status === "accepted")
        ) {
          throw new Error("ACCEPT_NOT_CONFIRMED");
        }
        if (get().sampleId === review.sample) {
          set({ frameReview: null });
          if (!(await get().reloadFromServer())) throw new Error("RELOAD_REQUIRED");
        }
        return true;
      } catch (err) {
        if (get().sampleId === review.sample) {
          set({ frameReview: null });
          await get().reloadFromServer();
          set({ lastError: err instanceof Error ? err.message : String(err) });
        }
        return false;
      } finally {
        set({ saving: false });
      }
    },

    dismissReviewIssue: async (issueId) => {
      const state = get();
      if (!state.sampleId) return false;
      try {
        const revRes = await mutateSampleReview(
          state.sampleId,
          {
            op: "resolve",
            issue_id: issueId,
            action: "dismiss",
            expected_review_sha256: state.reviewSha256,
            expected_labels_sha256: state.labelsSha256,
            actor: "human_ui",
          },
          arena.apiOptions
        );
        set((s) => ({
          reviewSha256: revRes.review_sha256 ?? s.reviewSha256,
          reviewReport:
            revRes.report ??
            (s.reviewReport
              ? {
                  ...s.reviewReport,
                  issues: s.reviewReport.issues.map((it) =>
                    it.id === issueId ? { ...it, status: "dismissed" } : it
                  ),
                }
              : null),
        }));
        return true;
      } catch (err) {
        set({ lastError: err instanceof Error ? err.message : String(err) });
        return false;
      }
    },

    ingestWsEvent: (event) => {
      const state = get();
      switch (event.type) {
        case "lease_changed": {
          if (state.sampleId === event.sample_id) {
            set({
              writerLease: event.writer_lease,
              activeAiTool: event.active_tool ?? null,
              ...(event.writer_lease === "mcp"
                ? {
                    fourPointDraft: EMPTY_4P_DRAFT,
                    twoPointDraft: EMPTY_2P_DRAFT,
                    draftRedoPoints: EMPTY_POINTS,
                  }
                : {}),
            });
          }
          break;
        }
        case "labels_updated": {
          if (state.sampleId !== event.sample_id) break;
          if (event.labels_sha256 === state.labelsSha256 || (state.saving && state.frameReview))
            break;

          if (state.pendingFrames.size > 0 && state.writerLease === "ui") {
            set({
              conflictState: {
                sampleId: event.sample_id,
                expectedSha256: state.labelsSha256,
                remoteSha256: event.labels_sha256,
                changedRanges: event.changed_ranges,
                message: event.summary ?? "External label revision detected",
              },
            });
          } else {
            const sampleId = event.sample_id;
            const gen = arena.generation;
            void fetchSampleDetail(sampleId, arena.apiOptions)
              .then((detail) => {
                const latest = get();
                if (
                  gen !== arena.generation ||
                  latest.sampleId !== sampleId ||
                  (latest.pendingFrames.size > 0 && latest.writerLease === "ui")
                ) {
                  return;
                }
                latest.hydrateSampleDirectly(detail, latest.frameIdx);
                const refreshed = get();
                if (refreshed.frameCount > 0) {
                  requestAdjacentWindows(
                    sampleId,
                    refreshed.frameIdx,
                    refreshed.frameCount,
                    refreshed.lastNavDirection
                  );
                }
              })
              .catch(() => undefined);
          }
          break;
        }
        case "review_updated": {
          if (state.sampleId === event.sample_id) {
            void get().refreshReviewReport();
          }
          break;
        }
        case "pull_progress": {
          const downloaded = event.downloaded_bytes ?? event.received ?? 0;
          const total = event.total_bytes ?? event.total ?? 0;
          const normalizedStatus: SyncPullSampleProgress["status"] =
            event.status ?? (event.error ? "error" : event.done ? "done" : "downloading");
          const entry: SyncPullSampleProgress = {
            sample_id: event.sample_id,
            downloaded_bytes: downloaded,
            total_bytes: total,
            speed_bps: event.speed_bps,
            status: normalizedStatus,
            error: event.error,
          };
          set((s) => ({
            pullProgressBySample: {
              ...s.pullProgressBySample,
              [event.sample_id]: entry,
            },
          }));
          if (normalizedStatus === "done") {
            void get().refreshOverview();
          }
          break;
        }
        case "index_synced": {
          void get().refreshOverview();
          break;
        }
      }
    },

    connectLiveWs: () => {
      if (arena.wsConn) return;
      arena.wsConn = connectAnnotatorWebSocket({
        onEvent: (ev) => get().ingestWsEvent(ev),
        onStatusChange: (connected) =>
          set({ wsConnected: connected, ...(connected ? { daemonOnline: true } : {}) }),
      });
    },

    disconnectLiveWs: () => {
      if (arena.wsConn) {
        arena.wsConn.close();
        arena.wsConn = null;
      }
      set({ wsConnected: false });
    },

    getCachedWindowCount: () => arena.windowCache.size,

    resetStore: () => {
      get().disconnectLiveWs();
      get().closeSample();
      setAnnotatorBaseUrl(DEFAULT_ANNOTATOR_HTTP_BASE);
      set({
        baseUrl: DEFAULT_ANNOTATOR_HTTP_BASE,
        daemonOnline: false,
        health: null,
        overview: null,
        remoteStatus: null,
        pullProgressBySample: {},
        drawMode: "4points",
        lastBoxDrawMode: "4points",
        repeatDraw: true,
        outsideDim: false,
        expandDuplicateRun: true,
        activeClassId: 0,
        writerLease: "ui",
        activeAiTool: null,
        dirtyLeasePrompt: false,
        loadingOverview: false,
        loadingSample: false,
        saving: false,
        lastError: null,
      });
    },
  };
});
