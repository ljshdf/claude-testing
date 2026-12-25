import { MIN, words } from './util.js';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s) => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => {
  if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
  const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
});

const EVM_CA = /\b0x[a-fA-F0-9]{40}\b/g;
const SOL_CA = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g;
export function contractAddresses(text) {
  const t = String(text ?? '');
  // Require mixed character classes so long ordinary words are not read as Solana addresses.
  const sol = (t.match(SOL_CA) ?? []).filter((s) => /\d/.test(s) && /[a-z]/.test(s) && /[A-Z]/.test(s));
  return [...new Set([...(t.match(EVM_CA) ?? []), ...sol])];
}

const imageUrl = (m) => (typeof m === 'string' ? m : m?.url);
const firstImage = (media) => imageUrl(media?.images?.[0]) ?? media?.videos?.[0]?.thumbnail ?? media?.videos?.[0]?.poster ?? null;

/** J7 Tweet or SocialPost -> the one post shape the rest of the app uses. */
export function normalizePost(raw) {
  const external = raw.source === 'external';
  const text = external ? decode(raw.text ?? '') : raw.text ?? '';
  const quoted = raw.quotedTweet ?? raw.replyTo ?? raw.retweetedQuote;
  const context = [
    raw.isRetweet && raw.originalAuthor ? `Retweet of @${raw.originalAuthor.handle}` : '',
    quoted?.text ? `${raw.isReply ? 'In reply to' : 'Quoting'} @${quoted.handle ?? quoted.author?.handle ?? '?'}: ${quoted.text}` : '',
    raw.card?.title ? `Link card: ${raw.card.title}. ${raw.card.description ?? ''}` : '',
    raw.article?.title ? `Article: ${raw.article.title}. ${raw.article.description ?? ''}` : '',
    raw.translation?.text ? `Translation: ${raw.translation.text}` : '',
  ].filter(Boolean).join('\n');
  const created = new Date(raw.createdAt).getTime();
  return {
    id: String(raw.id),
    platform: external ? raw.platform ?? 'social' : 'x',
    handle: raw.author?.handle ?? '',
    name: raw.author?.name ?? '',
    followers: raw.author?.followersCount ?? null,
    text,
    context,
    image: firstImage(raw.media) ?? firstImage(raw.originalMedia) ?? firstImage(quoted?.media),
    url: raw.tweetUrl ?? null,
    createdAt: Number.isFinite(created) ? created : Date.now(),
    isReply: Boolean(raw.isReply && !raw.isSelfReply),
    addresses: [...new Set([raw.contractAddress, ...(raw.extraContractAddresses ?? []), ...contractAddresses(`${text}\n${context}`)].filter(Boolean))],
  };
}

const empty = (v) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)
  || (typeof v === 'object' && !Array.isArray(v) && Object.values(v).every(empty));

/** J7 re-sends a post as it fills in, and a later copy can hold less: never lose a field. */
export function mergeRaw(old, next) {
  const out = { ...old };
  for (const [k, v] of Object.entries(next)) if (!empty(v) || !(k in out)) out[k] = v;
  return out;
}

const NOISE = /^(gm|gn|good morning|good night|lol|lmao|yes|no|ok|thanks|thank you)[\s!.]*$/i;
const PROMO = /\b(giveaway|airdrop is live|claim (your|now)|use code|link in bio|whitelist|presale)\b/i;

/** Free checks before paying for a Grok call. Returns a reason to drop the post, or null. */
export function dropReason(post, { muteHandles = new Set(), now = Date.now() } = {}) {
  if (muteHandles.has(post.handle.toLowerCase())) return 'muted';
  if (now - post.createdAt > 15 * MIN) return 'old';
  const body = post.text.replace(/https?:\/\/\S+/g, '').trim();
  const hasContext = Boolean(post.image || post.context);
  if (!body && !hasContext) return 'empty';
  if (NOISE.test(body) && !hasContext) return 'noise';
  if (words(body).length < 3 && !hasContext && !post.addresses.length) return 'too short';
  if (PROMO.test(body)) return 'promo';
  return null;
}

/** Remembers posts so each is judged once, plus once more if a fuller copy adds substance. */
export class PostStore {
  constructor(max = 5000) { this.max = max; this.items = new Map(); }

  /** Returns the post to evaluate, or null when there is nothing new to judge. */
  accept(raw) {
    const id = String(raw.id);
    const seen = this.items.get(id);
    const merged = seen ? mergeRaw(seen.raw, raw) : raw;
    const post = normalizePost(merged);
    if (!seen) {
      this.items.set(id, { raw: merged, judged: post, times: 1 });
      if (this.items.size > this.max) this.items.delete(this.items.keys().next().value);
      return post;
    }
    seen.raw = merged;
    const was = seen.judged;
    const richer = (post.image && !was.image)
      || post.text.length + post.context.length > was.text.length + was.context.length + 20
      || post.addresses.length > was.addresses.length;
    if (!richer || seen.times >= 2) return null;
    seen.judged = post;
    seen.times += 1;
    return post;
  }
}
