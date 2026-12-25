import http from 'node:http';

/** Local HTTP server. handler(req, body) -> {status, headers, json}. */
export async function serve(handler) {
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const r = await handler(req, body);
    res.writeHead(r.status ?? 200, { 'Content-Type': 'application/json', ...r.headers });
    res.end(JSON.stringify(r.json ?? {}));
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((ok) => { server.closeAllConnections(); server.close(ok); }) };
}

export const tweet = (id, text, extra = {}) => ({
  id, createdAt: Date.now(), type: 'TWEET', text, author: { handle: 'zoo', name: 'Zoo', followersCount: 9000 },
  media: { images: [], videos: [] }, quotedTweet: null, replyTo: null, tweetUrl: `https://x.com/zoo/status/${id}`, ...extra,
});

export const token = (over = {}) => {
  const t = {
    chain: 'solana', address: 'Mint1111111111111111111111111111111111111', symbol: 'PUNCH', name: 'Punch', mcUsd: 5000, priceUsd: 0.000005,
    liqUsd: null, curve: true, vol1h: 100, vol24h: 100, change1h: null, twitter: null, createdAt: Date.now(), onPump: true, source: 'pump.fun', ...over,
  };
  return { ...t, key: `${t.chain}:${t.address.startsWith('0x') ? t.address.toLowerCase() : t.address}` };
};
