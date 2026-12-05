// Emscripten 4.0.10, apps/BAAS/wasm at the SHA in contract-manifest.json.
// Browser glue uses -sENVIRONMENT=web,worker -sMIN_CHROME_VERSION=64 -sWASM_BIGINT=0.
import type { BaasAfwWasmModule } from "../wasmTypes";

export default function createBaasAfwModule(options: {
  wasmBinary?: Uint8Array;
  locateFile?: (filename: string) => string;
}): Promise<BaasAfwWasmModule>;
