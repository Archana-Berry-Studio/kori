# Kori — stiff/static TS/JS dialect, runtime & converter

**Kori** turns ordinary TypeScript / JavaScript into **stiff (kaku) TS/JS**:
rigid sealed structs, Struct-of-Arrays `FixedArray<T, N>` (TypedArray backed),
fixed-capacity strings, deterministic numeric coercion (`i8..u32`, `f32/f64`,
`bool`, `char`), and actionable diagnostics — while emitting **valid TS or JS**
that runs on **Node.js, Bun.js and MochiBerry (mbjs)**.

```
Plain TS ─┐                          ┌─→ Kori-TS  (.kori.ts)
Plain JS ─┼─→ parse + infer + KIR ───┼─→ Kori-JS  (.kori.js)
Kori-TS ──┤                          └─→ diagnostics / report / check
Kori-JS ──┘
```

One contract, two output dialects:

| Input | Output `--emit ts` | Output `--emit js` |
| --- | --- | --- |
| Plain TS | Kori-TS (class structs, Kori tokens, FixedArray generics) | Kori-JS (runtime `struct(...)`, `FixedArray(...)`) |
| Plain JS / Kori-JS | Kori-TS | Kori-JS |
| Kori-TS | Kori-TS (normalized) | Kori-JS |

`kori-runtime` is zero-dependency ESM (~few KB). Build-time dependencies are
light (`acorn`, `acorn-typescript`, `magic-string`).

## Install

```bash
npm install kori
```

Single package, subpath exports (no extra packages needed):

```js
import { transform, checkKori, convert, detectFormat } from "kori";
import { struct, FixedArray, FixedString, seal, softSeal, i32, f64, bool, str } from "kori/runtime";
import { koriPlugin } from "kori/esbuild"; // or "kori/vite"
import { koriPlugin as bunPlugin } from "kori/bun";
// node --import kori/register app.mjs
```

CLI:

```bash
npx kori build src/app.ts --emit js --outdir dist
npx kori convert src/app.ts --to ts -o src/app.kori.ts
npx kori check src/
npx kori report src/
npx kori bench --n 200000
npx kori init
```

## Quick start

### 1. Plain TS → Kori-JS (sealed structs)

Input `bot_session.ts`:

```ts
interface Session { id: number; active: boolean; score: number; }

const pool: Session[] = [];
for (let i = 0; i < 500_000; i++) {
  pool.push({ id: i, active: i % 2 === 0, score: i * 0.25 });
}
const one: Session = { id: 7, active: true, score: 1.5 };
```

```bash
kori build bot_session.ts --emit js --outdir dist
node dist/bot_session.kori.js
```

Output `dist/bot_session.kori.js`:

```js
"use kori:seal";
import { bool, f64, struct } from "kori/runtime";
const Session = struct({ id: f64, active: bool, score: f64 });
const pool = [];
for (let i = 0; i < 500_000; i++) {
  pool.push(new Session({ id: i, active: i % 2 === 0, score: i * 0.25 }));
}
const one = new Session({ id: 7, active: true, score: 1.5 });
```

Every `Session` object is `Object.seal`ed with non-configurable properties:
adding/deleting properties throws in strict/ESM mode.

### 2. Kori-TS → Kori-JS with `FixedArray` (Struct-of-Arrays)

Input `bot_fixed.kori.ts`:

```ts
"use kori:frozen";
type Session = { id: i32; active: bool; score: f64 };

const pool = new FixedArray<Session, 500_000>();
for (let i = 0; i < pool.length; i++) {
  pool[i] = { id: i, active: i % 2 === 0, score: i * 0.25 };
}
console.log(pool.id[123], pool[123].score);
```

`kori build bot_fixed.kori.ts --emit js`:

```js
"use kori:frozen";
import { FixedArray, bool, f64, i32, struct } from "kori/runtime";
const Session = struct({ id: i32, active: bool, score: f64 });
const pool = FixedArray(Session, 500_000);
for (let i = 0; i < pool.length; i++) {
  pool[i] = { id: i, active: i % 2 === 0, score: i * 0.25 };
}
console.log(pool.id[123], pool[123].score);
```

