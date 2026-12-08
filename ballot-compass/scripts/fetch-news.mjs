#!/usr/bin/env node
// Save recent 2028 race headlines to data/news.json, the fallback when /api/news is off or the
// feed is unreachable:  node scripts/fetch-news.mjs   (add NODE_USE_ENV_PROXY=1 behind a proxy)
import { writeFile } from 'node:fs/promises';
import { fetchNews } from '../api/_lib/news.js';

const news = await fetchNews({ timeoutMs: 15000 });
await writeFile(new URL('../data/news.json', import.meta.url), `${JSON.stringify(news, null, 2)}\n`);
console.log(`Wrote data/news.json: ${news.items.length} headlines.`);
