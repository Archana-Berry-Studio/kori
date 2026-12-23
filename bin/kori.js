#!/usr/bin/env node
// Kori CLI — build/convert/check/report/init.
import fs from "node:fs";
import path from "node:path";
import {
  transform,
  detectFormat,
  formatDiagnostics,
  KoriError,
  version,
} from "../src/index.js";
import { struct, FixedArray, i32, bool, f64 } from "../src/runtime/index.js";

const SOURCE_EXT_RE = /\.(kori\.)?[cm]?[tj]sx?$/i;
const KORI_EXT_RE = /\.(kori\.)?[cm]?tsx?$/i;
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", ".kori", ".cache"]);

const HELP = `kori ${version} — stiff/static TS/JS converter & runtime

Usage:
  kori build [files...] [options]     compile TS/JS to Kori-TS or Kori-JS
  kori convert <file> --to ts|js      convert one file / tree dialect
  kori check [files...]               validate and print diagnostics
  kori report [files...]              print static analysis report
  kori bench [--n N]                  compare plain objects vs FixedArray SoA
  kori init [dir]                     create kori.config.json

Options:
  --emit ts|js            output dialect (build; default: ts for .ts, js for .js)
  --to ts|js              output dialect (convert; alias of --emit)
  --mode <level>          off | observe | seal | typed | frozen | adaptive
  --target node|bun|universal
  --outdir <dir>          output directory (default: dist)
  -o, --out <file>        exact output file (single input)
  --config <path>         kori.config.json path
  --runtime-import <spec> import specifier for runtime (default: kori/runtime)
  --spill seal|soft|dynamic
  --strict                treat warnings as errors for check/build exit code
  --sourcemap             write .map files + sourceMappingURL
  --no-sourcemap          disable source maps
  --quiet                 only print errors
  --n <count>             bench element count (default 200000)
  -h, --help              show help
  -v, --version           show version
`;

function parseArgs(argv) {
  const opts = {
    command: null,
    files: [],
    emit: null,
    to: null,
    target: null,
    mode: null,
    outdir: null,
    out: null,
    config: null,
    runtimeImport: null,
    spillPolicy: null,
    strict: false,
    sourcemap: null,
    quiet: false,
    json: false,
  };
  let i = 0;
  while (i < argv.length) {
    const a = argv[i++];
    if (a === "-h" || a === "--help") {
      opts.help = true;
      continue;
    }
    if (a === "-v" || a === "--version") {
      opts.version = true;
      continue;
    }
    if (a === "--strict") { opts.strict = true; continue; }
    if (a === "--quiet" || a === "-q") { opts.quiet = true; continue; }
    if (a === "--json") { opts.json = true; continue; }
    if (a === "--sourcemap") { opts.sourcemap = true; continue; }
    if (a === "--no-sourcemap") { opts.sourcemap = false; continue; }
    if (a === "-o" || a === "--out") {
      if (i >= argv.length) throw new KoriError("missing value for " + a);
      opts.out = argv[i++];
      continue;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      let key = eq >= 0 ? a.slice(2, eq) : a.slice(2);
      let val = eq >= 0 ? a.slice(eq + 1) : null;
      const takes = {
        emit: "emit",
        to: "to",
        target: "target",
        mode: "mode",
        outdir: "outdir",
        config: "config",
        "runtime-import": "runtimeImport",
        "spill-policy": "spillPolicy",
        spill: "spillPolicy",
        n: "n",
        count: "n",
      };
      if (key in takes) {
        if (val == null) {
          if (i >= argv.length) throw new KoriError("missing value for --" + key);
          val = argv[i++];
        }
        opts[takes[key]] = val;
        continue;
      }
      throw new KoriError("unknown option: " + a);
    }
    if (!opts.command) {
      opts.command = a;
      continue;
    }
    opts.files.push(a);
  }
  if (!opts.command) opts.command = "build";
  return opts;
}