Memory for 500 000 sessions = `Int32Array` + `Uint8Array` + `Float64Array`
(~6.5 MB) instead of ~120 MB of JS objects. Hot loops can use column access
`pool.id[i]` (zero allocation); `pool[i]` returns a sealed accessor view.

`--emit ts` produces Kori-TS that is **directly runnable** on Node.js (native
type stripping) and Bun.js:

```ts
"use kori:frozen";
import { FixedArray, bool, f64, i32, struct } from "kori/runtime";
class Session extends struct({ id: i32, active: bool, score: f64 }) {}
const pool = new FixedArray<Session, 500_000>(Session, 500_000);
```

`Session` is both the runtime constructor and the TypeScript instance type.

### 3. Plain JS / Kori-JS

```js
"use kori:seal";
const cfg = { host: "localhost", port: 8080, tls: false };
cfg.port = 9090;
```

```bash
kori convert cfg.js --to js -o cfg.kori.js
```

Emitted:

```js
"use kori:seal";
import { bool, i32, seal, str } from "kori/runtime";
const cfg = seal({ host: "localhost", port: 8080, tls: false },
                 { host: str, port: i32, tls: bool });
cfg.port = 9090;
```

`Object.isSealed(cfg) === true`; `delete cfg.host` throws `TypeError`.
With `--spill soft` / `spillPolicy: "soft"` untyped literals use `softSeal`:
new properties spill into a hidden map (optionally `"silent"`/`"throw"`).

### Readonly fields, escape hatches & benchmarks

`readonly` interface fields become **non-writable** sealed properties via the
runtime `ro()` wrapper:

```ts
interface Account { readonly id: number; balance: number }
const acc: Account = { id: 1, balance: 10 };
acc.balance = 20;   // ok
acc.id = 9;         // TypeError: id is read-only
```

Per-statement escape hatches (comments) and type escape hatch:

```ts
// @kori dynamic  -> object literals in this statement are left untouched
const dyn = { a: 1 };

/** @kori soft */  // -> softSeal spill compatibility
const soft = { b: 2 };
soft.extra = 3;     // spilled, still readable

let esc: KoriDynamic<{ x: number }> = { x: 4 }; // no sealing/wrapping
```

`kori bench --n 200000` compares a plain JS object array with a Kori
`FixedArray` SoA (column fast path) and reports time, exact SoA bytes
(`Session.bytes * n`) and speedup. Example on Node 26: ~2.9x faster and
~80% less memory (12.2 MB estimated vs 2.48 MB exact for 200k rows).

### TS enums lowered to frozen `defineEnum`

Node.js built-in type stripping intentionally rejects non-erasable syntax
(`enum`, `namespace`, parameter properties), while Bun transpiles enums. Kori
normalizes both worlds by lowering enum declarations to a frozen runtime enum
with TS-compatible numeric reverse mapping — so output is erasable TS and plain
JS that runs identically on Node, Bun and MochiBerry:

```ts
export enum Color { Red = 1, Green, Blue = 4 }
export enum Mode { Fast = "fast", Safe = "safe" }
let c: Color = Color.Green;
Color[4] === "Blue"; // reverse mapping
```

`--emit js`:

```js
export const Color = defineEnum({ Red: 1, Green: 2, Blue: 4 });
export const Mode = defineEnum({ Fast: "fast", Safe: "safe" });
let c = Color.Green;
```

`--emit ts`:

```ts
export const Color = defineEnum({ Red: 1, Green: 2, Blue: 4 }) as const;
let c: (typeof Color)[keyof typeof Color] = Color.Green;
```

Constant number/string initializers (and negative numbers) plus auto-increment
are supported; computed initializers report `E-KORI-008`.

## Modes & directives

Per-file directive (`"use kori:<level>"`) or `--mode`:

| Level | Meaning |
| --- | --- |
| `off` (0) | passthrough: TS syntax stripping only |
| `observe` (1) | analysis/diagnostics without sealing |
| `seal` (2) | rigid sealed objects (`struct`, `seal`), interface conversion |
| `typed` (3) | seal + explicit Kori numeric tokens / coercion / stricter diagnostics |
| `frozen` (4) | typed + `FixedArray` Struct-of-Arrays lowering |

