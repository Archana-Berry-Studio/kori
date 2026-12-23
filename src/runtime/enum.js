// Kori defineEnum: frozen enum object with numeric reverse mapping (TS-compatible).
export function defineEnum(values) {
  if (!values || typeof values !== "object" || Array.isArray(values)) {
    throw new TypeError("[kori] defineEnum(values) expects an object");
  }
  const out = {};
  for (const key of Object.keys(values)) {
    const v = values[key];
    if (!Object.prototype.hasOwnProperty.call(out, key)) out[key] = v;
    if (typeof v === "number" && !Object.prototype.hasOwnProperty.call(out, String(v))) {
      out[String(v)] = key;
    }
  }
  return Object.freeze(out);
}