function loadConfig(file, cwd) {
  const candidates = [];
  if (file) candidates.push(path.resolve(cwd, file));
  else {
    candidates.push(path.join(cwd, "kori.config.json"));
    candidates.push(path.join(cwd, "kori.config.jsonc"));
  }
  for (const p of candidates) {
    if (!fs.existsSync(p)) {
      if (file) throw new KoriError(`config file not found: ${file}`);
      continue;
    }
    let text = fs.readFileSync(p, "utf8");
    if (p.endsWith(".jsonc")) {
      text = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    }
    let cfg;
    try {
      cfg = JSON.parse(text);
    } catch (err) {
      throw new KoriError(`invalid config JSON ${p}: ${err.message}`);
    }
    if (cfg === null || typeof cfg !== "object" || Array.isArray(cfg)) {
      throw new KoriError(`invalid config ${p}: expected an object`);
    }
    return { config: cfg, path: p };
  }
  return { config: {}, path: null };
}

function globToRegExp(glob) {
  let out = "^";
  let s = String(glob).replace(/\\/g, "/");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "*" && s[i + 1] === "*") {
      if (s[i + 2] === "/") { out += "(?:.*/)?"; i += 2; }
      else { out += ".*"; i += 1; }
    } else if (c === "*") {
      out += "[^/]*";
    } else if (c === "?") {
      out += "[^/]";
    } else if ("/.+^${}()|[]\\".includes(c)) {
      out += "\\" + c;
    } else {
      out += c;
    }
  }
  out += "$";
  return new RegExp(out);
}

function matchesAny(patterns, relPath) {
  const norm = relPath.replace(/\\/g, "/");
  return (patterns || []).some((p) => globToRegExp(p).test(norm));
}

function walkDir(dir, out, excludeCb) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue;
      walkDir(path.join(dir, ent.name), out, excludeCb);
    } else if (ent.isFile()) {
      if (!SOURCE_EXT_RE.test(ent.name)) continue;
      const full = path.join(dir, ent.name);
      if (excludeCb && excludeCb(full)) continue;
      out.push(full);
    }
  }
}

function collectInputs(inputs, config, cwd) {
  const list = [];
  const exclude = [
    "**/node_modules/**", "**/.git/**", "**/dist/**", "**/.kori/**",
    ...(config.exclude || []),
  ];
  for (const input of inputs) {
    const abs = path.resolve(cwd, input);
    if (!fs.existsSync(abs)) throw new KoriError(`input not found: ${input}`);
    const st = fs.statSync(abs);
    if (st.isDirectory()) {
      walkDir(abs, list, (full) => matchesAny(exclude, path.relative(cwd, full)));
    } else if (st.isFile()) {
      list.push(abs);
    }
  }
  if (list.length === 0 && config.include && config.include.length) {
    for (const pat of config.include) {
      const base = pat.split("*")[0].replace(/\/+$/, "") || ".";
      const abs = path.resolve(cwd, base);
      if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
        walkDir(abs, list, (full) => matchesAny(exclude, path.relative(cwd, full)));
      }
    }
  }
  return [...new Set(list)].sort();
}

function matchRule(config, absPath, cwd) {
  const rel = path.relative(cwd, absPath).replace(/\\/g, "/");
  const rules = config.rules || [];
  for (const rule of rules) {
    if (globToRegExp(rule.match).test(rel)) return rule;
  }
  return null;
}

function outputPathFor(inputAbs, opts, config, cwd, emit) {
  if (opts.out) return path.resolve(cwd, opts.out);
  const outdir = opts.outdir || (config.output && config.output.outdir) || "dist";
  const base = path.basename(inputAbs).replace(SOURCE_EXT_RE, "");
  const ext = emit === "ts" ? ".kori.ts" : ".kori.js";
  return path.resolve(cwd, outdir, base + ext);
}

function emitFor(inputAbs, opts, config) {
  const explicit = opts.emit || opts.to || (config.output && config.output.emit && config.output.emit !== "auto" ? config.output.emit : null);
  if (explicit && explicit !== "auto") {
    if (explicit !== "ts" && explicit !== "js") {
      throw new KoriError(`invalid emit dialect '${explicit}' (expected ts or js)`);
    }
    return explicit;
  }
  if (KORI_EXT_RE.test(inputAbs)) return "ts";
  return "js";
}

