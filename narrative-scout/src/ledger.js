import { appendFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { tokenKey } from './chains.js';
import { HOUR, MIN, log } from './util.js';

export const HORIZONS = { '5m': 5 * MIN, '1h': HOUR, '6h': 6 * HOUR, '24h': 24 * HOUR };

export async function readLines(file) {
  const text = await readFile(file, 'utf8').catch((e) => { if (e.code === 'ENOENT') return ''; throw e; });
  return text.split('\n').filter(Boolean).flatMap((l) => {
    try { return [JSON.parse(l)]; } catch { return []; } // half-written last line after a crash
  });
}

/** Records every alerted token and what its price did next, so results are measured, not remembered. */
export class Ledger {
  constructor({ dataDir, search, now = Date.now }) {
    this.alertsFile = path.join(dataDir, 'alerts.jsonl');
    this.outcomesFile = path.join(dataDir, 'outcomes.jsonl');
    Object.assign(this, { dataDir, search, now, pending: [] });
  }

  async start() {
    await mkdir(this.dataDir, { recursive: true });
    const done = new Set((await readLines(this.outcomesFile)).map((o) => `${o.id}|${o.horizon}`));
    for (const a of await readLines(this.alertsFile)) this.#schedule(a, done);
    this.timer = setInterval(() => this.tick().catch((e) => log.warn('Price check failed, will retry:', e.message)), MIN);
  }

  #schedule(a, done = new Set()) {
    if (!a.priceUsd) return;
    for (const [horizon, ms] of Object.entries(HORIZONS)) {
      if (!done.has(`${a.id}|${horizon}`)) this.pending.push({ alert: a, horizon, due: a.at + ms, late: a.at + ms * 1.5 + MIN });
    }
  }

  async record(kind, story, token) {
    const a = {
      id: `${this.now()}-${tokenKey(token.chain, token.address)}`, at: this.now(), kind,
      headline: story.headline, score: story.score, post: story.post.url,
      chain: token.chain, address: token.address, symbol: token.symbol,
      fit: token.match.fit, timing: token.match.timing, scan: token.scan.level,
      priceUsd: token.priceUsd, mcUsd: token.mcUsd, liqUsd: token.liqUsd,
    };
    await appendFile(this.alertsFile, `${JSON.stringify(a)}\n`);
    this.#schedule(a);
  }

  async tick() {
    const now = this.now();
    // Checks missed while the service was down would record the wrong moment's price.
    this.pending = this.pending.filter((p) => p.late > now);
    const due = this.pending.filter((p) => p.due <= now);
    if (!due.length) return;
    const unique = [...new Map(due.map(({ alert: a }) => [tokenKey(a.chain, a.address), { chain: a.chain, address: a.address }])).values()];
    const live = new Map((await this.search.refresh(unique, { background: false })).map((t) => [t.key, t]));
    const lines = due.map((p) => {
      const t = live.get(tokenKey(p.alert.chain, p.alert.address));
      return JSON.stringify({ id: p.alert.id, horizon: p.horizon, at: now, priceUsd: t?.priceUsd ?? null, liqUsd: t?.liqUsd ?? null });
    });
    await appendFile(this.outcomesFile, `${lines.join('\n')}\n`);
    const handled = new Set(due);
    this.pending = this.pending.filter((p) => !handled.has(p));
  }

  stop() { clearInterval(this.timer); }
}
