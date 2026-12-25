import { EventEmitter } from 'node:events';
import { HOUR, MIN, fetchJson, log, within } from './util.js';

const SOL = 'So11111111111111111111111111111111111111112';

/**
 * Every new pump.fun coin on Solana, the moment it is created (PumpPortal's free stream).
 * Emits launch(token). Keeps the last few hours so a story can look back.
 */
export class LaunchStream extends EventEmitter {
  constructor({ url = 'wss://pumpportal.fun/api/data', keepMs = 3 * HOUR, now = Date.now } = {}) {
    super();
    Object.assign(this, { url, keepMs, now });
    this.recent = [];
    this.solUsd = null;
    this.retries = 0;
  }

  start() {
    this.#connect();
    const price = () => fetchJson(`https://api.dexscreener.com/tokens/v1/solana/${SOL}`)
      .then((pairs) => { this.solUsd = Number(pairs[0]?.priceUsd) || this.solUsd; })
      .catch((e) => log.warn('SOL price unavailable:', e.message));
    price();
    this.timers = [
      setInterval(price, 2 * MIN),
      // About one coin launches every few seconds: silence means a dead connection.
      setInterval(() => { if (this.now() - this.lastAt > 2 * MIN) this.ws?.close(); }, MIN),
    ];
  }

  #connect() {
    this.lastAt = this.now();
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => {
      log.info('Launch stream connected');
      ws.send(JSON.stringify({ method: 'subscribeNewToken' }));
    };
    ws.onmessage = (m) => {
      this.lastAt = this.now();
      try { this.add(JSON.parse(m.data)); } catch (e) { log.warn('Bad launch message:', e.message); }
    };
    ws.onclose = () => {
      if (this.stopped) return;
      // PumpPortal bans clients that reconnect in a tight loop, so back off.
      const wait = Math.min(5 * MIN, 3000 * 2 ** this.retries++);
      log.warn(`Launch stream closed, reconnecting in ${Math.round(wait / 1000)}s`);
      this.reconnect = setTimeout(() => this.#connect(), wait);
    };
    ws.onerror = () => {}; // onclose always follows and handles it
  }

  add(e) {
    if (e.txType !== 'create' || !e.mint) return;
    this.retries = 0;
    const mcUsd = e.marketCapSol && this.solUsd ? e.marketCapSol * this.solUsd : null;
    const token = {
      chain: 'solana', address: e.mint, symbol: (e.symbol ?? '').trim(), name: (e.name ?? '').trim(),
      mcUsd, priceUsd: mcUsd ? mcUsd / 1e9 : null, // pump.fun supply is always 1B
      liqUsd: null, curve: true, vol1h: null, vol24h: null, change1h: null, twitter: null,
      createdAt: this.now(), onPump: true, uri: e.uri ?? null, source: 'launch',
    };
    this.recent.push(token);
    const cutoff = this.now() - this.keepMs;
    while (this.recent.length && this.recent[0].createdAt < cutoff) this.recent.shift();
    this.emit('launch', token);
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.reconnect);
    for (const t of this.timers ?? []) clearInterval(t);
    this.ws?.close();
  }
}

/** Fill in the X link from the coin's metadata. Only IPFS is fetched: creators control this URL. */
export async function withMetadata(token) {
  const cid = /\/ipfs\/([A-Za-z0-9]{40,80})\b/.exec(token.uri ?? '')?.[1];
  if (!cid || token.twitter) return token;
  const meta = await within(2500, fetchJson(`https://ipfs.io/ipfs/${cid}`, { timeoutMs: 2500 }), null);
  return typeof meta?.twitter === 'string' ? { ...token, twitter: meta.twitter } : token;
}
