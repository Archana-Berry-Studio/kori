// MochiBerry (mbjs) engine test runner — runs Kori runtime + emitted Kori-JS.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { transform } from "../src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const TMP = path.join(ROOT, "tests", "tmp", "mbjs");
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });

function findMbjs() {
  const env = process.env.MBJS;
  const candidates = [];
  if (env) candidates.push(env);
  candidates.push(
    path.resolve(ROOT, "..", "libmochiberry", "build", "mbjs.exe"),
    path.resolve(ROOT, "..", "libmochiberry", "build", "mbjs"),
    "E:/libmochiberry/build/mbjs.exe",
    "/e/libmochiberry/build/mbjs.exe"
  );
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

const mbjs = findMbjs();
if (!mbjs) {
  console.error("MBJS_SKIP: mbjs binary not found (set MBJS=/path/to/mbjs)");
  process.exit(process.env.KORI_REQUIRE_MBJS === "1" ? 1 : 0);
}

// Relative path from tests/tmp/mbjs/<file> to src/runtime/index.js
const runtimeRel = "../../../src/runtime/index.js";
let pass = 0;
let fail = 0;

function check(name, source, expectOut, emit = "js", filename = "case.kori.ts", extra = {}) {
  const res = transform(source, { filename, emit, runtimeImport: runtimeRel, ...extra });
  const errors = res.diagnostics.filter((d) => d.severity === "error");
  if (errors.length) {
    fail++;
    console.error(`FAIL: ${name} (transform errors: ${errors.map((e) => e.code).join(",")})`);
    return;
  }
  const stem = path.basename(filename).replace(/\.(kori\.)?[cm]?tsx?$|\.(kori\.)?[cm]?jsx?$/i, "");
  const file = path.join(TMP, `${String(pass + fail + 1).padStart(2, "0")}_${stem}.mjs`);
  fs.writeFileSync(file, res.code);
  const run = spawnSync(mbjs, [file], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 30000,
  });
  const out = (run.stdout || "") + (run.stderr || "");
  if (run.status === 0 && expectOut.test(out)) {
    pass++;
    console.log(`PASS: mbjs ${name}`);
  } else {
    fail++;
    console.error(`FAIL: mbjs ${name} (status=${run.status})`);
    console.error(out.split("\n").slice(-8).join("\n"));
  }
}

// 1. Kori runtime + FixedArray + struct rigidity inside mbjs
check(
  "runtime + FixedArray + rigid view",
  `"use kori:typed";
type Point = { x: i32; y: i32; ok: bool; label: str };
const pts = new FixedArray<Point, 3>();
pts[0] = { x: 3.9, y: 4, ok: 1, label: "a" };
pts[1] = { x: 10, y: 20, ok: 0, label: "b" };
const sealed = Object.isSealed(pts[0]);
pts[0].y = 9.7;
let thrown = false;
try { pts[0].extra = 1; } catch (e) { thrown = true; }
console.log("MBJS_OK", pts.x[0], pts.x[1], pts.y[0], pts[0].ok, pts[0].label, sealed, thrown);
`,
  /MBJS_OK 3 10 9 true a true true/
);

// 2. Plain TS interface -> Kori-JS sealed structs
check(
  "plain TS -> Kori-JS struct sealing",
  fs.readFileSync(path.join(ROOT, "examples", "bot_session.ts"), "utf8"),
  /pool 500000 7 123 false 30\.75/,
  "js",
  "bot_session.ts"
);

// 3. Kori-TS FixedArray example -> Kori-JS SoA
check(
  "Kori-TS FixedArray -> Kori-JS SoA",
  fs.readFileSync(path.join(ROOT, "examples", "bot_fixed.kori.ts"), "utf8"),
  /fixed 500000 123 123 false 30\.75/,
  "js",
  "bot_fixed.kori.ts"
);

// 4. Kori-JS object literal sealing
check(
  "Kori-JS object sealing",
  fs.readFileSync(path.join(ROOT, "examples", "config.kori.js"), "utf8"),
  /config localhost 9090 true/,
  "js",
  "config.kori.js"
);

// 5. softSeal spill compatibility + primitive FixedArray
check(
  "softSeal spill + primitive FixedArray",
  `"use kori:seal";
const cfg = { a: 1 };
cfg.b = 2;
const nums = FixedArray(i32, 3);
nums[0] = 4.9;
console.log("SPILL_OK", cfg.a, cfg.b, "b" in cfg, Object.isSealed(cfg), nums[0], nums.data instanceof Int32Array);
`,
  /SPILL_OK 1 2 true true 4 true/,
  "js",
  "spill.kori.js",
  { spillPolicy: "soft" }
);

// 6. readonly fields + escape-hatch hints (dynamic/soft)
check(
  "readonly + @kori hints",
  `"use kori:seal";
interface Account { readonly id: number; balance: number }
const acc: Account = { id: 1, balance: 5 };
let roErr = false;
try { acc.id = 9; } catch (e) { roErr = true; }
acc.balance = 7;
// @kori dynamic
const dynObj = { x: 1 };
/** @kori soft */
const softObj = { y: 2 };
softObj.z = 3;
const rigidObj = { q: 4 };
let rigidThrown = false;
try { rigidObj.extra = 1; } catch (e) { rigidThrown = true; }
console.log("MBJS_ENRICH", acc.id, acc.balance, roErr, Object.isSealed(dynObj), Object.isSealed(softObj), softObj.z, Object.isSealed(rigidObj), rigidThrown);
`,
  /MBJS_ENRICH 1 7 true false true 3 true true/,
  "js",
  "enrich.ts"
);

// 7. TS enums -> frozen defineEnum with reverse mapping
check(
  "TS enum -> defineEnum",
  `"use kori:seal";
export enum Color { Red = 1, Green, Blue = 4 }
enum Mode { Fast = "fast", Safe = "safe" }
const info = [Color.Red, Color.Green, Color.Blue, Color[4], Mode.Fast, Mode.Safe, Object.isFrozen(Color)].join(",");
console.log("MBJS_ENUM", info);
`,
  /MBJS_ENUM 1,2,4,Blue,fast,safe,true/,
  "js",
  "enums.kori.ts"
);

console.log(`MBJS SUMMARY: passed=${pass} failed=${fail} (${mbjs})`);
process.exit(fail ? 1 : 0);
