import { HOUR, MIN, norm, words } from './util.js';

const OLD_TOKEN_MIN_LIQ = 5000;

export const statusId = (url) => /(?:x|twitter)\.com\/[^/]+\/status\/(\d+)/i.exec(url ?? '')?.[1] ?? null;

/**
 * A big market cap that is only on paper: almost no pool behind it, or a "deep" pool that
 * nobody trades (the creator parks the coin's own supply there). Copycats of any famous
 * ticker are full of these. Real coins turn over several percent of their pool a day.
 */
export const fakeMarketCap = (t) => t.mcUsd > 1e6 && t.liqUsd !== null
  && (t.liqUsd < t.mcUsd / 2000 || (t.vol24h ?? 0) < t.liqUsd * 0.01);

/**
 * How well a token fits a story, 0-100, with the reasons in words; null if it does not.
 * timing: new (created around or after the post), recent (up to 2 days before), old.
 */
export function matchToken(token, story) {
  const reasons = [];
  let fit = 0;
  let exact = false;
  const sym = norm(token.symbol);
  const name = norm(token.name);
  const tickers = story.tickers.map(norm);
  const names = story.names.map(norm);

  if (story.addresses?.some((a) => a.toLowerCase() === token.address.toLowerCase())) {
    fit += 60; exact = true; reasons.push('contract address is in the post');
  }
  const linked = statusId(token.twitter);
  if (linked && story.postIds.has(linked)) {
    fit += 60; exact = true; reasons.push('links this exact post');
  }
  if (sym && (tickers.includes(sym) || names.includes(sym))) {
    fit += 35; exact = true; reasons.push('ticker match');
  }
  if (name && (names.includes(name) || tickers.includes(name))) {
    fit += 35; exact = true; reasons.push('name match');
  } else {
    const have = new Set(words(`${token.name} ${token.symbol}`));
    const partial = story.names.find((x) => {
      const w = words(x);
      return norm(x).length >= 4 && w.length && w.every((y) => have.has(y));
    });
    if (partial) { fit += 20; reasons.push(`name contains "${partial}"`); }
  }
  if (!fit) return null;

  let timing = 'old';
  if (token.createdAt === null) timing = 'unknown';
  else if (token.createdAt >= story.firstPostAt - 10 * MIN) { timing = 'new'; fit += 20; }
  else if (token.createdAt >= story.firstPostAt - 48 * HOUR) { timing = 'recent'; fit += 10; }

  // Every ticker has a graveyard of dead older coins. Keep only exact ones that still trade.
  if (timing !== 'new' && !reasons.some((r) => /post/.test(r))) {
    if (!exact || (token.liqUsd ?? 0) < OLD_TOKEN_MIN_LIQ || fakeMarketCap(token)) return null;
  }
  fit = Math.min(100, fit);
  return fit >= 35 ? { fit, timing, reasons } : null;
}

const traction = (t) => 4 * Math.log10(1 + (t.liqUsd ?? 0)) + 4 * Math.log10(1 + (t.vol24h ?? 0)) + 4 * Math.log10(1 + (t.vol1h ?? 0));

/** Matches, best first: fit plus real money moving, fake market caps last. */
export function rankTokens(tokens, story) {
  return tokens
    .map((t) => ({ ...t, match: matchToken(t, story) }))
    .filter((t) => t.match)
    .map((t) => ({ ...t, rank: t.match.fit + traction(t) - (fakeMarketCap(t) ? 100 : 0) }))
    .sort((a, b) => b.rank - a.rank);
}
