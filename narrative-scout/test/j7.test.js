import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Server } from 'socket.io';
import { J7LoginRequired, J7Session } from '../src/j7-auth.js';
import { J7Feed } from '../src/j7-feed.js';
import { serve, tweet } from './helpers.js';

const HOUR = 3_600_000;
const tmp = () => mkdtemp(path.join(os.tmpdir(), 'scout-'));

/** Behaves like J7's documented refresh route: rotates the token and kills the session on reuse. */
async function j7Auth() {
  const s = { valid: 'seed', n: 0, dead: false, down: false, requests: [] };
  const server = await serve((req) => {
    s.requests.push(req.headers);
    if (s.down) return { status: 503 };
    const sent = /__Host-j7_rt=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
    if (s.dead || sent !== s.valid) { s.dead = true; return { status: 401, json: { reason: 'reused' } }; }
    s.valid = `rt${++s.n}`;
    return { headers: { 'Set-Cookie': [`__Secure-j7_at=x; Path=/`, `__Host-j7_rt=${s.valid}; Path=/; HttpOnly`] }, json: { success: true, token: `jwt${s.n}`, expiresAt: Date.now() + 12 * HOUR } };
  });
  return Object.assign(s, server);
}

test('session: rotates safely, survives restarts, never refreshes twice at once', async (t) => {
  const auth = await j7Auth(); t.after(auth.close);
  const dataDir = await tmp();
  const make = (extra) => new J7Session({ coreUrl: auth.url, refreshToken: 'seed', dataDir, ...extra });
  const a = make();
  assert.deepEqual(await Promise.all([a.jwt(), a.jwt(), a.jwt()]), ['jwt1', 'jwt1', 'jwt1']);
  assert.equal(auth.requests[0].origin, 'https://j7tracker.io');
  assert.equal(auth.requests[0]['x-j7-auth'], '1');
  const file = path.join(dataDir, 'j7-session.json');
  assert.equal(JSON.parse(await readFile(file, 'utf8')).refreshToken, 'rt1');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal(await make().jwt(), 'jwt1', 'a restart reuses the saved JWT');
  assert.equal(await make().jwt({ force: true }), 'jwt2', 'a restart sends the newest token, not the seed');
  // The first process still holds rt1 in memory; it must pick up rt2 from disk.
  assert.equal(await a.jwt({ force: true }), 'jwt3');
  assert.equal(auth.dead, false);
});

test('session: keeps the current JWT through an outage, reports a dead login clearly', async (t) => {
  const auth = await j7Auth(); t.after(auth.close);
  const dataDir = await tmp();
  let now = Date.now();
  const s = new J7Session({ coreUrl: auth.url, refreshToken: 'seed', dataDir, now: () => now });
  await s.jwt();
  now += 11 * HOUR;
  auth.down = true;
  assert.equal(await s.jwt(), 'jwt1');
  auth.down = false; auth.dead = true;
  await assert.rejects(s.jwt(), J7LoginRequired);
  // The user logs in again and changes the setting: the saved, dead session is dropped.
  auth.dead = false; auth.valid = 'seed2';
  assert.match(await new J7Session({ coreUrl: auth.url, refreshToken: 'seed2', dataDir, now: () => now }).jwt(), /^jwt/);
});

test('feed: authenticates on every connect and delivers all kinds of posts', async (t) => {
  const server = http.createServer();
  const io = new Server(server);
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const hellos = [];
  let reject = false;
  io.use((socket, next) => (reject ? next(new Error('Invalid token')) : next()));
  io.on('connection', (s) => s.on('user_connected', (jwt) => {
    hellos.push([s.handshake.auth.token, jwt]);
    s.emit('initialTweets', [tweet('1', 'backlog')]);
    s.emit('tweet', tweet('2', 'live'));
    s.emit('tweet_update', tweet('2', 'live and longer'));
    s.emit('external_message', { id: 'ts1', source: 'external', platform: 'truthsocial', author: { handle: 'p' }, text: 'hi', isTruthSocial: true });
    s.emit('external_message', { id: 'w1', isWebhook: true, author: { handle: 'hook' } });
    s.emit('external_message', { id: 'patch', type: 'YOUTUBE_DELETION' });
    s.emit('done');
  }));
  let n = 0;
  const forced = [];
  const session = { jwt: async ({ force } = {}) => { if (force) { forced.push(1); n += 1; reject = false; } return `jwt${n}`; } };
  const feed = new J7Feed({ feedUrl: `http://127.0.0.1:${server.address().port}`, session, ioOptions: { reconnectionDelay: 20, reconnectionDelayMax: 40 } });
  t.after(() => { feed.stop(); io.close(); });
  const got = [];
  feed.on('post', (p, o) => got.push(`${p.id}${o.backlog ? '*' : ''}`));
  await feed.start();
  await once(feed.socket, 'done');
  assert.deepEqual(got, ['1*', '2', '2', 'ts1']);
  assert.deepEqual(hellos, [['jwt0', 'jwt0']]);

  // Dropped connection: comes back alone and says hello again.
  io.engine.clients && Object.values(io.engine.clients).forEach((c) => c.close());
  await once(feed.socket, 'done');
  assert.equal(hellos.length, 2);

  // Expired JWT: the server refuses us, so we get a new one and return.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  reject = true;
  feed.socket.disconnect().connect();
  await once(feed.socket, 'connect_error');
  t.mock.timers.tick(6000);
  t.mock.timers.reset();
  await once(feed.socket, 'done');
  assert.equal(forced.length, 1);
  assert.deepEqual(hellos.at(-1), ['jwt1', 'jwt1']);
});
