import { chainInfo } from './chains.js';
import { toPlain, tokenLinks } from './format.js';
import { fetchJson, log, sleep } from './util.js';

export class Telegram {
  constructor({ token, chatId, apiUrl = 'https://api.telegram.org' }) {
    Object.assign(this, { token, chatId, apiUrl });
    this.queue = Promise.resolve();
  }

  /** Sends in order. Retries rate limits and network trouble; rejects only if all tries fail. */
  send(html, { previewUrl, silent = false } = {}) {
    const job = this.queue.then(() => this.#deliver({
      chat_id: this.chatId,
      text: html,
      parse_mode: 'HTML',
      disable_notification: silent,
      link_preview_options: previewUrl ? { url: previewUrl, prefer_small_media: true } : { is_disabled: true },
    }));
    this.queue = job.catch(() => {});
    return job;
  }

  async #deliver(message) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await fetchJson(`${this.apiUrl}/bot${this.token}/sendMessage`, {
          method: 'POST', timeoutMs: 10_000,
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(message),
        });
      } catch (e) {
        if (attempt >= 4 || e.status === 401 || e.status === 403) throw e;
        if (e.status === 400) {
          if (!message.parse_mode) throw e;
          // Formatting was refused: a plain alert beats a lost one.
          message = { ...message, text: toPlain(message.text).slice(0, 4000), parse_mode: undefined };
          continue;
        }
        const wait = e.status === 429 ? JSON.parse(e.body).parameters?.retry_after ?? 5 : 2 ** attempt;
        await sleep(wait * 1000);
      }
    }
  }
}

/** Starts a Grok Bot routine through its webhook trigger. */
export class GrokBot {
  constructor({ url, key }) { Object.assign(this, { url, key }); }

  async send(event, story, tokens) {
    const res = await fetch(this.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.key}` },
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({
        event,
        story: {
          headline: story.headline, narrative: story.narrative, why: story.why, risks: story.risks,
          score: story.score, category: story.category, names: story.names, tickers: story.tickers,
        },
        source_post: { url: story.post.url, handle: story.post.handle, followers: story.post.followers, text: story.post.text, posted_at: new Date(story.post.createdAt).toISOString() },
        tokens: tokens.map((t) => ({
          chain: chainInfo(t.chain).label, contract: t.address, symbol: t.symbol, name: t.name,
          market_cap_usd: t.mcUsd, liquidity_usd: t.liqUsd, volume_1h_usd: t.vol1h,
          created_at: t.createdAt ? new Date(t.createdAt).toISOString() : null,
          fit: t.match.fit, fit_reasons: t.match.reasons, scan: t.scan.level, scan_notes: t.scan.notes,
          links: Object.fromEntries(tokenLinks(t)),
        })),
      }),
    });
    if (!res.ok) throw new Error(`Grok Bot webhook answered ${res.status}`);
  }
}

/** Fans alerts out. Telegram (or the console) first; Grok Bot never delays or blocks it. */
export class Notifier {
  constructor({ telegram = null, grokBot = null }) { Object.assign(this, { telegram, grokBot }); }

  async alert(html, { event, story, tokens }) {
    if (this.grokBot) this.grokBot.send(event, story, tokens).catch((e) => log.warn(e.message));
    if (this.telegram) await this.telegram.send(html, { previewUrl: story.post.url });
    else console.log(`\n${toPlain(html)}\n`);
  }

  /** Something about the service itself, not a trade idea. */
  async status(text) {
    log.info(text);
    if (this.telegram) await this.telegram.send(`ℹ️ ${text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}`, { silent: true }).catch((e) => log.error('Telegram:', e.message));
  }
}
