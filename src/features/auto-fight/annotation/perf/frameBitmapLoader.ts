import {
  buildEntityPngUrl,
  buildFramePngUrl,
  getAnnotatorBaseUrl,
} from "@/features/auto-fight/annotation/api/annotatorClient";
import { FRAME_BITMAP_CACHE_LIMIT } from "@/features/auto-fight/annotation/types";

export type FrameBitmapPriority = "current" | "prefetch";

export interface FrameBitmapLike {
  readonly width: number;
  readonly height: number;
  close?: () => void;
}

export interface FrameBitmapLoadResult {
  readonly key: string;
  readonly url: string;
  readonly bitmap: FrameBitmapLike;
  readonly cacheHit: boolean;
  readonly joinedInFlight: boolean;
}

interface BitmapConsumer {
  readonly priority: FrameBitmapPriority;
  readonly joinedInFlight: boolean;
  readonly resolve: (result: FrameBitmapLoadResult) => void;
  readonly reject: (error: Error) => void;
}

interface BitmapTask {
  readonly key: string;
  readonly sampleId: string;
  readonly url: string;
  priority: FrameBitmapPriority;
  readonly order: number;
  status: "queued" | "loading";
  startedPriority: FrameBitmapPriority | null;
  finished: boolean;
  readonly abortController: AbortController;
  readonly consumers: Set<BitmapConsumer>;
}

export interface FrameBitmapLoaderConfig {
  readonly cacheLimit?: number;
  readonly maxTotalLoads?: number;
  readonly maxPrefetchLoads?: number;
  readonly fetchBlob?: (url: string, signal: AbortSignal) => Promise<Blob>;
  readonly decodeBitmap?: (blob: Blob, url: string) => Promise<FrameBitmapLike>;
}

export interface FrameBitmapLoaderStats {
  readonly cacheSize: number;
  readonly cacheLimit: number;
  readonly inFlightCount: number;
  readonly queuedCount: number;
  readonly activeTotal: number;
  readonly activeCurrent: number;
  readonly activePrefetch: number;
  readonly cacheHits: number;
  readonly networkLoads: number;
  readonly abortedLoads: number;
  readonly closedBitmaps: number;
}

const DEFAULT_MAX_TOTAL_LOADS = 6;
const DEFAULT_MAX_PREFETCH_LOADS = 4;

