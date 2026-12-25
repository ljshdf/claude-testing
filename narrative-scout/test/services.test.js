import assert from 'node:assert/strict';
import { appendFile, mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/config.js';
import { BudgetExceeded, GrokScorer } from '../src/grok.js';
import { Ledger, readLines } from '../src/ledger.js';
import { GrokBot, Telegram } from '../src/notify.js';
import { summarize } from '../src/report.js';
import { RateLimiter } from '../src/util.js';
import { serve, token } from './helpers.js';

const post = { platform: 'x', handle: 'a', name: 'A', followers: 5, text: 'hi', context: '', image: 'https://img/x.jpg' };
const answer = { output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: '{"score":7}' }] }], usage: { input_tokens: 10, output_tokens: 2 } };

test('Grok: sends the documented request, retries without a broken picture, respects the cap', async (t) => {
  const bodies = [];
  const s = await serve((req, body) => {
    bodies.push({ url: req.url, auth: req.headers.authorization, ...JSON.parse(body) });
    return bodies.length === 1 ? { status: 400, json: { error: 'image' } } : { json: answer };
  });
  t.after(s.close);
  const g = new GrokScorer({ apiKey: 'k', baseUrl: s.url, model: 'm', maxCallsPerHour: 2 });
  assert.deepEqual(await g.score(post, [{ key: 's1', headline: 'Open one' }]), { score: 7 });
  assert.equal(bodies[0].url, '/responses');
  assert.equal(bodies[0].auth, 'Bearer k');
  assert.equal(bodies[0].text.format.type, 'json_schema');
  assert.equal(bodies[0].input[1].content[1].type, 'input_image');
  assert.equal(bodies[1].input[1].content.length, 1);
  assert.match(bodies[1].input[1].content[0].text, /s1: Open one/);
  await assert.rejects(g.score(post), BudgetExceeded);
});

test('Telegram: waits out rate limits and falls back to plain text rather than lose an alert', async (t) => {
  const got = [];
  const replies = [{ status: 429, json: { parameters: { retry_after: 0 } } }, { status: 400, json: { description: "can't parse entities" } }, { json: { ok: true } }];
  const s = await serve((req, body) => { got.push(JSON.parse(body)); return replies.shift(); });
  t.after(s.close);
  await new Telegram({ token: 'T', chatId: '1', apiUrl: s.url }).send('<b>Hi</b> &amp; bye');
  assert.equal(got.length, 3);
  assert.equal(got[2].text, 'Hi & bye');
  assert.equal(got[2].parse_mode, undefined);
});

test('Grok Bot: posts the event with the routine key', async (t) => {
  let seen;
  const s = await serve((req, body) => { seen = { auth: req.headers.authorization, body: JSON.parse(body) }; return {}; });
  t.after(s.close);
  const tk = { ...token(), match: { fit: 90, reasons: ['ticker match'] }, scan: { level: 'clean', notes: [] } };
  await new GrokBot({ url: s.url, key: 'K' }).send('coin', { headline: 'H', names: [], tickers: [], post: { url: 'u', createdAt: 0 } }, [tk]);
  assert.equal(seen.auth, 'Bearer K');
  assert.equal(seen.body.tokens[0].contract, tk.address);
  assert.equal(seen.body.source_post.url, 'u');
});

test('ledger: checks prices on time, across restarts, and never records a late price', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'scout-'));
  let now = 1_000_000_000_000;
  let live = [];
  const make = () => new Ledger({ dataDir, now: () => now, search: { refresh: async () => live } });
  const a = make(); await a.start(); a.stop();
  const tk = { ...token({ priceUsd: 2 }), match: { fit: 90, timing: 'new' }, scan: { level: 'clean' } };
  await a.record('first', { headline: 'H', score: 90, post: { url: 'u' } }, tk);
  await a.tick();
  assert.equal((await readLines(a.outcomesFile)).length, 0);
  now += 5 * 60_000; live = [{ ...tk, priceUsd: 6 }];
  await a.tick(); await a.tick();
  assert.deepEqual((await readLines(a.outcomesFile)).map((o) => [o.horizon, o.priceUsd]), [['5m', 6]]);
  await appendFile(a.outcomesFile, '{"half'); // crash in the middle of a write
  now += 5 * 3_600_000; // down for 5 hours: the 1h check is lost, not faked
  const b = make(); await b.start(); b.stop();
  assert.deepEqual(b.pending.length, 3);
  await b.tick();
  assert.deepEqual(b.pending.map((p) => p.horizon), ['6h', '24h']);
});

test('report: a vanished coin counts as a full loss', () => {
  const alerts = ['a', 'b', 'c'].map((id) => ({ id, priceUsd: 1, score: 90, timing: 'new', scan: 'clean' }));
  const [all] = summarize(alerts, [{ id: 'a', horizon: '1h', priceUsd: 4 }, { id: 'b', horizon: '1h', priceUsd: 0.4 }, { id: 'c', horizon: '1h', priceUsd: null }]);
  assert.deepEqual([all.coins, all['median x'], all['2x or more'], all['lost half or more']], [3, 0.4, '33%', '67%']);
});

test('rate limiter keeps room for urgent calls; bad settings are refused', () => {
  let now = 0;
  const r = new RateLimiter(10, () => now);
  let n = 0; while (r.tryTake(0.4)) n += 1;
  assert.equal(n, 6);
  assert.equal(r.tryTake(), true);
  now += 60_000;
  assert.equal(r.tryTake(0.4), true);
  assert.throws(() => loadConfig({ MIN_SCORE: 'high' }), /MIN_SCORE/);
});