function processFile(file, opts, config, cwd, modeOverride) {
  const source = fs.readFileSync(file, "utf8");
  const format = detectFormat(file, source);
  const rule = matchRule(config, file, cwd);
  const emit = emitFor(file, opts, config);
  const target = opts.target || (config.output && config.output.target) || "node";
  const runtimeImport = opts.runtimeImport || (config.output && config.output.runtimeImport) || "kori/runtime";
  let level = modeOverride ?? opts.mode ?? (config.mode && config.mode !== "adaptive" ? config.mode : "auto");
  if (rule && rule.mode && modeOverride == null && !opts.mode) level = rule.mode;
  const sourcemap =
    opts.sourcemap != null
      ? opts.sourcemap
      : !!(config.output && config.output.sourcemap);
  const strict = opts.strict || (rule && rule.strict) || false;

  const result = transform(source, {
    filename: path.relative(cwd, file).replace(/\\/g, "/"),
    format,
    emit,
    target,
    level,
    runtimeImport,
    strict,
    sourcemap,
    config,
    spillPolicy:
      opts.spillPolicy ||
      (config.inference && config.inference.spillPolicy) ||
      undefined,
  });

  let diagnostics = result.diagnostics || [];
  if (strict) {
    diagnostics = diagnostics.map((d) => ({ ...d, severity: "error" }));
  }
  return { file, emit, result, diagnostics };
}

function printDiagnostics(diagnostics, quiet) {
  for (const d of diagnostics) {
    if (quiet && d.severity !== "error") continue;
    process.stderr.write(formatDiagnostics([d]) + "\n");
  }
}

function writeOutput(proc, outPath, sourcemap) {
  const dir = path.dirname(outPath);
  fs.mkdirSync(dir, { recursive: true });
  let code = proc.result.code;
  if (sourcemap && proc.result.map) {
    const mapPath = outPath + ".map";
    const map = { ...proc.result.map, file: path.basename(outPath) };
    fs.writeFileSync(mapPath, JSON.stringify(map));
    code += `\n//# sourceMappingURL=${path.basename(mapPath)}\n`;
  }
  fs.writeFileSync(outPath, code);
}

function cmdBuild(opts, config, cwd) {
  const inputs = opts.files.length ? opts.files : (config.include || ["src"]);
  const files = collectInputs(inputs, config, cwd);
  if (files.length === 0) {
    throw new KoriError("no input files found");
  }
  if (opts.out && files.length > 1) {
    throw new KoriError("-o/--out can only be used with a single input file");
  }
  let errors = 0;
  let warnings = 0;
  for (const file of files) {
    let proc;
    try {
      proc = processFile(file, opts, config, cwd);
    } catch (err) {
      if (err instanceof KoriError) {
        process.stderr.write(`kori: ${err.message}\n`);
        if (err.diagnostics && err.diagnostics.length) printDiagnostics(err.diagnostics, false);
      } else {
        process.stderr.write(`kori: ${err.stack || err}\n`);
      }
      errors++;
      continue;
    }
    printDiagnostics(proc.diagnostics, opts.quiet);
    errors += proc.diagnostics.filter((d) => d.severity === "error").length;
    warnings += proc.diagnostics.filter((d) => d.severity === "warning").length;
    const outPath = outputPathFor(file, opts, config, cwd, proc.emit);
    const sourcemap = opts.sourcemap != null ? opts.sourcemap : !!(config.output && config.output.sourcemap);
    if (!proc.diagnostics.some((d) => d.severity === "error")) {
      writeOutput(proc, outPath, sourcemap);
      if (!opts.quiet) {
        process.stdout.write(
          `kori: ${path.relative(cwd, file)} -> ${path.relative(cwd, outPath)} ` +
          `(mode=${proc.result.analysis.mode}, structs=${proc.result.analysis.structs.length}, ` +
          `fixed=${proc.result.analysis.fixedArrays.length}, sealed=${proc.result.analysis.sealedObjects})\n`
        );
      }
    }
  }
  if (!opts.quiet && (errors || warnings)) {
    process.stderr.write(`kori: ${errors} error(s), ${warnings} warning(s)\n`);
  }
  return errors ? 1 : 0;
}

function cmdConvert(opts, config, cwd) {
  if (opts.files.length === 0) throw new KoriError("convert requires an input file");
  if (opts.files.length > 1 && opts.out) throw new KoriError("-o/--out requires a single input");
  const to = opts.to || opts.emit;
  if (to && to !== "ts" && to !== "js") throw new KoriError("--to must be ts or js");
  const single = opts.files.length === 1;
  const st = fs.statSync(path.resolve(cwd, opts.files[0]));
  const stdoutMode = single && st.isFile() && !opts.out && !opts.outdir;
  const clone = { ...opts, emit: to || opts.emit || "js" };
  if (stdoutMode) {
    const proc = processFile(path.resolve(cwd, opts.files[0]), clone, config, cwd);
    printDiagnostics(proc.diagnostics, opts.quiet);
    process.stdout.write(proc.result.code);
    return proc.diagnostics.some((d) => d.severity === "error") ? 1 : 0;
  }
  return cmdBuild(clone, config, cwd);
}

