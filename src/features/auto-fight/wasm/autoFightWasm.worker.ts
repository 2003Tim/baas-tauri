import createModule from "./generated/baas_afw.mjs";
import wasmUrl from "./generated/baas_afw.wasm?url";
import contract from "./generated/contract-manifest.json";
import {
  invokeContractCAbi,
  type BaasAfwWasmModule,
  type WasmRpcResult,
  type WasmWorkerRequest,
  type WasmWorkerResponse,
} from "./wasmTypes";

type LoaderState =
  | { readonly kind: "ready"; readonly module: BaasAfwWasmModule }
  | { readonly kind: "unavailable"; readonly reason: string };

let initPromise: Promise<LoaderState> | null = null;

async function loadBaasAfwModule(): Promise<LoaderState> {
  try {
    const module = await createModule({ locateFile: () => wasmUrl });
    const identity = invokeContractCAbi(module, { op: "get_contract_info" }) as {
      baas_cpp_commit?: string;
      resource_identity?: string;
      protocol_version?: number;
    };
    if (
      identity.baas_cpp_commit !== contract.baas_cpp_commit ||
      identity.resource_identity !== contract.resource_identity ||
      identity.protocol_version !== contract.protocol_version
    ) {
      throw new Error("Installed workflow validator does not match its contract manifest");
    }
    return { kind: "ready", module };
  } catch (error) {
    return { kind: "unavailable", reason: error instanceof Error ? error.message : String(error) };
  }
}

async function handleWorkerRequest(req: WasmWorkerRequest): Promise<WasmRpcResult<unknown>> {
  initPromise ??= loadBaasAfwModule();
  const loaded = await initPromise;
  if (loaded.kind === "unavailable") {
    initPromise = null;
    return {
      status: "unavailable",
      code: "WASM_UNAVAILABLE",
      message: loaded.reason,
    };
  }
  try {
    const rawResponse = invokeContractCAbi(loaded.module, {
      op: req.action,
      ...req.payload,
    });
    if (
      typeof rawResponse === "object" &&
      rawResponse !== null &&
      !Array.isArray(rawResponse) &&
      (rawResponse as Record<string, unknown>).ok === false
    ) {
      const errObj = rawResponse as Record<string, unknown>;
      const nestedErr =
        typeof errObj.error === "object" &&
        errObj.error !== null &&
        !Array.isArray(errObj.error)
          ? (errObj.error as Record<string, unknown>)
          : undefined;
      const errCode =
        (nestedErr && typeof nestedErr.code === "string" && nestedErr.code) ||
        (typeof errObj.code === "string" && errObj.code) ||
        "WASM_INVOCATION_FAILED";
      const errMsg =
        (nestedErr && typeof nestedErr.message === "string" && nestedErr.message) ||
        (typeof errObj.message === "string" && errObj.message) ||
        "WASM invocation returned ok=false";
      return {
        status: "error",
        code: errCode,
        message: errMsg,
      };
    }
    return { status: "ok", data: rawResponse };
  } catch (error) {
    return {
      status: "error",
      code: "WASM_RUNTIME_EXCEPTION",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

self.addEventListener("message", (event: MessageEvent<WasmWorkerRequest>) => {
  const req = event.data;
  if (!req || typeof req.id !== "number") return;
  void handleWorkerRequest(req).then((result) => {
    const reply: WasmWorkerResponse = { id: req.id, result };
    self.postMessage(reply);
  });
});
