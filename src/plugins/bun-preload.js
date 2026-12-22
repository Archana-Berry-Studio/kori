// Zero-config Bun preload: add to bunfig.toml: preload = ["kori/bun/preload"]
import { plugin } from "bun";
import { koriPlugin } from "./bun.js";

plugin(
  koriPlugin({
    runtimeImport: process.env.KORI_RUNTIME_IMPORT || "kori/runtime",
  })
);
