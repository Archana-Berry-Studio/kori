// Kori FixedString<N>: fixed-capacity UTF-8 buffer (Uint8Array backed).
const encoder = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;
const decoder = typeof TextDecoder !== "undefined" ? new TextDecoder() : null;

export function FixedString(n) {
  const cap = Number(n);
  if (!Number.isInteger(cap) || cap < 0) {
    throw new RangeError("[kori] FixedString size must be a non-negative integer");
  }
  const buf = new Uint8Array(cap);
  let len = 0;
  const self = {
    capacity: cap,
    get length() { return len; },
    get buffer() { return buf; },
    set(value) {
      const s = value === undefined || value === null ? "" : String(value);
      let bytes;
      if (encoder) bytes = encoder.encode(s);
      else {
        bytes = new Uint8Array(s.length);
        for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i) & 0xff;
      }
      const copy = Math.min(bytes.length, cap);
      for (let i = 0; i < copy; i++) buf[i] = bytes[i];
      for (let i = copy; i < cap; i++) buf[i] = 0;
      len = copy;
      return self;
    },
    get() {
      if (decoder) return decoder.decode(buf.subarray(0, len));
      let out = "";
      for (let i = 0; i < len; i++) out += String.fromCharCode(buf[i]);
      return out;
    },
    toString() { return self.get(); },
    valueOf() { return self.get(); },
  };
  return self;
}
