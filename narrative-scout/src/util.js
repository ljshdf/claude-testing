export const MIN = 60_000;
export const HOUR = 60 * MIN;

const stamp = () => new Date().toISOString().slice(11, 19);
export const log = {
  info: (...a) => console.log(stamp(), ...a),
  warn: (...a) => console.warn(stamp(), 'WARN', ...a),
  error: (...a) => console.error(stamp(), 'ERROR', ...a),
};

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Lowercased letters and digits of any script: "$Peanut the Squirrel" -> "peanutthesquirrel". */
export const norm = (s) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
export const words = (s) => String(s ?? '').normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** GET/POST JSON with a timeout. Throws an Error carrying .status on non-2xx. */
export async function fetchJson(url, { timeoutMs = 6000, ...init } = {}) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const body = await res.text();
  if (!res.ok) {
    const err = new Error(`${new URL(url).host} answered ${res.status}: ${body.slice(0, 200)}`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return JSON.parse(body);
}

/**
 * Token bucket. `reserve` keeps part of the budget for urgent callers: background work
 * passes a reserve and is refused (false) rather than starving an alert.
 */
export class RateLimiter {
  constructor(perMinute, now = Date.now) {
    this.max = perMinute;
    this.tokens = perMinute;
    this.now = now;
    this.last = now();
  }
  tryTake(reserve = 0) {
    const t = this.now();
    this.tokens = Math.min(this.max, this.tokens + ((t - this.last) / MIN) * this.max);
    this.last = t;
    if (this.tokens - 1 < reserve * this.max) return false;
    this.tokens -= 1;
    return true;
  }
}

/** Resolve to fallback if the promise is slower than ms or fails. */
export async function within(ms, promise, fallback) {
  let timer;
  const timeout = new Promise((r) => { timer = setTimeout(() => r(fallback), ms); });
  try {
    return await Promise.race([promise.catch(() => fallback), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
