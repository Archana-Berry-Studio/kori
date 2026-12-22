import { plugin } from "bun";
import { koriPlugin } from "../../src/plugins/bun.js";

plugin(koriPlugin());
const mod = await import("./plugin_case.kori.ts");
console.log("BUN_PLUGIN_OK", mod.pointSum(), mod.firstPoint.x, mod.firstPoint.y, mod.firstPoint.label, mod.rigid, mod.points.length);
