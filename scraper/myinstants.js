#!/usr/bin/env node
// Sound scraper for myinstants.com
//
//   Library:  const { fetchSounds } = require('./scraper/myinstants')
//   CLI:      node scraper/myinstants.js --region us --pages 3 --out sounds.json --download ./sounds
//             node scraper/myinstants.js --q "vine boom" --download ./sounds
const fs = require('node:fs');
const path = require('node:path');
const cheerio = require('cheerio');
const { fetchText, safeFetch, downloadToFile } = require('../lib/safeFetch');
const { cached } = require('../lib/cache');

const BASE = 'https://www.myinstants.com';
const LISTS = new Set(['index', 'trending', 'best_of_all_time']);

function buildUrl({ list = 'index', region = 'us', q = '', page = 1, lang = 'en' } = {}) {
  if (!/^[a-z]{2}$/i.test(lang)) lang = 'en';
  page = Math.max(1, Math.floor(Number(page)) || 1);
  let u;
  if (q && q.trim()) {
    u = new URL(`${BASE}/${lang}/search/`);
    u.searchParams.set('name', q.trim().slice(0, 100));
  } else {
    if (!LISTS.has(list)) list = 'index';
    if (!/^[a-z]{2}$/i.test(region)) region = 'us';
    u = new URL(`${BASE}/${lang}/${list}/${region.toLowerCase()}/`);
  }
  if (page > 1) u.searchParams.set('page', String(page));
  return u.toString();
}

const PLAY_RE = /play\(\s*['"]([^'"]+)['"]/;

/** Pull sound entries out of a myinstants list/search page. Pure function: easy to unit-test. */
function parseSounds(html, pageUrl = BASE) {
  const $ = cheerio.load(html);
  const items = [];
  const seen = new Set();

  const add = (rawPath, name, pagePath) => {
    let url;
    try {
      url = new URL(rawPath, pageUrl).toString();
    } catch {
      return;
    }
    if (!/\.(mp3|wav|ogg|m4a)(\?|$)/i.test(url) || seen.has(url)) return;
    seen.add(url);
    const file = decodeURIComponent(path.basename(new URL(url).pathname)).replace(/\.[^.]+$/, '');
    let page = null;
    if (pagePath) {
      try {
        page = new URL(pagePath, pageUrl).toString();
      } catch {}
    }
    items.push({
      id: file,
      name: (name || file.replace(/[-_]+/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 120),
      url,
      page,
    });
  };

  // Current markup: <button onclick="play('/media/sounds/x.mp3', ...)"> next to <a class="instant-link">
  $('[onclick*="play("]').each((_, el) => {
    const m = PLAY_RE.exec($(el).attr('onclick') || '');
    if (!m) return;
    const box = $(el).closest('.instant').length ? $(el).closest('.instant') : $(el).parent();
    const link = box.find('a.instant-link, a[href*="/instant/"]').first();
    add(m[1], link.text() || $(el).attr('title'), link.attr('href'));
  });

  // Fallbacks for layout changes: data attributes and direct mp3 links.
  $('[data-url],[data-sound],[data-mp3]').each((_, el) => {
    const raw = $(el).attr('data-url') || $(el).attr('data-sound') || $(el).attr('data-mp3');
    const box = $(el).closest('.instant').length ? $(el).closest('.instant') : $(el).parent();
    const link = box.find('a.instant-link, a[href*="/instant/"]').first();
    add(raw, link.text() || $(el).attr('title'), link.attr('href'));
  });
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    if (/\.(mp3|wav|ogg|m4a)(\?|$)/i.test(href)) add(href, $(el).text(), null);
  });

  const pageNo = Number(new URL(pageUrl).searchParams.get('page')) || 1;
  const pagerLinks = $('a[href*="page="]');
  const hasNext = pagerLinks.filter((_, a) => ($(a).attr('href') || '').includes(`page=${pageNo + 1}`)).length > 0;
  const hasMore = pagerLinks.length ? hasNext : items.length >= 10;

  return { items, hasMore };
}

async function fetchSounds(opts = {}) {
  const url = buildUrl(opts);
  return cached(`mi:${url}`, 10 * 60 * 1000, async () => {
    const html = await fetchText(url, { headers: { 'accept-language': 'en-US,en;q=0.9' } });
    const { items, hasMore } = parseSounds(html, url);
    return { items, hasMore, page: Math.max(1, Number(opts.page) || 1), source: url };
  });
}

// ---------------------------------------------------------------- CLI
function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const key = argv[i].slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) a[key] = true;
    else {
      a[key] = next;
      i++;
    }
  }
  return a;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(`Usage: node scraper/myinstants.js [options]
  --region us        country list (default us)
  --list index       index | trending | best_of_all_time
  --q "text"         search instead of a list
  --pages 1          number of pages to fetch
  --delay 1000       ms to wait between requests (be polite)
  --out sounds.json  write the sound list as JSON
  --download DIR     also download every mp3 into DIR`);
    return;
  }
  const pages = Math.min(50, Math.max(1, Number(args.pages) || 1));
  const delay = Math.max(250, Number(args.delay) || 1000);
  const all = [];
  const seen = new Set();
  for (let page = 1; page <= pages; page++) {
    const r = await fetchSounds({ region: args.region, list: args.list, q: args.q === true ? '' : args.q, page });
    for (const s of r.items) if (!seen.has(s.url)) (seen.add(s.url), all.push(s));
    console.error(`page ${page}: ${r.items.length} sounds (${all.length} total)`);
    if (!r.hasMore) break;
    if (page < pages) await sleep(delay);
  }
  if (args.out && args.out !== true) {
    fs.writeFileSync(args.out, JSON.stringify(all, null, 2));
    console.error(`wrote ${args.out}`);
  } else if (!args.download) {
    console.log(JSON.stringify(all, null, 2));
  }
  if (args.download && args.download !== true) {
    fs.mkdirSync(args.download, { recursive: true });
    for (const s of all) {
      const dest = path.join(args.download, path.basename(new URL(s.url).pathname));
      if (fs.existsSync(dest)) continue;
      try {
        const res = await safeFetch(s.url, { timeoutMs: 60000 });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await downloadToFile(res, dest, 20 * 1024 * 1024);
        console.error(`saved ${dest}`);
      } catch (e) {
        console.error(`failed ${s.url}: ${e.message}`);
      }
      await sleep(delay);
    }
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}

module.exports = { buildUrl, parseSounds, fetchSounds };
