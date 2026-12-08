import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeName, buildSnapshot } from '../scripts/fetch-markets.mjs';
import { parseFeed } from '../api/_lib/news.js';

test('market names normalize across punctuation and accents', () => {
  assert.equal(normalizeName('J.B. Pritzker'), normalizeName('JB Pritzker'));
  assert.equal(normalizeName('Alexandria Ocasio-Cortez'), 'alexandria ocasiocortez');
  assert.equal(normalizeName('Rubén  Gallego'), 'ruben gallego');
});

test('snapshot matches candidates, splits nomination vs presidency, lists uncovered names', () => {
  const candidates = [{ id: 'a', name: 'Ann Able' }, { id: 'b', name: 'B.C. Doe', market_name: 'Bee Doe' }];
  const ev = (t, s) => ({ event_ticker: t, series_ticker: s, title: t });
  const mk = (name, last, status = 'active') => ({ ticker: `T-${name}`, yes_sub_title: name, last_price_dollars: String(last), yes_bid_dollars: '0.1', yes_ask_dollars: '0.2', status });
  const snap = buildSnapshot(candidates, {
    nomination_republican: { event: ev('R-28', 'KXR'), markets: [mk('Ann Able', 0.3), mk('Zed Other', 0.05), mk('Tiny Other', 0.005)] },
    presidency: { event: ev('P-28', 'KXP'), markets: [mk('Ann Able', 0.12), mk('Bee Doe', 0.04), mk('Closed Person', 0.5, 'settled')] },
  }, '2026-11-23T00:00:00Z');
  assert.equal(snap.candidates.a.nomination.last, 0.3);
  assert.equal(snap.candidates.a.presidency.last, 0.12);
  assert.equal(snap.candidates.b.presidency.last, 0.04);
  assert.deepEqual(snap.uncovered.map((u) => u.name), ['Zed Other']);
  assert.equal(snap.events.presidency.url, 'https://kalshi.com/markets/kxp');
});

test('run markets fill a separate field, keep the prior-day price, and stay out of uncovered', () => {
  const candidates = [{ id: 'a', name: 'Ann Able' }];
  const ev = (t, s) => ({ event_ticker: t, series_ticker: s, title: t });
  const mk = (name, last, prev) => ({ ticker: `T-${name}`, yes_sub_title: name, last_price_dollars: String(last), previous_price_dollars: String(prev), status: 'active' });
  const snap = buildSnapshot(candidates, {
    nomination_democratic: { event: ev('D-28', 'KXD'), markets: [mk('Ann Able', 0.2, 0.25)] },
    run_democratic: { event: ev('DRUN-28', 'KXDRUN'), markets: [mk('Ann Able', 0.9, 0.7), mk('Zed Other', 0.5, 0.5)] },
  }, '2026-12-08T00:00:00Z');
  assert.equal(snap.candidates.a.nomination.last, 0.2);
  assert.equal(snap.candidates.a.nomination.prev, 0.25);
  assert.equal(snap.candidates.a.run.last, 0.9);
  assert.equal(snap.candidates.a.run.prev, 0.7);
  assert.deepEqual(snap.uncovered, []);
});

test('news feed parsing keeps headline, outlet, link and date only', () => {
  const xml = `<rss><channel>
    <item><title>Rival &amp; friend clash - The Paper</title><link>https://news.example/1</link><pubDate>Mon, 07 Dec 2026 20:00:27 GMT</pubDate><description>&lt;a&gt;body text&lt;/a&gt;</description><source url="https://paper.example">The Paper</source></item>
    <item><title>Rival &amp; friend clash - Other Wire</title><link>https://news.example/2</link><pubDate>Mon, 07 Dec 2026 21:00:00 GMT</pubDate><source url="https://wire.example">Other Wire</source></item>
    <item><title>No safe link</title><link>javascript:alert(1)</link></item>
    <item><title>Second story</title><link>https://news.example/3</link><pubDate>garbage</pubDate></item>
  </channel></rss>`;
  assert.deepEqual(parseFeed(xml), [
    { title: 'Rival & friend clash', source: 'The Paper', url: 'https://news.example/1', published: '2026-12-07T20:00:27.000Z' },
    { title: 'Second story', source: null, url: 'https://news.example/3', published: null },
  ]);
  assert.equal(parseFeed(xml, 1).length, 1);
});

test('committed news snapshot is well formed', () => {
  const data = JSON.parse(readFileSync(new URL('../data/news.json', import.meta.url)));
  assert.ok(!Number.isNaN(Date.parse(data.fetched_at)));
  assert.ok(data.items.length > 0);
  for (const i of data.items) {
    assert.ok(i.title && i.source);
    assert.match(i.url, /^https:\/\//);
    assert.ok(!Number.isNaN(Date.parse(i.published)));
  }
});

test('committed snapshot only references known candidates', () => {
  const data = JSON.parse(readFileSync(new URL('../data/candidates.json', import.meta.url)));
  const markets = JSON.parse(readFileSync(new URL('../data/markets.json', import.meta.url)));
  const ids = new Set(data.candidates.map((c) => c.id));
  assert.ok(!Number.isNaN(Date.parse(markets.fetched_at)));
  for (const [id, entry] of Object.entries(markets.candidates)) {
    assert.ok(ids.has(id), id);
    for (const e of Object.values(entry)) assert.ok(e.last === null || (e.last >= 0 && e.last <= 1), id);
  }
  for (const c of data.candidates) {
    assert.ok(c.links && 'official_url' in c.links && 'campaign_url' in c.links, `${c.id} links`);
    if (c.links.official_url) assert.match(c.links.official_url, /^https:\/\//);
  }
});
