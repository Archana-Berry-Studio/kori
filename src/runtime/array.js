// Kori FixedArray: Struct-of-Arrays backed by TypedArrays (or primitive typed array wrapper).
import { defaultFor, resolveToken, typedArrayFor } from "./numeric.js";

const boolToken = resolveToken("bool");

function fieldToken(field) {
  if (field.type && field.type.__kori_readonly) return resolveToken(field.type.inner);
  if (field.type && field.type.__kori === true) return field.type;
  if (typeof field.type === "string") return resolveToken(field.type);
  return null;
}

function isStructCtor(x) {
  return typeof x === "function" && Array.isArray(x.fields);
}

export function FixedArray(schemaOrToken, n) {
  const size = Number(n);
  if (!Number.isInteger(size) || size < 0) {
    throw new RangeError("[kori] FixedArray size must be a non-negative integer");
  }

  if (isStructCtor(schemaOrToken)) {
    const Ctor = schemaOrToken;
    const fields = Ctor.fields;
    const cols = {};
    const norms = {};
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      const tok = fieldToken(f);
      norms[f.key] = tok;
      cols[f.key] = tok ? typedArrayFor(tok, size) : new Array(size);
    }

    function makeView(i) {
      const view = {};
      for (let fi = 0; fi < fields.length; fi++) {
        const key = fields[fi].key;
        const tok = norms[key];
        const getter = function () {
          const v = cols[key][i];
          return tok && tok === boolToken ? !!v : v;
        };
        if (fields[fi].readonly) {
          Object.defineProperty(view, key, {
            enumerable: true,
            configurable: false,
            get: getter,
          });
        } else {
          Object.defineProperty(view, key, {
            enumerable: true,
            configurable: false,
            get: getter,
            set(v) {
              cols[key][i] = tok ? tok.coerce(v) : v;
            },
          });
        }
      }
      return Object.seal(view);
    }

    const target = { length: size };
    return new Proxy(target, {
      get(t, prop, recv) {
        if (prop === "length") return size;
        if (prop === "columns" || prop === "$columns") return cols;
        if (prop === "__kori_struct") return Ctor;
        if (prop === Symbol.iterator) {
          return function* iterator() {
            for (let i = 0; i < size; i++) yield makeView(i);
          };
        }
        if (typeof prop === "string" && Object.prototype.hasOwnProperty.call(cols, prop)) {
          return cols[prop];
        }
        if (typeof prop === "string") {
          const idx = Number(prop);
          if (Number.isInteger(idx) && idx >= 0 && idx < size) return makeView(idx);
        }
        return Reflect.get(t, prop, recv);
      },
      set(t, prop, value) {
        if (typeof prop === "string") {
          const idx = Number(prop);
          if (Number.isInteger(idx) && idx >= 0 && idx < size) {
            const src = value && typeof value === "object" ? value : {};
            for (let i = 0; i < fields.length; i++) {
              const f = fields[i];
              const tok = norms[f.key];
              const v = src[f.key];
              cols[f.key][idx] = tok
                ? (v === undefined || v === null ? defaultFor(tok) : tok.coerce(v))
                : v;
            }
            return true;
          }
        }
        return Reflect.set(t, prop, value);
      },
      has(t, prop) {
        if (prop === "length") return true;
        if (typeof prop === "string" && Object.prototype.hasOwnProperty.call(cols, prop)) return true;
        if (typeof prop === "string") {
          const idx = Number(prop);
          if (Number.isInteger(idx) && idx >= 0 && idx < size) return true;
        }
        return Reflect.has(t, prop);
      },
      ownKeys() {
        return ["length", ...fields.map((f) => f.key)];
      },
      getOwnPropertyDescriptor(t, prop) {
        if (prop === "length") {
          return { value: size, writable: false, enumerable: false, configurable: true };
        }
        if (typeof prop === "string" && Object.prototype.hasOwnProperty.call(cols, prop)) {
          return { value: cols[prop], writable: false, enumerable: true, configurable: true };
        }
        return undefined;
      },
    });
  }

  const tok = resolveToken(schemaOrToken);
  if (!tok) {
    throw new TypeError("[kori] FixedArray(schema, n): schema must be a Kori struct or type token");
  }
  const data = typedArrayFor(tok, size);
  return new Proxy({ length: size, data }, {
    get(t, prop, recv) {
      if (prop === "data") return data;
      if (prop === "length") return size;
      if (prop === "__kori_token") return tok;
      if (prop === Symbol.iterator) {
        return function* iterator() { for (let i = 0; i < size; i++) yield data[i]; };
      }
      if (typeof prop === "string") {
        const idx = Number(prop);
        if (Number.isInteger(idx) && idx >= 0 && idx < size) return data[idx];
      }
      return Reflect.get(t, prop, recv);
    },
    set(t, prop, value) {
      if (typeof prop === "string") {
        const idx = Number(prop);
        if (Number.isInteger(idx) && idx >= 0 && idx < size) {
          data[idx] = tok.coerce(value);
          return true;
        }
      }
      return Reflect.set(t, prop, value);
    },
    has(t, prop) {
      if (prop === "length" || prop === "data") return true;
      if (typeof prop === "string") {
        const idx = Number(prop);
        if (Number.isInteger(idx) && idx >= 0 && idx < size) return true;
      }
      return Reflect.has(t, prop);
    },
    ownKeys() { return ["length"]; },
    getOwnPropertyDescriptor(t, prop) {
      if (prop === "length") return { value: size, writable: false, enumerable: false, configurable: true };
      return undefined;
    },
  });
}
