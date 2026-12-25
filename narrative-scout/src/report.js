// What happened to the price after each alert. This is the only honest measure of whether the alerts make money.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.js';
import { HORIZONS, readLines } from './ledger.js';

const median = (a) => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** A coin with no market left counts as a total loss, so dead coins cannot flatter the numbers. */
export function summarize(alerts, outcomes) {
  const byId = new Map(alerts.map((a) => [a.id, a]));
  const rows = outcomes.filter((o) => byId.has(o.id)).map((o) => ({ ...byId.get(o.id), horizon: o.horizon, x: (o.priceUsd ?? 0) / byId.get(o.id).priceUsd }));
  const groups = {
    'All alerts': () => true,
    'Score 85+': (r) => r.score >= 85,
    'Score under 85': (r) => r.score < 85,
    'New coins': (r) => r.timing === 'new',
    'Older coins': (r) => r.timing !== 'new',
    'Scan: no red flags': (r) => r.scan === 'clean',
  };
  return Object.entries(groups).flatMap(([group, test]) => Object.keys(HORIZONS).map((h) => {
    const x = rows.filter((r) => r.horizon === h && test(r)).map((r) => r.x);
    return x.length && {
      group, after: h, coins: x.length, 'median x': +median(x).toFixed(2), 'average x': +(x.reduce((a, b) => a + b) / x.length).toFixed(2),
      '2x or more': `${Math.round((100 * x.filter((v) => v >= 2).length) / x.length)}%`,
      'lost half or more': `${Math.round((100 * x.filter((v) => v <= 0.5).length) / x.length)}%`,
    };
  }).filter(Boolean));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { dataDir } = loadConfig();
  const alerts = await readLines(path.join(dataDir, 'alerts.jsonl'));
  const table = summarize(alerts, await readLines(path.join(dataDir, 'outcomes.jsonl')));
  if (!table.length) console.log(`${alerts.length} alerts recorded, no price checks yet. The first comes 5 minutes after an alert.`);
  else {
    console.table(table);
    console.log('x = price at that time / price when alerted. 1.00 is break-even before fees and slippage, which are large on small coins.');
  }
}
