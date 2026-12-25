const list = (v) => (v ?? '').split(',').map((s) => s.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);

function num(env, key, fallback) {
  const raw = env[key];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${key} must be a non-negative number, got "${raw}"`);
  return n;
}

export function loadConfig(env = process.env) {
  return {
    j7: {
      feedUrl: env.J7_FEED_URL || 'https://nyc.j7tracker.io',
      coreUrl: env.J7_CORE_URL || 'https://core.j7tracker.io',
      refreshToken: env.J7_REFRESH_TOKEN || '',
    },
    grok: {
      apiKey: env.XAI_API_KEY || '',
      baseUrl: env.GROK_BASE_URL || 'https://api.grok.com/v1',
      model: env.GROK_MODEL || 'grok-4.20-0309-non-reasoning',
      maxCallsPerHour: num(env, 'MAX_GROK_CALLS_PER_HOUR', 600),
    },
    telegram: { token: env.TELEGRAM_BOT_TOKEN || '', chatId: env.TELEGRAM_CHAT_ID || '', apiUrl: env.TELEGRAM_API_URL || 'https://api.telegram.org' },
    grokBot: { url: env.GROKBOT_WEBHOOK_URL || '', key: env.GROKBOT_WEBHOOK_KEY || '' },
    minScore: num(env, 'MIN_SCORE', 70),
    watchMs: num(env, 'WATCH_MINUTES', 60) * 60_000,
    tractionMcUsd: num(env, 'TRACTION_MC_USD', 30_000),
    maxTokenAlerts: num(env, 'MAX_TOKEN_ALERTS_PER_STORY', 5),
    chains: list(env.CHAINS),
    muteHandles: new Set(list(env.MUTE_HANDLES)),
    dataDir: env.DATA_DIR || './data',
  };
}

/** Names of required settings that are missing for the live service. */
export function missingSettings(c) {
  const missing = [];
  if (!c.j7.refreshToken) missing.push('J7_REFRESH_TOKEN');
  if (!c.grok.apiKey) missing.push('XAI_API_KEY');
  if (!c.telegram.token) missing.push('TELEGRAM_BOT_TOKEN');
  if (!c.telegram.chatId) missing.push('TELEGRAM_CHAT_ID');
  return missing;
}
