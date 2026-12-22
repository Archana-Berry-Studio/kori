// kori/register — register the Node.js loader for `.kori.ts` / `.kori.js`.
// Usage: node --import kori/register app.mjs
import { register } from "node:module";

register("./node-hooks.js", import.meta.url, {
  data: {
    runtimeImport: process.env.KORI_RUNTIME_IMPORT || "kori/runtime",
    level: process.env.KORI_LEVEL || "auto",
  },
});