`"use kori"` defaults to `seal`. `"adaptive"` lets Kori infer per file:
`FixedArray` → `frozen`, Kori tokens → `typed`, otherwise `seal`.

Numeric tokens: `i8 i16 i32 u8 u16 u32 f32 f64 bool char str dyn` (TS `number`
→ `f64`, `boolean` → `bool`, `string` → `str`).

## CLI reference

```
kori build [files...] [options]
  --emit ts|js            output dialect (default: ts for .ts, js for .js)
  --mode <level>          off|observe|seal|typed|frozen|adaptive
  --target node|bun|universal
  --outdir <dir>          output directory (default: dist)
  -o, --out <file>        exact output file (single input)
  --runtime-import <spec> default: kori/runtime
  --spill seal|soft|dynamic
  --strict                warnings become errors
  --sourcemap             write .map + sourceMappingURL
  --config <path>         kori.config.json
kori convert <file> --to ts|js [-o out]   # stdout if no -o/--outdir
kori check [files...]       # diagnostics + summary, exit 1 on errors
kori report [files...]      # struct/field/fixedArray report (--json optional)
kori bench [--n N]          # plain object array vs Kori FixedArray SoA
kori init [dir]             # create kori.config.json
```

Config (`kori.config.json`, schema in `schema/kori.config.schema.json`):

```json
{
  "mode": "adaptive",
  "rules": [
    { "match": "src/core/**", "mode": "frozen", "strict": true },
    { "match": "src/plugins/**", "mode": "off" }
  ],
  "inference": { "minArraySize": 100, "requireMonomorphic": true, "spillPolicy": "seal" },
  "escapeHatches": { "allowAny": true, "allowEval": false },
  "output": { "emit": "auto", "target": "node", "runtimeImport": "kori/runtime", "outdir": "dist" }
}
```

## Plugins & loaders

**Bun** — `kori/bun` (plugin) or zero-config preload:

```toml
# bunfig.toml
preload = ["kori/bun/preload"]
```

or programmatically:

```js
import { plugin } from "bun";
import { koriPlugin } from "kori/bun";
plugin(koriPlugin());
const mod = await import("./app.kori.ts");
```

**esbuild / Vite** — `kori/esbuild`, `kori/vite` transform `.kori.ts` / `.kori.js`.

**Node.js loader** (Node 20+):

```bash
node --import kori/register app.mjs
```

Imports of `./thing.kori.ts` / `.kori.js` are transformed on the fly to JS.
`KORI_RUNTIME_IMPORT` overrides the runtime specifier.

## Library API

```js
import { transform, convert, checkKori, analyzeKori, detectFormat,
         formatDiagnostics, KoriError } from "kori";

const out = transform(source, {
  filename: "app.ts",
  format: "auto",          // ts | js | kori-ts | kori-js
  emit: "js",              // js | ts
  level: "auto",           // off|observe|seal|typed|frozen|auto
  target: "node",          // node | bun | universal
  runtimeImport: "kori/runtime",
  spillPolicy: "seal",     // seal | soft | dynamic
  sourcemap: true,
  config: {},              // kori.config.json object
});
// out = { code, map, analysis, diagnostics, warnings }
```

`checkKori` returns `{ ok, diagnostics, analysis }`. `convert` is an alias of
`transform`. Parse errors throw `KoriError`; `throwOnError: true` also throws
when diagnostics contain errors.

Diagnostics codes:

| Code | Meaning |
| --- | --- |
| `E-KORI-004` | `eval` / `with` / `Object.setPrototypeOf` restricted |
| `E-KORI-008` | unsupported TS declaration (`enum`, `namespace`) |
| `W-KORI-002` | `delete` on sealed Kori object will fail |
| `W-KORI-102` | unsupported struct member (method/index signature) skipped |

## Runtime (`kori/runtime`)

