// Bun.js test suite — runtime + emitted JS/Kori-TS + Bun plugin.
import { test, expect } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { transform } from "../src/index.js";
import {
  struct,
  FixedArray,
  FixedString,
  softSeal,
  i32,
  f64,
  bool,
  str,
  ro,
} from "../src/runtime/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const TMP = path.join(ROOT, "tests", "tmp", "bun");
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
let seq = 0;

function runBun(file) {
  return spawnSync(process.execPath, [file], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 30000,
  });
}

test("bun runtime: struct + FixedArray SoA + rigid views", () => {
  const Point = struct({ x: i32, y: i32, label: str });
  const s = new Point({ x: 1.9, y: 2, label: "p" });
  expect(s.x).toBe(1);
  expect(s.y).toBe(2);
  expect(s.label).toBe("p");
  expect(Object.isSealed(s)).toBe(true);
  expect(() => { s.extra = 1; }).toThrow();

  const arr = FixedArray(Point, 3);
  arr[0] = { x: 3, y: 4, label: "a" };
  arr[1] = { x: 10, y: 20, label: "b" };
  expect(arr.x instanceof Int32Array).toBe(true);
  expect(arr.x[0]).toBe(3);
  expect(arr[1].y).toBe(20);
  expect(Object.isSealed(arr[0])).toBe(true);
  arr[0].y = 9.7;
  expect(arr.y[0]).toBe(9);

  const flags = struct({ ok: bool });
  expect(new flags({ ok: 1 }).ok).toBe(true);
  expect(new flags({ ok: 0 }).ok).toBe(false);

  const fs5 = FixedString(5);
  fs5.set("hello world");
  expect(fs5.get()).toBe("hello");
  const soft = softSeal({ a: 1 }, { a: i32 }, "silent");
  soft.b = 2;
  expect(soft.b).toBe(2);
  expect(Object.isSealed(soft)).toBe(true);
});

test("bun runtime + transform: readonly fields and escape-hatch hints", async () => {
  const R = struct({ id: ro(i32), v: f64 });
  const o = new R({ id: 1, v: 2 });
  expect(() => { o.id = 9; }).toThrow();
  expect(o.id).toBe(1);
  const src = `
"use kori:seal";
interface A { readonly id: number; v: number }
export const a: A = { id: 3, v: 4 };
// @kori dynamic
const dyn = { k: 1 };
/** @kori soft */
const soft = { k: 2 };
soft.spill = 5;
export const flags = [Object.isSealed(a), Object.isSealed(dyn), Object.isSealed(soft), soft.spill].join(",");
`;
  const res = transform(src, { filename: "hints.ts", emit: "js" });
  const p = path.join(TMP, `hints_${++seq}.mjs`);
  fs.writeFileSync(p, res.code);
  const mod = await import(pathToFileURL(p).href + "?v=" + seq);
  expect(mod.flags).toBe("true,false,true,5");
  expect(() => { mod.a.id = 9; }).toThrow();
});

test("bun executes transformed TS enums (defineEnum)", async () => {
  const src = `
export enum Color { Red = 1, Green, Blue = 4 }
export enum Mode { Fast = "fast", Safe = "safe" }
export const out = [Color.Red, Color.Green, Color.Blue, Color[4], Mode.Fast, Mode.Safe, Object.isFrozen(Color)].join(",");
export const c: Color = Color.Blue;
`;
  const res = transform(src, { filename: "en.ts", emit: "js" });
  const p = path.join(TMP, `enum_${++seq}.mjs`);
  fs.writeFileSync(p, res.code);
  const mod = await import(pathToFileURL(p).href + "?v=" + seq);
  expect(mod.out).toBe("1,2,4,Blue,fast,safe,true");
  expect(mod.c).toBe(4);
  expect(Object.isFrozen(mod.Color)).toBe(true);
});

test("bun executes transformed plain TS -> Kori-JS", async () => {
  const src = `
interface Item { id: number; ok: boolean; weight: number; }
export const items: Item[] = [];
for (let i = 0; i < 100; i++) items.push({ id: i, ok: i % 2 === 0, weight: i * 0.5 });
export const one: Item = { id: 42, ok: true, weight: 3.5 };
export const rigid = Object.isSealed(one) && !Object.isExtensible(one);
export const firstOk = items[2].ok;
`;
  const res = transform(src, { filename: "items.ts", emit: "js" });
  const p = path.join(TMP, `items_${++seq}.mjs`);
  fs.writeFileSync(p, res.code);
  const mod = await import(pathToFileURL(p).href + "?v=" + seq);
  expect(mod.items.length).toBe(100);
  expect(mod.one.id).toBe(42);
  expect(mod.one.weight).toBe(3.5);
  expect(mod.rigid).toBe(true);
  expect(mod.firstOk).toBe(true);
  const run = runBun(p);
  expect(run.status).toBe(0);
});

test("bun executes emitted Kori-TS directly", () => {
  const src = fs.readFileSync(path.join(ROOT, "examples", "bot_fixed.kori.ts"), "utf8");
  const res = transform(src, { filename: "bot_fixed.kori.ts", emit: "ts" });
  const p = path.join(TMP, `fixed_${++seq}.kori.ts`);
  fs.writeFileSync(p, res.code);
  const run = runBun(p);
  expect(run.status).toBe(0);
  expect(run.stdout).toContain("fixed 500000 123 123 false 30.75");
});

test("bun executes emitted Kori-JS example", () => {
  const src = fs.readFileSync(path.join(ROOT, "examples", "config.kori.js"), "utf8");
  const res = transform(src, { filename: "config.kori.js", emit: "js" });
  const p = path.join(TMP, `config_${++seq}.kori.js`);
  fs.writeFileSync(p, res.code);
  const run = runBun(p);
  expect(run.status).toBe(0);
  expect(run.stdout).toContain("config localhost 9090 true");
});

test("bun plugin transforms .kori.ts via plugin()", () => {
  const r = spawnSync(process.execPath, ["tests/fixtures/bun_plugin_probe.mjs"], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 30000,
  });
  expect(r.status).toBe(0);
  expect(r.stdout).toContain("BUN_PLUGIN_OK 37 3 4 a true 4");
});
