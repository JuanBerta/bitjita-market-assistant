// Small helpers shared by the core modules.

export const MAX_API_WORKERS = 8;

export function isBlank(value) {
  return value === null || value === undefined || value === "";
}

/** First key of `data` whose value is neither null/undefined nor "". */
export function firstValue(data, ...keys) {
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    return null;
  }
  for (const key of keys) {
    const value = data[key];
    if (!isBlank(value)) return value;
  }
  return null;
}

/** Number or null; accepts "1,234" and "12.5". */
export function toNumber(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);

  const text = String(value).replace(/,/g, "").trim();
  if (text.includes(".")) {
    return /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(text)
      ? Number(text)
      : null;
  }
  return /^[+-]?\d+$/.test(text) ? Number(text) : null;
}

/** Lower-case form used for case-insensitive comparisons. */
export function cf(value) {
  return String(value ?? "").toLowerCase();
}

/** Code-point string comparison (what Python's sort does for str). */
export function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Compare two tuples (arrays) the way Python compares tuples. */
export function cmpTuple(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) {
    const x = a[i];
    const y = b[i];
    if (x < y) return -1;
    if (x > y) return 1;
  }
  return a.length - b.length;
}

/** Python's min(items, key=...) - the first minimal element wins. */
export function minBy(items, keyFn, compare = cmpTuple) {
  let best;
  let bestKey;
  let first = true;
  for (const item of items) {
    const key = keyFn(item);
    if (first || compare(asTuple(key), asTuple(bestKey)) < 0) {
      best = item;
      bestKey = key;
      first = false;
    }
  }
  return best;
}

function asTuple(key) {
  return Array.isArray(key) ? key : [key];
}

/** A plain (shallow) copy of each object in a list. */
export function copyList(list) {
  return list.map((entry) => ({ ...entry }));
}

/**
 * Run `fn` over `items` with at most `limit` calls in flight.
 * Results keep the order of `items`; `onSettled(done, total, item)` is called
 * as each call finishes. Errors are returned as { error } entries.
 */
export async function mapLimit(items, limit, fn, onSettled) {
  const results = new Array(items.length);
  let next = 0;
  let done = 0;

  async function worker() {
    while (true) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      try {
        results[index] = { value: await fn(items[index], index) };
      } catch (error) {
        results[index] = { error };
      }
      done += 1;
      if (onSettled) onSettled(done, items.length, items[index]);
    }
  }

  const workers = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workers }, worker));
  return results;
}

/** Tiny TTL cache (milliseconds). */
export class TtlCache {
  constructor() {
    this.map = new Map();
  }

  get(key, ttlMs) {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (Date.now() - entry.time > ttlMs) {
      this.map.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key, value) {
    this.map.set(key, { time: Date.now(), value });
  }

  clear() {
    this.map.clear();
  }
}
