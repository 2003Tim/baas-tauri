import {
  ANNOTATION_WINDOW_SIZE,
  DEFAULT_ANNOTATOR_HTTP_BASE,
  type AiReviewReport,
  type AnnotatorHealthResponse,
  type AnnotatorWsEvent,
  type AssistCommitMode,
  type AssistTaskRequest,
  type AssistTaskResponse,
  type DatasetOverviewResponse,
  type ExcludedBoxPolicy,
  type ExportYoloDatasetRequest,
  type ExportYoloDatasetResponse,
  type ExportYoloExcludedClass,
  type ExportYoloIncludedClass,
  type GroundHpBarsAssistParams,
  type PatchLabelsRequest,
  type PatchLabelsResponse,
  type RegisterClassResponse,
  type RegisterYoloModelRequest,
  type RemoteStatusResponse,
  type ReviewMutationRequest,
  type ReviewMutationResponse,
  type SampleDetailResponse,
  type SampleWindowResponse,
  type SyncEvictMcapResponse,
  type SyncPullSkeletonResponse,
  type SyncPushRequest,
  type SyncPushResponse,
  type TrackBoxes4DofAssistParams,
  type UpdateVlmConfigRequest,
  type VlmConfigResponse,
  type WriterLease,
  type YoloModelInfo,
} from "@/features/auto-fight/annotation/types";

let activeBaseUrl = DEFAULT_ANNOTATOR_HTTP_BASE;

export function normalizeBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  return trimmed || DEFAULT_ANNOTATOR_HTTP_BASE;
}

export function getAnnotatorBaseUrl(): string {
  return activeBaseUrl;
}

export function setAnnotatorBaseUrl(nextUrl: string): string {
  activeBaseUrl = normalizeBaseUrl(nextUrl);
  return activeBaseUrl;
}

export function getAnnotatorWsUrl(baseUrl: string = activeBaseUrl): string {
  const normalized = normalizeBaseUrl(baseUrl);
  if (normalized.startsWith("https://")) {
    return `wss://${normalized.slice("https://".length)}/ws/annotator`;
  }
  if (normalized.startsWith("http://")) {
    return `ws://${normalized.slice("http://".length)}/ws/annotator`;
  }
  return `ws://${normalized}/ws/annotator`;
}

export class AnnotatorApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly detail?: unknown;

  constructor(status: number, code: string, message: string, detail?: unknown) {
    super(message);
    this.name = "AnnotatorApiError";
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

export interface AnnotatorRequestOptions {
  readonly baseUrl?: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
  readonly snapshotReader?: () => Promise<RemoteStatusResponse | null>;
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function mergeAbortSignals(
  externalSignal: AbortSignal | undefined,
  timeoutMs: number | undefined
): { readonly signal: AbortSignal | undefined; readonly cleanup: () => void } {
  if (!timeoutMs || timeoutMs <= 0) {
    return { signal: externalSignal, cleanup: () => undefined };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Annotator request timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      controller.abort(externalSignal.reason);
      return { signal: controller.signal, cleanup: () => undefined };
    }
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    },
  };
}

export async function requestJson<T>(
  path: string,
  init: RequestInit = {},
  options?: AnnotatorRequestOptions
): Promise<T> {
  const baseUrl = normalizeBaseUrl(options?.baseUrl ?? activeBaseUrl);
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== "function") {
    throw new AnnotatorApiError(0, "FETCH_UNAVAILABLE", "Fetch implementation is unavailable");
  }

  const { signal, cleanup } = mergeAbortSignals(options?.signal, options?.timeoutMs ?? 30_000);
  try {
    const headers = new Headers(init.headers);
    if (init.body !== undefined && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    if (!headers.has("Accept")) {
      headers.set("Accept", "application/json");
    }

    const response = await fetchFn(`${baseUrl}${path}`, {
      ...init,
      headers,
      signal,
    });

    if (!response.ok) {
      let parsedBody: unknown = null;
      try {
        parsedBody = await response.json();
      } catch {
        try {
          parsedBody = await response.text();
        } catch {
          parsedBody = null;
        }
      }

      let code = `HTTP_${response.status}`;
      let message = `Annotator HTTP ${response.status} on ${path}`;
      if (isRecord(parsedBody)) {
        const inner = isRecord(parsedBody.detail) ? parsedBody.detail : parsedBody;
        if (typeof inner.code === "string" && inner.code) {
          code = inner.code;
        } else if (response.status === 409) {
          code = "REVISION_CONFLICT";
        } else if (response.status === 423) {
          code = "LEASE_LOCKED";
        }
        if (typeof inner.message === "string" && inner.message) {
          message = inner.message;
        } else if (typeof parsedBody.detail === "string" && parsedBody.detail) {
          message = parsedBody.detail;
        } else if (typeof inner.error === "string" && inner.error) {
          message = inner.error;
        }
      } else if (typeof parsedBody === "string" && parsedBody.trim()) {
        message = parsedBody.trim();
      }

      throw new AnnotatorApiError(response.status, code, message, parsedBody);
    }

    return (await response.json()) as T;
  } finally {
    cleanup();
  }
}

