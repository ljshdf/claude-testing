import { EventEmitter } from 'node:events';
import { io } from 'socket.io-client';
import { J7LoginRequired } from './j7-auth.js';
import { HOUR, MIN, log } from './util.js';

const QUIET_MS = 10 * MIN;

/**
 * J7Tracker feed. Emits:
 *   post(rawItem, {backlog})  every X or social post, including fuller copies of earlier ones
 *   trouble(message)          the feed needs attention (dead login, silent for 10 minutes)
 *   recovered()               posts are flowing again after trouble
 */
export class J7Feed extends EventEmitter {
  constructor({ feedUrl, session, ioOptions = {} }) {
    super();
    this.feedUrl = feedUrl;
    this.session = session;
    this.ioOptions = ioOptions;
    this.lastPostAt = Date.now();
    this.troubled = false;
    this.retries = 0;
  }

  async start() {
    this.jwt = await this.session.jwt();
    this.socket = io(this.feedUrl, {
      transports: ['websocket'],
      auth: (cb) => cb({ token: this.jwt }),
      ...this.ioOptions,
    });
    const s = this.socket;
    s.on('connect', () => {
      log.info('J7 connected');
      s.emit('user_connected', this.jwt); // required on every connect, or nothing arrives
    });
    s.on('disconnect', (reason) => {
      log.warn('J7 disconnected:', reason);
      // Socket.IO reconnects by itself except when the server hung up on us.
      if (reason === 'io server disconnect') this.#retry(false);
    });
    s.on('connect_error', (e) => {
      if (!s.active) this.#rejected(e.message); // refused by the server, no automatic retry
      else log.warn('J7 connection problem, retrying:', e.message);
    });
    s.on('auth_error', (e) => this.#rejected(e?.error ?? 'unknown'));
    s.on('initialTweets', (items) => { for (const it of items ?? []) this.#post(it, true); });
    s.on('tweet', (t) => this.#post(t));
    s.on('tweet_update', (t) => this.#post(t));
    s.on('external_message', (m) => { if (m?.author && !m.isWebhook) this.#post(m); });
    s.on('status', (st) => { if (st?.connected === false) log.warn('J7 reports its X source is down'); });

    // Keep a fresh JWT ready for the next reconnect, and notice a silent feed.
    this.timers = [
      setInterval(() => this.session.jwt().then((j) => { this.jwt = j; }, (e) => this.#jwtFailed(e)), HOUR),
      setInterval(() => {
        const quiet = Date.now() - this.lastPostAt;
        if (quiet > QUIET_MS) this.#trouble(`No posts from J7 for ${Math.round(quiet / MIN)} minutes. You are not covered until this recovers.`);
      }, MIN),
    ];
  }

  #post(item, backlog = false) {
    if (!item?.id) return;
    this.lastPostAt = Date.now();
    this.retries = 0;
    if (this.troubled) { this.troubled = false; this.emit('recovered'); }
    this.emit('post', item, { backlog });
  }

  #trouble(message) {
    if (this.troubled) return;
    this.troubled = true;
    log.error(message);
    this.emit('trouble', message);
  }

  #jwtFailed(e) {
    if (e instanceof J7LoginRequired) this.#trouble(e.message);
    else log.warn('J7 token refresh failed, will retry:', e.message);
  }

  #rejected(message) {
    log.warn('J7 refused the connection:', message);
    if (/disabled|unknown user/i.test(message)) return this.#trouble(`J7 refused this account: ${message}`);
    this.#retry(/invalid/i.test(message));
  }

  /** Reconnect after 5s, 10s, 20s ... up to 5 minutes, so a refusal never becomes a hammer. */
  #retry(renewJwt) {
    if (this.retryTimer || this.stopped) return;
    const wait = Math.min(5 * MIN, 5000 * 2 ** this.retries++);
    this.retryTimer = setTimeout(async () => {
      this.retryTimer = null;
      try {
        if (renewJwt) this.jwt = await this.session.jwt({ force: true });
        this.socket.disconnect().connect();
      } catch (e) {
        this.#jwtFailed(e);
        if (!(e instanceof J7LoginRequired)) this.#retry(renewJwt);
      }
    }, wait);
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    for (const t of this.timers ?? []) clearInterval(t);
    this.socket?.disconnect();
  }
}
