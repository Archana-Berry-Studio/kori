// Node.js module loader hooks for `.kori.ts` / `.kori.js`.
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { transform, formatDiagnostics } from "../index.js";

let hookOptions = {};

export async function initialize(data) {
  hookOptions = data || {};
}

export async function load(url, context, nextLoad) {
  if (url.startsWith("file:") && /\.kori\.[cm]?[tj]sx?$/i.test(url)) {
    const path = fileURLToPath(url);
    const src = await fs.readFile(path, "utf8");
    const isTs = /\.kori\.[cm]?tsx?$/i.test(url);
    const out = transform(src, {
      filename: path,
      format: isTs ? "kori-ts" : "kori-js",
      emit: "js",
      target: "node",
      runtimeImport: hookOptions.runtimeImport || "kori/runtime",
      level: hookOptions.level || "auto",
      config: hookOptions.config,
    });
    const errors = (out.diagnostics || []).filter((d) => d.severity === "error");
    if (errors.length) {
      throw new Error(formatDiagnostics(errors, path));
    }
    return { format: "module", source: out.code, shortCircuit: true };
  }
  return nextLoad(url, context);
}