function isTauriDesktopRuntime(): boolean {
  return (
    typeof globalThis.window !== "undefined" &&
    "__TAURI_INTERNALS__" in (globalThis.window as unknown as Record<string, unknown>)
  );
}

export async function readOfflineRemoteStatusSnapshot(
  customReader?: () => Promise<RemoteStatusResponse | null>
): Promise<RemoteStatusResponse | null> {
  if (customReader) {
    return customReader();
  }
  if (!isTauriDesktopRuntime()) {
    return null;
  }
  try {
    const [{ join, localDataDir }, { readFile }] = await Promise.all([
      import("@tauri-apps/api/path"),
      import("@tauri-apps/plugin-fs"),
    ]);
    const baseDir = await localDataDir();
    const snapshotPath = await join(
      baseDir,
      "baas-battle-annotator",
      "remote_status_snapshot.json"
    );
    const bytes = await readFile(snapshotPath);
    const text = new TextDecoder("utf-8").decode(bytes);
    const parsed = JSON.parse(text) as unknown;
    if (!isRecord(parsed) || typeof parsed.repo_id !== "string") {
      return null;
    }
    return {
      repo_id: parsed.repo_id,
      revision: typeof parsed.revision === "string" ? parsed.revision : "master",
      connected: false,
      token_configured: Boolean(parsed.token_configured),
      synced_at: typeof parsed.synced_at === "string" ? parsed.synced_at : null,
      remote_head_sha:
        typeof parsed.remote_head_sha === "string" ? parsed.remote_head_sha : undefined,
      samples: Array.isArray(parsed.samples)
        ? (parsed.samples as RemoteStatusResponse["samples"])
        : [],
      class_stats: Array.isArray(parsed.class_stats)
        ? (parsed.class_stats as RemoteStatusResponse["class_stats"])
        : [],
      mode_stats: Array.isArray(parsed.mode_stats)
        ? (parsed.mode_stats as RemoteStatusResponse["mode_stats"])
        : [],
      offline_snapshot: true,
    };
  } catch {
    return null;
  }
}

export function fetchAnnotatorHealth(
  options?: AnnotatorRequestOptions
): Promise<AnnotatorHealthResponse> {
  return requestJson<AnnotatorHealthResponse>("/api/v1/health", { method: "GET" }, options);
}

export function fetchDatasetOverview(
  options?: AnnotatorRequestOptions
): Promise<DatasetOverviewResponse> {
  return requestJson<DatasetOverviewResponse>("/api/v1/overview", { method: "GET" }, options);
}

export async function fetchRemoteStatus(
  refresh = false,
  options?: AnnotatorRequestOptions
): Promise<RemoteStatusResponse> {
  const query = refresh ? "1" : "0";
  try {
    return await requestJson<RemoteStatusResponse>(
      `/api/v1/remote/status?refresh=${query}`,
      { method: "GET" },
      options
    );
  } catch (err) {
    const snapshot = await readOfflineRemoteStatusSnapshot(options?.snapshotReader);
    if (snapshot) {
      return snapshot;
    }
    throw err;
  }
}

