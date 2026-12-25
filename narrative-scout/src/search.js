import { chainFromCaip, tokenKey } from './chains.js';
import { RateLimiter, fetchJson, log, norm } from './util.js';

const PUMP = 'https://frontend-api-v3.pump.fun/coins/search-v2'; // the pump.fun app's own search; undocumented
const DEX = 'https://api.dexscreener.com';
const n = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

const fromPump = (c) => ({
  chain: chainFromCaip(c.chain_id), address: c.mint, symbol: (c.symbol ?? '').trim(), name: (c.name ?? '').trim(),
  mcUsd: n(c.usd_market_cap ?? c.market_cap_usd), priceUsd: n(c.price_usd),
  // Before a coin graduates there is no pool, only the bonding curve.
  curve: c.protocol === 'pump' && !c.complete, liqUsd: c.protocol === 'pump' && !c.complete ? null : n(c.canonical_pool_liquidity_usd),
  vol1h: n(c.volume_1h_usd), vol24h: n(c.volume_24h_usd), change1h: null, twitter: c.twitter ?? null, createdAt: n(c.created_timestamp),
  onPump: true, source: 'pump.fun',
});

const fromDex = (p) => ({
  chain: p.chainId, address: p.baseToken.address, symbol: (p.baseToken.symbol ?? '').trim(), name: (p.baseToken.name ?? '').trim(),
  mcUsd: n(p.marketCap ?? p.fdv), priceUsd: n(p.priceUsd), liqUsd: n(p.liquidity?.usd), vol1h: n(p.volume?.h1), vol24h: n(p.volume?.h24), curve: p.dexId === 'pumpfun',
  change1h: n(p.priceChange?.h1), twitter: p.info?.socials?.find((s) => s.type === 'twitter')?.url ?? null,
  createdAt: n(p.pairCreatedAt), onPump: false, source: 'dexscreener',
});

/** One entry per token. DexScreener's market numbers win; the earliest creation time wins. */
export function mergeTokens(tokens) {
  const out = new Map();
  for (const t of tokens) {
    const key = tokenKey(t.chain, t.address);
    const old = out.get(key);
    if (!old) { out.set(key, { ...t, key }); continue; }
    // Several pools of one token: take market numbers from the deepest one.
    const better = t.source === 'dexscreener' && (old.source !== 'dexscreener' || (t.liqUsd ?? 0) > (old.liqUsd ?? 0));
    const [a, b] = better ? [t, old] : [old, t];
    const m = { ...a, key, onPump: a.onPump || b.onPump };
    for (const f of ['mcUsd', 'priceUsd', 'liqUsd', 'vol1h', 'vol24h', 'change1h', 'twitter']) m[f] = a[f] ?? b[f];
    m.createdAt = Math.min(a.createdAt ?? Infinity, b.createdAt ?? Infinity);
    if (!Number.isFinite(m.createdAt)) m.createdAt = null;
    out.set(key, m);
  }
  return [...out.values()];
}

export class TokenSearch {
  constructor({ chains = [] } = {}) {
    this.chains = new Set(chains);
    this.pumpLimit = new RateLimiter(110); // server allows 120/min
    this.dexLimit = new RateLimiter(280); // documented 300/min
    this.lastWarn = 0;
  }

  /**
   * Tokens on any chain that search engines return for these terms.
   * background: routine re-check, uses fewer calls and leaves budget for urgent alerts.
   */
  async find(terms, { background = false } = {}) {
    const seen = new Set();
    const unique = terms.filter((t) => norm(t).length >= 2 && !seen.has(norm(t)) && seen.add(norm(t))).slice(0, background ? 3 : 5);
    const reserve = background ? 0.4 : 0;
    const jobs = unique.flatMap((term) => {
      const q = encodeURIComponent(term);
      return [
        this.#pump(`${PUMP}?searchTerm=${q}&limit=50&sort=created_timestamp&order=DESC`, reserve),
        background ? null : this.#pump(`${PUMP}?searchTerm=${q}&limit=50`, reserve),
        this.#dex(`${DEX}/latest/dex/search?q=${q}`, reserve),
      ].filter(Boolean);
    });
    return this.#collect(jobs);
  }

  /** Look tokens up by contract address, whatever their chain. */
  async byAddress(addresses) {
    return this.#collect(addresses.slice(0, 5).map((a) => this.#dex(`${DEX}/latest/dex/tokens/${encodeURIComponent(a)}`, 0, a)));
  }

  /** Current market data for known tokens, up to 30 per call. */
  async refresh(tokens, { background = true } = {}) {
    const byChain = Map.groupBy(tokens, (t) => t.chain);
    const jobs = [];
    for (const [chain, list] of byChain) {
      for (let i = 0; i < list.length; i += 30) {
        const addresses = list.slice(i, i + 30).map((t) => t.address).join(',');
        jobs.push(this.#dex(`${DEX}/tokens/v1/${encodeURIComponent(chain)}/${addresses}`, background ? 0.2 : 0));
      }
    }
    return this.#collect(jobs, { strict: true });
  }

  async #collect(jobs, { strict = false } = {}) {
    const results = await Promise.allSettled(jobs);
    const failed = results.filter((r) => r.status === 'rejected');
    if (failed.length && Date.now() - this.lastWarn > 30_000) {
      this.lastWarn = Date.now();
      log.warn(`${failed.length}/${jobs.length} token lookups failed:`, failed[0].reason.message);
    }
    if (jobs.length && failed.length === jobs.length) throw new Error(`Token search is down: ${failed[0].reason.message}`);
    if (strict && failed.length) throw failed[0].reason;
    const all = mergeTokens(results.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])));
    return this.chains.size ? all.filter((t) => this.chains.has(t.chain)) : all;
  }

  async #pump(url, reserve) {
    if (!this.pumpLimit.tryTake(reserve)) return [];
    const list = await fetchJson(url, { timeoutMs: 5000 });
    return list.filter((c) => c.mint && !c.is_banned && !c.hidden).map(fromPump);
  }

  async #dex(url, reserve, onlyAddress) {
    if (!this.dexLimit.tryTake(reserve)) {
      if (reserve) return [];
      throw new Error('DexScreener budget used up for this minute');
    }
    const body = await fetchJson(url, { timeoutMs: 5000 });
    const pairs = Array.isArray(body) ? body : body.pairs ?? [];
    return pairs.filter((p) => p.baseToken?.address
      && (!onlyAddress || p.baseToken.address.toLowerCase() === onlyAddress.toLowerCase())).map(fromDex);
  }
}
