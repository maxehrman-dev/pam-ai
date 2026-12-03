// GET /api/markets  live Kalshi odds for the candidates, in the same shape as data/markets.json.
// The server calls Kalshi, never the visitor's browser. Each instance refreshes at most every
// 10 minutes and the CDN caches responses for 15, so traffic spikes don't reach Kalshi.
// Kill switch: set BC_LIVE_MARKETS=off and the page falls back to the committed snapshot.
import { readFile } from 'node:fs/promises';
import { send, ipKey, memoryLimit } from './_lib/server.js';
import { buildSnapshot, fetchMarkets } from './_lib/kalshi.js';

const FRESH_MS = 10 * 60 * 1000;
let cached = null; // { at, body }
let inflight = null;

async function refresh() {
  const { candidates } = JSON.parse(await readFile(new URL('../data/candidates.json', import.meta.url), 'utf8'));
  const fetched = await fetchMarkets({ gapMs: 1000, retries: 2, timeoutMs: 6000, maxWaitMs: 3000 });
  const body = buildSnapshot(candidates, fetched, new Date().toISOString());
  cached = { at: Date.now(), body };
  return body;
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return send(res, 405, { error: 'Method not allowed.' });
  }
  if (String(process.env.BC_LIVE_MARKETS || 'on').toLowerCase() === 'off') {
    return send(res, 503, { error: 'Live odds are turned off.', code: 'disabled' });
  }
  if (!memoryLimit(`markets:${ipKey(req)}`, 30, 60 * 1000)) {
    return send(res, 429, { error: 'Too many requests. Wait a minute and try again.' });
  }
  let body = cached && Date.now() - cached.at < FRESH_MS ? cached.body : null;
  if (!body) {
    try {
      inflight = inflight || refresh().finally(() => { inflight = null; });
      body = await inflight;
    } catch (err) {
      console.error(`[ballot-compass] markets refresh failed: ${err.message}`);
      if (cached) body = cached.body; // serve the last good copy rather than nothing
      else return send(res, 502, { error: 'Odds are unavailable right now.' });
    }
  }
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=900, stale-while-revalidate=3600');
  res.end(req.method === 'HEAD' ? '' : JSON.stringify(body));
}
