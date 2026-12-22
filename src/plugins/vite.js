// kori/vite — Vite/Rollup transform plugin.
import { transform, detectFormat, formatDiagnostics } from "../index.js";

export function koriPlugin(options = {}) {
  return {
    name: "kori-vite",
    enforce: "pre",
    transform(code, id) {
      const cleanId = id.split("?")[0];
      if (!/\.kori\.[cm]?[tj]sx?$/i.test(cleanId)) return null;
      const format = detectFormat(cleanId, code);
      const emit = options.emit || "js";
      const out = transform(code, {
        filename: cleanId,
        format,
        emit,
        target: "node",
        runtimeImport: options.runtimeImport || "kori/runtime",
        level: options.level || "auto",
        spillPolicy: options.spillPolicy,
        config: options.config,
        strict: options.strict,
      });
      const errors = (out.diagnostics || []).filter((d) => d.severity === "error");
      if (errors.length) {
        this.error(formatDiagnostics(errors, cleanId));
      }
      return { code: out.code, map: out.map || null };
    },
  };
}

export default koriPlugin;