export function setBattleRoot(
  battleRoot: string,
  options?: AnnotatorRequestOptions
): Promise<{ readonly battle_root: string; readonly sample_count?: number }> {
  return requestJson(
    "/api/v1/config/root",
    {
      method: "POST",
      body: JSON.stringify({ battle_root: battleRoot }),
    },
    options
  );
}

export function fetchSampleDetail(
  sampleId: string,
  options?: AnnotatorRequestOptions
): Promise<SampleDetailResponse> {
  return requestJson<SampleDetailResponse>(
    `/api/v1/samples/${encodeURIComponent(sampleId)}`,
    { method: "GET" },
    options
  );
}

export function fetchSampleWindow(
  sampleId: string,
  start: number,
  count: number = ANNOTATION_WINDOW_SIZE,
  options?: AnnotatorRequestOptions
): Promise<SampleWindowResponse> {
  const safeStart = Math.max(0, Math.floor(start));
  const safeCount = Math.max(1, Math.floor(count));
  return requestJson<SampleWindowResponse>(
    `/api/v1/samples/${encodeURIComponent(sampleId)}/window?start=${safeStart}&count=${safeCount}`,
    { method: "GET" },
    options
  );
}

export function buildEntityPngUrl(
  sampleId: string,
  entityId: number,
  baseUrl: string = activeBaseUrl
): string {
  const normalized = normalizeBaseUrl(baseUrl);
  return `${normalized}/api/v1/samples/${encodeURIComponent(sampleId)}/entities/${Math.floor(entityId)}.png`;
}

export function buildFramePngUrl(
  sampleId: string,
  frameIdx: number,
  baseUrl: string = activeBaseUrl
): string {
  const normalized = normalizeBaseUrl(baseUrl);
  return `${normalized}/api/v1/samples/${encodeURIComponent(sampleId)}/frames/${Math.floor(frameIdx)}.png`;
}

export async function fetchEntityBlob(
  sampleId: string,
  entityId: number,
  options?: AnnotatorRequestOptions
): Promise<Blob> {
  const url = buildEntityPngUrl(sampleId, entityId, options?.baseUrl ?? activeBaseUrl);
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const response = await fetchFn(url, { signal: options?.signal });
  if (!response.ok) {
    throw new AnnotatorApiError(
      response.status,
      `HTTP_${response.status}`,
      `Failed to fetch entity PNG ${entityId} for ${sampleId}`
    );
  }
  return response.blob();
}

export async function fetchFrameBlob(
  sampleId: string,
  frameIdx: number,
  options?: AnnotatorRequestOptions
): Promise<Blob> {
  const url = buildFramePngUrl(sampleId, frameIdx, options?.baseUrl ?? activeBaseUrl);
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const response = await fetchFn(url, { signal: options?.signal });
  if (!response.ok) {
    throw new AnnotatorApiError(
      response.status,
      `HTTP_${response.status}`,
      `Failed to fetch frame PNG ${frameIdx} for ${sampleId}`
    );
  }
  return response.blob();
}

export function patchSampleLabels(
  sampleId: string,
  payload: PatchLabelsRequest,
  options?: AnnotatorRequestOptions
): Promise<PatchLabelsResponse> {
  return requestJson<PatchLabelsResponse>(
    `/api/v1/samples/${encodeURIComponent(sampleId)}/patch`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    options
  );
}

export function setSampleWriterLease(
  sampleId: string,
  writerLease: WriterLease,
  options?: AnnotatorRequestOptions
): Promise<{ readonly sample_id: string; readonly writer_lease: WriterLease }> {
  return requestJson(
    `/api/v1/samples/${encodeURIComponent(sampleId)}/lease`,
    {
      method: "POST",
      body: JSON.stringify({ writer_lease: writerLease }),
    },
    options
  );
}

export function fetchSampleReview(
  sampleId: string,
  options?: AnnotatorRequestOptions
): Promise<AiReviewReport> {
  return requestJson<AiReviewReport>(
    `/api/v1/samples/${encodeURIComponent(sampleId)}/review`,
    { method: "GET" },
    options
  );
}

export function mutateSampleReview(
  sampleId: string,
  payload: ReviewMutationRequest,
  options?: AnnotatorRequestOptions
): Promise<ReviewMutationResponse> {
  return requestJson<ReviewMutationResponse>(
    `/api/v1/samples/${encodeURIComponent(sampleId)}/review`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    options
  );
}

