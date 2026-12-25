import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PostStore, contractAddresses, dropReason, mergeRaw, normalizePost } from '../src/posts.js';
import { tweet } from './helpers.js';

test('finds EVM and Solana addresses but not long words', () => {
  const evm = '0xA25B2aB5E74227445177479216626cCfFc42019A';
  const sol = '2qEHjDLDLbuBgRYvsxhc5D6uDWAivNFZGan56P1tpump';
  assert.deepEqual(contractAddresses(`buy ${evm} or ${sol} now`), [evm, sol]);
  assert.deepEqual(contractAddresses('Donaudampfschifffahrtsgesellschaftskapitan'), []);
});

test('a later, thinner copy of a post never erases what we have', () => {
  const full = tweet('1', 'hello', { media: { images: [{ url: 'a.jpg' }], videos: [] } });
  const merged = mergeRaw(full, { id: '1', text: '', media: { images: [], videos: [] }, quotedTweet: null, metrics: { likes: 3 } });
  assert.equal(merged.text, 'hello');
  assert.equal(merged.media.images.length, 1);
  assert.equal(merged.metrics.likes, 3);
});

test('normalizes X and non-X posts, including quotes and plain-string images', () => {
  const q = normalizePost(tweet('1', 'look', { quotedTweet: { handle: 'cnn', text: 'Squirrel seized', media: { images: [{ url: 'sq.jpg' }] } } }));
  assert.match(q.context, /Quoting @cnn: Squirrel seized/);
  assert.equal(q.image, 'sq.jpg');
  const s = normalizePost({ id: 'ig1', source: 'external', platform: 'instagram', createdAt: '2026-01-01T00:00:00Z', author: { handle: 'a' }, text: 'Tom &amp; Jerry &#128039;', media: { images: ['pic.jpg'], videos: [] } });
  assert.equal(s.text, 'Tom & Jerry 🐧');
  assert.equal(s.image, 'pic.jpg');
  assert.equal(s.platform, 'instagram');
});

test('drops noise for free, keeps short posts with a picture', () => {
  const drop = (t, extra) => dropReason(normalizePost(tweet('1', t, extra)), { muteHandles: new Set(['spam']) });
  assert.equal(drop('gm'), 'noise');
  assert.equal(drop('https://t.co/x'), 'empty');
  assert.equal(drop('Huge GIVEAWAY for my followers today'), 'promo');
  assert.equal(drop('A penguin walks alone', { createdAt: Date.now() - 3_600_000 }), 'old');
  assert.equal(drop('A penguin walks alone', { author: { handle: 'Spam' } }), 'muted');
  assert.equal(drop('gm', { media: { images: [{ url: 'x.jpg' }] } }), null);
  assert.equal(drop('A penguin walks alone'), null);
});

test('judges a post once, and once more only if it gained substance', () => {
  const s = new PostStore();
  assert.ok(s.accept(tweet('1', 'Peanut')));
  assert.equal(s.accept(tweet('1', 'Peanut', { metrics: { likes: 9 } })), null);
  assert.equal(s.accept(tweet('1', 'Peanut', { media: { images: [{ url: 'x.jpg' }] } })).image, 'x.jpg');
  assert.equal(s.accept(tweet('1', 'Peanut the squirrel was taken from his home today')), null, 'two judgements at most');
});
