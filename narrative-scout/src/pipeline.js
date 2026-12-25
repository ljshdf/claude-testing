import { tokenKey } from './chains.js';
import { storyAlert, tokenAlert } from './format.js';
import { BudgetExceeded } from './grok.js';
import { withMetadata } from './launches.js';
import { matchToken, rankTokens } from './match.js';
import { PostStore, dropReason } from './posts.js';
import { HOUR, MIN, log, norm, within } from './util.js';

const KEEP_SCORE = 45; // remember weaker stories: they can still be confirmed by spread or launches
const STORY_TTL = 3 * HOUR;
const PARALLEL = 6;
const SCAN_BUDGET_MS = 5000;

/** posts -> Grok -> stories -> matching tokens -> scans -> alerts */
export class Pipeline {
  constructor({ config, scorer, search, scanner, notifier, ledger, launches, now = Date.now }) {
    Object.assign(this, { config, scorer, search, scanner, notifier, ledger, launches, now });
    this.posts = new PostStore();
    this.stories = new Map();
    this.queue = [];
    this.running = 0;
    this.nextKey = 1;
    this.lastNotice = new Map();
    this.stats = { seen: 0, scored: 0, stories: 0, alerts: 0 };
  }

  start() {
    this.launches.on('launch', (t) => this.onLaunch(t));
    this.timer = setInterval(() => this.tick().catch((e) => log.error('Watch round failed:', e)), 30_000);
  }
  stop() { clearInterval(this.timer); }

  // ---- posts ---------------------------------------------------------------

  onPost(raw) {
    this.stats.seen += 1;
    const post = this.posts.accept(raw);
    if (!post) return;
    if (dropReason(post, { muteHandles: this.config.muteHandles, now: this.now() })) return;
    this.queue.push({ post, tries: 0 });
    if (this.queue.length > 300) this.queue.shift();
    this.#drain();
  }

