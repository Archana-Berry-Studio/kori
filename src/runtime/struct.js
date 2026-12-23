// Kori struct/seal/softSeal: rigid, non-configurable, sealed object shapes.
import { defaultFor, resolveToken } from "./numeric.js";

function normalizeFieldType(type) {
  if (type && type.__kori_readonly) {
    const inner = normalizeFieldType(type.inner);
    return { ...inner, readonly: true };
  }
  if (type && type.__kori === true) return { kind: "token", token: type, readonly: false };
  if (typeof type === "string") {
    const t = resolveToken(type);
    if (t) return { kind: "token", token: t, readonly: false };
  }
  if (typeof type === "function" && Array.isArray(type.fields)) {
    return { kind: "struct", ctor: type, readonly: false };
  }
  return { kind: "token", token: null, readonly: false };
}

function coerceStored(field, value) {
  if (field.kind === "struct") {
    const Ctor = field.ctor;
    if (value instanceof Ctor) return value;
    return new Ctor(value || {});
  }
  if (!field.token) return value;
  if (value === undefined || value === null) return defaultFor(field.token);
  return field.token.coerce(value);
}

export function struct(schema) {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    throw new TypeError("[kori] struct(schema) expects an object schema");
  }
  const keys = Object.keys(schema);
  const fields = keys.map((key) => ({
    key,
    type: schema[key],
    norm: normalizeFieldType(schema[key]),
  }));

  function Struct(init) {
    if (!(this instanceof Struct)) return new Struct(init);
    const src = init && typeof init === "object" ? init : {};
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      const value = coerceStored(f.norm, src[f.key]);
      Object.defineProperty(this, f.key, {
        value,
        writable: !f.norm.readonly,
        enumerable: true,
        configurable: false,
      });
    }
    Object.seal(this);
  }

  Struct.def = true;
  Struct.__kori = true;
  Struct.__kori_struct = true;
  Struct.fields = fields.map((f) => ({ key: f.key, type: f.type, readonly: !!f.norm.readonly }));
  Struct.keys = keys;
  Struct.schema = schema;
  Struct.bytes = fields.reduce((n, f) => {
    const t = resolveToken(f.type);
    return n + (t ? t.bytes : 8);
  }, 0);
  Struct.from = function from(value) {
    return value instanceof Struct ? value : new Struct(value || {});
  };
  return Struct;
}

export function seal(obj, schema) {
  if (obj === null || typeof obj !== "object") {
    throw new TypeError("[kori] seal(obj) expects an object");
  }
  if (schema && typeof schema === "object") {
    for (const key of Object.keys(schema)) {
      const field = normalizeFieldType(schema[key]);
      const writable = !field.readonly;
      if (!(key in obj)) {
        Object.defineProperty(obj, key, {
          value: coerceStored(field, undefined),
          writable,
          enumerable: true,
          configurable: false,
        });
      } else {
        const value = coerceStored(field, obj[key]);
        Object.defineProperty(obj, key, {
          value,
          writable,
          enumerable: true,
          configurable: false,
        });
      }
    }
  }
  for (const key of Object.keys(obj)) {
    const d = Object.getOwnPropertyDescriptor(obj, key);
    if (d && d.configurable) {
      Object.defineProperty(obj, key, {
        value: obj[key],
        writable: d.writable !== false,
        enumerable: d.enumerable !== false,
        configurable: false,
      });
    }
  }
  return Object.seal(obj);
}

export function softSeal(obj, schema, policy) {
  if (obj === null || typeof obj !== "object") {
    throw new TypeError("[kori] softSeal(obj) expects an object");
  }
  const mode = typeof policy === "string" ? policy : "warn";
  if (schema && typeof schema === "object") {
    for (const key of Object.keys(schema)) {
      const field = normalizeFieldType(schema[key]);
      const value = coerceStored(field, obj[key]);
      Object.defineProperty(obj, key, {
        value,
        writable: !field.readonly,
        enumerable: true,
        configurable: false,
      });
    }
  }
  for (const key of Object.keys(obj)) {
    const d = Object.getOwnPropertyDescriptor(obj, key);
    if (d && d.configurable) {
      Object.defineProperty(obj, key, {
        value: obj[key],
        writable: d.writable !== false,
        enumerable: d.enumerable !== false,
        configurable: false,
      });
    }
  }
  Object.seal(obj);
  const spill = new Map();
  return new Proxy(obj, {
    set(target, key, value) {
      if (typeof key === "string" && Object.prototype.hasOwnProperty.call(target, key)) {
        target[key] = value;
        return true;
      }
      if (typeof key === "symbol") {
        target[key] = value;
        return true;
      }
      if (mode === "throw") {
        throw new TypeError("[kori] cannot add property " + String(key) + " to sealed object");
      }
      if (mode === "warn") {
        if (typeof console !== "undefined" && console.warn) {
          console.warn("[kori] spill: " + String(key));
        }
      }
      spill.set(key, value);
      return true;
    },
    get(target, key, receiver) {
      if (typeof key === "string" && !Object.prototype.hasOwnProperty.call(target, key) && spill.has(key)) {
        return spill.get(key);
      }
      return Reflect.get(target, key, receiver);
    },
    has(target, key) {
      return Reflect.has(target, key) || (typeof key === "string" && spill.has(key));
    },
    deleteProperty(target, key) {
      if (typeof key === "string" && spill.has(key)) {
        spill.delete(key);
        return true;
      }
      if (mode === "throw") {
        throw new TypeError("[kori] cannot delete property " + String(key) + " from sealed object");
      }
      return Reflect.deleteProperty(target, key);
    },
  });
}
