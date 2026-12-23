// Node.js test suite — runtime + transform + CLI + Node loader + plugin helpers.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import {
  transform,
  convert,
  checkKori,
  analyzeKori,
  detectFormat,
  formatDiagnostics,
  KoriError,
} from "../src/index.js";
import {
  struct,
  FixedArray,
  FixedString,
  seal,
  softSeal,
  i32,
  f64,
  bool,
  str,
  ro,
} from "../src/runtime/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const TMP = path.join(ROOT, "tests", "tmp", "node");
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
let fileSeq = 0;
function tmpFile(name) {
  const p = path.join(TMP, `${String(++fileSeq).padStart(3, "0")}_${name}`);
  fs.writeFileSync(p, "");
  return p;
}
async function importModule(code, name = "mod.mjs") {
  const p = tmpFile(name);
  fs.writeFileSync(p, code);
  return import(pathToFileURL(p).href + "?t=" + Date.now() + "_" + fileSeq);
}
function runNode(file, args = []) {
  return spawnSync(process.execPath, [...args, file], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 30000,
  });
}

test("runtime: struct is sealed, non-configurable, coerced", () => {
  const Session = struct({ id: i32, active: bool, score: f64 });
  const s = new Session({ id: 3.9, active: 1, score: "2.5" });
  assert.equal(s.id, 3);
  assert.equal(s.active, true);
  assert.equal(s.score, 2.5);
  assert.equal(Object.isSealed(s), true);
  assert.equal(Object.isExtensible(s), false);
  const d = Object.getOwnPropertyDescriptor(s, "id");
  assert.equal(d.configurable, false);
  assert.equal(d.writable, true);
  s.id = 10;
  assert.equal(s.id, 10);
  assert.throws(() => { s.extra = 1; }, TypeError);
  assert.throws(() => { delete s.id; }, TypeError);
  assert.deepEqual(Object.keys(s), ["id", "active", "score"]);
  assert.equal(Session.from({ id: 1 }).id, 1);
  assert.equal(Session.from(s), s);
});

test("runtime: FixedArray Struct-of-Arrays columns + rigid index views", () => {
  const Point = struct({ x: i32, y: i32, label: str });
  const arr = FixedArray(Point, 4);
  assert.equal(arr.length, 4);
  assert.ok(arr.x instanceof Int32Array);
  assert.ok(arr.y instanceof Int32Array);
  arr[0] = { x: 3.9, y: 4, label: "a" };
  arr[1] = { x: 10, y: 20, label: "b" };
  arr[3] = { x: -1, y: -2 };
  assert.equal(arr.x[0], 3);
  assert.equal(arr.y[1], 20);
  assert.equal(arr[0].label, "a");
  const view = arr[1];
  assert.equal(Object.isSealed(view), true);
  view.x = 99.7;
  assert.equal(arr.x[1], 99);
  assert.throws(() => { view.extra = 1; }, TypeError);
  assert.deepEqual(Object.keys(view), ["x", "y", "label"]);
  const all = [...arr];
  assert.equal(all.length, 4);
  assert.equal(all[3].label, "");
  assert.equal(arr[99], undefined);
});

test("runtime: primitive FixedArray, FixedString, softSeal", () => {
  const nums = FixedArray(i32, 3);
  assert.ok(nums.data instanceof Int32Array);
  nums[0] = 7.9;
  nums[2] = -1.2;
  assert.equal(nums[0], 7);
  assert.equal(nums[2], -1);
  assert.equal(nums.length, 3);

  const fs32 = FixedString(4);
  fs32.set("abcdef");
  assert.equal(fs32.length, 4);
  assert.equal(fs32.get(), "abcd");
  assert.equal(String(fs32), "abcd");

  const obj = { a: 1 };
  const soft = softSeal(obj, { a: i32 }, "silent");
  assert.equal(Object.isSealed(soft), true);
  soft.a = 2;
  soft.extra = 42;
  assert.equal(soft.a, 2);
  assert.equal(soft.extra, 42);
  assert.equal("extra" in soft, true);
  const strictSpill = softSeal({ a: 1 }, { a: i32 }, "throw");
  assert.throws(() => { strictSpill.extra = 1; }, TypeError);
});

