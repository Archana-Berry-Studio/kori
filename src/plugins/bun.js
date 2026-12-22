// kori/bun — Bun onLoad plugin for `.kori.ts`, `.kori.js` and files with `"use kori"`.
import { transform, detectFormat, formatDiagnostics } from "../index.js";

export function koriPlugin(options = {}) {
  return {
    name: "kori-bun",
    setup(build) {
      build.onLoad({ filter: /\.kori\.[cm]?[tj]sx?$/ }, async (args) => {
        const src = await Bun.file(args.path).text();
        const format = detectFormat(args.path, src);
        const emit = options.emit || "js";
        const out = transform(src, {
          filename: args.path,
          format,
          emit,
          target: "bun",
          runtimeImport: options.runtimeImport || "kori/runtime",
          level: options.level || "auto",
          spillPolicy: options.spillPolicy,
          config: options.config,
          strict: options.strict,
        });
        const errors = (out.diagnostics || []).filter((d) => d.severity === "error");
        if (errors.length) {
          throw new Error(formatDiagnostics(errors, args.path));
        }
        return { contents: out.code, loader: emit === "ts" ? "ts" : "js" };
      });
    },
  };
}

export default koriPlugin;
