export interface LocalWorkflowSummary {
  readonly slug: string;
  readonly name: string;
  readonly filename: string;
  readonly sha256?: string;
  readonly updatedAt?: string | number;
  readonly sizeBytes?: number;
  readonly battleType?: string;
  readonly students?: readonly string[];
  readonly hubVersionId?: string;
  readonly baasCppCommit?: string;
  readonly resourceIdentity?: string;
  readonly server?: string;
  readonly language?: string;
}

export interface LocalWorkflowDocument {
  readonly slug: string;
  readonly name: string;
  readonly rawJsonText: string;
  readonly sha256: string;
  readonly meta?: Readonly<Record<string, unknown>>;
}

export interface LocalWorkflowListResult {
  readonly items: readonly LocalWorkflowSummary[];
  readonly offline: boolean;
  readonly errorMessage?: string;
}

export interface SaveLocalWorkflowInput {
  readonly slug: string;
  readonly rawJsonText: string;
  readonly sha256?: string;
  readonly expectedRevision?: string | null;
  readonly name?: string;
  readonly hubVersionId?: string;
  readonly baasCppCommit?: string;
  readonly resourceIdentity?: string;
  readonly server?: string;
  readonly language?: string;
  readonly meta?: Readonly<Record<string, unknown>>;
}

export interface LocalWorkflowCommandResponse {
  readonly status?: string;
  readonly code?: string;
  readonly error?: string;
  readonly data?: unknown;
}

export type LocalWorkflowCommandInvoker = (
  command: string,
  payload: Record<string, unknown>,
  options?: {
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
  }
) => Promise<LocalWorkflowCommandResponse>;

export class LocalWorkflowCommandError extends Error {
  public readonly code: string;
  public readonly data?: unknown;

  constructor(code: string, message: string, data?: unknown) {
    super(message);
    this.name = "LocalWorkflowCommandError";
    this.code = code;
    this.data = data;
  }
}

export class LocalWorkflowRevisionConflictError extends Error {
  public readonly status = 409;
  public readonly code = "REVISION_CONFLICT";
  public readonly currentSha256?: string;

  constructor(message: string, currentSha256?: string) {
    super(message);
    this.name = "LocalWorkflowRevisionConflictError";
    this.currentSha256 = currentSha256;
  }
}