export function registerYoloClass(
  name: string,
  expectedClassesSha256?: string,
  options?: AnnotatorRequestOptions
): Promise<RegisterClassResponse> {
  return requestJson<RegisterClassResponse>(
    "/api/v1/classes",
    {
      method: "POST",
      body: JSON.stringify({
        name,
        ...(expectedClassesSha256 ? { expected_classes_sha256: expectedClassesSha256 } : {}),
      }),
    },
    options
  );
}

export function pullDatasetSkeleton(
  options?: AnnotatorRequestOptions
): Promise<SyncPullSkeletonResponse> {
  return requestJson<SyncPullSkeletonResponse>(
    "/api/v1/sync/pull-skeleton",
    { method: "POST", body: JSON.stringify({}) },
    { ...options, timeoutMs: options?.timeoutMs ?? 120_000 }
  );
}

export function pullDatasetSample(
  sampleId: string,
  options?: AnnotatorRequestOptions
): Promise<{ readonly ok: boolean; readonly sample_id: string; readonly status?: string }> {
  return requestJson(
    "/api/v1/sync/pull-sample",
    {
      method: "POST",
      body: JSON.stringify({ sample_id: sampleId }),
    },
    { ...options, timeoutMs: options?.timeoutMs ?? 600_000 }
  );
}

export function cancelSamplePull(
  sampleId?: string,
  options?: AnnotatorRequestOptions
): Promise<{ readonly ok: boolean }> {
  return requestJson(
    "/api/v1/sync/cancel-pull",
    {
      method: "POST",
      body: JSON.stringify(sampleId ? { sample_id: sampleId } : {}),
    },
    options
  );
}

export function evictSyncedMcaps(
  sampleIds?: readonly string[] | string,
  options?: AnnotatorRequestOptions
): Promise<SyncEvictMcapResponse> {
  const body =
    typeof sampleIds === "string"
      ? { sample_id: sampleIds }
      : sampleIds
        ? { sample_ids: sampleIds }
        : {};
  return requestJson<SyncEvictMcapResponse>(
    "/api/v1/sync/evict-mcap",
    {
      method: "POST",
      body: JSON.stringify(body),
    },
    options
  );
}

export function pushDatasetAnnotations(
  payload: SyncPushRequest = {},
  options?: AnnotatorRequestOptions
): Promise<SyncPushResponse> {
  return requestJson<SyncPushResponse>(
    "/api/v1/sync/push",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    { ...options, timeoutMs: options?.timeoutMs ?? 180_000 }
  );
}

export async function listYoloModels(
  options?: AnnotatorRequestOptions
): Promise<{ readonly models: readonly YoloModelInfo[] }> {
  const raw = await requestJson<unknown>("/api/v1/models/yolo", { method: "GET" }, options);
  if (Array.isArray(raw)) {
    return { models: raw as readonly YoloModelInfo[] };
  }
  if (isRecord(raw) && Array.isArray(raw.models)) {
    return { models: raw.models as readonly YoloModelInfo[] };
  }
  return { models: [] };
}

export function registerYoloModel(
  payload: RegisterYoloModelRequest,
  options?: AnnotatorRequestOptions
): Promise<YoloModelInfo> {
  return requestJson<YoloModelInfo>(
    "/api/v1/models/yolo",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    options
  );
}

export function getVlmConfig(options?: AnnotatorRequestOptions): Promise<VlmConfigResponse> {
  return requestJson<VlmConfigResponse>("/api/v1/models/vlm", { method: "GET" }, options);
}

export function updateVlmConfig(
  payload: UpdateVlmConfigRequest,
  options?: AnnotatorRequestOptions
): Promise<VlmConfigResponse> {
  return requestJson<VlmConfigResponse>(
    "/api/v1/models/vlm",
    {
      method: "PUT",
      body: JSON.stringify(payload),
    },
    options
  );
}

export function normalizeAssistCommitMode(raw?: unknown): AssistCommitMode | undefined {
  if (typeof raw !== "string") return undefined;
  const clean = raw.trim();
  if (clean === "write_prelabel" || clean === "apply_prelabel") return "apply_prelabel";
  if (clean === "stage_review_issues" || clean === "stage_proposals") return "stage_proposals";
  if (clean === "preview") return "preview";
  return undefined;
}

