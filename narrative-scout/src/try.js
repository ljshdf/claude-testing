// Run one post through the real scoring, search and scan, and print the alert.
//   npm run try -- --text "Baby monkey Punch ..." --handle someone
//   npm run try -- --text "..." --names "Punch,Punch the Monkey" --tickers PUNCH   (skips Grok)
//   add --send to deliver it to Telegram too
import { parseArgs } from 'node:util';
import { loadConfig } from './config.js';
import { GrokScorer } from './grok.js';
import { Notifier, Telegram } from './notify.js';
import { Pipeline } from './pipeline.js';
import { Scanner } from './scan.js';
import { TokenSearch } from './search.js';

const { values: a } = parseArgs({ options: {
  text: { type: 'string' }, handle: { type: 'string', default: 'example' }, url: { type: 'string' }, image: { type: 'string' },
  names: { type: 'string', default: '' }, tickers: { type: 'string', default: '' }, send: { type: 'boolean', default: false },
} });
if (!a.text) { console.error('Usage: npm run try -- --text "post text" [--names "A,B" --tickers "A,B"] [--send]'); process.exit(1); }

const config = { ...loadConfig(), minScore: 0 };
const split = (s) => s.split(',').map((x) => x.trim()).filter(Boolean);
const manual = a.names || a.tickers;
if (!manual && !config.grok.apiKey) { console.error('No XAI_API_KEY set. Pass --names and --tickers to skip Grok.'); process.exit(1); }

const scorer = manual
  ? { score: async () => ({ score: 100, headline: a.text.slice(0, 90), narrative: a.text, why: '(manual test, Grok skipped)', risks: '(manual test, Grok skipped)', category: 'other', names: split(a.names), tickers: split(a.tickers), same_story_as: null }) }
  : new GrokScorer(config.grok);
let sent = false;
const out = new Notifier({ telegram: null });
const pipeline = new Pipeline({
  config, scorer, search: new TokenSearch({ chains: config.chains }), scanner: new Scanner(),
  launches: { recent: [], on() {} }, ledger: { record: async () => {} },
  notifier: {
    alert: async (html, extra) => {
      sent = true;
      await out.alert(html, extra);
      if (a.send) await new Telegram(config.telegram).send(html, { previewUrl: a.url });
    },
    status: async (t) => console.error(t),
  },
});
const started = Date.now();
pipeline.onPost({ id: 'try', createdAt: Date.now(), author: { handle: a.handle, name: a.handle }, text: a.text, tweetUrl: a.url ?? null, media: { images: a.image ? [{ url: a.image }] : [] } });
while (pipeline.running || pipeline.queue.length) await new Promise((r) => setTimeout(r, 50));
console.log(sent ? `Done in ${((Date.now() - started) / 1000).toFixed(1)}s` : 'No alert: the post was filtered out or scored too low to be a story.');