function cmdCheck(opts, config, cwd) {
  const inputs = opts.files.length ? opts.files : (config.include || ["src"]);
  const files = collectInputs(inputs, config, cwd);
  if (files.length === 0) throw new KoriError("no input files found");
  let errors = 0;
  let warnings = 0;
  for (const file of files) {
    let proc;
    try {
      proc = processFile(file, opts, config, cwd);
    } catch (err) {
      if (err instanceof KoriError) {
        process.stderr.write(`kori: ${err.message}\n`);
        if (err.diagnostics && err.diagnostics.length) printDiagnostics(err.diagnostics, false);
      } else {
        process.stderr.write(`kori: ${err.stack || err}\n`);
      }
      errors++;
      continue;
    }
    printDiagnostics(proc.diagnostics, opts.quiet);
    errors += proc.diagnostics.filter((d) => d.severity === "error").length;
    warnings += proc.diagnostics.filter((d) => d.severity === "warning").length;
  }
  if (!opts.quiet) {
    process.stdout.write(
      `kori: checked ${files.length} file(s), ${errors} error(s), ${warnings} warning(s)\n`
    );
  }
  return errors ? 1 : 0;
}

function cmdReport(opts, config, cwd) {
  const inputs = opts.files.length ? opts.files : (config.include || ["src"]);
  const files = collectInputs(inputs, config, cwd);
  if (files.length === 0) throw new KoriError("no input files found");
  let errors = 0;
  for (const file of files) {
    let proc;
    try {
      proc = processFile(file, opts, config, cwd);
    } catch (err) {
      process.stderr.write(`kori: ${err.message}\n`);
      errors++;
      continue;
    }
    const a = proc.result.analysis;
    printDiagnostics(proc.diagnostics, opts.quiet);
    errors += proc.diagnostics.filter((d) => d.severity === "error").length;
    if (opts.json) {
      process.stdout.write(JSON.stringify({ file: path.relative(cwd, file), ...a }) + "\n");
    } else {
      process.stdout.write(
        `${path.relative(cwd, file)}: format=${a.format} mode=${a.mode} structs=${a.structs.length} ` +
        `fixedArrays=${a.fixedArrays.length} sealedObjects=${a.sealedObjects} structObjects=${a.structObjects}\n`
      );
      for (const s of a.structs) {
        process.stdout.write(
          `  struct ${s.name}: { ${s.fields.map((f) => `${f.name}: ${f.token}`).join(", ")} }\n`
        );
      }
      for (const f of a.fixedArrays) {
        process.stdout.write(`  fixedArray ${f.name || "<expr>"}: ${f.element}[${f.size || "?"}]\n`);
      }
      for (const e of a.enums || []) {
        process.stdout.write(
          `  enum ${e.name}: { ${e.members.map((m) => `${m.key}: ${JSON.stringify(m.value)}`).join(", ")} }\n`
        );
      }
    }
  }
  return errors ? 1 : 0;
}

function cmdInit(opts, cwd) {
  const dir = opts.files[0] ? path.resolve(cwd, opts.files[0]) : cwd;
  fs.mkdirSync(dir, { recursive: true });
  const cfgPath = path.join(dir, "kori.config.json");
  if (fs.existsSync(cfgPath)) {
    process.stdout.write(`kori: config already exists: ${path.relative(cwd, cfgPath)}\n`);
    return 0;
  }
  const config = {
    $schema: "./node_modules/kori/schema/kori.config.schema.json",
    mode: "adaptive",
    include: ["src"],
    exclude: ["**/node_modules/**", "**/dist/**"],
    rules: [],
    inference: {
      minArraySize: 100,
      requireMonomorphic: true,
      spillPolicy: "seal",
    },
    escapeHatches: {
      allowAny: true,
      allowEval: false,
      allowDynamicAssign: "spill",
    },
    output: {
      emit: "auto",
      target: "node",
      runtimeImport: "kori/runtime",
      outdir: "dist",
      sourcemap: false,
    },
  };
  fs.writeFileSync(cfgPath, JSON.stringify(config, null, 2) + "\n");
  process.stdout.write(`kori: created ${path.relative(cwd, cfgPath)}\n`);
  return 0;
}