  #drain() {
    while (this.running < PARALLEL && this.queue.length) {
      const job = this.queue.pop(); // newest first: speed matters more than completeness
      this.running += 1;
      this.#evaluate(job).catch((e) => log.error('Post failed:', e)).finally(() => { this.running -= 1; this.#drain(); });
    }
  }

  async #evaluate(job) {
    const { post } = job;
    let verdict;
    try {
      verdict = await this.scorer.score(post, this.#openStories());
      this.grokFailures = 0;
    } catch (e) {
      if (e instanceof BudgetExceeded) return this.#notice('budget', `${e.message}. Posts are being skipped until the hour rolls over. Raise MAX_GROK_CALLS_PER_HOUR to avoid this.`);
      log.warn('Grok failed:', e.message);
      this.grokFailures = (this.grokFailures ?? 0) + 1;
      if (e.status === 401 || e.status === 403 || this.grokFailures >= 5) this.#notice('grok', `Grok is failing, so no new stories are being judged: ${e.message}`);
      if (job.tries++ < 1 && !(e.status >= 400 && e.status < 429)) this.queue.push(job);
      return;
    }
    this.stats.scored += 1;
    log.info(`${String(verdict.score).padStart(3)} @${post.handle}: ${verdict.headline}`);
    const story = this.#fileUnderStory(post, verdict);
    if (story) await this.#maybeAlert(story);
  }

  #openStories() {
    return [...this.stories.values()].slice(-25);
  }

  // ---- stories -------------------------------------------------------------

  #fileUnderStory(post, v) {
    const known = this.stories.get(v.same_story_as) ?? this.#twin(v);
    if (known) {
      known.postIds.add(post.id);
      known.authors.add(post.handle.toLowerCase());
      known.base = Math.max(known.base, v.score);
      known.names = this.#union(known.names, v.names);
      known.tickers = this.#union(known.tickers, v.tickers);
      known.addresses = this.#union(known.addresses, post.addresses);
      return this.#rescore(known);
    }
    if (v.score < KEEP_SCORE || !(v.names.length || v.tickers.length || post.addresses.length)) return null;
    const story = {
      key: `s${this.nextKey++}`, headline: v.headline, narrative: v.narrative, why: v.why, risks: v.risks,
      category: v.category, base: v.score, score: v.score, names: v.names, tickers: v.tickers.map((t) => t.replace(/^\$/, '')),
      addresses: post.addresses, post, firstPostAt: post.createdAt, seenAt: this.now(),
      postIds: new Set([post.id]), authors: new Set([post.handle.toLowerCase()]),
      launches: 0, alerted: false, shown: new Set(), candidates: new Map(), tokenAlerts: 0, hasNewCoin: false,
      work: Promise.resolve(),
    };
    // Coins launched between the post and our verdict already count as confirmation.
    for (const t of this.launches.recent) this.#noteLaunch(story, t);
    this.stories.set(story.key, story);
    this.stats.stories += 1;
    return this.#rescore(story);
  }

  /** Two posts judged at the same moment cannot know about each other: compare names too. */
  #twin(v) {
    const mine = new Set([...v.names, ...v.tickers].map(norm).filter((x) => x.length >= 4));
    return [...this.stories.values()].find((s) => [...s.names, ...s.tickers].some((x) => mine.has(norm(x))));
  }

  #union(a, b) {
    const seen = new Set(a.map(norm));
    return [...a, ...b.filter((x) => !seen.has(norm(x)))].slice(0, 8);
  }

  /** Grok's score, plus up to 15 for other accounts posting it and up to 15 for coins launching on it. */
  #rescore(s) {
    s.score = Math.min(100, s.base + Math.min(15, 5 * (s.authors.size - 1)) + Math.min(15, 5 * s.launches));
    return s;
  }

  async #maybeAlert(story) {
    if (story.alerted || story.score < this.config.minScore) return;
    story.alerted = true;
    story.watchUntil = this.now() + this.config.watchMs;
    // Later coin alerts queue behind this one.
    story.work = this.#alertStory(story).catch((e) => log.error('Story alert failed:', e));
    await story.work;
  }

  async #alertStory(story) {
    let searchFailed = false;
    const [found, exact] = await Promise.all([
      this.search.find([...story.tickers, ...story.names]).catch((e) => { searchFailed = true; log.warn(e.message); return []; }),
      story.addresses.length ? this.search.byAddress(story.addresses).catch(() => []) : [],
    ]);
    const known = new Set([...found, ...exact].map((t) => t.key));
    const launched = [...story.candidates.values()].filter((t) => !known.has(t.key));
    const ranked = rankTokens([...found, ...exact, ...launched], story);
    // Best new coins first, then at most two older ones that already carry the name.
    const fresh = ranked.filter((t) => t.match.timing === 'new');
    const older = ranked.filter((t) => t.match.timing !== 'new').slice(0, 2);
    const picks = await this.#scanAll([...fresh.slice(0, 5 - older.length), ...older]);
    const order = { clean: 0, caution: 0, unknown: 0, danger: 1 };
    picks.sort((a, b) => order[a.scan.level] - order[b.scan.level]);

    for (const t of fresh) story.candidates.set(t.key, t);
    for (const t of picks) story.shown.add(t.key);
    story.hasNewCoin = picks.some((t) => t.match.timing === 'new' && t.scan.level !== 'danger');
    this.stats.alerts += 1;
    const html = storyAlert(story, picks, { now: this.now(), watchMinutes: Math.round(this.config.watchMs / MIN), searchFailed });
    await this.notifier.alert(html, { event: 'story', story, tokens: picks });
    for (const t of picks) await this.ledger.record('story', story, t);
  }

  #scanAll(tokens) {
    return Promise.all(tokens.map(async (t) => ({
      ...t, scan: await within(SCAN_BUDGET_MS, this.scanner.scan(t), { level: 'unknown', notes: ['scan timed out'], holders: null }),
    })));
  }

  // ---- hunting coins for open stories --------------------------------------

  #noteLaunch(story, token) {
    if (this.config.chains.length && !this.config.chains.includes(token.chain)) return false;
    if (token.createdAt < story.firstPostAt) return false;
    const match = matchToken(token, story);
    if (!match || match.fit < 50) return false;
    const key = tokenKey(token.chain, token.address);
    if (story.candidates.has(key)) return false;
    story.launches += 1;
    story.candidates.set(key, { ...token, key, match });
    if (story.candidates.size > 150) story.candidates.delete(story.candidates.keys().next().value);
    return true;
  }

  onLaunch(token) {
    for (const story of this.stories.values()) {
      if (!this.#noteLaunch(story, token)) continue;
      this.#rescore(story);
      if (!story.alerted) this.#maybeAlert(story).catch((e) => log.error(e));
      else if (this.now() < story.watchUntil) this.#consider(story, story.candidates.get(tokenKey(token.chain, token.address)));
    }
  }

  /** One coin at a time per story, so two simultaneous launches are not both "the first". */
  #consider(story, token) {
    story.work = story.work.then(() => this.#coinAlert(story, token)).catch((e) => log.error('Coin alert failed:', e));
    return story.work;
  }

  async #coinAlert(story, token) {
    if (story.shown.has(token.key) || story.tokenAlerts >= this.config.maxTokenAlerts) return;
    const reason = !story.hasNewCoin ? 'first' : (token.mcUsd ?? 0) >= this.config.tractionMcUsd ? 'traction' : null;
    if (!reason) return;
    const full = await withMetadata(token);
    const [t] = await this.#scanAll([{ ...full, match: matchToken(full, story) ?? token.match }]);
    if (t.scan.level === 'danger') {
      story.shown.add(t.key);
      return log.info(`Skipped $${t.symbol} ${t.address}: ${t.scan.notes.join(', ')}`);
    }
    story.shown.add(t.key);
    story.hasNewCoin = true;
    story.tokenAlerts += 1;
    this.stats.alerts += 1;
    await this.notifier.alert(tokenAlert(story, t, reason, this.now()), { event: 'coin', story, tokens: [t] });
    await this.ledger.record(reason, story, t);
  }

  /** Every 30s: look for coins on other chains and re-price the ones already found. */
  async tick() {
    const now = this.now();
    for (const [key, s] of this.stories) {
      if (now - s.seenAt > Math.max(STORY_TTL, this.config.watchMs)) this.stories.delete(key);
    }
    const watching = [...this.stories.values()].filter((s) => s.alerted && now < s.watchUntil && s.tokenAlerts < this.config.maxTokenAlerts);
    await Promise.all(watching.map((s) => this.#hunt(s).catch((e) => log.warn(`Hunt for "${s.headline}":`, e.message))));
  }

  async #hunt(story) {
    const waiting = [...story.candidates.values()].filter((t) => !story.shown.has(t.key)).slice(-60);
    const [found, repriced] = await Promise.all([
      this.search.find([...story.tickers, ...story.names], { background: true }),
      waiting.length ? this.search.refresh(waiting).catch(() => []) : [],
    ]);
    const market = new Map(repriced.map((t) => [t.key, t]));
    const merged = new Map(waiting.map((t) => {
      const m = market.get(t.key);
      return [t.key, m ? { ...t, mcUsd: m.mcUsd ?? t.mcUsd, priceUsd: m.priceUsd ?? t.priceUsd, liqUsd: m.liqUsd, curve: m.curve, vol1h: m.vol1h, vol24h: m.vol24h, change1h: m.change1h } : t];
    }));
    for (const t of found) merged.set(t.key, { ...merged.get(t.key), ...t });
    const ranked = rankTokens([...merged.values()], story).filter((t) => t.match.timing === 'new' && !story.shown.has(t.key));
    for (const t of ranked) {
      story.candidates.set(t.key, t);
      await this.#consider(story, t);
    }
  }

  #notice(kind, text) {
    if (this.now() - (this.lastNotice.get(kind) ?? -Infinity) < HOUR) return;
    this.lastNotice.set(kind, this.now());
    return this.notifier.status(text);
  }
}