export function runSampleAssist(
  sampleId: string,
  payload: AssistTaskRequest,
  options?: AnnotatorRequestOptions
): Promise<AssistTaskResponse> {
  const normalizedCommitMode = normalizeAssistCommitMode(payload.params?.commit_mode);
  const normalizedPayload: AssistTaskRequest =
    payload.params && normalizedCommitMode
      ? {
          ...payload,
          params: {
            ...payload.params,
            commit_mode: normalizedCommitMode,
          },
        }
      : payload;
  return requestJson<AssistTaskResponse>(
    `/api/v1/samples/${encodeURIComponent(sampleId)}/assist`,
    {
      method: "POST",
      body: JSON.stringify(normalizedPayload),
    },
    { ...options, timeoutMs: options?.timeoutMs ?? 180_000 }
  );
}

export function groundSampleHpBars(
  sampleId: string,
  params: GroundHpBarsAssistParams = {},
  options?: AnnotatorRequestOptions
): Promise<AssistTaskResponse> {
  return runSampleAssist(
    sampleId,
    {
      task: "ground_hp_bars",
      params: { ...params },
    },
    options
  );
}

export function trackSampleBoxes4Dof(
  sampleId: string,
  params: TrackBoxes4DofAssistParams = {},
  options?: AnnotatorRequestOptions
): Promise<AssistTaskResponse> {
  return runSampleAssist(
    sampleId,
    {
      task: "track_boxes_4dof",
      params: { ...params },
    },
    options
  );
}

export async function exportYoloDataset(
  payload: ExportYoloDatasetRequest,
  options?: AnnotatorRequestOptions
): Promise<ExportYoloDatasetResponse> {
  const minBoxes = payload.min_boxes ?? 50;
  const minFrames = payload.min_frames ?? 0;
  const valRatio = payload.val_ratio ?? 0.15;
  const onlyVerified = true;
  const excludedPolicy: ExcludedBoxPolicy = payload.excluded_box_policy ?? "drop_frame";

  const reqBody = {
    output_dir: payload.output_dir,
    min_boxes: minBoxes,
    min_frames: minFrames,
    val_ratio: valRatio,
    only_verified: onlyVerified,
    excluded_box_policy: excludedPolicy,
    ...(payload.stride !== undefined ? { stride: payload.stride } : {}),
    ...(payload.keep_empty_classes !== undefined
      ? { keep_empty_classes: payload.keep_empty_classes }
      : {}),
    ...(payload.sample_ids !== undefined ? { sample_ids: payload.sample_ids } : {}),
  };

  const raw = await requestJson<Record<string, unknown>>(
    "/api/v1/export/yolo",
    {
      method: "POST",
      body: JSON.stringify(reqBody),
    },
    { ...options, timeoutMs: options?.timeoutMs ?? 300_000 }
  );

  const nested = isRecord(raw.manifest) ? raw.manifest : raw;
  const outDir =
    typeof raw.output_dir === "string" && raw.output_dir ? raw.output_dir : payload.output_dir;
  const cleanDir = outDir.replace(/[\\/]+$/, "");
  const dataYaml =
    typeof raw.data_yaml === "string" && raw.data_yaml ? raw.data_yaml : `${cleanDir}/data.yaml`;
  const manifestPath =
    (typeof raw.export_manifest_path === "string" && raw.export_manifest_path) ||
    (typeof raw.manifest_path === "string" && raw.manifest_path) ||
    (typeof raw.export_manifest === "string" && raw.export_manifest) ||
    `${cleanDir}/export_manifest.json`;

  const numOr = (a: unknown, b: unknown, fallback = 0): number => {
    if (typeof a === "number" && Number.isFinite(a)) return a;
    if (typeof b === "number" && Number.isFinite(b)) return b;
    return fallback;
  };

  const includedRaw = Array.isArray(raw.included_classes)
    ? raw.included_classes
    : Array.isArray(nested.included_classes)
      ? nested.included_classes
      : [];
  const excludedRaw = Array.isArray(raw.excluded_classes)
    ? raw.excluded_classes
    : Array.isArray(nested.excluded_classes)
      ? nested.excluded_classes
      : [];

  return {
    ok: typeof raw.ok === "boolean" ? raw.ok : true,
    output_dir: outDir,
    data_yaml: dataYaml,
    export_manifest_path: manifestPath,
    manifest_path: manifestPath,
    min_boxes: numOr(raw.min_boxes, nested.min_boxes, minBoxes),
    min_frames: numOr(raw.min_frames, nested.min_frames, minFrames),
    val_ratio: numOr(raw.val_ratio, nested.val_ratio, valRatio),
    only_verified: typeof raw.only_verified === "boolean" ? raw.only_verified : onlyVerified,
    excluded_box_policy:
      raw.excluded_box_policy === "strip_box" || nested.excluded_box_policy === "strip_box"
        ? "strip_box"
        : excludedPolicy,
    included_classes: includedRaw as readonly ExportYoloIncludedClass[],
    excluded_classes: excludedRaw as readonly ExportYoloExcludedClass[],
    exported_train_frames: numOr(
      raw.exported_train_frames,
      raw.train ?? nested.exported_train_frames,
      0
    ),
    exported_val_frames: numOr(raw.exported_val_frames, raw.val ?? nested.exported_val_frames, 0),
    exported_boxes: numOr(raw.exported_boxes, raw.boxes ?? nested.exported_boxes, 0),
    exported_negative_frames: numOr(
      raw.exported_negative_frames,
      raw.negatives ?? nested.exported_negative_frames,
      0
    ),
    dropped_contaminated_frames: numOr(
      raw.dropped_contaminated_frames,
      nested.dropped_contaminated_frames,
      0
    ),
  };
}