async function defaultFetchBlob(url: string, signal: AbortSignal): Promise<Blob> {
  const response = await globalThis.fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} loading frame bitmap: ${url}`);
  }
  return response.blob();
}

async function defaultDecodeBitmap(blob: Blob): Promise<FrameBitmapLike> {
  if (typeof globalThis.createImageBitmap === "function") {
    return globalThis.createImageBitmap(blob);
  }
  throw new Error("createImageBitmap is unavailable in this environment");
}

const state = {
  cacheLimit: FRAME_BITMAP_CACHE_LIMIT,
  maxTotalLoads: DEFAULT_MAX_TOTAL_LOADS,
  maxPrefetchLoads: DEFAULT_MAX_PREFETCH_LOADS,
  fetchBlob: defaultFetchBlob as (url: string, signal: AbortSignal) => Promise<Blob>,
  decodeBitmap: defaultDecodeBitmap as (blob: Blob, url: string) => Promise<FrameBitmapLike>,
  taskSeq: 0,
  activeTotal: 0,
  activeCurrent: 0,
  activePrefetch: 0,
  pinnedKey: null as string | null,
  presentedKey: null as string | null,
  bitmapCache: new Map<string, FrameBitmapLike>(),
  inFlight: new Map<string, BitmapTask>(),
  queue: [] as BitmapTask[],
  cacheHits: 0,
  networkLoads: 0,
  abortedLoads: 0,
  closedBitmaps: 0,
};

export function isBitmapLoadAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

/**
 * Pins the bitmap currently painted on the canvas so LRU eviction will not
 * close it while it is held over during an asynchronous frame transition.
 */
export function setPresentedBitmapKey(key: string | null): void {
  if (state.presentedKey === key) return;
  state.presentedKey = key;
  evictOverflowBitmaps();
}

function priorityRank(priority: FrameBitmapPriority): number {
  return priority === "current" ? 0 : 1;
}

export function entityBitmapKey(sampleId: string, entityId: number): string {
  return `${sampleId}::entity::${Math.floor(entityId)}`;
}

export function frameBitmapKey(sampleId: string, frameIdx: number): string {
  return `${sampleId}::frame::${Math.floor(frameIdx)}`;
}

function safeCloseBitmap(bitmap: FrameBitmapLike | undefined): void {
  if (!bitmap) return;
  if (typeof bitmap.close === "function") {
    try {
      bitmap.close();
      state.closedBitmaps += 1;
    } catch {
      // Ignore double-close errors
    }
  }
}

export function configureFrameBitmapLoader(config: FrameBitmapLoaderConfig): void {
  if (typeof config.cacheLimit === "number" && config.cacheLimit >= 1) {
    state.cacheLimit = Math.floor(config.cacheLimit);
    evictOverflowBitmaps();
  }
  if (typeof config.maxTotalLoads === "number" && config.maxTotalLoads >= 1) {
    state.maxTotalLoads = Math.floor(config.maxTotalLoads);
  }
  if (typeof config.maxPrefetchLoads === "number" && config.maxPrefetchLoads >= 0) {
    state.maxPrefetchLoads = Math.floor(config.maxPrefetchLoads);
  }
  if (config.fetchBlob) {
    state.fetchBlob = config.fetchBlob;
  }
  if (config.decodeBitmap) {
    state.decodeBitmap = config.decodeBitmap;
  }
}

export function resetFrameBitmapLoader(): void {
  clearFrameBitmapCache();
  state.cacheLimit = FRAME_BITMAP_CACHE_LIMIT;
  state.maxTotalLoads = DEFAULT_MAX_TOTAL_LOADS;
  state.maxPrefetchLoads = DEFAULT_MAX_PREFETCH_LOADS;
  state.fetchBlob = defaultFetchBlob;
  state.decodeBitmap = defaultDecodeBitmap;
  state.cacheHits = 0;
  state.networkLoads = 0;
  state.abortedLoads = 0;
  state.closedBitmaps = 0;
}

export function getFrameBitmapLoaderStats(): FrameBitmapLoaderStats {
  return {
    cacheSize: state.bitmapCache.size,
    cacheLimit: state.cacheLimit,
    inFlightCount: state.inFlight.size,
    queuedCount: state.queue.length,
    activeTotal: state.activeTotal,
    activeCurrent: state.activeCurrent,
    activePrefetch: state.activePrefetch,
    cacheHits: state.cacheHits,
    networkLoads: state.networkLoads,
    abortedLoads: state.abortedLoads,
    closedBitmaps: state.closedBitmaps,
  };
}

function evictOverflowBitmaps(): void {
  while (state.bitmapCache.size > state.cacheLimit) {
    let victimKey: string | undefined;
    for (const candidate of state.bitmapCache.keys()) {
      if (
        (candidate !== state.pinnedKey && candidate !== state.presentedKey) ||
        state.bitmapCache.size === 1
      ) {
        victimKey = candidate;
        break;
      }
    }
    // If cacheLimit === 1 and both pinnedKey and presentedKey exist, evict presentedKey so cacheLimit holds.
    if (!victimKey && state.cacheLimit <= 1) {
      for (const candidate of state.bitmapCache.keys()) {
        if (candidate !== state.pinnedKey) {
          victimKey = candidate;
          break;
        }
      }
    }
    if (!victimKey) break;
    const victim = state.bitmapCache.get(victimKey);
    state.bitmapCache.delete(victimKey);
    safeCloseBitmap(victim);
  }
}

function rememberBitmap(key: string, bitmap: FrameBitmapLike): void {
  const existing = state.bitmapCache.get(key);
  if (existing && existing !== bitmap) {
    safeCloseBitmap(existing);
  }
  if (state.bitmapCache.has(key)) {
    state.bitmapCache.delete(key);
  }
  state.bitmapCache.set(key, bitmap);
  evictOverflowBitmaps();
}

export function getCachedBitmapByKey(
  key: string,
  options?: { readonly pin?: boolean }
): FrameBitmapLike | null {
  const cached = state.bitmapCache.get(key);
  if (!cached) return null;
  state.bitmapCache.delete(key);
  state.bitmapCache.set(key, cached);
  if (options?.pin) {
    state.pinnedKey = key;
  }
  state.cacheHits += 1;
  return cached;
}

export function getCachedEntityBitmap(
  sampleId: string,
  entityId: number,
  options?: { readonly pin?: boolean }
): FrameBitmapLike | null {
  return getCachedBitmapByKey(entityBitmapKey(sampleId, entityId), options);
}

export function getCachedFrameBitmap(
  sampleId: string,
  frameIdx: number,
  options?: { readonly pin?: boolean }
): FrameBitmapLike | null {
  return getCachedBitmapByKey(frameBitmapKey(sampleId, frameIdx), options);
}

function removeQueuedTask(task: BitmapTask): void {
  const idx = state.queue.indexOf(task);
  if (idx >= 0) {
    state.queue.splice(idx, 1);
  }
  if (state.inFlight.get(task.key) === task) {
    state.inFlight.delete(task.key);
  }
}

function canStartTask(task: BitmapTask): boolean {
  if (state.activeTotal >= state.maxTotalLoads) return false;
  if (task.priority === "prefetch") {
    if (state.activePrefetch >= state.maxPrefetchLoads) return false;
    if (state.queue.some((item) => item.priority === "current")) return false;
  }
  return true;
}

function finishTask(task: BitmapTask): void {
  if (task.finished) return;
  task.finished = true;
  if (task.status === "loading") {
    state.activeTotal = Math.max(0, state.activeTotal - 1);
    if (task.startedPriority === "current") {
      state.activeCurrent = Math.max(0, state.activeCurrent - 1);
    } else if (task.startedPriority === "prefetch") {
      state.activePrefetch = Math.max(0, state.activePrefetch - 1);
    }
  }
  if (state.inFlight.get(task.key) === task) {
    state.inFlight.delete(task.key);
  }
  pumpQueue();
}

function abortTask(task: BitmapTask, reason: string): void {
  if (task.finished) return;
  state.abortedLoads += 1;
  const err = new Error(reason);
  err.name = "AbortError";

  if (task.status === "queued") {
    task.finished = true;
    removeQueuedTask(task);
    task.abortController.abort(err);
    for (const c of task.consumers) c.reject(err);
    task.consumers.clear();
    return;
  }

  task.abortController.abort(err);
  for (const c of task.consumers) c.reject(err);
  task.consumers.clear();
  finishTask(task);
}

function startTask(task: BitmapTask): void {
  task.status = "loading";
  task.startedPriority = task.priority;
  state.activeTotal += 1;
  if (task.startedPriority === "current") {
    state.activeCurrent += 1;
  } else {
    state.activePrefetch += 1;
  }
  state.networkLoads += 1;

  void state
    .fetchBlob(task.url, task.abortController.signal)
    .then((blob) => {
      if (task.finished || task.abortController.signal.aborted) {
        throw new Error(`Superseded bitmap load: ${task.key}`);
      }
      return state.decodeBitmap(blob, task.url);
    })
    .then((bitmap) => {
      if (task.finished || task.abortController.signal.aborted) {
        safeCloseBitmap(bitmap);
        return;
      }
      rememberBitmap(task.key, bitmap);
      for (const c of task.consumers) {
        c.resolve({
          key: task.key,
          url: task.url,
          bitmap,
          cacheHit: false,
          joinedInFlight: c.joinedInFlight,
        });
      }
      task.consumers.clear();
      finishTask(task);
    })
    .catch((rawErr) => {
      if (task.finished) return;
      const err = rawErr instanceof Error ? rawErr : new Error(String(rawErr));
      for (const c of task.consumers) c.reject(err);
      task.consumers.clear();
      finishTask(task);
    });
}

function pumpQueue(): void {
  state.queue.sort(
    (a, b) => priorityRank(a.priority) - priorityRank(b.priority) || a.order - b.order
  );
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const task of [...state.queue]) {
      if (!canStartTask(task)) continue;
      const idx = state.queue.indexOf(task);
      if (idx >= 0) state.queue.splice(idx, 1);
      state.inFlight.set(task.key, task);
      startTask(task);
      progressed = true;
      break;
    }
  }
}

export function supersedeFrameBitmapLoadsExcept(
  keepKey: string,
  keepPrefetchKeys?: ReadonlySet<string>
): void {
  for (const task of [...state.inFlight.values()]) {
    if (task.key === keepKey) continue;
    if (task.priority === "current") {
      abortTask(task, `Superseded current bitmap load: ${task.key}`);
    } else if (
      task.priority === "prefetch" &&
      task.status === "queued" &&
      (!keepPrefetchKeys || !keepPrefetchKeys.has(task.key))
    ) {
      abortTask(task, `Cancelled stale queued prefetch: ${task.key}`);
    }
  }
}

function enqueueBitmapLoad(
  key: string,
  sampleId: string,
  url: string,
  priority: FrameBitmapPriority,
  options?: {
    readonly supersedePreviousCurrent?: boolean;
    readonly pin?: boolean;
    readonly keepPrefetchKeys?: ReadonlySet<string>;
  }
): Promise<FrameBitmapLoadResult> {
  if (priority === "current" && options?.supersedePreviousCurrent !== false) {
    supersedeFrameBitmapLoadsExcept(key, options?.keepPrefetchKeys);
  }
  if (options?.pin) {
    state.pinnedKey = key;
  }

  const cached = getCachedBitmapByKey(key, { pin: options?.pin });
  if (cached) {
    return Promise.resolve({
      key,
      url,
      bitmap: cached,
      cacheHit: true,
      joinedInFlight: false,
    });
  }

  const existing = state.inFlight.get(key);
  if (existing && !existing.finished) {
    if (priorityRank(priority) < priorityRank(existing.priority)) {
      existing.priority = priority;
      if (
        existing.status === "loading" &&
        existing.startedPriority === "prefetch" &&
        priority === "current"
      ) {
        existing.startedPriority = "current";
        state.activePrefetch = Math.max(0, state.activePrefetch - 1);
        state.activeCurrent += 1;
      }
    }
    return new Promise<FrameBitmapLoadResult>((resolve, reject) => {
      existing.consumers.add({
        priority,
        joinedInFlight: existing.status === "loading",
        resolve,
        reject,
      });
      pumpQueue();
    });
  }

  return new Promise<FrameBitmapLoadResult>((resolve, reject) => {
    const consumer: BitmapConsumer = {
      priority,
      joinedInFlight: false,
      resolve,
      reject,
    };
    const task: BitmapTask = {
      key,
      sampleId,
      url,
      priority,
      order: state.taskSeq++,
      status: "queued",
      startedPriority: null,
      finished: false,
      abortController: new AbortController(),
      consumers: new Set([consumer]),
    };
    state.inFlight.set(key, task);
    state.queue.push(task);
    pumpQueue();
  });
}

export function loadEntityBitmap(
  sampleId: string,
  entityId: number,
  options?: {
    readonly baseUrl?: string;
    readonly supersedePreviousCurrent?: boolean;
    readonly pin?: boolean;
    readonly keepPrefetchKeys?: ReadonlySet<string>;
  }
): Promise<FrameBitmapLoadResult> {
  const key = entityBitmapKey(sampleId, entityId);
  const url = buildEntityPngUrl(sampleId, entityId, options?.baseUrl ?? getAnnotatorBaseUrl());
  return enqueueBitmapLoad(key, sampleId, url, "current", {
    supersedePreviousCurrent: options?.supersedePreviousCurrent ?? true,
    pin: options?.pin ?? true,
    keepPrefetchKeys: options?.keepPrefetchKeys,
  });
}

export function loadFrameFallbackBitmap(
  sampleId: string,
  frameIdx: number,
  options?: {
    readonly baseUrl?: string;
    readonly supersedePreviousCurrent?: boolean;
    readonly pin?: boolean;
    readonly keepPrefetchKeys?: ReadonlySet<string>;
  }
): Promise<FrameBitmapLoadResult> {
  const key = frameBitmapKey(sampleId, frameIdx);
  const url = buildFramePngUrl(sampleId, frameIdx, options?.baseUrl ?? getAnnotatorBaseUrl());
  return enqueueBitmapLoad(key, sampleId, url, "current", {
    supersedePreviousCurrent: options?.supersedePreviousCurrent ?? true,
    pin: options?.pin ?? true,
    keepPrefetchKeys: options?.keepPrefetchKeys,
  });
}

export function prefetchEntityBitmap(
  sampleId: string,
  entityId: number,
  baseUrl?: string
): void {
  if (!sampleId || entityId < 0) return;
  const key = entityBitmapKey(sampleId, entityId);
  if (state.bitmapCache.has(key) || state.inFlight.has(key)) return;
  const url = buildEntityPngUrl(sampleId, entityId, baseUrl ?? getAnnotatorBaseUrl());
  enqueueBitmapLoad(key, sampleId, url, "prefetch", {
    supersedePreviousCurrent: false,
    pin: false,
  }).catch(() => undefined);
}

export function prefetchFrameFallbackBitmap(
  sampleId: string,
  frameIdx: number,
  baseUrl?: string
): void {
  if (!sampleId || frameIdx < 0) return;
  const key = frameBitmapKey(sampleId, frameIdx);
  if (state.bitmapCache.has(key) || state.inFlight.has(key)) return;
  const url = buildFramePngUrl(sampleId, frameIdx, baseUrl ?? getAnnotatorBaseUrl());
  enqueueBitmapLoad(key, sampleId, url, "prefetch", {
    supersedePreviousCurrent: false,
    pin: false,
  }).catch(() => undefined);
}

export function trimFrameBitmapCacheForSample(sampleId: string): void {
  const prefix = `${sampleId}::`;
  for (const [key, bitmap] of [...state.bitmapCache.entries()]) {
    if (!key.startsWith(prefix)) {
      state.bitmapCache.delete(key);
      if (state.pinnedKey === key) state.pinnedKey = null;
      if (state.presentedKey === key) state.presentedKey = null;
      safeCloseBitmap(bitmap);
    }
  }
  for (const task of [...state.inFlight.values()]) {
    if (task.sampleId !== sampleId) {
      abortTask(task, `Trimmed bitmap task outside sample ${sampleId}`);
    }
  }
}

export function clearFrameBitmapCache(): void {
  for (const task of [...state.inFlight.values()]) {
    task.finished = true;
    task.abortController.abort();
    const err = new Error("Frame bitmap loader cleared");
    err.name = "AbortError";
    for (const c of task.consumers) c.reject(err);
    task.consumers.clear();
  }
  for (const bitmap of state.bitmapCache.values()) {
    safeCloseBitmap(bitmap);
  }
  state.bitmapCache.clear();
  state.inFlight.clear();
  state.queue.splice(0, state.queue.length);
  state.pinnedKey = null;
  state.presentedKey = null;
  state.activeTotal = 0;
  state.activeCurrent = 0;
  state.activePrefetch = 0;
  state.taskSeq = 0;
}