export interface LocalWorkflowApiOptions {
  readonly invoker?: LocalWorkflowCommandInvoker;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

const DEFAULT_TRIGGER_TIMEOUT_MS = 30_000;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function pureSha256Hex(bytes: Uint8Array): string {
  const len = bytes.byteLength;
  const bitLenHi = Math.floor((len * 8) / 0x100000000);
  const bitLenLo = (len * 8) >>> 0;
  const paddedLen = ((len + 9 + 63) >> 6) << 6;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15];
      const w2 = w[i - 2];
      const s0 = (((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3)) >>> 0;
      const s1 = (((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10)) >>> 0;
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = (((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, "0"))
    .join("");
}

/**
 * Computes a lowercase 64-hex SHA-256 digest of raw bytes via WebCrypto (`crypto.subtle.digest`)
 * with an exact FIPS 180-4 fallback on plain insecure HTTP LAN contexts.
 */
export async function computeBytesSha256Hex(bytes: Uint8Array): Promise<string> {
  if (typeof crypto !== "undefined" && crypto.subtle?.digest) {
    const bufferCopy = new Uint8Array(bytes.byteLength);
    bufferCopy.set(bytes);
    const digest = await crypto.subtle.digest("SHA-256", bufferCopy);
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  }
  return pureSha256Hex(bytes);
}

/**
 * Computes a lowercase 64-hex SHA-256 digest of UTF-8 text.
 */
export async function computeTextSha256Hex(text: string): Promise<string> {
  return computeBytesSha256Hex(new TextEncoder().encode(text));
}

function isUnsupportedCommandMessage(code: string, message: string): boolean {
  return /unknown.?command|not.?supported|unsupported.?command|unrecognized.?command/i.test(
    `${code} ${message}`
  );
}

function extractConflictRevision(body: unknown): string | undefined {
  if (!isPlainRecord(body)) return undefined;
  if (typeof body.current_revision === "string") return body.current_revision;
  if (typeof body.current_sha256 === "string") return body.current_sha256;
  if (isPlainRecord(body.data)) {
    if (typeof body.data.current_revision === "string") return body.data.current_revision;
    if (typeof body.data.current_sha256 === "string") return body.data.current_sha256;
  }
  if (isPlainRecord(body.detail)) {
    if (typeof body.detail.current_revision === "string") return body.detail.current_revision;
    if (typeof body.detail.current_sha256 === "string") return body.detail.current_sha256;
  }
  return undefined;
}

function parseSummaryEntry(entry: unknown): LocalWorkflowSummary | null {
  if (typeof entry === "string" && entry.trim()) {
    const clean = entry.replace(/\.json$/i, "");
    return {
      slug: clean,
      name: clean,
      filename: entry.endsWith(".json") ? entry : `${entry}.json`,
    };
  }
  if (!isPlainRecord(entry)) return null;
  const meta = isPlainRecord(entry.meta) ? entry.meta : undefined;
  const rawSlug =
    (typeof entry.slug === "string" && entry.slug) ||
    (typeof entry.id === "string" && entry.id) ||
    (typeof entry.filename === "string" && entry.filename.replace(/\.json$/i, "")) ||
    "";
  const slug = rawSlug.trim();
  if (!slug) return null;
  const filename =
    typeof entry.filename === "string" && entry.filename.trim()
      ? entry.filename.trim()
      : `${slug}.json`;
  const name =
    (typeof entry.name === "string" && entry.name.trim()) ||
    (typeof entry.display_name === "string" && entry.display_name.trim()) ||
    (meta && typeof meta.name === "string" && meta.name.trim()) ||
    slug;

  const rawStudents = Array.isArray(entry.students)
    ? entry.students
    : meta && Array.isArray(meta.students)
      ? meta.students
      : undefined;

  return {
    slug,
    name,
    filename,
    sha256:
      typeof entry.sha256 === "string"
        ? entry.sha256
        : typeof entry.revision === "string"
          ? entry.revision
          : undefined,
    updatedAt:
      typeof entry.updated_at === "string" || typeof entry.updated_at === "number"
        ? entry.updated_at
        : typeof entry.updatedAt === "string" || typeof entry.updatedAt === "number"
          ? entry.updatedAt
          : undefined,
    sizeBytes:
      typeof entry.size_bytes === "number"
        ? entry.size_bytes
        : typeof entry.size === "number"
          ? entry.size
          : undefined,
    battleType:
      typeof entry.battle_type === "string"
        ? entry.battle_type
        : meta && typeof meta.battle_type === "string"
          ? meta.battle_type
          : undefined,
    students: rawStudents
      ? rawStudents.filter((s): s is string => typeof s === "string")
      : undefined,
    hubVersionId:
      meta && typeof meta.hub_version_id === "string" ? meta.hub_version_id : undefined,
    baasCppCommit:
      meta && typeof meta.baas_cpp_commit === "string" ? meta.baas_cpp_commit : undefined,
    resourceIdentity:
      meta && typeof meta.resource_identity === "string" ? meta.resource_identity : undefined,
    server: meta && typeof meta.server === "string" ? meta.server : undefined,
    language: meta && typeof meta.language === "string" ? meta.language : undefined,
  };
}

/**
 * Invokes a backend workflow command on the authenticated BAAS `trigger` channel
 * (sharing WebSocket encrypted sessions, local Named Pipe, and Shared Memory).
 */
export async function invokeTriggerWorkflowCommand(
  command: string,
  payload: Record<string, unknown>,
  options?: { readonly signal?: AbortSignal; readonly timeoutMs?: number }
): Promise<LocalWorkflowCommandResponse> {
  if (options?.signal?.aborted) {
    throw new LocalWorkflowCommandError("ABORTED", `Workflow command "${command}" was aborted`);
  }

  const { useWebSocketStore } = await import("@/store/WebsocketStore");
  const getState = useWebSocketStore.getState;
  const state = getState();
  const connection = state.connections.trigger;
  const transportMode = state.transportMode;
  const sessionId = state._session?.sessionId;
  const authenticated =
    state._auth_phase === "authenticated" &&
    connection?.readyState === 1 &&
    (transportMode === "pipe" ||
      transportMode === "shm" ||
      (transportMode === "websocket" && Boolean(sessionId)));

  if (!authenticated || !connection) {
    throw new LocalWorkflowCommandError(
      "CONNECTION_UNAVAILABLE",
      "Authenticated trigger channel is unavailable"
    );
  }

  const timeoutMs = options?.timeoutMs ?? DEFAULT_TRIGGER_TIMEOUT_MS;

  return new Promise<LocalWorkflowCommandResponse>((resolve, reject) => {
    let timestamp: number | undefined;
    let registered: ReturnType<typeof getState>["pendingCallbacks"][number] | undefined;
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      options?.signal?.removeEventListener("abort", onAbort);
      if (
        timestamp !== undefined &&
        registered &&
        getState().pendingCallbacks[timestamp] === registered
      ) {
        delete getState().pendingCallbacks[timestamp];
      }
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new LocalWorkflowCommandError("ABORTED", `Workflow command "${command}" was aborted`));
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new LocalWorkflowCommandError("TIMEOUT", `Workflow command "${command}" timed out`));
    }, timeoutMs);

    options?.signal?.addEventListener("abort", onAbort, { once: true });

    const callback = (response: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      const current = getState();
      if (
        current.transportMode !== transportMode ||
        current.connections.trigger !== connection ||
        (transportMode === "websocket" && current._session?.sessionId !== sessionId)
      ) {
        reject(
          new LocalWorkflowCommandError("SESSION_CHANGED", "Authentication session changed")
        );
        return;
      }
      resolve(isPlainRecord(response) ? (response as LocalWorkflowCommandResponse) : {});
    };

    try {
      timestamp = state.trigger(
        {
          timestamp: Date.now(),
          command,
          payload,
        },
        callback
      );
      registered = getState().pendingCallbacks[timestamp];
      if (settled) cleanup();
    } catch (error) {
      settled = true;
      cleanup();
      reject(
        error instanceof LocalWorkflowCommandError
          ? error
          : new LocalWorkflowCommandError(
              "SEND_FAILED",
              error instanceof Error ? error.message : String(error)
            )
      );
    }
  });
}

