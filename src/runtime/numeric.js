// Kori numeric/basic type tokens. Pure ESM, zero dependencies.
function token(kind, bytes, coerce, def) {
  return Object.freeze({
    __kori: true,
    kind,
    bytes,
    coerce,
    default: def,
  });
}

export const i8  = token("i8",  1, (v) => ((Number(v) | 0) << 24) >> 24, 0);
export const i16 = token("i16", 2, (v) => ((Number(v) | 0) << 16) >> 16, 0);
export const i32 = token("i32", 4, (v) => Number(v) | 0, 0);
export const u8  = token("u8",  1, (v) => Number(v) & 0xff, 0);
export const u16 = token("u16", 2, (v) => Number(v) & 0xffff, 0);
export const u32 = token("u32", 4, (v) => Number(v) >>> 0, 0);
export const f32 = token("f32", 4, (v) => Math.fround(Number(v)), 0);
export const f64 = token("f64", 8, (v) => Number(v), 0);
export const bool = token("bool", 1, (v) => Boolean(v), false);
export const char = token("char", 1, (v) => {
  if (typeof v === "string") {
    if (v.length === 0) return 0;
    const c = v.codePointAt(0);
    return c === undefined ? 0 : c;
  }
  return Number(v) | 0;
}, 0);
export const str = token("str", 0, (v) => (v === undefined || v === null ? "" : String(v)), "");
export const dyn = token("dyn", 0, (v) => v, undefined);

// Mark a struct field as read-only (non-writable after construction).
export function ro(inner) {
  const t = resolveToken(inner) || inner;
  return Object.freeze({
    __kori: true,
    __kori_readonly: true,
    kind: "readonly",
    inner: t,
    bytes: t && typeof t.bytes === "number" ? t.bytes : 0,
    default: t ? t.default : undefined,
    coerce(v) {
      if (!t) return v;
      if (v === undefined || v === null) return t.default;
      return t.coerce(v);
    },
  });
}

export const TOKENS = Object.freeze({
  i8, i16, i32, u8, u16, u32, f32, f64, bool, char, str, dyn,
  number: f64,
  boolean: bool,
  string: str,
  any: dyn,
  unknown: dyn,
});

export function resolveToken(t) {
  if (t && t.__kori_readonly) return resolveToken(t.inner);
  if (t && t.__kori === true) return t;
  if (typeof t === "string" && TOKENS[t]) return TOKENS[t];
  return null;
}

export function coerceValue(type, value) {
  const t = resolveToken(type);
  if (!t) return value;
  if (value === undefined || value === null) return t.default;
  return t.coerce(value);
}

export function defaultFor(type) {
  const t = resolveToken(type);
  return t ? t.default : undefined;
}

export function typedArrayFor(type, n) {
  const kind = type && type.kind ? type.kind : type;
  switch (kind) {
    case "i8": return new Int8Array(n);
    case "i16": return new Int16Array(n);
    case "i32": return new Int32Array(n);
    case "u8": return new Uint8Array(n);
    case "u16": return new Uint16Array(n);
    case "u32": return new Uint32Array(n);
    case "f32": return new Float32Array(n);
    case "f64": return new Float64Array(n);
    case "bool": return new Uint8Array(n);
    case "char": return new Uint32Array(n);
    default: return new Array(n);
  }
}
