#!/usr/bin/env node
// Save Kalshi's 2028 presidential markets to data/markets.json.
//
// The site normally shows live odds from /api/markets (refreshed every 15 minutes on the server).
// This snapshot is the fallback when that route is off or Kalshi is unreachable, and the copy used
// when the folder is served without the API. Refresh it now and then:
//   node scripts/fetch-markets.mjs            (add NODE_USE_ENV_PROXY=1 behind a proxy)

import { readFile, writeFile } from 'node:fs/promises';
import { buildSnapshot, fetchMarkets } from '../api/_lib/kalshi.js';

export { normalizeName, buildSnapshot } from '../api/_lib/kalshi.js';

const ROOT = new URL('../', import.meta.url);

async function main() {
  const { candidates } = JSON.parse(await readFile(new URL('data/candidates.json', ROOT), 'utf8'));
  const snapshot = buildSnapshot(candidates, await fetchMarkets(), new Date().toISOString());
  await writeFile(new URL('data/markets.json', ROOT), `${JSON.stringify(snapshot, null, 2)}\n`);
  const missing = candidates.filter((c) => !snapshot.candidates[c.id]).map((c) => c.name);
  console.log(`Wrote data/markets.json: ${Object.keys(snapshot.candidates).length} of ${candidates.length} candidates matched.`);
  if (missing.length) console.log(`No Kalshi market found for: ${missing.join(', ')}`);
  const priced = snapshot.uncovered.filter((u) => u.market !== 'presidency');
  if (priced.length) console.log(`Priced at 1%+ but not in the data: ${priced.map((u) => `${u.name} ${Math.round(u.last * 1000) / 10}%`).join(', ')}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
