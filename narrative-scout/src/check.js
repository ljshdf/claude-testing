// Tests every key and service this app depends on. Run it before the first start.
import { loadConfig } from './config.js';
import { GrokScorer } from './grok.js';
import { J7Session } from './j7-auth.js';
import { GrokBot, Telegram } from './notify.js';
import { Scanner } from './scan.js';
import { TokenSearch } from './search.js';
import { fetchJson } from './util.js';

const config = loadConfig();
const PNUT = { chain: 'solana', address: '2qEHjDLDLbuBgRYvsxhc5D6uDWAivNFZGan56P1tpump', mcUsd: null, liqUsd: null };
const need = (v, name) => { if (!v) throw new Error(`${name} is not set`); };

const checks = {
  'J7 login': async () => {
    need(config.j7.refreshToken, 'J7_REFRESH_TOKEN');
    await new J7Session({ ...config.j7, dataDir: config.dataDir }).jwt();
    return 'token works';
  },
  'Grok API': async () => {
    need(config.grok.apiKey, 'XAI_API_KEY');
    const t = Date.now();
    const v = await new GrokScorer(config.grok).score({
      platform: 'x', handle: 'zoo', name: 'City Zoo', followers: 50_000, context: '', image: null,
      text: 'Baby monkey Punch, abandoned by his mother, now refuses to let go of his plush orangutan.',
    });
    return `scored a sample post ${v.score}/100 in ${((Date.now() - t) / 1000).toFixed(1)}s (${v.tickers.join(', ')})`;
  },
  Telegram: async () => {
    need(config.telegram.token, 'TELEGRAM_BOT_TOKEN');
    if (!config.telegram.chatId) {
      const { result } = await fetchJson(`${config.telegram.apiUrl}/bot${config.telegram.token}/getUpdates`);
      const chat = result.map((u) => (u.message ?? u.channel_post ?? u.my_chat_member)?.chat).findLast(Boolean);
      throw new Error(chat ? `set TELEGRAM_CHAT_ID=${chat.id}` : 'send your bot any message in Telegram, then run this again to get your TELEGRAM_CHAT_ID');
    }
    await new Telegram(config.telegram).send('✅ Narrative Scout can reach you here.');
    return 'test message sent';
  },
  'Grok Bot webhook (optional)': async () => {
    if (!config.grokBot.url) return 'not set, skipped';
    await new GrokBot(config.grokBot).send('test', { headline: 'Connection test, no action needed', names: [], tickers: [], post: { createdAt: Date.now() } }, []);
    return 'accepted a test event';
  },
  'Token search': async () => {
    const found = await new TokenSearch({ chains: config.chains }).find(['PNUT']);
    return `${found.length} tokens on ${new Set(found.map((t) => t.chain)).size} chains for "PNUT"`;
  },
  'Safety scan': async () => {
    const r = await new Scanner().scan(PNUT);
    if (r.level === 'unknown') throw new Error(r.notes.join(', '));
    await fetchJson('https://api.gopluslabs.io/api/v1/supported_chains');
    return `RugCheck and GoPlus answer (PNUT: ${r.level})`;
  },
  'Launch stream': () => new Promise((resolve, reject) => {
    const t = Date.now();
    const ws = new WebSocket('wss://pumpportal.fun/api/data');
    const timer = setTimeout(() => { ws.close(); reject(new Error('no launch seen in 30s')); }, 30_000);
    ws.onopen = () => ws.send(JSON.stringify({ method: 'subscribeNewToken' }));
    ws.onerror = () => { clearTimeout(timer); reject(new Error('cannot connect to PumpPortal')); };
    ws.onmessage = (m) => {
      const e = JSON.parse(m.data);
      if (e.txType !== 'create') return;
      clearTimeout(timer); ws.close();
      resolve(`saw $${e.symbol} launch after ${((Date.now() - t) / 1000).toFixed(1)}s`);
    };
  }),
};

let failed = 0;
await Promise.all(Object.entries(checks).map(async ([name, run]) => {
  try { console.log(`✓ ${name}: ${await run()}`); } catch (e) { failed += 1; console.log(`✗ ${name}: ${e.message}`); }
}));
console.log(failed ? `\n${failed} check(s) failed.` : '\nAll good. Start it with: npm start');
process.exit(failed ? 1 : 0);
