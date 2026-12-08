// GET /api/news  recent 2028 race headlines, in the same shape as data/news.json.
// The server reads the feed, never the visitor's browser. Each instance refreshes at most every
// 30 minutes and the CDN caches responses for 30, so traffic spikes don't reach the feed.
// Kill switch: set BC_LIVE_NEWS=off and the page falls back to the committed snapshot.
import { send, ipKey, memoryLimit } from './_lib/server.js';
import { fetchNews } from './_lib/news.js';

const FRESH_MS = 30 * 60 * 1000;
let cached = null; // { at, body }
let inflight = null;

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return send(res, 405, { error: 'Method not allowed.' });
  }
  if (String(process.env.BC_LIVE_NEWS || 'on').toLowerCase() === 'off') {
    return send(res, 503, { error: 'Live news is turned off.', code: 'disabled' });
  }
  if (!memoryLimit(`news:${ipKey(req)}`, 30, 60 * 1000)) {
    return send(res, 429, { error: 'Too many requests. Wait a minute and try again.' });
  }
  let body = cached && Date.now() - cached.at < FRESH_MS ? cached.body : null;
  if (!body) {
    try {
      inflight = inflight || fetchNews().then((b) => { cached = { at: Date.now(), body: b }; return b; }).finally(() => { inflight = null; });
      body = await inflight;
    } catch (err) {
      console.error(`[ballot-compass] news refresh failed: ${err.message}`);
      if (cached) body = cached.body;
      else return send(res, 502, { error: 'News is unavailable right now.' });
    }
  }
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=1800, stale-while-revalidate=3600');
  res.end(req.method === 'HEAD' ? '' : JSON.stringify(body));
}
