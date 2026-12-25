import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { HOUR } from './util.js';

/** The J7 login is dead; only a fresh login by the user fixes it. */
export class J7LoginRequired extends Error {}

const seedId = (t) => createHash('sha256').update(t).digest('hex').slice(0, 16);

/**
 * Keeps a J7 session alive. J7 rotates the refresh token on every refresh and kills the
 * session if a retired one is sent again, so the newest token is written to disk before
 * anything else happens and refreshes never run in parallel.
 */
export class J7Session {
  constructor({ coreUrl, refreshToken, dataDir, now = Date.now }) {
    this.coreUrl = coreUrl;
    this.seed = refreshToken;
    this.file = path.join(dataDir, 'j7-session.json');
    this.now = now;
    this.state = null;
    this.inFlight = null;
  }

  async #load() {
    if (this.state) return;
    let saved = null;
    try {
      saved = JSON.parse(await readFile(this.file, 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') throw new Error(`Cannot read ${this.file}: ${e.message}`);
    }
    // A different seed in the settings means the user logged in again: prefer it.
    this.state = saved && (!this.seed || saved.seedId === seedId(this.seed))
      ? saved
      : { seedId: seedId(this.seed), refreshToken: this.seed, jwt: null, expiresAt: 0 };
  }

  async #save() {
    await mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(this.state), { mode: 0o600 });
    await rename(tmp, this.file);
  }

  /** A JWT with at least two hours left, refreshing only when needed. */
  async jwt({ force = false } = {}) {
    await this.#load();
    const left = this.state.expiresAt - this.now();
    if (!force && this.state.jwt && left > 2 * HOUR) return this.state.jwt;
    this.inFlight ??= this.#renew(force).finally(() => { this.inFlight = null; });
    try {
      return await this.inFlight;
    } catch (e) {
      // Temporary trouble: the current JWT is still good, keep using it.
      if (!force && !(e instanceof J7LoginRequired) && this.state.jwt && left > 0) return this.state.jwt;
      throw e;
    }
  }

  /** Another process (npm run check) may have rotated the token since we read it. */
  async #renew(force) {
    const before = this.state.jwt;
    this.state = null;
    await this.#load();
    if (!force && this.state.jwt !== before && this.state.expiresAt - this.now() > 2 * HOUR) return this.state.jwt;
    return this.#refresh();
  }

  async #refresh() {
    const res = await fetch(`${this.coreUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: 'https://j7tracker.io',
        'X-J7-Auth': '1',
        Cookie: `__Host-j7_rt=${this.state.refreshToken}`,
      },
      signal: AbortSignal.timeout(15_000),
    });
    const rotated = res.headers.getSetCookie()
      .map((c) => /^__Host-j7_rt=([^;]+)/.exec(c)?.[1]).find(Boolean);
    if (rotated) {
      this.state.refreshToken = rotated;
      await this.#save();
    }
    const body = await res.json().catch(() => ({}));
    if (res.status === 401) {
      throw new J7LoginRequired(`J7 login ended (${body.reason ?? 'unauthorized'}). Log in again and update J7_REFRESH_TOKEN.`);
    }
    if (!res.ok || !body.token) throw new Error(`J7 refresh failed: ${res.status} ${body.error ?? ''}`.trim());
    this.state.jwt = body.token;
    this.state.expiresAt = body.expiresAt;
    await this.#save();
    return body.token;
  }
}
