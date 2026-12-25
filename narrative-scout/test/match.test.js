import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeMarketCap, matchToken, rankTokens } from '../src/match.js';
import { mergeTokens } from '../src/search.js';
import { token } from './helpers.js';

const now = Date.now();
const story = { names: ['Punch', 'Punch the Monkey'], tickers: ['PUNCH'], addresses: [], postIds: new Set(['999']), firstPostAt: now };
const DAY = 86_400_000;

test('a coin linking the source post beats a plain name match', () => {
  const linked = matchToken(token({ symbol: 'MNKY', name: 'monkey', twitter: 'https://x.com/zoo/status/999' }), story);
  assert.equal(linked.fit, 80);
  assert.match(linked.reasons[0], /exact post/);
  const named = matchToken(token(), story);
  assert.equal(named.timing, 'new');
  assert.equal(named.fit, 90);
});

test('ignores unrelated coins and the graveyard of dead old ones', () => {
  assert.equal(matchToken(token({ symbol: 'CAT', name: 'Cat' }), story), null);
  assert.equal(matchToken(token({ createdAt: now - 90 * DAY, liqUsd: 40 }), story), null);
  assert.equal(matchToken(token({ createdAt: now - 90 * DAY, liqUsd: 80_000 }), story).timing, 'old');
  assert.equal(matchToken(token({ symbol: 'FP', name: 'Fruit Punch', createdAt: now - 90 * DAY, liqUsd: 80_000 }), story), null);
});

test('a missing creation time is never treated as new', () => {
  assert.equal(matchToken(token({ createdAt: null, liqUsd: 80_000 }), story).timing, 'unknown');
});

// Numbers observed live for ASTEROID on 2026-12-25.
test('spots paper market caps without flagging the real coin', () => {
  assert.equal(fakeMarketCap({ mcUsd: 18_238_887, liqUsd: 18_035_627, vol24h: 104_843 }), true);
  assert.equal(fakeMarketCap({ mcUsd: 136_537_456, liqUsd: 139_865_035, vol24h: null }), true);
  assert.equal(fakeMarketCap({ mcUsd: 1_408_715_408, liqUsd: 7016, vol24h: 0 }), true);
  assert.equal(fakeMarketCap({ mcUsd: 3_228_765, liqUsd: 623_129, vol24h: 46_355 }), false);
  const s = { ...story, names: ['Asteroid'], tickers: ['ASTEROID'] };
  const old = { symbol: 'ASTEROID', name: 'Asteroid', createdAt: now - 90 * DAY };
  const ranked = rankTokens([
    token({ ...old, address: 'fake', mcUsd: 18_238_887, liqUsd: 18_035_627, vol24h: 104_843 }),
    token({ ...old, address: 'real', mcUsd: 3_228_765, liqUsd: 623_129, vol24h: 46_355 }),
  ], s);
  assert.deepEqual(ranked.map((t) => t.address), ['real']);
});

test('merges pools and sources of one token, case-insensitively on EVM', () => {
  const [t, ...rest] = mergeTokens([
    token({ chain: 'base', address: '0xAB', source: 'pump.fun', twitter: 'https://x.com/a', createdAt: 5, liqUsd: 1 }),
    token({ chain: 'base', address: '0xab', source: 'dexscreener', onPump: false, liqUsd: 10, mcUsd: 7, createdAt: 9 }),
    token({ chain: 'base', address: '0xab', source: 'dexscreener', onPump: false, liqUsd: 900, mcUsd: 8, createdAt: 8 }),
  ]);
  assert.equal(rest.length, 0);
  assert.deepEqual([t.liqUsd, t.mcUsd, t.createdAt, t.onPump, t.twitter], [900, 8, 5, true, 'https://x.com/a']);
});
