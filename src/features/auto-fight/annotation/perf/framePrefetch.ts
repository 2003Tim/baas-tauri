import { ANNOTATION_WINDOW_SIZE } from "@/features/auto-fight/annotation/types";

export interface BidirectionalPrefetchArgs {
  readonly entityOfFrame: Int32Array;
  readonly frameIdx: number;
  readonly frameCount: number;
  readonly currentEntityId: number;
  readonly direction: -1 | 0 | 1;
  readonly isScrubbing: boolean;
  readonly isPlaying: boolean;
  readonly stepSize?: number;
}

function collectEntitiesInDirection(
  entityOfFrame: Int32Array,
  startFrame: number,
  frameCount: number,
  dir: -1 | 1,
  step: number,
  limit: number,
  seen: Set<number>
): number[] {
  const out: number[] = [];
  if (limit <= 0 || frameCount <= 0) return out;
  const maxIdx = Math.min(frameCount, entityOfFrame.length) - 1;
  const stride = Math.max(1, Math.floor(step));

  // Scan frame-by-frame (or stride-by-stride when fast stepping) until we gather `limit` distinct entity IDs.
  let f = startFrame + dir * stride;
  let scanned = 0;
  const maxScan = Math.max(limit * stride * 8, 64);
  while (f >= 0 && f <= maxIdx && out.length < limit && scanned < maxScan) {
    const eid = entityOfFrame[f]!;
    if (eid >= 0 && !seen.has(eid)) {
      seen.add(eid);
      out.push(eid);
    }
    f += dir * stride;
    scanned += 1;
  }
  return out;
}

/**
 * Computes an ordered list of unique entity IDs to prefetch around `frameIdx`.
 * Prioritizes immediate neighbors in the active travel direction while keeping
 * look-behind neighbors warm for instant direction reversal without flicker.
 */
export function collectBidirectionalEntityPrefetchTargets(
  args: BidirectionalPrefetchArgs
): readonly number[] {
  const {
    entityOfFrame,
    frameIdx,
    frameCount,
    currentEntityId,
    direction,
    isScrubbing,
    isPlaying,
    stepSize = 1,
  } = args;

  if (frameCount <= 1 || entityOfFrame.length === 0) return [];

  const seen = new Set<number>();
  if (currentEntityId >= 0) {
    seen.add(currentEntityId);
  }

  const primaryDir: -1 | 1 = isPlaying ? 1 : direction === -1 ? -1 : 1;
  const secondaryDir: -1 | 1 = primaryDir === 1 ? -1 : 1;
  const safeStep = Math.max(1, Math.floor(stepSize));

  let primaryCount: number;
  let secondaryCount: number;
  if (isPlaying) {
    primaryCount = 8;
    secondaryCount = 2;
  } else if (isScrubbing) {
    primaryCount = 6;
    secondaryCount = 1;
  } else {
    primaryCount = 6;
    secondaryCount = 3;
  }

  const targets: number[] = [];

  // When stepping by >1 (e.g. Shift+Arrow ±10), warm the exact stride landing frames first.
  if (!isPlaying && safeStep > 1) {
    const strideAhead = collectEntitiesInDirection(
      entityOfFrame,
      frameIdx,
      frameCount,
      primaryDir,
      safeStep,
      4,
      seen
    );
    const strideBehind = collectEntitiesInDirection(
      entityOfFrame,
      frameIdx,
      frameCount,
      secondaryDir,
      safeStep,
      1,
      seen
    );
    targets.push(...strideAhead, ...strideBehind);
  }

  const primaryList = collectEntitiesInDirection(
    entityOfFrame,
    frameIdx,
    frameCount,
    primaryDir,
    1,
    primaryCount,
    seen
  );
  const secondaryList = collectEntitiesInDirection(
    entityOfFrame,
    frameIdx,
    frameCount,
    secondaryDir,
    1,
    secondaryCount,
    seen
  );

  // Interleave so the first 2 steps ahead and the immediate 1 step behind decode first.
  let pi = 0;
  let si = 0;
  while (pi < primaryList.length || si < secondaryList.length) {
    if (pi < primaryList.length) targets.push(primaryList[pi++]!);
    if (pi < primaryList.length) targets.push(primaryList[pi++]!);
    if (si < secondaryList.length) targets.push(secondaryList[si++]!);
  }

  return targets;
}

/**
 * Returns window bucket start indices to keep warm around `frameIdx` so crossing
 * a window boundary never stalls waiting for box annotations.
 */
export function collectAdjacentWindowStarts(
  frameIdx: number,
  frameCount: number,
  direction: -1 | 0 | 1,
  windowSize: number = ANNOTATION_WINDOW_SIZE,
  marginFrames = 96
): readonly number[] {
  if (frameCount <= 0 || windowSize <= 0) return [];
  const clamped = Math.max(0, Math.min(frameCount - 1, Math.floor(frameIdx)));
  const currentBucket = Math.floor(clamped / windowSize) * windowSize;
  const offset = clamped - currentBucket;
  const buckets: number[] = [currentBucket];

  const nextBucket = currentBucket + windowSize;
  const prevBucket = currentBucket - windowSize;

  const nearUpper = offset >= windowSize - marginFrames;
  const nearLower = offset <= marginFrames;

  if (direction === -1) {
    if (nearLower && prevBucket >= 0) buckets.push(prevBucket);
    if (nearUpper && nextBucket < frameCount) buckets.push(nextBucket);
  } else {
    if (nearUpper && nextBucket < frameCount) buckets.push(nextBucket);
    if (nearLower && prevBucket >= 0) buckets.push(prevBucket);
  }

  return buckets;
}