- `struct(schema)` → constructor with sealed non-configurable fields, coerced by token.
- `ro(token)` → marks a struct/fixed-array field read-only (non-writable; writes throw).
- `KoriDynamic<T>` → TS type escape hatch (not sealed/wrapped).
- `defineEnum(values)` → frozen enum object with numeric reverse mapping.
- `seal(obj, schema?)` → hard-seals existing literal; unknown props throw later.
- `softSeal(obj, schema?, policy?)` → sealed target + spill map (`warn`/`silent`/`throw`).
- `FixedArray(Struct | token, n)` → SoA TypedArray columns + sealed index views + `length`.
  - `FixedArray(struct, n)` columns: `arr.field[i]`; index setter coerces; no per-element JS objects.
  - `FixedArray(i32, n)` wraps `Int32Array` (`arr.data`, `arr[i]`).
- `FixedString(n)` → UTF-8 `Uint8Array` buffer with `set/get/length/toString`.
- Numeric tokens: `i8 i16 i32 u8 u16 u32 f32 f64 bool char str dyn`.
- `traceObject`, `traceArray`, `createTraceSink` observer helpers.

Runtime works in Node.js, Bun.js and MochiBerry `mbjs` (no Node built-ins used
in runtime modules; pure ESM).

## Tests (all engines)

```bash
npm test          # runs all three suites
npm run test:node # node --test tests/node.test.mjs
npm run test:bun  # bun test tests/bun.test.mjs
npm run test:mbjs # node tests/mbjs-runner.mjs
```

- **Node.js**: 20 tests — runtime rigidity/coercion/SoA/readonly, TS→JS &
  TS→TS outputs executed, Kori-JS/Kori-TS round-trip, JS→TS, readonly
  fields, `@kori dynamic/soft` hints + `KoriDynamic`, enum lowering,
  diagnostics, CLI build/convert/check/report/bench/init, Node loader,
  esbuild/Vite plugins.
- **Bun.js**: 7 tests — runtime, readonly + escape-hatch hints, enum lowering,
  transformed JS, direct Kori-TS execution, Kori-JS example, Bun `plugin()`
  loading `.kori.ts`.
- **MochiBerry (mbjs)**: 7 checks — runtime + FixedArray + rigid views,
  plain TS→Kori-JS, FixedArray SoA, Kori-JS sealing, softSeal spill +
  primitive FixedArray, readonly + `@kori` hints, enum lowering. Runner finds
  `mbjs` via `MBJS` env or `../libmochiberry/build/mbjs(.exe)`.

## Repository layout

```
kori/
├── bin/kori.js                 CLI
├── src/index.js                parser/analyzer/validator/transform/emitters
├── src/runtime/                zero-dep ESM runtime (numeric, struct, array, string, trace)
├── src/plugins/                bun, bun-preload, esbuild, vite, node loader, register
├── types/                      TypeScript declarations (main + runtime)
├── schema/kori.config.schema.json
├── examples/                   bot_session.ts, bot_fixed.kori.ts, config.kori.js
└── tests/                      node.test.mjs, bun.test.mjs, mbjs-runner.mjs, fixtures
```

## Notes & current limits

- Supported TS syntax: interfaces/type aliases (object shapes converted to
  structs, primitive aliases resolved, other aliases preserved as type-only),
  type annotations, `as`/`satisfies`/`!`, type-only imports, generics on
  functions/classes, `FixedArray<T, N>`.
- `enum` with constant number/string initializers is lowered to `defineEnum`;
  `namespace`, decorators and computed enum initializers produce `E-KORI-008`
  rather than silently miscompiling.
- Plain `.ts`/`.js` files without `.kori.*` or `"use kori"` are handled by the
  CLI; bundler plugins target `.kori.ts` / `.kori.js` files.
- Kori-TS output is valid TypeScript and directly runnable on Node.js 22+/26
  and Bun.js; `mbjs` executes Kori-JS output (it has no TypeScript type
  stripper).

## References

- Node.js TypeScript support (type stripping & non-erasable syntax):
  https://nodejs.org/api/typescript.html
- TypeScript 5.9 release notes (`import defer`, `tsc --init` defaults):
  https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-9.html

## License

MIT © 2026 Mochi-Berry / Archana-Berry-Studio contributors
