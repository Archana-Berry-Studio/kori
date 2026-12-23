// Kori — stiff/static TS/JS converter, analyzer and diagnostics.
// Build-time deps: acorn, acorn-typescript, magic-string. Runtime is zero-dep.
import * as acorn from "acorn";
import tsPlugin from "acorn-typescript";
import MagicString from "magic-string";

export const version = "0.3.0";

const KoriParser = acorn.Parser.extend(tsPlugin());

const LEVELS = {
  off: 0,
  observe: 1,
  seal: 2,
  typed: 3,
  frozen: 4,
};
const LEVEL_NAMES = ["off", "observe", "seal", "typed", "frozen"];

const KORI_TOKENS = new Set([
  "i8", "i16", "i32", "u8", "u16", "u32", "f32", "f64", "bool", "char", "str", "dyn",
]);
const TOKEN_ALIASES = {
  number: "f64",
  boolean: "bool",
  string: "str",
  any: "dyn",
  unknown: "dyn",
  void: "dyn",
  object: "dyn",
};

export class KoriError extends Error {
  constructor(message, diagnostics = [], code = "KORI_ERROR", line, column) {
    super(message);
    this.name = "KoriError";
    this.diagnostics = diagnostics;
    this.code = code;
    this.line = line;
    this.column = column;
  }
}

function levelName(n) {
  if (typeof n === "string" && LEVELS[n] !== undefined) return n;
  if (typeof n === "number" && LEVEL_NAMES[n]) return LEVEL_NAMES[n];
  return null;
}

function lineCol(node, fallback = { line: 1, col: 0 }) {
  if (node && node.loc && node.loc.start) {
    return { line: node.loc.start.line, column: node.loc.start.column + 1 };
  }
  return { line: fallback.line, column: fallback.col + 1 };
}