async function runWorkflowCommand(
  command: string,
  payload: Record<string, unknown>,
  options: LocalWorkflowApiOptions = {}
): Promise<LocalWorkflowCommandResponse> {
  const invoker = options.invoker ?? invokeTriggerWorkflowCommand;
  return invoker(command, payload, {
    signal: options.signal,
    timeoutMs: options.timeoutMs,
  });
}

function throwForCommandFailure(
  command: string,
  response: LocalWorkflowCommandResponse,
  conflictMessage?: string
): never {
  const code = typeof response.code === "string" && response.code ? response.code : "REQUEST_FAILED";
  const message =
    typeof response.error === "string" && response.error
      ? response.error
      : `Workflow command "${command}" failed`;
  if (code === "REVISION_CONFLICT") {
    throw new LocalWorkflowRevisionConflictError(
      conflictMessage ?? message,
      extractConflictRevision(response)
    );
  }
  if (isUnsupportedCommandMessage(code, message)) {
    throw new LocalWorkflowCommandError("UNSUPPORTED_COMMAND", message, response.data);
  }
  throw new LocalWorkflowCommandError(code, message, response.data);
}

export async function listLocalWorkflows(
  options: LocalWorkflowApiOptions = {}
): Promise<LocalWorkflowListResult> {
  try {
    const response = await runWorkflowCommand("list_local_workflows", {}, options);
    if (response.status !== "ok") {
      const code = typeof response.code === "string" ? response.code : "";
      const message = typeof response.error === "string" ? response.error : "Failed to list local workflows";
      if (isUnsupportedCommandMessage(code, message)) {
        return { items: [], offline: true };
      }
      return {
        items: [],
        offline: true,
        errorMessage: message,
      };
    }

    const payload = response.data;
    const rawList = Array.isArray(payload)
      ? payload
      : isPlainRecord(payload) && Array.isArray(payload.workflows)
        ? payload.workflows
        : isPlainRecord(payload) && Array.isArray(payload.items)
          ? payload.items
          : [];
    const items = rawList
      .map(parseSummaryEntry)
      .filter((item): item is LocalWorkflowSummary => item !== null);
    return { items, offline: false };
  } catch (error) {
    if (
      error instanceof LocalWorkflowCommandError &&
      (error.code === "CONNECTION_UNAVAILABLE" || error.code === "UNSUPPORTED_COMMAND")
    ) {
      return { items: [], offline: true };
    }
    return {
      items: [],
      offline: true,
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function getLocalWorkflow(
  slug: string,
  options: LocalWorkflowApiOptions = {}
): Promise<LocalWorkflowDocument> {
  const response = await runWorkflowCommand("get_local_workflow", { slug }, options);
  if (response.status !== "ok") {
    throwForCommandFailure("get_local_workflow", response);
  }

  const parsed = response.data;
  if (!isPlainRecord(parsed)) {
    throw new LocalWorkflowCommandError(
      "INVALID_RESPONSE",
      `Failed to load workflow "${slug}": invalid response payload`
    );
  }

  const rawJsonText =
    typeof parsed.raw_json === "string"
      ? parsed.raw_json
      : typeof parsed.content === "string"
        ? parsed.content
        : isPlainRecord(parsed.workflow)
          ? JSON.stringify(parsed.workflow, null, 2)
          : "";
  if (!rawJsonText) {
    throw new LocalWorkflowCommandError(
      "INVALID_RESPONSE",
      `Failed to load workflow "${slug}": empty workflow body`
    );
  }

  const sha256 =
    typeof parsed.sha256 === "string" && parsed.sha256
      ? parsed.sha256
      : await computeTextSha256Hex(rawJsonText);
  const name =
    (typeof parsed.name === "string" && parsed.name) ||
    (isPlainRecord(parsed.meta) && typeof parsed.meta.name === "string" && parsed.meta.name) ||
    slug;
  return {
    slug: typeof parsed.slug === "string" && parsed.slug ? parsed.slug : slug,
    name,
    rawJsonText,
    sha256,
    meta: isPlainRecord(parsed.meta) ? parsed.meta : undefined,
  };
}

export async function saveLocalWorkflow(
  input: SaveLocalWorkflowInput,
  options: LocalWorkflowApiOptions = {}
): Promise<{ slug: string; sha256: string }> {
  const payload: Record<string, unknown> = {
    slug: input.slug,
    raw_json: input.rawJsonText,
  };
  if (input.sha256 !== undefined) payload.sha256 = input.sha256;
  if (input.expectedRevision !== undefined && input.expectedRevision !== null) {
    payload.expected_revision = input.expectedRevision;
  }
  if (input.name !== undefined) payload.name = input.name;
  if (input.hubVersionId !== undefined) payload.hub_version_id = input.hubVersionId;
  if (input.baasCppCommit !== undefined) payload.baas_cpp_commit = input.baasCppCommit;
  if (input.resourceIdentity !== undefined) payload.resource_identity = input.resourceIdentity;
  if (input.server !== undefined) payload.server = input.server;
  if (input.language !== undefined) payload.language = input.language;
  if (input.meta !== undefined) payload.meta = input.meta;

  const response = await runWorkflowCommand("save_local_workflow", payload, options);
  if (response.status !== "ok") {
    throwForCommandFailure(
      "save_local_workflow",
      response,
      `Workflow "${input.slug}" changed on disk before save`
    );
  }

  const body = response.data;
  const savedSlug =
    isPlainRecord(body) && typeof body.slug === "string" && body.slug ? body.slug : input.slug;
  const savedSha =
    isPlainRecord(body) && typeof body.sha256 === "string" && body.sha256
      ? body.sha256
      : await computeTextSha256Hex(input.rawJsonText);

  return {
    slug: savedSlug,
    sha256: savedSha,
  };
}

export async function deleteLocalWorkflow(
  slug: string,
  expectedRevision?: string,
  options: LocalWorkflowApiOptions = {}
): Promise<void> {
  const payload: Record<string, unknown> = { slug };
  if (expectedRevision !== undefined) {
    payload.expected_revision = expectedRevision;
  }
  const response = await runWorkflowCommand("delete_local_workflow", payload, options);
  if (response.status !== "ok") {
    throwForCommandFailure(
      "delete_local_workflow",
      response,
      `Workflow "${slug}" changed on disk before delete`
    );
  }
}