test("runtime: readonly fields (ro) reject writes; FixedArray view readonly", () => {
  const Account = struct({ id: ro(i32), balance: f64 });
  const a = new Account({ id: 1, balance: 10 });
  a.balance = 20;
  assert.equal(a.balance, 20);
  assert.throws(() => { a.id = 9; }, TypeError);
  assert.equal(a.id, 1);
  const d = Object.getOwnPropertyDescriptor(a, "id");
  assert.equal(d.writable, false);
  const arr = FixedArray(Account, 2);
  arr[0] = { id: 5, balance: 1 };
  assert.equal(arr[0].id, 5);
  assert.throws(() => { arr[0].id = 8; }, TypeError);
  arr[0].balance = 3;
  assert.equal(arr[0].balance, 3);
});

test("transform: @kori hints (dynamic/soft) and KoriDynamic escape hatch", async () => {
  const src = `
"use kori:seal";
// @kori dynamic
const dynCfg = { a: 1 };
/** @kori soft */
const softCfg = { b: 2 };
const rigidCfg = { c: 3 };
let esc: KoriDynamic<{ x: number }> = { x: 4 };
export const out = {
  dynSealed: Object.isSealed(dynCfg),
  softSealed: Object.isSealed(softCfg),
  rigidSealed: Object.isSealed(rigidCfg),
  escSealed: Object.isSealed(esc),
};
softCfg.extra = 7;
export const spilled = softCfg.extra;
export function addRigid() { rigidCfg.extra = 1; }
`;
  const js = transform(src, { filename: "hints.js", emit: "js" });
  assert.match(js.code, /const dynCfg = \{ a: 1 \};/);
  assert.match(js.code, /const softCfg = softSeal\(/);
  assert.match(js.code, /\"silent\"/);
  assert.match(js.code, /const rigidCfg = seal\(/);
  assert.equal(js.analysis.sealedObjects, 3); // softCfg + rigidCfg + exported out object
  const mod = await importModule(js.code, "hints.mjs");
  assert.deepEqual(mod.out, {
    dynSealed: false,
    softSealed: true,
    rigidSealed: true,
    escSealed: false,
  });
  assert.equal(mod.spilled, 7);
  assert.throws(() => mod.addRigid(), TypeError);
  const ts = transform(src, { filename: "hints.js", emit: "ts" });
  assert.match(ts.code, /let esc: dyn = \{ x: 4 \};/);
});

test("transform: readonly interface field emits ro() and enforces non-writable", async () => {
  const src = `
interface Account { readonly id: number; balance: number }
export const acc: Account = { id: 1, balance: 10 };
export function tryWrite() { acc.id = 99; }
`;
  const js = transform(src, { filename: "ro.ts", emit: "js" });
  assert.match(js.code, /struct\(\{ id: ro\(f64\), balance: f64 \}\)/);
  assert.equal(js.analysis.structs[0].fields[0].readonly, true);
  const mod = await importModule(js.code, "ro.mjs");
  assert.equal(mod.acc.id, 1);
  assert.throws(() => mod.tryWrite(), TypeError);
  assert.equal(mod.acc.id, 1);
  const ts = transform(src, { filename: "ro.ts", emit: "ts" });
  assert.match(ts.code, /class Account extends struct\(\{ id: ro\(f64\), balance: f64 \}\) \{\}/);
});

test("transform: TS enum -> frozen defineEnum (numeric + string, reversible)", async () => {
  const src = `
export enum Color { Red = 1, Green, Blue = 4 }
export enum Mode { Fast = "fast", Safe = "safe" }
export const info = [Color.Red, Color.Green, Color.Blue, Color[4], Mode.Fast, Mode.Safe, Object.isFrozen(Color)].join(",");
export const typedColor: Color = Color.Green;
export const typedMode: Mode = Mode.Safe;
`;
  const js = transform(src, { filename: "en.ts", emit: "js" });
  assert.equal(js.diagnostics.length, 0);
  assert.equal(js.analysis.enums.length, 2);
  assert.equal(js.analysis.enums[0].kind, "numeric");
  assert.equal(js.analysis.enums[1].kind, "string");
  assert.match(js.code, /defineEnum\(\{ Red: 1, Green: 2, Blue: 4 \}\)/);
  assert.match(js.code, /defineEnum\(\{ Fast: "fast", Safe: "safe" \}\)/);
  const mod = await importModule(js.code, "enum.mjs");
  assert.equal(mod.info, "1,2,4,Blue,fast,safe,true");
  assert.equal(mod.typedColor, 2);
  assert.equal(mod.typedMode, "safe");
  assert.equal(Object.isFrozen(mod.Color), true);
  assert.throws(() => { mod.Color.Red = 99; }, TypeError);

  const ts = transform(src, { filename: "en.ts", emit: "ts" });
  assert.match(ts.code, /defineEnum\(\{ Red: 1, Green: 2, Blue: 4 \}\) as const/);
  assert.match(ts.code, /typedColor: \(typeof Color\)\[keyof typeof Color\]/);
  const tsFile = path.join(TMP, "enum_typed.kori.ts");
  fs.writeFileSync(tsFile, ts.code + `\nconsole.log("ENUM_TS", info, typedColor, typedMode);\n`);
  const run = runNode(tsFile);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /ENUM_TS 1,2,4,Blue,fast,safe,true 2 safe/);
});

test("transform: plain TS -> Kori-JS with rigid structs and sealed literals", async () => {
  const src = `
interface Session { id: number; active: boolean; score: number; }
export const pool: Session[] = [];
for (let i = 0; i < 50; i++) pool.push({ id: i, active: i % 2 === 0, score: i * 0.25 });
export const one: Session = { id: 7, active: true, score: 1.5 };
export function check() {
  return { sealed: Object.isSealed(one), ext: Object.isExtensible(one), keys: Object.keys(one).join(",") };
}
`;
  const res = transform(src, { filename: "bot.ts", emit: "js", runtimeImport: "kori/runtime" });
  assert.equal(res.analysis.mode, "seal");
  assert.equal(res.analysis.structs.length, 1);
  assert.equal(res.analysis.structs[0].name, "Session");
  assert.equal(res.analysis.structs[0].fields.length, 3);
  assert.equal(res.analysis.structObjects, 2);
  assert.match(res.code, /"use kori:seal";/);
  assert.match(res.code, /const Session = struct\(/);
  assert.match(res.code, /new Session\(/);
  assert.equal(res.diagnostics.length, 0);
  assert.ok(res.map && res.map.mappings);
  const mod = await importModule(res.code, "plain_ts.mjs");
  assert.equal(mod.pool.length, 50);
  assert.equal(mod.pool[3].id, 3);
  assert.equal(mod.one.score, 1.5);
  assert.deepEqual(mod.check(), { sealed: true, ext: false, keys: "id,active,score" });
});

test("transform: TS -> Kori-TS output is valid TS and directly runnable in Node", () => {
  const src = fs.readFileSync(path.join(ROOT, "examples", "bot_fixed.kori.ts"), "utf8");
  const res = transform(src, { filename: "bot_fixed.kori.ts", emit: "ts" });
  assert.equal(res.analysis.mode, "frozen");
  assert.match(res.code, /"use kori:frozen";/);
  assert.match(res.code, /class Session extends struct\(/);
  assert.match(res.code, /new FixedArray<Session, 500_000>\(Session, 500_000\)/);
  const p = path.join(TMP, "bot_fixed.kori.ts");
  fs.writeFileSync(p, res.code);
  const out = runNode(p);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /fixed 500000 123 123 false 30\.75/);
});

test("transform: Kori-TS FixedArray -> JS runs with SoA columns and view sealing", async () => {
  const src = `
"use kori:frozen";
type Point = { x: i32; y: i32; label: str };
export const pts = new FixedArray<Point, 4>();
pts[0] = { x: 3.9, y: 4, label: "a" };
pts[1] = { x: 10, y: 20, label: "b" };
export const sum = pts.x[0] + pts.y[0] + pts.x[1] + pts.y[1];
export const view = pts[0];
export const colTypes = [pts.x instanceof Int32Array, pts.y instanceof Int32Array].join(",");
`;
  const js = transform(src, { filename: "pts.kori.ts", emit: "js", runtimeImport: "kori/runtime" });
  assert.ok(js.diagnostics.every((d) => d.severity !== "error"));
  assert.match(js.code, /FixedArray\(Point, 4\)/);
  const mod = await importModule(js.code, "pts.mjs");
  assert.equal(mod.sum, 37);
  assert.equal(mod.pts.length, 4);
  assert.equal(mod.pts[0].x, 3);
  assert.equal(mod.view.label, "a");
  assert.equal(mod.colTypes, "true,true");
  assert.equal(Object.isSealed(mod.view), true);
  assert.throws(() => { mod.view.x = 5; mod.view.extra = 1; }, TypeError);
  // assignment through view updates column
  mod.view.x = 9.8;
  assert.equal(mod.pts.x[0], 9);
});

test("transform: JS -> stiff JS seals object literals and enforces delete/add", async () => {
  const src = `
"use kori:seal";
export const cfg = { host: "localhost", port: 8080, tls: false };
cfg.port = 9090;
export const sealed = Object.isSealed(cfg);
export function attemptDelete() { try { delete cfg.host; return "no-throw"; } catch (e) { return e.name; } }
`;
  const res = transform(src, { filename: "cfg.js", emit: "js", runtimeImport: "kori/runtime" });
  assert.equal(res.analysis.sealedObjects, 1);
  assert.match(res.code, /seal\(\{ host: "localhost", port: 8080, tls: false \}, \{ host: str, port: i32, tls: bool \}\)/);
  const mod = await importModule(res.code, "cfg.mjs");
  assert.equal(mod.cfg.port, 9090);
  assert.equal(mod.sealed, true);
  assert.equal(mod.attemptDelete(), "TypeError");
});

test("transform: JS -> stiff TS output with seal + spillPolicy soft", () => {
  const src = `"use kori:seal";\nconst cfg = { host: "localhost", port: 8080 };\ncfg.port = 9090;\nexport default cfg;`;
  const ts = transform(src, { filename: "cfg.js", emit: "ts", spillPolicy: "soft" });
  assert.match(ts.code, /"use kori:seal";/);
  assert.match(ts.code, /softSeal\(/);
  assert.match(ts.code, /"silent"/);
  // soft-sealed object still accepts dynamic spill at runtime
  return importModule(ts.code, "cfg_soft.mjs").then((mod) => {
    assert.equal(mod.default.port, 9090);
  });
});

test("transform: round-trip TS -> Kori-JS -> Kori-TS -> Kori-JS preserves behaviour", async () => {
  const tsSrc = `
interface Session { id: number; active: boolean; score: number; }
export const pool: Session[] = [];
for (let i = 0; i < 20; i++) pool.push({ id: i, active: i % 2 === 0, score: i * 0.25 });
export const one: Session = { id: 7, active: true, score: 1.5 };
export function info() { return [Object.isSealed(one), pool.length, pool[5].id].join(","); }
`;
  const js1 = transform(tsSrc, { filename: "bot.ts", emit: "js" });
  assert.equal(js1.analysis.mode, "seal");
  assert.match(js1.code, /const Session = struct\(/);
  const ts2 = transform(js1.code, { filename: "bot.kori.js", emit: "ts" });
  assert.match(ts2.code, /"use kori:seal";/);
  assert.match(ts2.code, /class Session extends struct\(/);
  const js2 = transform(ts2.code, { filename: "bot.kori.ts", emit: "js" });
  const run1 = await importModule(js1.code, "rt1.mjs");
  const run2 = await importModule(js2.code, "rt2.mjs");
  assert.equal(run1.info(), "true,20,5");
  assert.equal(run2.info(), "true,20,5");
  assert.equal(Object.isSealed(run2.one), true);
});

test("transform: function parameter struct coercion and primitive FixedArray", async () => {
  const src = `
interface Vec { x: number; y: number }
export function mag(v: Vec) { return Math.sqrt(v.x * v.x + v.y * v.y); }
export function isRigid(v: Vec) { return Object.isSealed(v) && !Object.isExtensible(v); }
export const nums = new FixedArray<i32, 3>();
nums[0] = 4.9; nums[2] = -7.1;
export const nums0 = nums[0];
export const typ = nums.data instanceof Int32Array;
`;
  const js = transform(src, { filename: "vec.ts", emit: "js", emitDefault: "js" });
  assert.match(js.code, /v = v instanceof Vec \? v : new Vec\(v\)/);
  const mod = await importModule(js.code, "vec.mjs");
  assert.equal(mod.mag({ x: 3, y: 4 }), 5);
  assert.equal(mod.isRigid({ x: 1, y: 2 }), true);
  assert.equal(mod.nums0, 4);
  assert.equal(mod.typ, true);
});

test("transform: non-struct type aliases stay type-only; primitive aliases resolve", async () => {
  const src = `
type ID = number;
type Handler = (x: number) => void;
interface S { id: ID; ok: boolean }
export const s: S = { id: 5, ok: true };
export const h: Handler = (x) => {};
export const ok = s.id === 5;
`;
  const js = transform(src, { filename: "alias.ts", emit: "js" });
  assert.equal(js.analysis.structs[0].fields[0].token, "f64");
  assert.doesNotMatch(js.code, /type ID/);
  assert.doesNotMatch(js.code, /type Handler/);
  const mod = await importModule(js.code, "alias.mjs");
  assert.equal(mod.ok, true);
  const ts = transform(src, { filename: "alias.ts", emit: "ts" });
  assert.match(ts.code, /type ID = f64;/);
  assert.match(ts.code, /type Handler =/);
});

test("diagnostics: eval, delete, namespace; checkKori and throwOnError", () => {
  const src = `
namespace N { export const x = 1; }
const cfg = { a: 1 };
export function bad() { eval("1"); delete cfg.a; }
`;
  const check = checkKori(src, { filename: "bad.ts" });
  assert.equal(check.ok, false);
  const codes = check.diagnostics.map((d) => d.code);
  assert.ok(codes.includes("E-KORI-008"));
  assert.ok(codes.includes("E-KORI-004"));
  assert.ok(codes.includes("W-KORI-002"));
  const text = formatDiagnostics(check.diagnostics, "bad.ts");
  assert.match(text, /bad\.ts:\d+:\d+: error E-KORI-008/);
  assert.throws(
    () => transform(src, { filename: "bad.ts", throwOnError: true }),
    (err) => err instanceof KoriError && err.diagnostics.length >= 3
  );
  assert.equal(detectFormat("x.kori.ts", ""), "kori-ts");
  assert.equal(detectFormat("x.kori.js", ""), "kori-js");
  assert.equal(detectFormat("x.mjs", ""), "js");
  assert.equal(detectFormat("x.ts", ""), "ts");
});

test("transform: analyzeKori exposes structs/fixed arrays/levels", () => {
  const a = analyzeKori(fs.readFileSync(path.join(ROOT, "examples", "bot_fixed.kori.ts"), "utf8"), {
    filename: "bot_fixed.kori.ts",
  });
  assert.equal(a.mode, "frozen");
  assert.equal(a.level, 4);
  assert.equal(a.structs.length, 1);
  assert.equal(a.fixedArrays.length, 1);
  assert.equal(a.fixedArrays[0].name, "pool");
  assert.equal(a.fixedArrays[0].size, "500_000");
});

test("CLI: build, convert, check, report, init and config rules", () => {
  const cli = path.join(ROOT, "bin", "kori.js");
  const outDir = path.join(TMP, "cli_out");
  fs.rmSync(outDir, { recursive: true, force: true });
  let r = spawnSync(
    process.execPath,
    [cli, "build", "examples/bot_session.ts", "--emit", "js", "--outdir", outDir],
    { cwd: ROOT, encoding: "utf8" }
  );
  assert.equal(r.status, 0, r.stderr);
  const outFile = path.join(outDir, "bot_session.kori.js");
  assert.ok(fs.existsSync(outFile));
  const run = runNode(outFile);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /pool 500000 7 123 false 30\.75/);

  r = spawnSync(process.execPath, [cli, "check", "examples"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /checked 3 file\(s\), 0 error\(s\), 0 warning\(s\)/);

  r = spawnSync(process.execPath, [cli, "report", "examples/bot_fixed.kori.ts"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /struct Session: \{ id: i32, active: bool, score: f64 \}/);

  const convOut = path.join(TMP, "converted.kori.ts");
  r = spawnSync(
    process.execPath,
    [cli, "convert", "examples/bot_session.ts", "--to", "ts", "-o", convOut, "--sourcemap"],
    { cwd: ROOT, encoding: "utf8" }
  );
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(convOut));
  assert.ok(fs.existsSync(convOut + ".map"));
  const convText = fs.readFileSync(convOut, "utf8");
  assert.match(convText, /"use kori:seal";/);
  assert.match(convText, /sourceMappingURL=converted\.kori\.ts\.map/);

  // init + config
  const initDir = path.join(TMP, "init_proj");
  fs.rmSync(initDir, { recursive: true, force: true });
  r = spawnSync(process.execPath, [cli, "init", initDir], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(initDir, "kori.config.json")));
  assert.ok(fs.existsSync(path.join(initDir, "src")) === false);

  // bench command
  r = spawnSync(process.execPath, [cli, "bench", "--n", "2000"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Kori bench \(n = 2000\)/);
  assert.match(r.stdout, /Kori FixedArray SoA/);
  assert.match(r.stdout, /speedup\s+: [0-9.]+x/);

  // CLI check on error file returns non-zero
  const badFile = path.join(TMP, "bad.ts");
  fs.writeFileSync(badFile, `namespace N { export const x = 1; }\nexport const x = 1;\n`);
  r = spawnSync(process.execPath, [cli, "check", badFile], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /E-KORI-008/);
});

test("Node loader transforms .kori.ts imports", () => {
  const r = spawnSync(
    process.execPath,
    ["--import", "./src/plugins/register.js", "tests/fixtures/loader_main.mjs"],
    { cwd: ROOT, encoding: "utf8", timeout: 30000 }
  );
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /LOADER_OK 37 3 4 a true 4/);
});

test("esbuild and vite plugin transforms work", async () => {
  const { koriPlugin: esbuildPlugin } = await import("../src/plugins/esbuild.js");
  const { koriPlugin: vitePlugin } = await import("../src/plugins/vite.js");
  const fixture = path.join(ROOT, "tests", "fixtures", "plugin_case.kori.ts");

  const plugin = esbuildPlugin();
  assert.equal(plugin.name, "kori-esbuild");
  let cb = null;
  plugin.setup({
    onLoad(opts, handler) {
      assert.ok(opts.filter.test("x.kori.ts"));
      cb = handler;
    },
  });
  assert.ok(cb);
  const res = await cb({ path: fixture });
  assert.match(res.contents, /"use kori:typed";/);
  assert.match(res.contents, /const Point = struct\(/);
  assert.equal(res.loader, "js");

  const vp = vitePlugin();
  const code = fs.readFileSync(fixture, "utf8");
  const vres = vp.transform(code, fixture);
  assert.ok(vres);
  assert.match(vres.code, /FixedArray\(Point, 4\)/);
  assert.equal(vp.transform("export const x = 1;", "plain.js"), null);
});
