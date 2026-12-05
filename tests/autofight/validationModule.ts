import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import createModule from "@/features/auto-fight/wasm/generated/baas_afw.mjs";
import { configureWasmClientForTesting } from "@/features/auto-fight/wasm/wasmClient";

export async function loadValidationModule() {
  const wasmBinary = await readFile(resolve("src/features/auto-fight/wasm/generated/baas_afw.wasm"));
  configureWasmClientForTesting(await createModule({ wasmBinary }));
}
