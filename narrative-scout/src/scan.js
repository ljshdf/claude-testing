import { chainInfo, tokenKey } from './chains.js';
import { fakeMarketCap } from './match.js';
import { MIN, fetchJson } from './util.js';

const LEVELS = ['unknown', 'clean', 'caution', 'danger'];

class Findings {
  constructor() { this.level = 'clean'; this.notes = []; }
  add(level, note) {
    if (LEVELS.indexOf(level) > LEVELS.indexOf(this.level)) this.level = level;
    this.notes.push(note);
  }
  concentration(pct, holders) {
    const text = `top 10 wallets hold ${Math.round(pct)}%`;
    // On widely held coins the biggest wallets are often exchanges, so size alone is no proof.
    if (pct >= 30 && holders > 5000) this.add('caution', `${text} (may include exchanges)`);
    else if (pct >= 70) this.add('danger', text);
    else if (pct >= 30) this.add('caution', text);
    else this.notes.push(text);
  }
}

/**
 * curve: the coin is still on pump.fun's bonding curve. It has no pool yet by design, so
 * RugCheck's liquidity and LP "dangers" are true of every launch and would hide all early coins.
 */
export function judgeSolana(r, { curve = false } = {}) {
  const f = new Findings();
  if (r.rugged) f.add('danger', 'flagged as rugged');
  if (r.mintAuthority) f.add('danger', 'creator can mint more');
  if (r.freezeAuthority) f.add('danger', 'creator can freeze wallets');
  if (r.transferFee?.pct > 0) f.add(r.transferFee.pct > 10 ? 'danger' : 'caution', `${r.transferFee.pct}% transfer fee`);
  for (const risk of r.risks ?? []) {
    if (/holder|ownership|mint auth|freeze auth/i.test(risk.name)) continue; // covered by our own numbers
    if (curve && /liquidity|\blp\b/i.test(risk.name)) continue;
    // Metadata is often simply not indexed yet in the first minute.
    f.add(risk.level === 'danger' && !/metadata/i.test(risk.name) ? 'danger' : 'caution', risk.name.toLowerCase());
  }
  if (r.topHolders?.length) {
    const pool = (h) => [h.address, h.owner].some((a) => ['AMM', 'LOCKER'].includes(r.knownAccounts?.[a]?.type));
    if (pool(r.topHolders[0]) && r.topHolders[0].pct > 99) f.add('caution', 'almost nobody holds it, the supply is still in or back in the pool');
    else f.concentration(r.topHolders.filter((h) => !pool(h)).slice(0, 10).reduce((s, h) => s + h.pct, 0), r.totalHolders);
  }
  return { level: f.level, notes: f.notes, holders: r.totalHolders || null };
}

export function judgeEvm(g) {
  const f = new Findings();
  const yes = (k) => g[k] === '1';
  if (yes('is_honeypot')) f.add('danger', 'HONEYPOT: you cannot sell');
  if (yes('cannot_sell_all')) f.add('danger', 'cannot sell your full balance');
  if (yes('honeypot_with_same_creator')) f.add('danger', 'creator made honeypots before');
  if (yes('owner_change_balance')) f.add('danger', 'owner can change balances');
  if (yes('hidden_owner')) f.add('danger', 'hidden owner');
  if (yes('can_take_back_ownership')) f.add('danger', 'ownership can be taken back');
  if (yes('selfdestruct')) f.add('danger', 'contract can self-destruct');
  const taxes = [g.buy_tax, g.sell_tax].map((t) => (t === undefined || t === '' ? null : Number(t) * 100));
  if (taxes.some((t) => t > 0)) {
    f.add(Math.max(...taxes) > 10 ? 'danger' : 'caution', `tax ${taxes.map((t) => (t === null ? '?' : Math.round(t))).join('/')}% (buy/sell)`);
  }
  const renounced = !g.owner_address || /^0x0{40}$/.test(g.owner_address);
  if (yes('is_mintable') && !renounced) f.add('caution', 'owner can mint more');
  if (yes('transfer_pausable')) f.add('caution', 'trading can be paused');
  if (yes('is_blacklisted')) f.add('caution', 'has a blacklist');
  if (yes('slippage_modifiable')) f.add('caution', 'tax can be changed');
  if (yes('is_proxy')) f.add('caution', 'upgradeable contract');
  if (g.is_open_source === '0') f.add('caution', 'source code not verified');
  if (!g.is_honeypot) f.add('caution', 'honeypot test not available yet');
  if (g.holders?.length) {
    f.concentration(100 * g.holders.filter((h) => !h.is_contract && !h.is_locked).slice(0, 10).reduce((s, h) => s + Number(h.percent), 0), Number(g.holder_count));
  }
  return { level: f.level, notes: f.notes, holders: Number(g.holder_count) || null };
}

const unknown = (note) => ({ level: 'unknown', notes: [note], holders: null });

export class Scanner {
  constructor() { this.cache = new Map(); }

  /** Never throws: a scan that could not run is reported as unknown, never as clean. */
  async scan(token) {
    const key = tokenKey(token.chain, token.address);
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < 2 * MIN) return hit.result;
    const result = await this.#run(token).catch((e) => unknown(
      e.status === 400 || e.status === 404 ? 'too new, scanner has no data yet' : 'scanner did not answer',
    ));
    if (fakeMarketCap(token)) {
      result.level = 'danger';
      result.notes.unshift('market cap looks fake: no real pool or trading behind it');
    }
    if (result.level !== 'unknown') this.cache.set(key, { at: Date.now(), result });
    if (this.cache.size > 2000) this.cache.delete(this.cache.keys().next().value);
    return result;
  }

  async #run(token) {
    if (token.chain === 'solana') {
      return judgeSolana(await fetchJson(`https://api.rugcheck.xyz/v1/tokens/${encodeURIComponent(token.address)}/report`), token);
    }
    const { goplus, honeypot, label } = chainInfo(token.chain);
    if (!goplus) return unknown(`no scanner covers ${label}`);
    const [gp, hp] = await Promise.allSettled([
      fetchJson(`https://api.gopluslabs.io/api/v1/token_security/${goplus}?contract_addresses=${token.address}`),
      honeypot ? fetchJson(`https://api.honeypot.is/v2/IsHoneypot?address=${token.address}&chainID=${honeypot}`) : null,
    ]);
    const g = gp.status === 'fulfilled' ? Object.values(gp.value.result ?? {})[0] : null;
    const sim = hp.status === 'fulfilled' && hp.value?.simulationSuccess ? hp.value : null;
    if (!g && !sim) return unknown('too new, scanner has no data yet');
    // Honeypot.is actually simulates a buy and a sell, so its answer overrides GoPlus's.
    const merged = { ...g };
    if (sim) {
      merged.is_honeypot = sim.honeypotResult?.isHoneypot || g?.is_honeypot === '1' ? '1' : '0';
      merged.buy_tax = String(sim.simulationResult.buyTax / 100);
      merged.sell_tax = String(sim.simulationResult.sellTax / 100);
    }
    const result = judgeEvm(merged);
    if (!g) {
      if (result.level === 'clean') result.level = 'caution';
      result.notes.push('contract review not available yet');
    }
    return result;
  }
}
