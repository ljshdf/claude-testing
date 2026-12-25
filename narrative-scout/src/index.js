import { loadConfig, missingSettings } from './config.js';
import { GrokScorer } from './grok.js';
import { J7Session } from './j7-auth.js';
import { J7Feed } from './j7-feed.js';
import { LaunchStream } from './launches.js';
import { Ledger } from './ledger.js';
import { GrokBot, Notifier, Telegram } from './notify.js';
import { Pipeline } from './pipeline.js';
import { Scanner } from './scan.js';
import { TokenSearch } from './search.js';
import { HOUR, log } from './util.js';

const config = loadConfig();
const missing = missingSettings(config);
if (missing.length) {
  console.error(`Missing settings: ${missing.join(', ')}\nCopy .env.example to .env and fill them in, then run: npm run check`);
  process.exit(1);
}

const search = new TokenSearch({ chains: config.chains });
const notifier = new Notifier({
  telegram: new Telegram(config.telegram),
  grokBot: config.grokBot.url ? new GrokBot(config.grokBot) : null,
});
const ledger = new Ledger({ dataDir: config.dataDir, search });
const launches = new LaunchStream();
const scorer = new GrokScorer(config.grok);
const pipeline = new Pipeline({ config, scorer, search, scanner: new Scanner(), notifier, ledger, launches });
const feed = new J7Feed({ feedUrl: config.j7.feedUrl, session: new J7Session({ ...config.j7, dataDir: config.dataDir }) });

feed.on('post', (item) => pipeline.onPost(item));
feed.on('trouble', (m) => notifier.status(m));
feed.on('recovered', () => notifier.status('J7 posts are flowing again.'));

await ledger.start();
launches.start();
pipeline.start();
try {
  await feed.start();
} catch (e) {
  await notifier.status(`Could not start: ${e.message}`);
  process.exit(1);
}
await notifier.status(`Narrative Scout is live. Alerting at score ${config.minScore}+.`);

setInterval(() => {
  const { seen, scored, stories, alerts } = pipeline.stats;
  const { calls, input, output } = scorer.usage;
  log.info(`Totals: ${seen} posts in, ${scored} judged, ${stories} stories, ${alerts} alerts. Grok: ${calls} calls, ${input} tokens in, ${output} out.`);
}, HOUR);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    feed.stop(); launches.stop(); pipeline.stop(); ledger.stop();
    process.exit(0);
  });
}