export interface AnnotatorWsHandlers {
  readonly wsUrl?: string;
  readonly onEvent: (event: AnnotatorWsEvent) => void;
  readonly onStatusChange?: (connected: boolean) => void;
  readonly autoReconnect?: boolean;
  readonly WebSocketImpl?: typeof WebSocket;
}

export interface AnnotatorWsConnection {
  readonly close: () => void;
  readonly isConnected: () => boolean;
}

export function connectAnnotatorWebSocket(handlers: AnnotatorWsHandlers): AnnotatorWsConnection {
  const WsCtor = handlers.WebSocketImpl ?? globalThis.WebSocket;
  if (typeof WsCtor !== "function") {
    return {
      close: () => undefined,
      isConnected: () => false,
    };
  }

  let closedByCaller = false;
  let connected = false;
  let socket: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempt = 0;

  const setConnected = (next: boolean) => {
    if (connected !== next) {
      connected = next;
      handlers.onStatusChange?.(next);
    }
  };

  const openSocket = () => {
    if (closedByCaller) return;
    const targetUrl = handlers.wsUrl ?? getAnnotatorWsUrl(activeBaseUrl);
    try {
      socket = new WsCtor(targetUrl);
    } catch {
      scheduleReconnect();
      return;
    }

    socket.onopen = () => {
      reconnectAttempt = 0;
      setConnected(true);
    };

    socket.onmessage = (msg) => {
      if (typeof msg.data !== "string") return;
      try {
        const parsed = JSON.parse(msg.data) as unknown;
        if (isRecord(parsed) && typeof parsed.type === "string") {
          handlers.onEvent(parsed as unknown as AnnotatorWsEvent);
        }
      } catch {
        // Ignore malformed ws frames
      }
    };

    socket.onerror = () => {
      // Handled by onclose
    };

    socket.onclose = () => {
      socket = null;
      setConnected(false);
      if (!closedByCaller && handlers.autoReconnect !== false) {
        scheduleReconnect();
      }
    };
  };

  const scheduleReconnect = () => {
    if (closedByCaller || reconnectTimer !== null) return;
    const delay = Math.min(8_000, 1_000 * 2 ** Math.min(3, reconnectAttempt));
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      openSocket();
    }, delay);
  };

  openSocket();

  return {
    close: () => {
      closedByCaller = true;
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (socket) {
        try {
          socket.close();
        } catch {
          // Ignore close errors
        }
        socket = null;
      }
      setConnected(false);
    },
    isConnected: () => connected,
  };
}
