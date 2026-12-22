// Optional L1 observer helpers (dev-time shape tracing).
export function traceObject(obj, sink, path) {
  return new Proxy(obj, {
    set(target, key, value) {
      if (sink && typeof sink.record === "function") {
        sink.record(path, String(key), typeof value, value);
      }
      target[key] = value;
      return true;
    },
  });
}

export function traceArray(arr, sink, path) {
  return new Proxy(arr, {
    set(target, key, value) {
      if (typeof key === "string" && !Number.isNaN(Number(key))) {
        if (sink && typeof sink.record === "function") {
          sink.record(path, String(key), typeof value, value);
        }
      }
      target[key] = value;
      return true;
    },
  });
}

export function createTraceSink() {
  const events = [];
  return {
    events,
    record(path, key, kind, value) {
      events.push({ path, key, kind, sample: value });
    },
    toJSON() {
      return { objects: events };
    },
  };
}