function fmtBytes(n) {
  if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(2) + " MB";
  if (n >= 1024) return (n / 1024).toFixed(1) + " KB";
  return n + " B";
}

function cmdBench(opts) {
  const n = opts.n == null ? 200000 : Number(opts.n);
  if (!Number.isInteger(n) || n < 1 || n > 2000000) {
    throw new KoriError("--n must be an integer between 1 and 2,000,000");
  }
  const Session = struct({ id: i32, active: bool, score: f64 });
  // warm-up
  {
    const w = FixedArray(Session, 100);
    for (let i = 0; i < 100; i++) { w.id[i] = i; w.active[i] = (i & 1) === 0; w.score[i] = i * 0.25; }
  }

  const t0 = process.hrtime.bigint();
  const objs = new Array(n);
  for (let i = 0; i < n; i++) {
    objs[i] = { id: i, active: i % 2 === 0, score: i * 0.25 };
  }
  let sumPlain = 0;
  for (let i = 0; i < n; i++) {
    sumPlain += objs[i].id + objs[i].score + (objs[i].active ? 1 : 0);
  }
  const t1 = process.hrtime.bigint();
  const plainMs = Number(t1 - t0) / 1e6;

  const k0 = process.hrtime.bigint();
  const pool = FixedArray(Session, n);
  const ids = pool.id;
  const actives = pool.active;
  const scores = pool.score;
  for (let i = 0; i < n; i++) {
    ids[i] = i;
    actives[i] = (i % 2 === 0) ? 1 : 0;
    scores[i] = i * 0.25;
  }
  let sumKori = 0;
  for (let i = 0; i < n; i++) {
    sumKori += ids[i] + scores[i] + (actives[i] ? 1 : 0);
  }
  const k1 = process.hrtime.bigint();
  const koriMs = Number(k1 - k0) / 1e6;

  if (sumPlain !== sumKori) {
    throw new KoriError(`benchmark mismatch: plain=${sumPlain} kori=${sumKori}`);
  }
  const plainEst = n * 64; // rough JS object + 3 property slots estimate
  const koriExact = n * Session.bytes; // Int32 + Uint8 + Float64 = 13 bytes/element
  const speedup = koriMs > 0 ? plainMs / koriMs : 0;
  const saved = plainEst > koriExact ? (1 - koriExact / plainEst) * 100 : 0;
  process.stdout.write(`Kori bench (n = ${n})\n`);
  process.stdout.write(`  plain object array      : ${plainMs.toFixed(2)} ms   ~${fmtBytes(plainEst)} estimated\n`);
  process.stdout.write(`  Kori FixedArray SoA     : ${koriMs.toFixed(2)} ms    ${fmtBytes(koriExact)} exact (${Session.bytes} B/elem)\n`);
  process.stdout.write(`  speedup                 : ${speedup.toFixed(2)}x\n`);
  process.stdout.write(`  memory saved (est.)     : ${saved.toFixed(1)}%  (checksum ${sumKori})\n`);
  return 0;
}

function main() {
  const cwd = process.cwd();
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`kori: ${err.message}\n`);
    return 2;
  }
  if (opts.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (opts.version) {
    process.stdout.write(`kori ${version}\n`);
    return 0;
  }
  try {
    if (opts.command === "init") {
      return cmdInit(opts, cwd);
    }
    if (opts.command === "bench") {
      return cmdBench(opts);
    }
    const { config } = loadConfig(opts.config, cwd);
    switch (opts.command) {
      case "build": return cmdBuild(opts, config, cwd);
      case "convert": return cmdConvert(opts, config, cwd);
      case "check": return cmdCheck(opts, config, cwd);
      case "report": return cmdReport(opts, config, cwd);
      default:
        process.stderr.write(`kori: unknown command '${opts.command}'\n${HELP}`);
        return 2;
    }
  } catch (err) {
    if (err instanceof KoriError) {
      process.stderr.write(`kori: ${err.message}\n`);
      if (err.diagnostics && err.diagnostics.length) printDiagnostics(err.diagnostics, false);
      return 1;
    }
    process.stderr.write(`kori: ${err.stack || err}\n`);
    return 1;
  }
}

process.exitCode = main();
