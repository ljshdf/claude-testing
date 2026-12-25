// Local stand-ins for J7, Grok and Telegram, so the whole service can run without keys:
//   node test/fake-services.js   then start src/index.js with the settings it prints.
import http from 'node:http';
import { Server } from 'socket.io';
import { serve, tweet } from './helpers.js';
import { toPlain } from '../src/format.js';

const names = (process.env.STORY_NAMES ?? 'Christmas,Santa').split(',');
const auth = await serve(() => ({ headers: { 'Set-Cookie': '__Host-j7_rt=next; Path=/' }, json: { success: true, token: 'jwt', expiresAt: Date.now() + 43_200_000 } }));
const grok = await serve(() => ({ json: { output: [{ content: [{ type: 'output_text', text: JSON.stringify({ score: 82, headline: `Test story: ${names[0]}`, narrative: 'A stand-in story.', why: 'Test.', risks: 'Test.', category: 'other', names, tickers: names.map((n) => n.toUpperCase()), same_story_as: null }) }] }], usage: { input_tokens: 1, output_tokens: 1 } } }));
const telegram = await serve((req, body) => { console.log(`\n--- TELEGRAM ${new Date().toISOString().slice(11, 19)}\n${toPlain(JSON.parse(body).text)}`); return { json: { ok: true } }; });
const web = http.createServer();
const io = new Server(web);
io.on('connection', (s) => s.on('user_connected', () => {
  s.emit('initialTweets', []);
  setTimeout(() => s.emit('tweet', tweet('1', 'Something about this story just happened')), 1500);
}));
await new Promise((ok) => web.listen(0, '127.0.0.1', ok));
console.log(`J7_CORE_URL=${auth.url}\nJ7_FEED_URL=http://127.0.0.1:${web.address().port}\nGROK_BASE_URL=${grok.url}\nTELEGRAM_API_URL=${telegram.url}\nJ7_REFRESH_TOKEN=x\nXAI_API_KEY=x\nTELEGRAM_BOT_TOKEN=x\nTELEGRAM_CHAT_ID=1`);