export function detectFormat(filename = "", source = "") {
  if (/\.kori\.ts$/i.test(filename)) return "kori-ts";
  if (/\.kori\.js$/i.test(filename)) return "kori-js";
  if (/\.[cm]?tsx?$/i.test(filename)) return "ts";
  if (/\.[cm]?jsx?$/i.test(filename)) return "js";
  const head = source.slice(0, 400);
  if (/^\s*(?:#![^\n]*\n\s*)?["']use kori/i.test(head)) return "kori-js";
  return "js";
}

function parseSource(source) {
  return KoriParser.parse(source, {
    ecmaVersion: "latest",
    sourceType: "module",
    locations: true,
    ranges: true,
    allowHashBang: true,
    allowAwaitOutsideFunction: true,
  });
}

function unwrapTypeAnnotation(node) {
  if (!node) return null;
  if (node.type === "TSTypeAnnotation") return node.typeAnnotation || null;
  return node;
}

function keyName(key) {
  if (!key) return null;
  if (key.type === "Identifier") return key.name;
  if (key.type === "PrivateIdentifier") return "#" + key.name;
  if (key.type === "Literal") return String(key.value);
  return null;
}

function isValidIdent(name) {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name);
}

function schemaKey(name) {
  return isValidIdent(name) ? name : JSON.stringify(name);
}

function makeDiagnostic(code, severity, message, file, node, help) {
  const pos = lineCol(node);
  return {
    code,
    severity,
    message,
    file,
    line: pos.line,
    column: pos.column,
    ...(help ? { help } : {}),
  };
}

export function formatDiagnostics(diagnostics, filename) {
  return diagnostics
    .map((d) => {
      const loc = `${d.file || filename || "<input>"}:${d.line || 1}:${d.column || 1}`;
      const head = `${loc}: ${d.severity === "error" ? "error" : "warning"} ${d.code}: ${d.message}`;
      return d.help ? `${head}\n  help: ${d.help}` : head;
    })
    .join("\n");
}

function isDirectiveStatement(stmt) {
  return (
    stmt &&
    stmt.type === "ExpressionStatement" &&
    stmt.expression &&
    stmt.expression.type === "Literal" &&
    typeof stmt.expression.value === "string"
  );
}

function parseKoriDirective(value) {
  if (value === "use kori") return { mode: "seal", explicit: true };
  const m = /^use kori\s*:\s*([a-z0-9_+-]+)$/i.exec(value.trim());
  if (!m) return null;
  const raw = m[1].toLowerCase();
  const base = raw.split("+")[0];
  if (LEVELS[base] === undefined) return null;
  return { mode: base, explicit: true, spill: raw.includes("spill") };
}

function getExistingRuntimeImportNames(ast, runtimeImport) {
  const names = new Set();
  for (const stmt of ast.body) {
    if (stmt.type === "ImportDeclaration" && stmt.source && stmt.source.value === runtimeImport) {
      for (const sp of stmt.specifiers || []) {
        if (sp.local && sp.local.name) names.add(sp.local.name);
      }
    }
  }
  return names;
}

function parseStructCall(node) {
  if (!node) return null;
  if ((node.type === "CallExpression" || node.type === "NewExpression") &&
      node.callee && node.callee.type === "Identifier" &&
      node.callee.name === "struct" && node.arguments.length >= 1 &&
      node.arguments[0].type === "ObjectExpression") {
    return { schemaNode: node.arguments[0] };
  }
  if (node.type === "CallExpression" && node.callee && node.callee.type === "Identifier" &&
      node.callee.name === "struct" && node.arguments.length >= 1 &&
      node.arguments[0].type === "Identifier") {
    return { schemaRef: node.arguments[0].name };
  }
  return null;
}

function fieldsFromSchemaObject(node) {
  const fields = [];
  for (const prop of node.properties || []) {
    if (prop.type !== "Property") return null;
    const key = keyName(prop.key);
    if (key == null) return null;
    let token = "dyn";
    let readonly = false;
    let valueNode = prop.value;
    if (valueNode && valueNode.type === "CallExpression" && valueNode.callee &&
        valueNode.callee.type === "Identifier" && valueNode.callee.name === "ro" &&
        valueNode.arguments && valueNode.arguments.length >= 1) {
      readonly = true;
      valueNode = valueNode.arguments[0];
    }
    if (valueNode && valueNode.type === "Identifier" && KORI_TOKENS.has(valueNode.name)) {
      token = valueNode.name;
    } else if (valueNode && valueNode.type === "MemberExpression" &&
               valueNode.object && valueNode.object.type === "Identifier" &&
               valueNode.object.name === "kori" && valueNode.property &&
               valueNode.property.name && KORI_TOKENS.has(valueNode.property.name)) {
      token = valueNode.property.name;
    }
    fields.push({ key, token, readonly });
  }
  return fields;
}

function findKoriHint(source, start) {
  const before = source.slice(Math.max(0, start - 600), start);
  const trimmed = before.replace(/\s+$/, "");
  const re = /@kori\s+(dynamic|soft|seal|typed|frozen)\b/i;
  if (trimmed.endsWith("*/")) {
    const idx = trimmed.lastIndexOf("/*");
    if (idx >= 0) {
      const m = re.exec(trimmed.slice(idx));
      if (m) return m[1].toLowerCase();
    }
  }
  const lines = before.split(/\r?\n/);
  const cur = lines[lines.length - 1] || "";
  let m = re.exec(cur);
  if (m) return m[1].toLowerCase();
  for (let i = lines.length - 2; i >= 0 && i >= lines.length - 5; i--) {
    const t = lines[i].trim();
    if (!t) continue;
    m = /^(?:\/\/|\/\*|\*)\s*@kori\s+(dynamic|soft|seal|typed|frozen)\b/i.exec(t);
    if (m) return m[1].toLowerCase();
    break;
  }
  return null;
}

function parseDefineEnumCall(node) {
  if (node && (node.type === "CallExpression" || node.type === "NewExpression") &&
      node.callee && node.callee.type === "Identifier" && node.callee.name === "defineEnum" &&
      node.arguments && node.arguments.length >= 1 &&
      node.arguments[0].type === "ObjectExpression") {
    return { schemaNode: node.arguments[0] };
  }
  return null;
}

function evalEnumLiteral(node) {
  if (!node) return null;
  if (node.type === "Literal" && (typeof node.value === "number" || typeof node.value === "string")) {
    return node.value;
  }
  if (node.type === "UnaryExpression" &&
      (node.operator === "-" || node.operator === "+") &&
      node.argument && node.argument.type === "Literal" &&
      typeof node.argument.value === "number") {
    return node.operator === "-" ? -node.argument.value : node.argument.value;
  }
  return null;
}

function collectStructs(ast, diagnostics, filename) {
  const structs = new Map();
  const existingRuntime = new Map();
  const enums = new Map();
  const enumKinds = new Map();
  const rawEnums = [];

  // Pass 0: existing runtime struct declarations: const X = struct({ ... })
  const scanStmt = (stmt, exported) => {
    const decl = stmt && stmt.type === "ExportNamedDeclaration" ? stmt.declaration : stmt;
    if (!decl || decl.type !== "VariableDeclaration") return;
    for (const d of decl.declarations || []) {
      if (d.id && d.id.type === "Identifier" && d.init && parseStructCall(d.init)) {
        const sc = parseStructCall(d.init);
        let fields = null;
        if (sc.schemaNode) fields = fieldsFromSchemaObject(sc.schemaNode);
        else if (sc.schemaRef && existingRuntime.has(sc.schemaRef)) {
          fields = existingRuntime.get(sc.schemaRef).fields;
        }
        if (fields) {
          existingRuntime.set(d.id.name, {
            name: d.id.name,
            fields,
            exported,
            runtime: true,
            declNode: d,
            stmtNode: stmt,
            schemaNode: sc.schemaNode,
          });
        }
      }
    }
  };
  for (const stmt of ast.body) scanStmt(stmt, stmt.type === "ExportNamedDeclaration");

  // Pass 0b: existing runtime enums: const E = defineEnum({ ... })
  const scanEnumStmt = (stmt, exported) => {
    const decl = stmt && stmt.type === "ExportNamedDeclaration" ? stmt.declaration : stmt;
    if (!decl || decl.type !== "VariableDeclaration") return;
    for (const d of decl.declarations || []) {
      if (!d.id || d.id.type !== "Identifier" || !d.init) continue;
      const ec = parseDefineEnumCall(d.init);
      if (!ec) continue;
      const members = [];
      let ok = true;
      for (const prop of ec.schemaNode.properties || []) {
        if (prop.type !== "Property") { ok = false; break; }
        const key = keyName(prop.key);
        const val = evalEnumLiteral(prop.value);
        if (key == null || val === null) { ok = false; break; }
        members.push({ key, value: val });
      }
      if (!ok || members.length === 0) continue;
      const k = members.every((m) => typeof m.value === "number") ? "numeric"
        : members.every((m) => typeof m.value === "string") ? "string" : "mixed";
      const info = {
        name: d.id.name, members, kind: k, exported, runtime: true,
        declNode: d, stmtNode: stmt, schemaNode: ec.schemaNode,
      };
      enums.set(d.id.name, info);
      enumKinds.set(d.id.name, k);
    }
  };
  for (const stmt of ast.body) scanEnumStmt(stmt, stmt.type === "ExportNamedDeclaration");

  // Pass 1: TS interface/type alias declarations (names first)
  const rawDecls = [];
  const scanTypes = (stmt, exported) => {
    const decl = stmt && stmt.type === "ExportNamedDeclaration" ? stmt.declaration : stmt;
    if (!decl) return;
    if (decl.type === "TSInterfaceDeclaration" && decl.id) {
      rawDecls.push({ kind: "interface", name: decl.id.name, node: decl, stmt, exported });
    } else if (decl.type === "TSTypeAliasDeclaration" && decl.id) {
      rawDecls.push({ kind: "alias", name: decl.id.name, node: decl, stmt, exported });
    }
  };
  for (const stmt of ast.body) scanTypes(stmt, stmt.type === "ExportNamedDeclaration");

  // Pass 1b: TS enum declarations -> defineEnum lowering
  for (const stmt of ast.body) {
    const exported = stmt.type === "ExportNamedDeclaration";
    const decl = exported ? stmt.declaration : stmt;
    if (!decl || decl.type !== "TSEnumDeclaration" || !decl.id) continue;
    const members = [];
    let next = 0;
    for (const m of decl.members || []) {
      let key = null;
      if (m.id) {
        if (m.id.type === "Identifier") key = m.id.name;
        else if (m.id.type === "Literal") key = String(m.id.value);
        else key = keyName(m.id);
      }
      if (key == null) {
        diagnostics.push(makeDiagnostic("E-KORI-008", "error",
          `unsupported enum member in '${decl.id.name}'`, filename, m));
        continue;
      }
      let value;
      if (m.initializer) {
        value = evalEnumLiteral(m.initializer);
        if (value === null) {
          diagnostics.push(makeDiagnostic("E-KORI-008", "error",
            `enum member '${key}' initializer must be a number or string literal`,
            filename, m.initializer));
          value = next;
        }
        if (typeof value === "number") next = value + 1;
      } else {
        value = next++;
      }
      members.push({ key, value });
    }
    const k = members.length && members.every((m) => typeof m.value === "number") ? "numeric"
      : members.length && members.every((m) => typeof m.value === "string") ? "string" : "mixed";
    const info = {
      name: decl.id.name, members, kind: k, exported, runtime: false,
      declNode: decl, stmtNode: stmt,
    };
    rawEnums.push(info);
    enums.set(info.name, info);
    enumKinds.set(info.name, k);
  }

  const names = new Set();
  const primitiveAliases = new Map();
  for (const d of rawDecls) {
    if (existingRuntime.has(d.name)) {
      d.aliasOnly = true;
      continue;
    }
    if (d.kind === "interface") names.add(d.name);
  }
  for (const d of rawDecls) {
    if (d.aliasOnly || d.kind !== "alias" || names.has(d.name)) continue;
    const t = unwrapTypeAnnotation(d.node.typeAnnotation);
    if (!t) continue;
    let tok = null;
    if (t.type === "TSNumberKeyword") tok = "f64";
    else if (t.type === "TSBooleanKeyword") tok = "bool";
    else if (t.type === "TSStringKeyword") tok = "str";
    else if (t.type === "TSTypeReference" && t.typeName && t.typeName.type === "Identifier") {
      const n = t.typeName.name;
      tok = KORI_TOKENS.has(n) ? n : (TOKEN_ALIASES[n] || null);
    }
    if (tok) primitiveAliases.set(d.name, tok);
  }
  // object-literal type aliases become struct shapes; primitive/other aliases stay type-only
  for (const d of rawDecls) {
    if (d.aliasOnly || d.kind !== "alias" || names.has(d.name)) continue;
    const t = unwrapTypeAnnotation(d.node.typeAnnotation);
    if (t && t.type === "TSTypeLiteral") names.add(d.name);
  }
  for (const d of rawDecls) {
    if (d.aliasOnly || d.kind !== "alias" || names.has(d.name)) continue;
    const t = unwrapTypeAnnotation(d.node.typeAnnotation);
    if (t && t.type === "TSTypeReference" && t.typeName && names.has(t.typeName.name)) {
      names.add(d.name);
    }
  }

  const resolveToken = (typeNode, nodeForLine) => {
    const t = unwrapTypeAnnotation(typeNode);
    if (!t) return "dyn";
    switch (t.type) {
      case "TSNumberKeyword": return "f64";
      case "TSBooleanKeyword": return "bool";
      case "TSStringKeyword": return "str";
      case "TSVoidKeyword":
      case "TSAnyKeyword":
      case "TSUnknownKeyword":
      case "TSNullKeyword":
      case "TSUndefinedKeyword":
      case "TSNeverKeyword":
        return "dyn";
      case "TSParenthesizedType":
        return resolveToken(t.typeAnnotation, nodeForLine);
      case "TSUnionType": {
        const members = (t.types || []).filter((m) =>
          !(m.type === "TSNullKeyword" || m.type === "TSUndefinedKeyword" ||
            (m.type === "TSLiteralType" && m.literal && m.literal.value === null)));
        if (members.length === 1) return resolveToken(members[0], nodeForLine);
        return "dyn";
      }
      case "TSLiteralType": {
        const lit = t.literal;
        if (!lit) return "dyn";
        if (lit.type === "Literal") {
          if (typeof lit.value === "number") return Number.isInteger(lit.value) ? "f64" : "f64";
          if (typeof lit.value === "boolean") return "bool";
          if (typeof lit.value === "string") return "str";
        }
        return "dyn";
      }
      case "TSTypeReference": {
        let name = null;
        if (t.typeName && t.typeName.type === "Identifier") name = t.typeName.name;
        else if (t.typeName && t.typeName.type === "TSQualifiedName") return "dyn";
        if (!name) return "dyn";
        if (KORI_TOKENS.has(name)) return name;
        if (TOKEN_ALIASES[name]) return TOKEN_ALIASES[name];
        if (name === "KoriDynamic") return "dyn";
        if (enumKinds.has(name)) {
          const k = enumKinds.get(name);
          return k === "numeric" ? "f64" : k === "string" ? "str" : "dyn";
        }
        if (primitiveAliases.has(name)) return primitiveAliases.get(name);
        if (names.has(name)) return name;
        return "dyn";
      }
      case "TSArrayType":
      case "TSTupleType":
      case "TSFunctionType":
      case "TSConstructorType":
      case "TSTypeLiteral":
      case "TSTypeQuery":
      case "TSTypeOperator":
      case "TSIndexedAccessType":
      case "TSMappedType":
      case "TSIntersectionType":
        return "dyn";
      default:
        return "dyn";
    }
  };

  for (const d of rawDecls) {
    if (d.aliasOnly) continue;
    if (!names.has(d.name)) {
      d.nonStructAlias = true;
      continue;
    }
    const fields = [];
    let body = null;
    if (d.kind === "interface") {
      body = d.node.body && d.node.body.body ? d.node.body.body : [];
    } else if (d.kind === "alias") {
      const t = unwrapTypeAnnotation(d.node.typeAnnotation);
      if (t && t.type === "TSTypeLiteral") body = t.members || [];
      else if (t && t.type === "TSTypeReference" && t.typeName && names.has(t.typeName.name)) {
        const target = rawDecls.find((r) => r.name === t.typeName.name && !r.aliasOnly);
        if (target) {
          if (target.kind === "interface") body = target.node.body.body;
          else {
            const tt = unwrapTypeAnnotation(target.node.typeAnnotation);
            if (tt && tt.type === "TSTypeLiteral") body = tt.members;
          }
        }
      }
      if (!body) body = [];
    }
    for (const member of body || []) {
      if (member.type === "TSPropertySignature") {
        const key = keyName(member.key);
        if (key == null) {
          diagnostics.push(makeDiagnostic("W-KORI-102", "warning",
            `computed property in '${d.name}' is not static; skipped`, filename, member));
          continue;
        }
        const token = resolveToken(member.typeAnnotation, member);
        fields.push({ key, token, readonly: !!member.readonly });
      } else if (member.type === "TSMethodSignature" || member.type === "TSCallSignatureDeclaration" ||
                 member.type === "TSConstructSignatureDeclaration") {
        diagnostics.push(makeDiagnostic("W-KORI-102", "warning",
          `method signature in '${d.name}' is not a data field; skipped`, filename, member));
      } else if (member.type === "TSIndexSignature") {
        diagnostics.push(makeDiagnostic("W-KORI-102", "warning",
          `index signature in '${d.name}' cannot be made rigid; downgraded to dyn`, filename, member));
      }
    }
    structs.set(d.name, {
      name: d.name,
      fields,
      exported: d.exported,
      runtime: false,
      declNode: d.node,
      stmtNode: d.stmt,
      line: lineCol(d.node).line,
    });
  }

  // Existing runtime structs win with their known fields for references
  for (const [name, info] of existingRuntime) {
    if (!structs.has(name)) structs.set(name, info);
  }
  return {
    structs, existingRuntime, rawDecls, primitiveAliases,
    enums, enumKinds, rawEnums,
  };
}

export function transform(source, options = {}) {
  const filename = options.filename || "input.ts";
  const format =
    !options.format || options.format === "auto"
      ? detectFormat(filename, source)
      : options.format;
  const emit = options.emit || (format === "ts" || format === "kori-ts" ? "ts" : "js");
  if (emit !== "ts" && emit !== "js") {
    throw new KoriError(`Invalid emit target '${emit}' (expected 'ts' or 'js')`);
  }
  const runtimeImport = options.runtimeImport || "kori/runtime";
  const sourcemap = options.sourcemap !== false;

  let ast;
  try {
    ast = parseSource(source);
  } catch (err) {
    const loc = err && err.loc ? err.loc : null;
    throw new KoriError(
      `Kori parse error: ${err.message}`,
      [makeDiagnostic("E-KORI-PARSE", "error", err.message, filename, null)],
      "E-KORI-PARSE",
      loc ? loc.line : undefined,
      loc ? loc.column + 1 : undefined
    );
  }

  const diagnostics = [];
  const warn = (code, message, node, help) => {
    diagnostics.push(makeDiagnostic(code, "warning", message, filename, node, help));
  };
  const error = (code, message, node, help) => {
    diagnostics.push(makeDiagnostic(code, "error", message, filename, node, help));
  };

  // Directive prologue
  const directiveStmts = [];
  let directiveMode = null;
  let directiveStmt = null;
  let directiveSpill = null;
  for (const stmt of ast.body) {
    if (!isDirectiveStatement(stmt)) break;
    directiveStmts.push(stmt);
    const info = parseKoriDirective(stmt.expression.value);
    if (info) {
      directiveMode = info.mode;
      directiveStmt = stmt;
      if (info.spill) directiveSpill = "soft";
    }
  }

  const { structs, existingRuntime, rawDecls, primitiveAliases, enums, enumKinds, rawEnums } =
    collectStructs(ast, diagnostics, filename);

  // Determine effective mode
  const explicitLevel = options.level && options.level !== "auto" ? levelName(options.level) : null;
  let mode = explicitLevel || directiveMode;
  let hasFixedArray = false;
  let hasKoriTokens = false;
  {
    // quick scan for FixedArray / Kori type tokens
    const scan = (n) => {
      if (!n || typeof n !== "object") return;
      if (n.type === "TSTypeReference" && n.typeName && n.typeName.type === "Identifier") {
        if (n.typeName.name === "FixedArray") hasFixedArray = true;
        if (KORI_TOKENS.has(n.typeName.name)) hasKoriTokens = true;
      }
      if ((n.type === "NewExpression" || n.type === "CallExpression") &&
          n.callee && n.callee.type === "Identifier" && n.callee.name === "FixedArray") {
        hasFixedArray = true;
      }
      for (const k in n) {
        if (k === "loc" || k === "range" || k === "start" || k === "end" || k === "type") continue;
        const v = n[k];
        if (Array.isArray(v)) {
          for (const x of v) scan(x);
        } else if (v && typeof v === "object") scan(v);
      }
    };
    scan(ast);
  }
  if (!mode) {
    if (format === "kori-ts" || format === "kori-js") mode = "seal";
    else if (hasFixedArray) mode = "frozen";
    else if (hasKoriTokens) mode = "typed";
    else mode = "seal";
  }
  const levelNum = LEVELS[mode];
  const sealingEnabled = levelNum >= LEVELS.seal;

  let sealingPolicy = options.spillPolicy || directiveSpill ||
    (options.config && options.config.inference && options.config.inference.spillPolicy) ||
    "seal";
  if (!["seal", "soft", "dynamic"].includes(sealingPolicy)) sealingPolicy = "seal";

  const existingRuntimeLocals = getExistingRuntimeImportNames(ast, runtimeImport);
  const imports = new Set();

  const ms = new MagicString(source);
  const analysis = {
    format,
    mode,
    level: levelNum,
    structs: [],
    fixedArrays: [],
    enums: [],
    sealedObjects: 0,
    structObjects: 0,
    diagnostics,
  };
  for (const info of enums.values()) {
    analysis.enums.push({
      name: info.name,
      kind: info.kind,
      members: info.members.map((m) => ({ key: m.key, value: m.value })),
    });
  }

  const existingStructNames = new Set(existingRuntime.keys());
  const emittedStructAliases = new Set();

  // Track type aliases that belong to existing runtime struct declarations
  const existingAliasNodes = new Set();
  for (const d of rawDecls) {
    if (d.aliasOnly) existingAliasNodes.add(d.node);
  }

  // Insertion point for directive + runtime import
  let insertPos = 0;
  if (source.startsWith("#!")) {
    const nl = source.indexOf("\n");
    insertPos = nl >= 0 ? nl + 1 : source.length;
  }
  if (directiveStmts.length > 0) {
    insertPos = Math.max(insertPos, directiveStmts[directiveStmts.length - 1].end);
  }

  // Add runtime struct schema tokens to imports
  const touchTokenImport = (tokenName) => {
    if (!tokenName) return;
    if (KORI_TOKENS.has(tokenName)) imports.add(tokenName);
  };

  // Build schema source for struct fields
  const buildSchemaSource = (fields) => {
    const parts = [];
    for (const f of fields) {
      if (KORI_TOKENS.has(f.token)) touchTokenImport(f.token);
      if (f.readonly) {
        imports.add("ro");
        parts.push(`${schemaKey(f.key)}: ro(${f.token})`);
      } else {
        parts.push(`${schemaKey(f.key)}: ${f.token}`);
      }
    }
    return `{ ${parts.join(", ")} }`;
  };

  // Emit struct declaration replacements
  const handledStructDecls = new Set();
  const structDeclText = (info) => {
    imports.add("struct");
    const schema = buildSchemaSource(info.fields);
    if (emit === "ts") {
      const exp = info.exported ? "export " : "";
      // class form gives the name both a runtime constructor and a TS instance type
      return `${exp}class ${info.name} extends struct(${schema}) {}`;
    }
    const exp = info.exported ? "export " : "";
    return `${exp}const ${info.name} = struct(${schema});`;
  };

  // Register structs in analysis
  for (const info of structs.values()) {
    analysis.structs.push({
      name: info.name,
      fields: info.fields.map((f) => ({ name: f.key, token: f.token, readonly: !!f.readonly })),
    });
    if (!info.runtime) handledStructDecls.add(info.declNode);
  }

  const enumDeclText = (info, withExport) => {
    imports.add("defineEnum");
    const exp = withExport && info.exported ? "export " : "";
    const body = info.members
      .map((m) => `${schemaKey(m.key)}: ${JSON.stringify(m.value)}`)
      .join(", ");
    const suffix = emit === "ts" ? " as const" : "";
    return `${exp}const ${info.name} = defineEnum({ ${body} })${suffix};`;
  };

  // Type helpers
  const shapeFromTypeNode = (typeNode) => {
    const t = unwrapTypeAnnotation(typeNode);
    if (!t) return null;
    switch (t.type) {
      case "TSNumberKeyword": return { kind: "token", token: "f64" };
      case "TSBooleanKeyword": return { kind: "token", token: "bool" };
      case "TSStringKeyword": return { kind: "token", token: "str" };
      case "TSParenthesizedType": return shapeFromTypeNode(t.typeAnnotation);
      case "TSArrayType": {
        const elem = shapeFromTypeNode(t.elementType);
        return elem ? { kind: "array", elem } : null;
      }
      case "TSTypeReference": {
        if (!t.typeName || t.typeName.type !== "Identifier") return null;
        const name = t.typeName.name;
        if (name === "Array" || name === "ReadonlyArray") {
          const p = t.typeParameters && t.typeParameters.params && t.typeParameters.params[0];
          const elem = shapeFromTypeNode(p);
          return elem ? { kind: "array", elem } : null;
        }
        if (name === "FixedArray") {
          const params = (t.typeParameters && t.typeParameters.params) || [];
          const elemShape = shapeFromTypeNode(params[0]);
          const elemToken = tokenNameFromTypeNode(params[0]) || "dyn";
          const sizeNode = params[1];
          const elem = elemShape || (structs.has(elemToken) ? { kind: "struct", name: elemToken } : { kind: "token", token: elemToken });
          return {
            kind: "fixed",
            elem,
            sizeExpr: sizeNode ? source.slice(sizeNode.start, sizeNode.end) : undefined,
          };
        }
        if (enumKinds.has(name)) {
          const k = enumKinds.get(name);
          return { kind: "token", token: k === "numeric" ? "f64" : k === "string" ? "str" : "dyn" };
        }
        if (structs.has(name) || existingStructNames.has(name)) return { kind: "struct", name };
        if (KORI_TOKENS.has(name)) return { kind: "token", token: name };
        if (TOKEN_ALIASES[name]) return { kind: "token", token: TOKEN_ALIASES[name] };
        if (primitiveAliases.has(name)) return { kind: "token", token: primitiveAliases.get(name) };
        return null;
      }
      default:
        return null;
    }
  };

  const tokenNameFromTypeNode = (typeNode) => {
    const t = unwrapTypeAnnotation(typeNode);
    if (!t) return "dyn";
    switch (t.type) {
      case "TSNumberKeyword": return "f64";
      case "TSBooleanKeyword": return "bool";
      case "TSStringKeyword": return "str";
      case "TSParenthesizedType": return tokenNameFromTypeNode(t.typeAnnotation);
      case "TSTypeReference": {
        if (!t.typeName || t.typeName.type !== "Identifier") return "dyn";
        const name = t.typeName.name;
        if (name === "KoriDynamic") return "dyn";
        if (KORI_TOKENS.has(name)) return name;
        if (TOKEN_ALIASES[name]) return TOKEN_ALIASES[name];
        if (enumKinds.has(name)) {
          const k = enumKinds.get(name);
          return k === "numeric" ? "f64" : k === "string" ? "str" : "dyn";
        }
        if (primitiveAliases.has(name)) return primitiveAliases.get(name);
        if (structs.has(name) || existingStructNames.has(name)) return name;
        return "dyn";
      }
      case "TSLiteralType": {
        const lit = t.literal;
        if (lit && lit.type === "Literal") {
          if (typeof lit.value === "boolean") return "bool";
          if (typeof lit.value === "string") return "str";
          if (typeof lit.value === "number") return "f64";
        }
        return "dyn";
      }
      default:
        return "dyn";
    }
  };

  const shapeFromOwner = (owner) => {
    if (!owner) return null;
    if (owner.typeAnnotation) return shapeFromTypeNode(owner.typeAnnotation);
    return null;
  };

  const extractFixedArray = (node) => {
    if (!node || (node.type !== "NewExpression" && node.type !== "CallExpression")) return null;
    if (!node.callee || node.callee.type !== "Identifier" || node.callee.name !== "FixedArray") return null;
    const params = node.typeParameters && node.typeParameters.params ? node.typeParameters.params : null;
    const args = node.arguments || [];
    if (!params && args.length < 2) return null;
    let elemTypeNode = params ? params[0] : null;
    let elemToken = elemTypeNode ? tokenNameFromTypeNode(elemTypeNode) : null;
    if (!elemToken && args[0] && args[0].type === "Identifier") elemToken = args[0].name;
    if (!elemToken && args[0] && args[0].type === "Literal" && typeof args[0].value === "string") elemToken = args[0].value;
    if (!elemToken) elemToken = "dyn";
    let sizeExpr = null;
    if (params && params[1]) sizeExpr = source.slice(params[1].start, params[1].end);
    if (!sizeExpr && args.length >= 2) sizeExpr = source.slice(args[1].start, args[1].end);
    if (!sizeExpr && args.length === 1 && params) sizeExpr = source.slice(args[0].start, args[0].end);
    if (!sizeExpr) sizeExpr = "0";
    const elemShape = elemTypeNode
      ? shapeFromTypeNode(elemTypeNode)
      : (structs.has(elemToken) || existingStructNames.has(elemToken)
          ? { kind: "struct", name: elemToken }
          : (KORI_TOKENS.has(elemToken) ? { kind: "token", token: elemToken } : null));
    return {
      hasTypeParams: !!params,
      elemTypeNode,
      elemToken,
      elemShape: elemShape || { kind: "token", token: elemToken },
      sizeExpr,
      args,
      params,
    };
  };

  // Type normalization for TS emit
  const normalizeTypeNode = (node) => {
    if (!node) return;
    switch (node.type) {
      case "TSNumberKeyword":
        ms.overwrite(node.start, node.end, "f64");
        touchTokenImport("f64");
        return;
      case "TSBooleanKeyword":
        ms.overwrite(node.start, node.end, "bool");
        touchTokenImport("bool");
        return;
      case "TSStringKeyword":
        ms.overwrite(node.start, node.end, "str");
        touchTokenImport("str");
        return;
      case "TSAnyKeyword":
      case "TSUnknownKeyword":
        ms.overwrite(node.start, node.end, "dyn");
        touchTokenImport("dyn");
        return;
      case "TSTypeReference": {
        if (node.typeName && node.typeName.type === "Identifier") {
          const name = node.typeName.name;
          if (enumKinds.has(name)) {
            ms.overwrite(node.start, node.end, `(typeof ${name})[keyof typeof ${name}]`);
            return;
          }
          if (name === "KoriDynamic") {
            ms.overwrite(node.start, node.end, "dyn");
            touchTokenImport("dyn");
            return;
          }
          const mapped = TOKEN_ALIASES[name] || (KORI_TOKENS.has(name) ? name : null);
          if (mapped) {
            ms.overwrite(node.start, node.end, mapped);
            touchTokenImport(mapped);
            return;
          }
        }
        if (node.typeParameters) {
          for (const p of node.typeParameters.params || []) normalizeTypeNode(p);
        }
        return;
      }
      case "TSArrayType":
        normalizeTypeNode(node.elementType);
        return;
      case "TSUnionType":
      case "TSIntersectionType":
        for (const t of node.types || []) normalizeTypeNode(t);
        return;
      case "TSParenthesizedType":
        normalizeTypeNode(node.typeAnnotation);
        return;
      case "TSTupleType":
        for (const el of node.elementTypes || []) normalizeTypeNode(el);
        return;
      case "TSLiteralType":
        return;
      default:
        return;
    }
  };

  const handleTypeAnnotation = (owner, ann, opts = {}) => {
    if (!ann) return;
    if (emit === "js") {
      ms.remove(ann.start, ann.end);
    } else if (!opts.skipNormalize) {
      normalizeTypeNode(unwrapTypeAnnotation(ann));
    }
  };

  // Scope for static type tracking
  class Scope {
    constructor(parent) {
      this.parent = parent || null;
      this.map = new Map();
    }
    define(name, type) {
      if (name) this.map.set(name, type || null);
    }
    lookup(name) {
      for (let s = this; s; s = s.parent) {
        if (s.map.has(name)) return s.map.get(name);
      }
      return null;
    }
  }

  const rootScope = new Scope(null);

  // Register existing runtime structs in analysis already done; also token import for their schemas
  for (const [name, info] of existingRuntime) {
    for (const f of info.fields) touchTokenImport(f.token);
  }

  const guessToken = (node, scope) => {
    if (!node) return "dyn";
    switch (node.type) {
      case "Literal": {
        const v = node.value;
        if (typeof v === "number") return Number.isInteger(v) && v >= -2147483648 && v <= 2147483647 ? "i32" : "f64";
        if (typeof v === "boolean") return "bool";
        if (typeof v === "string") return "str";
        if (v === null) return "dyn";
        return "dyn";
      }
      case "UnaryExpression": {
        if (node.operator === "-" && node.argument && node.argument.type === "Literal" &&
            typeof node.argument.value === "number") {
          const v = -node.argument.value;
          return Number.isInteger(v) && v >= -2147483648 && v <= 2147483647 ? "i32" : "f64";
        }
        return "dyn";
      }
      case "TemplateLiteral": return "str";
      case "Identifier": {
        const t = scope.lookup(node.name);
        return t && t.kind === "token" ? t.token : "dyn";
      }
      case "ParenthesizedExpression": return guessToken(node.expression, scope);
      default: return "dyn";
    }
  };

  const inferObjectSchema = (objNode, scope) => {
    const parts = [];
    for (const prop of objNode.properties) {
      if (prop.type !== "Property") return null; // spread
      if (prop.computed) return null;
      const key = keyName(prop.key);
      if (key == null) return null;
      const token = guessToken(prop.value, scope);
      touchTokenImport(token);
      parts.push(`${schemaKey(key)}: ${token}`);
    }
    return `{ ${parts.join(", ")} }`;
  };

  const getStructInfo = (name) => structs.get(name) || existingRuntime.get(name) || null;

  const visitFunction = (node, scope, ctx) => {
    const fnScope = new Scope(scope);
    // function name for declarations available inside
    if (node.id && node.id.name) fnScope.define(node.id.name, null);
    if (node.typeParameters) {
      if (emit === "js") ms.remove(node.typeParameters.start, node.typeParameters.end);
      // TS keeps generic parameters
    }
    const returnShape = node.returnType ? shapeFromTypeNode(node.returnType) : null;
    if (node.returnType) handleTypeAnnotation(node, node.returnType);
    if (node.params) {
      for (const param of node.params) {
        let paramTarget = param;
        if (param.type === "AssignmentPattern") paramTarget = param.left;
        if (paramTarget && paramTarget.type === "Identifier") {
          const shape = shapeFromOwner(paramTarget);
          if (paramTarget.typeAnnotation) handleTypeAnnotation(paramTarget, paramTarget.typeAnnotation);
          fnScope.define(paramTarget.name, shape);
          if (shape && shape.kind === "struct" && node.body && node.body.type === "BlockStatement") {
            const insertPosBody = node.body.start + 1;
            const txt = `\n  ${paramTarget.name} = ${paramTarget.name} instanceof ${shape.name} ? ${paramTarget.name} : new ${shape.name}(${paramTarget.name});`;
            ms.appendLeft(insertPosBody, txt);
          }
        } else if (paramTarget) {
          // destructuring patterns: strip annotations on pattern
          if (paramTarget.typeAnnotation) handleTypeAnnotation(paramTarget, paramTarget.typeAnnotation);
          visit(paramTarget, fnScope, { ...ctx, expected: null, bindingPattern: true });
        }
        if (param.type === "AssignmentPattern") {
          visit(param.right, fnScope, { ...ctx, expected: null });
        }
      }
    }
    if (node.body) {
      if (node.body.type === "BlockStatement") {
        visitBlock(node.body, fnScope, { ...ctx, returnShape, expected: null });
      } else {
        // arrow expression body
        const expected = returnShape && returnShape.kind === "struct"
          ? { kind: "struct", name: returnShape.name }
          : null;
        visit(node.body, fnScope, { ...ctx, returnShape, expected });
      }
    }
  };

  const visitBlock = (block, parentScope, ctx) => {
    const scope = new Scope(parentScope);
    for (const stmt of block.body || []) {
      visitStatement(stmt, scope, ctx);
    }
  };

  const visitStatement = (stmt, scope, ctx) => {
    if (!stmt) return;
    const hint = findKoriHint(source, stmt.start);
    if (hint) ctx = { ...ctx, hint };
    // Top-level type declarations replaced/skipped
    if (stmt.type === "TSEnumDeclaration") {
      const info = stmt.id ? enums.get(stmt.id.name) : null;
      if (info && !info.runtime && info.declNode === stmt) {
        ms.overwrite(stmt.start, stmt.end, enumDeclText(info, false));
      } else {
        error("E-KORI-008", "unsupported TypeScript enum declaration", stmt,
          "use a numeric/string literal enum so Kori can lower it to defineEnum");
      }
      return;
    }
    if (stmt.type === "TSInterfaceDeclaration" || stmt.type === "TSTypeAliasDeclaration") {
      if (existingAliasNodes.has(stmt)) {
        if (emit === "js") ms.remove(stmt.start, stmt.end);
        return;
      }
      const info = structs.get(stmt.id && stmt.id.name);
      if (info && !info.runtime && info.declNode === stmt) {
        ms.overwrite(stmt.start, stmt.end, structDeclText(info));
      } else if (emit === "js") {
        ms.remove(stmt.start, stmt.end);
      } else if (stmt.type === "TSTypeAliasDeclaration") {
        normalizeTypeNode(unwrapTypeAnnotation(stmt.typeAnnotation));
      }
      return;
    }
    if (stmt.type === "ExportNamedDeclaration" && stmt.declaration) {
      const decl = stmt.declaration;
      if (decl.type === "TSEnumDeclaration") {
        const info = decl.id ? enums.get(decl.id.name) : null;
        if (info && !info.runtime && info.declNode === decl) {
          ms.overwrite(stmt.start, stmt.end, enumDeclText(info, true));
        } else {
          error("E-KORI-008", "unsupported TypeScript enum declaration", stmt,
            "use a numeric/string literal enum so Kori can lower it to defineEnum");
        }
        return;
      }
      if (decl.type === "TSInterfaceDeclaration" || decl.type === "TSTypeAliasDeclaration") {
        if (existingAliasNodes.has(decl)) {
          if (emit === "js") ms.remove(stmt.start, stmt.end);
          return;
        }
        const info = structs.get(decl.id && decl.id.name);
        if (info && !info.runtime && info.declNode === decl) {
          ms.overwrite(stmt.start, stmt.end, structDeclText(info));
        } else if (emit === "js") {
          ms.remove(stmt.start, stmt.end);
        } else if (decl.type === "TSTypeAliasDeclaration") {
          normalizeTypeNode(unwrapTypeAnnotation(decl.typeAnnotation));
        }
        return;
      }
      if (decl.type === "TSModuleDeclaration") {
        error("E-KORI-008", `unsupported TypeScript declaration '${decl.type}' for Kori emit`, stmt,
          "rewrite as a Kori struct/type alias or compile separately before Kori");
        return;
      }
      visit(stmt.declaration, scope, { ...ctx, expected: null });
      return;
    }
    if (stmt.type === "TSEnumDeclaration" || stmt.type === "TSModuleDeclaration") {
      error("E-KORI-008", `unsupported TypeScript declaration '${stmt.type}' for Kori emit`, stmt,
        "rewrite as a Kori struct/type alias or compile separately before Kori");
      return;
    }
    if (stmt.type === "ImportDeclaration") {
      if (emit === "js") {
        if (stmt.importKind === "type") {
          ms.remove(stmt.start, stmt.end);
          return;
        }
        const all = stmt.specifiers || [];
        const valueSpecs = all.filter((s) => s.importKind !== "type");
        if (valueSpecs.length !== all.length) {
          if (valueSpecs.length === 0) {
            ms.remove(stmt.start, stmt.end);
            return;
          }
          // rebuild the import with only value specifiers
          const chunks = [];
          let hadDefault = false;
          let ns = null;
          const named = [];
          for (const sp of valueSpecs) {
            if (sp.type === "ImportDefaultSpecifier") {
              chunks.push(sp.local.name);
              hadDefault = true;
            } else if (sp.type === "ImportNamespaceSpecifier") {
              ns = sp.local.name;
            } else if (sp.type === "ImportSpecifier") {
              const imported = sp.imported.name || sp.imported.value;
              const local = sp.local.name;
              named.push(imported === local ? local : `${imported} as ${local}`);
            }
          }
          if (ns) chunks.push(`* as ${ns}`);
          if (named.length) chunks.push(`{ ${named.join(", ")} }`);
          const srcRaw = source.slice(stmt.source.start, stmt.source.end);
          ms.overwrite(stmt.start, stmt.end, `import ${chunks.join(", ")} from ${srcRaw};`);
          if (hadDefault && ns) { /* handled above */ }
          return;
        }
      }
      return;
    }
    if (stmt.type === "ExportNamedDeclaration" && stmt.exportKind === "type") {
      if (emit === "js") ms.remove(stmt.start, stmt.end);
      return;
    }
    visit(stmt, scope, ctx);
  };

  const visitVariableDeclaration = (node, scope, ctx) => {
    for (const decl of node.declarations || []) {
      let name = null;
      if (decl.id && decl.id.type === "Identifier") name = decl.id.name;
      let shape = null;
      const ann = decl.id && decl.id.typeAnnotation ? decl.id.typeAnnotation : null;
      if (decl.id && decl.id.type === "Identifier") {
        shape = ann ? shapeFromTypeNode(ann) : null;
      } else if (decl.id) {
        if (decl.id.typeAnnotation) handleTypeAnnotation(decl.id, decl.id.typeAnnotation);
        visit(decl.id, scope, { ...ctx, bindingPattern: true, expected: null });
      }
      const fixed = extractFixedArray(decl.init);
      let fixedInfo = null;
      if (decl.id && decl.id.type === "Identifier") {
        if (fixed) {
          fixedInfo = fixed;
          shape = { kind: "fixed", elem: fixed.elemShape, sizeExpr: fixed.sizeExpr };
          imports.add("FixedArray");
          if (KORI_TOKENS.has(fixed.elemToken)) touchTokenImport(fixed.elemToken);
          analysis.fixedArrays.push({
            name,
            element: fixed.elemToken,
            size: fixed.sizeExpr,
            line: lineCol(decl).line,
          });
          if (emit === "ts" && ann) {
            const elemTs = fixed.elemToken;
            ms.overwrite(ann.start, ann.end, `: FixedArray<${elemTs}, ${fixed.sizeExpr}>`);
          } else if (ann) {
            handleTypeAnnotation(decl.id, ann);
          }
        } else if (ann) {
          handleTypeAnnotation(decl.id, ann);
        }
        if (name) scope.define(name, shape);
      } else if (fixed) {
        fixedInfo = fixed;
        imports.add("FixedArray");
        if (KORI_TOKENS.has(fixed.elemToken)) touchTokenImport(fixed.elemToken);
      }

      // existing runtime enum declaration: const E = defineEnum({...})
      const ec = decl.init ? parseDefineEnumCall(decl.init) : null;
      if (ec && decl.id && decl.id.type === "Identifier") {
        imports.add("defineEnum");
        const info = enums.get(decl.id.name);
        if (emit === "ts" && (node.declarations || []).length === 1 && info) {
          ms.overwrite(node.start, node.end, enumDeclText(info, false));
        }
        scope.define(decl.id.name, null);
        continue;
      }

      // existing runtime struct declaration: const Session = struct({...})
      const sc = decl.init ? parseStructCall(decl.init) : null;
      if (sc && decl.id && decl.id.type === "Identifier") {
        imports.add("struct");
        for (const f of getStructInfo(decl.id.name)?.fields || []) touchTokenImport(f.token);
        if (emit === "ts" && (node.declarations || []).length === 1) {
          let schemaSrc = null;
          if (sc.schemaNode) schemaSrc = source.slice(sc.schemaNode.start, sc.schemaNode.end);
          else if (sc.schemaRef) schemaSrc = sc.schemaRef;
          if (schemaSrc) {
            ms.overwrite(node.start, node.end,
              `class ${decl.id.name} extends struct(${schemaSrc}) {}`);
            scope.define(decl.id.name, { kind: "struct", name: decl.id.name });
            continue;
          }
        }
        // JS emit keeps const X = struct(...); do not rewrite the schema object literal
        visit(decl.init, scope, { ...ctx, skipObjectWrap: true, expected: null, insideRuntimeCall: true });
        scope.define(decl.id.name, { kind: "struct", name: decl.id.name });
        continue;
      }

      if (decl.init) {
        let expected = null;
        const annType = ann ? unwrapTypeAnnotation(ann) : null;
        const dynType = annType && (
          annType.type === "TSAnyKeyword" || annType.type === "TSUnknownKeyword" ||
          (annType.type === "TSTypeReference" && annType.typeName &&
           annType.typeName.type === "Identifier" && annType.typeName.name === "KoriDynamic"));
        if (shape && shape.kind === "struct") expected = { kind: "struct", name: shape.name };
        else if (fixed) expected = { kind: "fixedElem" };
        visit(decl.init, scope, {
          ...ctx,
          expected: dynType ? null : expected,
          skipObjectWrap: dynType || ctx.skipObjectWrap || ctx.hint === "dynamic" ? true : ctx.skipObjectWrap,
        });
      }
    }
  };

  const visit = (node, scope, ctx = {}) => {
    if (!node || typeof node !== "object") return;
    switch (node.type) {
      case "Program":
        for (const stmt of node.body || []) visitStatement(stmt, scope, ctx);
        return;
      case "BlockStatement":
        visitBlock(node, scope, ctx);
        return;
      case "ExpressionStatement":
        visit(node.expression, scope, { ...ctx, expected: null });
        return;
      case "VariableDeclaration":
        visitVariableDeclaration(node, scope, ctx);
        return;
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        visitFunction(node, scope, ctx);
        return;
      case "ReturnStatement":
        if (node.argument) {
          const expected = ctx.returnShape && ctx.returnShape.kind === "struct"
            ? { kind: "struct", name: ctx.returnShape.name }
            : null;
          visit(node.argument, scope, { ...ctx, expected });
        }
        return;
      case "IfStatement":
        visit(node.test, scope, { ...ctx, expected: null });
        visit(node.consequent, scope, { ...ctx, expected: null });
        if (node.alternate) visit(node.alternate, scope, { ...ctx, expected: null });
        return;
      case "WhileStatement":
      case "DoWhileStatement":
        visit(node.test, scope, { ...ctx, expected: null });
        visit(node.body, scope, { ...ctx, expected: null });
        return;
      case "ForStatement": {
        const loopScope = new Scope(scope);
        if (node.init) visit(node.init, loopScope, { ...ctx, expected: null });
        if (node.test) visit(node.test, loopScope, { ...ctx, expected: null });
        if (node.update) visit(node.update, loopScope, { ...ctx, expected: null });
        visit(node.body, loopScope, { ...ctx, expected: null });
        return;
      }
      case "ForOfStatement":
      case "ForInStatement": {
        const loopScope = new Scope(scope);
        if (node.left && node.left.type === "VariableDeclaration") visit(node.left, loopScope, { ...ctx, expected: null });
        else if (node.left) visit(node.left, loopScope, { ...ctx, expected: null });
        visit(node.right, loopScope, { ...ctx, expected: null });
        visit(node.body, loopScope, { ...ctx, expected: null });
        return;
      }
      case "SwitchStatement":
        visit(node.discriminant, scope, { ...ctx, expected: null });
        for (const c of node.cases || []) {
          if (c.test) visit(c.test, scope, { ...ctx, expected: null });
          for (const s of c.consequent || []) visitStatement(s, scope, ctx);
        }
        return;
      case "TryStatement":
        visitBlock(node.block, scope, ctx);
        if (node.handler) {
          const catchScope = new Scope(scope);
          if (node.handler.param) visit(node.handler.param, catchScope, { ...ctx, bindingPattern: true, expected: null });
          visitBlock(node.handler.body, catchScope, ctx);
        }
        if (node.finalizer) visitBlock(node.finalizer, scope, ctx);
        return;
      case "ThrowStatement":
        visit(node.argument, scope, { ...ctx, expected: null });
        return;
      case "ClassDeclaration":
      case "ClassExpression":
        if (node.typeParameters && emit === "js") ms.remove(node.typeParameters.start, node.typeParameters.end);
        if (node.superTypeParameters && emit === "js") ms.remove(node.superTypeParameters.start, node.superTypeParameters.end);
        if (node.superClass) visit(node.superClass, scope, { ...ctx, expected: null });
        if (node.body) {
          for (const el of node.body.body || []) {
            if (el.type === "MethodDefinition") {
              if (el.key && el.computed) visit(el.key, scope, { ...ctx, expected: null });
              if (el.value) visit(el.value, scope, { ...ctx, expected: null });
            } else if (el.type === "PropertyDefinition") {
              if (el.typeAnnotation) handleTypeAnnotation(el, el.typeAnnotation);
              if (el.key && el.computed) visit(el.key, scope, { ...ctx, expected: null });
              if (el.value) visit(el.value, scope, { ...ctx, expected: null });
            } else if (el.type === "StaticBlock") {
              visitBlock(el, scope, ctx);
            }
          }
        }
        return;
      case "TSAsExpression":
      case "TSSatisfiesExpression": {
        visit(node.expression, scope, ctx);
        ms.remove(node.expression.end, node.end);
        return;
      }
      case "TSNonNullExpression":
        visit(node.expression, scope, ctx);
        ms.remove(node.expression.end, node.end);
        return;
      case "TSTypeAssertion":
        visit(node.expression, scope, ctx);
        ms.remove(node.start, node.expression.start);
        return;
      case "TSInstantiationExpression":
        visit(node.expression, scope, ctx);
        if (emit === "js" && node.typeParameters) ms.remove(node.typeParameters.start, node.typeParameters.end);
        return;
      case "MemberExpression":
        visit(node.object, scope, { ...ctx, expected: null });
        if (node.computed) visit(node.property, scope, { ...ctx, expected: null });
        return;
      case "AssignmentExpression": {
        let expected = null;
        const left = node.left;
        if (left && left.type === "Identifier") {
          const t = scope.lookup(left.name);
          if (t && t.kind === "struct") expected = { kind: "struct", name: t.name };
        } else if (left && left.type === "MemberExpression") {
          let base = left.object;
          while (base && base.type === "MemberExpression") base = base.object;
          if (base && base.type === "Identifier") {
            const t = scope.lookup(base.name);
            if (t && t.kind === "array" && t.elem && t.elem.kind === "struct") {
              expected = { kind: "struct", name: t.elem.name };
            } else if (t && t.kind === "fixed") {
              expected = { kind: "fixedElem" };
            }
          }
        }
        visit(node.right, scope, { ...ctx, expected });
        visit(node.left, scope, { ...ctx, expected: null });
        return;
      }
      case "ArrayExpression": {
        let elemExpected = null;
        if (ctx.expected && ctx.expected.kind === "array" && ctx.expected.elem.kind === "struct") {
          elemExpected = { kind: "struct", name: ctx.expected.elem.name };
        }
        for (const el of node.elements || []) {
          if (!el) continue;
          if (el.type === "SpreadElement") visit(el.argument, scope, { ...ctx, expected: null });
          else visit(el, scope, { ...ctx, expected: elemExpected });
        }
        return;
      }
      case "ArrayPattern":
      case "ObjectPattern": {
        if (node.typeAnnotation) handleTypeAnnotation(node, node.typeAnnotation, { skipNormalize: false });
        for (const prop of node.properties || []) {
          if (prop.type === "RestElement") visit(prop, scope, { ...ctx, bindingPattern: true, expected: null });
          else if (prop.type === "Property") {
            if (prop.value && prop.value.type === "AssignmentPattern") {
              visit(prop.value.left, scope, { ...ctx, bindingPattern: true, expected: null });
              visit(prop.value.right, scope, { ...ctx, expected: null });
            } else {
              visit(prop.value, scope, { ...ctx, bindingPattern: true, expected: null });
            }
          }
        }
        for (const el of node.elements || []) {
          if (!el) continue;
          if (el.type === "AssignmentPattern") {
            visit(el.left, scope, { ...ctx, bindingPattern: true, expected: null });
            visit(el.right, scope, { ...ctx, expected: null });
          } else if (el.type === "RestElement") visit(el, scope, { ...ctx, bindingPattern: true, expected: null });
          else visit(el, scope, { ...ctx, bindingPattern: true, expected: null });
        }
        return;
      }
      case "RestElement":
        visit(node.argument, scope, { ...ctx, bindingPattern: true, expected: null });
        return;
      case "Identifier":
        if (node.typeAnnotation) handleTypeAnnotation(node, node.typeAnnotation);
        return;
      case "Property": {
        if (node.computed) visit(node.key, scope, { ...ctx, expected: null });
        visit(node.value, scope, { ...ctx, expected: null });
        return;
      }
      case "SpreadElement":
        visit(node.argument, scope, { ...ctx, expected: null });
        return;
      case "NewExpression": {
        const fixed = extractFixedArray(node);
        if (fixed) {
          handleFixedArrayNode(node, fixed, scope);
          return;
        }
        if (node.typeParameters) {
          if (emit === "js") ms.remove(node.typeParameters.start, node.typeParameters.end);
        }
        visit(node.callee, scope, { ...ctx, expected: null });
        {
          const ctorName = node.callee && node.callee.type === "Identifier" ? node.callee.name : null;
          const isStructCtor = ctorName && (structs.has(ctorName) || existingStructNames.has(ctorName));
          for (const arg of node.arguments || []) {
            visit(arg, scope, { ...ctx, expected: null, skipObjectWrap: isStructCtor ? true : ctx.skipObjectWrap });
          }
        }
        return;
      }
      case "CallExpression": {
        const callee = node.callee;
        if (callee && callee.type === "Identifier" && callee.name === "eval") {
          if (levelNum >= 2) {
            const diag = ["KORI_EVAL", "eval() is restricted by Kori static mode", node,
              "replace eval() with an explicit function or annotate the region dynamic"];
            if (options.config?.escapeHatches?.allowEval) warn("W-KORI-004", diag[1], diag[2], diag[3]);
            else error("E-KORI-004", diag[1], diag[2], diag[3]);
          }
        }
        if (callee && callee.type === "MemberExpression" && !callee.computed &&
            callee.object && callee.object.type === "Identifier" && callee.object.name === "Object" &&
            callee.property && callee.property.type === "Identifier" &&
            callee.property.name === "setPrototypeOf") {
          if (levelNum >= 2) error("E-KORI-004", "Object.setPrototypeOf is restricted by Kori static mode", node);
        }
        // FixedArray call
        const fixed = extractFixedArray(node);
        if (fixed) {
          handleFixedArrayNode(node, fixed, scope);
          return;
        }
        // struct/seal/softSeal runtime calls: don't wrap schema args
        if (callee && callee.type === "Identifier" &&
            ["struct", "seal", "softSeal", "defineEnum"].includes(callee.name)) {
          imports.add(callee.name);
          for (const arg of node.arguments || []) {
            visit(arg, scope, { ...ctx, skipObjectWrap: true, expected: null });
          }
          return;
        }
        // array.push({...}) / unshift expected element struct
        if (callee && callee.type === "MemberExpression" && !callee.computed &&
            callee.property && callee.property.type === "Identifier" &&
            ["push", "unshift", "fill"].includes(callee.property.name)) {
          let base = callee.object;
          if (base && base.type === "Identifier") {
            const t = scope.lookup(base.name);
            if (t && t.kind === "array" && t.elem && t.elem.kind === "struct") {
              for (const arg of node.arguments || []) {
                visit(arg, scope, { ...ctx, expected: { kind: "struct", name: t.elem.name } });
              }
              visit(callee.object, scope, { ...ctx, expected: null });
              return;
            }
          }
        }
        if (node.typeParameters && emit === "js") {
          ms.remove(node.typeParameters.start, node.typeParameters.end);
        }
        visit(callee, scope, { ...ctx, expected: null });
        for (const arg of node.arguments || []) visit(arg, scope, { ...ctx, expected: null });
        return;
      }
      case "TaggedTemplateExpression":
        if (node.typeParameters && emit === "js") ms.remove(node.typeParameters.start, node.typeParameters.end);
        visit(node.tag, scope, { ...ctx, expected: null });
        visit(node.quasi, scope, { ...ctx, expected: null });
        return;
      case "ObjectExpression": {
        handleObjectExpression(node, scope, ctx);
        return;
      }
      case "WithStatement":
        if (levelNum >= 1) error("E-KORI-004", "'with' is not allowed in Kori", node);
        visit(node.object, scope, { ...ctx, expected: null });
        visit(node.body, scope, { ...ctx, expected: null });
        return;
      case "UnaryExpression":
        if (node.operator === "delete" && levelNum >= 2) {
          warn("W-KORI-002", "delete on a Kori object will fail on sealed properties", node);
        }
        visit(node.argument, scope, { ...ctx, expected: null });
        return;
      case "TSEnumDeclaration":
      case "TSModuleDeclaration":
        error("E-KORI-008", `unsupported TypeScript declaration '${node.type}'`, node,
          "rewrite as a Kori struct/type alias or compile separately before Kori");
        return;
      default:
        // generic traversal for remaining AST nodes
        for (const key in node) {
          if (key === "loc" || key === "range" || key === "start" || key === "end" ||
              key === "type" || key === "typeAnnotation" || key === "typeParameters" ||
              key === "returnType") continue;
          const val = node[key];
          if (Array.isArray(val)) {
            for (const item of val) {
              if (item && typeof item === "object" && item.type) visit(item, scope, { ...ctx, expected: null });
            }
          } else if (val && typeof val === "object" && val.type) {
            visit(val, scope, { ...ctx, expected: null });
          }
        }
        return;
    }
  };

  const handleFixedArrayNode = (node, fixed, scope) => {
    imports.add("FixedArray");
    if (KORI_TOKENS.has(fixed.elemToken)) touchTokenImport(fixed.elemToken);
    const elemExpr = fixed.elemToken;
    const sizeExpr = fixed.sizeExpr;
    if (!fixed.hasTypeParams) {
      // already runtime call; keep but ensure imports for args
      if (node.arguments && node.arguments[0] && node.arguments[0].type === "Identifier") {
        const n = node.arguments[0].name;
        if (KORI_TOKENS.has(n)) touchTokenImport(n);
      }
      for (const arg of node.arguments || []) visit(arg, scope || rootScope, { expected: null });
      return;
    }
    let replacement;
    if (emit === "ts") {
      replacement = `new FixedArray<${elemExpr}, ${sizeExpr}>(${elemExpr}, ${sizeExpr})`;
    } else {
      replacement = `FixedArray(${elemExpr}, ${sizeExpr})`;
    }
    ms.overwrite(node.start, node.end, replacement);
  };

  const handleObjectExpression = (node, scope, ctx) => {
    const expected = ctx.expected;
    const hint = ctx.hint;
    const effectivePolicy = hint === "soft"
      ? "soft"
      : (hint === "seal" || hint === "typed" || hint === "frozen")
        ? "seal"
        : sealingPolicy;
    if (expected && expected.kind === "struct") {
      const info = getStructInfo(expected.name);
      imports.add("struct");
      ms.appendLeft(node.start, `new ${expected.name}(`);
      ms.appendLeft(node.end, ")");
      analysis.structObjects++;
      // visit properties; nested struct fields get expected struct
      const fieldMap = new Map();
      if (info) for (const f of info.fields) fieldMap.set(f.key, f);
      for (const prop of node.properties || []) {
        if (prop.type === "SpreadElement") {
          visit(prop.argument, scope, { ...ctx, expected: null });
          continue;
        }
        if (prop.type !== "Property") continue;
        if (prop.computed) visit(prop.key, scope, { ...ctx, expected: null });
        const key = keyName(prop.key);
        const field = key != null ? fieldMap.get(key) : null;
        let nestedExpected = null;
        if (field && structs.has(field.token) || (field && existingStructNames.has(field.token))) {
          nestedExpected = { kind: "struct", name: field.token };
        }
        visit(prop.value, scope, { ...ctx, expected: nestedExpected });
      }
      return;
    }
    if (expected && expected.kind === "fixedElem") {
      // leave plain object for FixedArray index setter (zero-allocation coercion)
      for (const prop of node.properties || []) {
        if (prop.type === "SpreadElement") visit(prop.argument, scope, { ...ctx, expected: null });
        else if (prop.type === "Property") {
          if (prop.computed) visit(prop.key, scope, { ...ctx, expected: null });
          visit(prop.value, scope, { ...ctx, expected: null });
        }
      }
      return;
    }
    if (ctx.skipObjectWrap || hint === "dynamic" || effectivePolicy === "dynamic" || levelNum < LEVELS.seal) {
      for (const prop of node.properties || []) {
        if (prop.type === "SpreadElement") visit(prop.argument, scope, { ...ctx, expected: null });
        else if (prop.type === "Property") {
          if (prop.computed) visit(prop.key, scope, { ...ctx, expected: null });
          visit(prop.value, scope, { ...ctx, expected: null });
        }
      }
      return;
    }
    // Auto-seal untyped object literals
    const schema = inferObjectSchema(node, scope);
    if (effectivePolicy === "soft") {
      imports.add("softSeal");
      ms.appendLeft(node.start, "softSeal(");
      if (schema) {
        ms.appendLeft(node.end, `, ${schema}, "silent")`);
      } else {
        ms.appendLeft(node.end, `, undefined, "silent")`);
      }
    } else {
      imports.add("seal");
      ms.appendLeft(node.start, "seal(");
      if (schema) ms.appendLeft(node.end, `, ${schema})`);
      else ms.appendLeft(node.end, ")");
    }
    analysis.sealedObjects++;
    for (const prop of node.properties || []) {
      if (prop.type === "SpreadElement") visit(prop.argument, scope, { ...ctx, expected: null });
      else if (prop.type === "Property") {
        if (prop.computed) visit(prop.key, scope, { ...ctx, expected: null });
        visit(prop.value, scope, { ...ctx, expected: null });
      }
    }
  };

  // Root traversal: process statements in order with root scope
  for (const stmt of ast.body) {
    visitStatement(stmt, rootScope, { expected: null });
  }

  // Build directive + runtime import insertion
  let header = "";
  const missing = [...imports].filter((n) => !existingRuntimeLocals.has(n)).sort();
  const importText = missing.length > 0
    ? `import { ${missing.join(", ")} } from ${JSON.stringify(runtimeImport)};\n`
    : "";

  if (emit === "ts" && !existingRuntimeLocals.has("InstanceType")) {
    // globals: InstanceType is a built-in TS utility; no import needed
  }

  if (directiveStmt) {
    const desired = `"use kori:${mode}";`;
    const current = source.slice(directiveStmt.start, directiveStmt.end);
    if (current.trim() !== desired) {
      ms.overwrite(directiveStmt.start, directiveStmt.end, desired);
    }
    if (importText) ms.appendLeft(insertPos, "\n" + importText);
  } else {
    header = `"use kori:${mode}";\n${importText}`;
    ms.appendLeft(insertPos, header);
  }

  // Source map
  let map = null;
  if (sourcemap) {
    try {
      map = ms.generateMap({ hires: true, source: filename, includeContent: true });
    } catch {
      map = null;
    }
  }

  const code = ms.toString();
  analysis.diagnostics = diagnostics;

  if (options.throwOnError && diagnostics.some((d) => d.severity === "error")) {
    throw new KoriError(
      formatDiagnostics(diagnostics, filename),
      diagnostics,
      diagnostics.find((d) => d.severity === "error")?.code
    );
  }

  return {
    code,
    map,
    analysis,
    diagnostics,
    warnings: diagnostics.filter((d) => d.severity === "warning"),
  };
}

export function convert(source, options = {}) {
  return transform(source, options);
}

export function analyzeKori(source, options = {}) {
  const res = transform(source, { ...options, sourcemap: false, _analysisOnly: true });
  return res.analysis;
}

export function checkKori(source, options = {}) {
  const res = transform(source, { ...options, sourcemap: false });
  const diagnostics = res.diagnostics;
  return {
    diagnostics,
    analysis: res.analysis,
    ok: !diagnostics.some((d) => d.severity === "error"),
  };
}

export default {
  transform,
  convert,
  analyzeKori,
  checkKori,
  detectFormat,
  formatDiagnostics,
  KoriError,
  version,
};
