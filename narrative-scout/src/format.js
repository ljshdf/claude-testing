import { chainInfo } from './chains.js';
import { statusId } from './match.js';
import { HOUR } from './util.js';

export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const cut = (s, n) => { const c = [...String(s ?? '')]; return c.length > n ? `${c.slice(0, n - 1).join('')}…` : c.join(''); };
const link = (url, label) => `<a href="${esc(url)}">${esc(label)}</a>`;

export function usd(v) {
  if (v === null || v === undefined) return '?';
  for (const [size, unit] of [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']]) {
    if (v >= size) return `$${(v / size).toFixed(v / size < 10 ? 1 : 0)}${unit}`;
  }
  return `$${v.toFixed(v < 10 ? 2 : 0)}`;
}

export function ago(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return `${s}s`;
  if (s < 5400) return `${Math.round(s / 60)}m`;
  if (s < 129_600) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86_400)}d`;
}

const BADGE = { clean: '🟢 No red flags found', young: '🟢 No red flags yet, but too new to trust', caution: '🟡 Caution', danger: '🔴 DANGER', unknown: '⚪ Not scanned' };

export function tokenLinks(t) {
  const { goplus } = chainInfo(t.chain);
  const links = [];
  // Unknown chains keep their raw CAIP id, which has no DexScreener page.
  if (!t.chain.includes(':')) links.push(['Chart', `https://dexscreener.com/${t.chain}/${t.address}`]);
  if (t.onPump) links.push(['pump.fun', `https://pump.fun/coin/${t.address}`]);
  if (t.chain === 'solana') links.push(['RugCheck', `https://rugcheck.xyz/tokens/${t.address}`]);
  else if (goplus) links.push(['GoPlus', `https://gopluslabs.io/token-security/${goplus}/${t.address}`]);
  // Only X links. A coin's own website is set by its creator and is a common phishing trap.
  if (/^https:\/\/(x|twitter)\.com\//i.test(t.twitter ?? '')) links.push([statusId(t.twitter) ? "Coin's post" : "Coin's X", t.twitter]);
  return links;
}

function tokenBlock(t, now) {
  const timing = { new: '🆕 ', old: '♻️ older coin, ', recent: '', unknown: '' }[t.match.timing];
  const facts = [`MC ${usd(t.mcUsd)}`, t.liqUsd === null && t.curve ? 'on bonding curve' : `Liq ${usd(t.liqUsd)}`, `Vol 1h ${usd(t.vol1h)}`];
  if (t.change1h !== null) facts.push(`1h ${t.change1h > 0 ? '+' : ''}${Math.round(t.change1h)}%`);
  if (t.scan.holders) facts.push(`${t.scan.holders.toLocaleString('en-US')} holders`);
  return [
    `<b>$${esc(cut(t.symbol, 20))}</b> ${esc(cut(t.name, 40))} · ${esc(chainInfo(t.chain).label)} · ${timing}${t.createdAt ? `${ago(now - t.createdAt)} old` : 'age unknown'}`,
    facts.join(' · '),
    `Fit ${t.match.fit}: ${esc(t.match.reasons.join(', '))}`,
    `${BADGE[t.scan.level === 'clean' && !(now - t.createdAt > HOUR) ? 'young' : t.scan.level]}${t.scan.notes.length ? `: ${esc(cut(t.scan.notes.slice(0, 5).join(', '), 220))}` : ''}`,
    `<code>${esc(t.address)}</code>`,
    tokenLinks(t).map(([label, url]) => link(url, label)).join(' · '),
  ].join('\n');
}

const sourceLine = (post, now) => {
  const who = `@${cut(post.handle, 40)}${post.followers ? ` (${usd(post.followers).slice(1)} followers)` : ''}`;
  return `${post.url ? link(post.url, who) : esc(who)} · ${esc(post.platform)} · posted ${ago(now - post.createdAt)} ago`;
};

export function storyAlert(story, tokens, { now = Date.now(), watchMinutes, searchFailed = false }) {
  const spread = story.authors.size > 1 ? ` · ${story.authors.size} accounts` : '';
  return [
    `🚨 <b>${esc(cut(story.headline, 140))}</b>`,
    `Score ${story.score}/100 · ${esc(story.category)}${spread}`,
    '',
    esc(cut(story.narrative, 400)),
    `<b>Why:</b> ${esc(cut(story.why, 250))}`,
    `<b>Risk:</b> ${esc(cut(story.risks, 250))}`,
    '',
    sourceLine(story.post, now),
    `<i>${esc(cut(story.post.text, 280))}</i>`,
    '',
    ...(tokens.length
      ? tokens.map((t) => `${tokenBlock(t, now)}\n`)
      : [searchFailed
        ? '⚠️ Token search did not answer. Retrying in the background.'
        : `No matching coin yet. Watching for: ${esc([...story.tickers.map((t) => `$${t}`), ...story.names].slice(0, 6).join(', '))}`]),
    `Hunting new coins for this story for ${watchMinutes}m.`,
  ].join('\n');
}

export function tokenAlert(story, token, reason, now = Date.now()) {
  return [
    `🪙 <b>${reason === 'first' ? 'New coin' : 'Coin gaining traction'}</b> for: ${esc(cut(story.headline, 140))}`,
    '',
    tokenBlock(token, now),
    '',
    sourceLine(story.post, now),
  ].join('\n');
}

export const toPlain = (html) => html
  .replace(/<a href="([^"]*)">([^<]*)<\/a>/g, '$2 ($1)').replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
