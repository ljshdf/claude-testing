import assert from 'node:assert/strict';
import { test } from 'node:test';
import { storyAlert, tokenAlert } from '../src/format.js';
import { Scanner, judgeEvm, judgeSolana } from '../src/scan.js';
import { token } from './helpers.js';

test('Solana: mint authority and rug history are danger, pools do not count as holders', () => {
  const base = { risks: [], knownAccounts: { Pool: { type: 'AMM' } }, topHolders: [{ address: 'a', owner: 'Pool', pct: 80 }, { address: 'b', owner: 'x', pct: 5 }], totalHolders: 200 };
  assert.equal(judgeSolana(base).level, 'clean');
  assert.equal(judgeSolana({ ...base, mintAuthority: 'x' }).level, 'danger');
  assert.equal(judgeSolana({ ...base, risks: [{ name: 'Creator history of rugged tokens', level: 'danger' }] }).level, 'danger');
  assert.equal(judgeSolana({ ...base, topHolders: [{ address: 'b', owner: 'x', pct: 75 }] }).level, 'danger');
  assert.equal(judgeSolana({ ...base, topHolders: [{ address: 'b', owner: 'x', pct: 75 }], totalHolders: 270_000 }).level, 'caution');
  assert.match(judgeSolana({ ...base, topHolders: [{ address: 'a', owner: 'Pool', pct: 100 }] }).notes[0], /almost nobody/);
});

// RugCheck's answers for coins seconds after launch, observed live on 2026-12-25.
test('Solana: having no pool yet is normal on the bonding curve, a bad creator is not', () => {
  const fresh = (...names) => ({ risks: names.map((name) => ({ name, level: 'danger' })), topHolders: [], totalHolders: 0 });
  assert.equal(judgeSolana(fresh('Low Liquidity', 'Large Amount of LP Unlocked'), { curve: true }).level, 'clean');
  assert.equal(judgeSolana(fresh('Low Liquidity', 'Missing file metadata'), { curve: true }).level, 'caution');
  assert.equal(judgeSolana(fresh('Low Liquidity', 'Creator history of rugged tokens'), { curve: true }).level, 'danger');
  assert.equal(judgeSolana(fresh('Low Liquidity'), { curve: false }).level, 'danger');
});

test('EVM: honeypots and taxes are caught, missing answers are never clean', () => {
  const ok = { is_honeypot: '0', buy_tax: '0', sell_tax: '0', is_open_source: '1', holder_count: '50' };
  assert.equal(judgeEvm(ok).level, 'clean');
  assert.equal(judgeEvm({ ...ok, is_honeypot: '1' }).level, 'danger');
  assert.equal(judgeEvm({ ...ok, sell_tax: '0.25' }).level, 'danger');
  assert.equal(judgeEvm({ ...ok, sell_tax: '0.03' }).level, 'caution');
  assert.equal(judgeEvm({ is_open_source: '1' }).level, 'caution');
});

test('a chain without a scanner is reported as unknown', async () => {
  const r = await new Scanner().scan(token({ chain: 'ink', address: '0xab' }));
  assert.equal(r.level, 'unknown');
  assert.match(r.notes[0], /Ink/);
});

test('hostile token names and links cannot break or poison the message', () => {
  const now = Date.now();
  const post = { url: 'https://x.com/a/status/1', handle: 'a', followers: 1_200_000, platform: 'x', createdAt: now - 12_000, text: '<b>hi</b> & bye' };
  const story = { headline: 'H <script>', score: 80, category: 'animal', narrative: 'n', why: 'w', risks: 'r', authors: new Set(['a']), post, names: [], tickers: [] };
  const t = { ...token({ symbol: '<a href="evil">', twitter: 'https://drainer.example/x.com/', createdAt: now - 60_000 }), match: { fit: 50, timing: 'new', reasons: ['ticker match'] }, scan: { level: 'clean', notes: [], holders: 3 } };
  for (const html of [storyAlert(story, [t], { now, watchMinutes: 60 }), tokenAlert(story, t, 'first', now)]) {
    assert.ok(!html.includes('<script') && !html.includes('href="evil"') && !html.includes('drainer'));
    assert.match(html, /1\.2M followers/);
    assert.match(html, /too new to trust/);
    assert.match(html, /on bonding curve/);
  }
  const worst = { ...t, name: '&'.repeat(500), symbol: '&'.repeat(99), scan: { level: 'danger', notes: Array(9).fill('&'.repeat(90)), holders: 9 } };
  const long = storyAlert({ ...story, headline: 'x'.repeat(999), narrative: 'x'.repeat(9999), why: 'x'.repeat(999), risks: 'x'.repeat(999), post: { ...post, text: 'x'.repeat(9999) } }, Array(5).fill(worst), { now, watchMinutes: 60 });
  const visible = long.replace(/<[^>]+>/g, '').replace(/&\w+;/g, '&');
  assert.ok(visible.length < 4096, `Telegram allows 4096 visible characters, got ${visible.length}`);
});
