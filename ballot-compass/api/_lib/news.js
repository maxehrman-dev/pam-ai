// Recent 2028 presidential race headlines from Google News search (RSS). Only the headline,
// outlet, link and date are kept; no article text. Shared by api/news.js and scripts/fetch-news.mjs.

export const FEED_URL = 'https://news.google.com/rss/search?q=2028+presidential+election+when:7d&hl=en-US&gl=US&ceid=US:en';
export const MAX_ITEMS = 8;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decode(text) {
  return String(text || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      if (e[0] === '#') {
        const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
        return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function tag(xml, name) {
  const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? decode(m[1]) : '';
}

/** Parse an RSS feed into [{ title, source, url, published }], deduplicated, at most MAX_ITEMS. */
export function parseFeed(xml, max = MAX_ITEMS) {
  const items = [];
  const seen = new Set();
  for (const [, body] of String(xml).matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const source = tag(body, 'source');
    let title = tag(body, 'title');
    if (source && title.endsWith(` - ${source}`)) title = title.slice(0, -(source.length + 3)).trim();
    const url = tag(body, 'link');
    const date = new Date(tag(body, 'pubDate'));
    if (!title || !/^https:\/\//.test(url)) continue;
    const key = title.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ title, source: source || null, url, published: Number.isNaN(date.getTime()) ? null : date.toISOString() });
    if (items.length >= max) break;
  }
  return items;
}

export async function fetchNews({ timeoutMs = 6000 } = {}) {
  const res = await fetch(FEED_URL, {
    headers: { accept: 'application/rss+xml, application/xml', 'user-agent': 'ballot-compass/0.1' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`News feed ${res.status}`);
  const items = parseFeed(await res.text());
  if (!items.length) throw new Error('News feed had no items');
  return { source: 'Google News', fetched_at: new Date().toISOString(), items };
}
