// Kalshi's public, read-only 2028 presidential markets. No API key is used or needed.
// Shared by the live route (api/markets.js) and the snapshot script (scripts/fetch-markets.mjs).

const API = 'https://api.elections.kalshi.com/trade-api/v2';

export const EVENTS = {
  nomination_republican: { ticker: 'KXPRESNOMR-28', series: 'KXPRESNOMR', title: '2028 Republican presidential nominee' },
  nomination_democratic: { ticker: 'KXPRESNOMD-28', series: 'KXPRESNOMD', title: '2028 Democratic presidential nominee' },
  presidency: { ticker: 'KXPRESPERSON-28', series: 'KXPRESPERSON', title: '2028 U.S. Presidential Election winner?' },
  // Will they announce a campaign before Jan 1, 2028?
  run_democratic: { ticker: 'KX2028DRUN-28', series: 'KX2028DRUN', title: 'Who will run for the 2028 Democratic nomination?' },
  run_republican: { ticker: 'KX2028RRUN-28', series: 'KX2028RRUN', title: 'Who will run for the 2028 Republican nomination?' },
};
const FIELD = { presidency: 'presidency', run_democratic: 'run', run_republican: 'run' }; // the rest: 'nomination'
// Names traded on Kalshi but not covered by Ballot Compass are listed when priced at or above this.
export const UNCOVERED_MIN = 0.01;

export function normalizeName(name) {
  return String(name || '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();
}

function price(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(path, { retries, timeoutMs, maxWaitMs }) {
  for (let attempt = 0; ; attempt += 1) {
    const res = await fetch(`${API}${path}`, {
      headers: { accept: 'application/json', 'user-agent': 'ballot-compass/0.1' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 429 && attempt < retries) {
      const reset = (Number(res.headers.get('x-ratelimit-reset')) || 0) * 1000;
      await sleep(Math.min(Math.max(reset, 2 ** (attempt + 1) * 1000), maxWaitMs));
      continue;
    }
    if (!res.ok) throw new Error(`Kalshi API ${res.status}`);
    return res.json();
  }
}

/** Fetch every market in the events. One call per event, spaced out to respect Kalshi's limits. */
export async function fetchMarkets({ gapMs = 1500, retries = 8, timeoutMs = 15000, maxWaitMs = 30000 } = {}) {
  const fetched = {};
  for (const [key, ev] of Object.entries(EVENTS)) {
    const markets = [];
    let cursor = '';
    do {
      if (gapMs) await sleep(gapMs);
      const page = await getJson(`/markets?event_ticker=${encodeURIComponent(ev.ticker)}&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { retries, timeoutMs, maxWaitMs });
      markets.push(...(page.markets || []));
      cursor = page.cursor || '';
    } while (cursor);
    fetched[key] = { event: { event_ticker: ev.ticker, series_ticker: ev.series, title: ev.title }, markets };
  }
  return fetched;
}

export function buildSnapshot(candidates, fetched, fetchedAt) {
  const byName = new Map(candidates.map((c) => [normalizeName(c.market_name || c.name), c.id]));
  const out = {
    source: 'Kalshi',
    source_url: 'https://kalshi.com',
    fetched_at: fetchedAt,
    note: 'Odds are the last traded price of a $1 contract, read as a percentage chance. They show what traders expect; they are not polls, endorsements or Ballot Compass forecasts, and never enter alignment scores.',
    events: {},
    candidates: {},
    uncovered: [],
  };
  for (const [key, { event, markets }] of Object.entries(fetched)) {
    out.events[key] = {
      ticker: event.event_ticker,
      title: event.title,
      url: `https://kalshi.com/markets/${String(event.series_ticker).toLowerCase()}`,
    };
    for (const m of markets) {
      if (m.status && !['active', 'open'].includes(m.status)) continue;
      const entry = {
        market_ticker: m.ticker,
        last: price(m.last_price_dollars),
        bid: price(m.yes_bid_dollars),
        ask: price(m.yes_ask_dollars),
        prev: price(m.previous_price_dollars), // last price a day earlier, for the movers list
      };
      const id = byName.get(normalizeName(m.yes_sub_title));
      if (id) {
        out.candidates[id] = out.candidates[id] || {};
        // Each candidate is only in their own party's nomination and run markets.
        out.candidates[id][FIELD[key] || 'nomination'] = entry;
      } else if (!FIELD[key]?.startsWith('run') && entry.last !== null && entry.last >= UNCOVERED_MIN) {
        out.uncovered.push({ name: m.yes_sub_title, market: key, last: entry.last });
      }
    }
  }
  out.uncovered.sort((a, b) => b.last - a.last || a.name.localeCompare(b.name));
  return out;
}
