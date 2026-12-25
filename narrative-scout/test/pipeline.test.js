import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { loadConfig } from '../src/config.js';
import { BudgetExceeded } from '../src/grok.js';
import { Pipeline } from '../src/pipeline.js';
import { token, tweet } from './helpers.js';

const verdict = (over = {}) => ({ score: 80, headline: 'Baby monkey Punch clings to plush', narrative: 'n', why: 'w', risks: 'r', category: 'animal', names: ['Punch'], tickers: ['PUNCH'], same_story_as: null, ...over });
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };

function setup({ score, found = [], scans = {}, market = {}, env = {} } = {}) {
  const alerts = []; const notices = []; const ledger = [];
  const launches = Object.assign(new EventEmitter(), { recent: [] });
  const p = new Pipeline({
    config: loadConfig(env), launches,
    scorer: { score: async (...a) => score(...a) },
    search: { find: async () => { if (found instanceof Error) throw found; return found; }, byAddress: async () => [], refresh: async (l) => l.map((t) => ({ ...t, ...market[t.address] })) },
    scanner: { scan: async (t) => ({ level: scans[t.address] ?? 'clean', notes: [], holders: 10 }) },
    notifier: { alert: async (html, x) => alerts.push({ html, ...x }), status: async (m) => notices.push(m) },
    ledger: { record: async (kind, s, t) => ledger.push([kind, t.address]) },
  });
  launches.on('launch', (t) => p.onLaunch(t));
  const launch = (address, over = {}) => { const t = token({ address, ...over }); launches.recent.push(t); launches.emit('launch', t); };
  return { p, alerts, notices, ledger, launch, found };
}

test('a strong post alerts at once with its coins; a weak one stays silent', async () => {
  const s = setup({ score: (post) => verdict({ score: post.id === '1' ? 80 : 20 }), found: [token({ address: 'A' })] });
  s.p.onPost(tweet('2', 'Quarterly results are out today'));
  s.p.onPost(tweet('1', 'Baby monkey Punch clings to plush'));
  await settle();
  assert.equal(s.alerts.length, 1);
  assert.deepEqual(s.alerts[0].tokens.map((t) => t.address), ['A']);
  assert.deepEqual(s.ledger, [['story', 'A']]);
});

test('two accounts posting the same thing at the same instant give one alert', async () => {
  const s = setup({ score: () => verdict() });
  s.p.onPost(tweet('1', 'Baby monkey Punch clings to plush'));
  s.p.onPost(tweet('2', 'Poor Punch the monkey needs a hug', { author: { handle: 'cnn' } }));
  await settle();
  assert.equal(s.alerts.length, 1);
  assert.equal(s.p.stories.size, 1);
});

test('no coin yet: the first launch alerts, copycats stay quiet until one gets traction', async () => {
  const market = {};
  const s = setup({ score: () => verdict(), market });
  s.p.onPost(tweet('1', 'Baby monkey Punch clings to plush'));
  await settle();
  assert.match(s.alerts[0].html, /No matching coin yet/);
  s.launch('First'); s.launch('Copy1'); s.launch('Copy2'); s.launch('Other', { symbol: 'CAT', name: 'Cat' });
  await settle();
  assert.deepEqual(s.alerts.slice(1).map((a) => a.tokens[0].address), ['First']);
  await s.p.tick(); await settle();
  assert.equal(s.alerts.length, 2);
  market.Copy2 = { mcUsd: 90_000 };
  await s.p.tick(); await settle();
  await s.p.tick(); await settle();
  assert.deepEqual(s.alerts.slice(1).map((a) => a.tokens[0].address), ['First', 'Copy2']);
  assert.match(s.alerts[2].html, /gaining traction/);
});

test('dangerous coins never trigger an alert and do not use up the "first" slot', async () => {
  const s = setup({ score: () => verdict(), scans: { Rug: 'danger' } });
  s.p.onPost(tweet('1', 'Baby monkey Punch clings to plush'));
  await settle();
  s.launch('Rug'); s.launch('Good');
  await settle();
  assert.deepEqual(s.alerts.slice(1).map((a) => a.tokens[0].address), ['Good']);
});

test('an unproven story is promoted once coins launch on it', async () => {
  const s = setup({ score: () => verdict({ score: 60 }) });
  s.p.onPost(tweet('1', 'Baby monkey Punch clings to plush'));
  await settle();
  assert.equal(s.alerts.length, 0);
  s.launch('A'); s.launch('B');
  await settle();
  assert.equal(s.alerts.length, 1);
  assert.equal(s.alerts[0].story.score, 70);
  assert.deepEqual(new Set(s.alerts[0].tokens.map((t) => t.address)), new Set(['A', 'B']));
});

test('CHAINS limits launches too', async () => {
  const s = setup({ score: () => verdict(), env: { CHAINS: 'base' } });
  s.p.onPost(tweet('1', 'Baby monkey Punch clings to plush'));
  await settle();
  s.launch('A');
  await settle();
  assert.equal(s.alerts.length, 1);
});

test('if token search is down the story still goes out and says so', async () => {
  const s = setup({ score: () => verdict(), found: new Error('down') });
  s.p.onPost(tweet('1', 'Baby monkey Punch clings to plush'));
  await settle();
  assert.match(s.alerts[0].html, /search did not answer/);
});

test('Grok trouble is reported once, not per post', async () => {
  const denied = Object.assign(new Error('bad key'), { status: 401 });
  const s = setup({ score: () => { throw denied; } });
  for (let i = 0; i < 8; i++) s.p.onPost(tweet(String(i), `Something quite new happened ${i}`));
  await settle();
  assert.equal(s.notices.length, 1);
  const b = setup({ score: () => { throw new BudgetExceeded('cap'); } });
  for (let i = 0; i < 8; i++) b.p.onPost(tweet(String(i), `Something quite new happened ${i}`));
  await settle();
  assert.equal(b.notices.length, 1);
});
