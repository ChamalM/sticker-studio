// GIF sources. Order of preference for provider "auto":
//   1. Giphy API   (GIPHY_API_KEY)  - free key at developers.giphy.com
//   2. Tenor API   (TENOR_API_KEY)  - Google Tenor API v2, if you have a key
//   3. tenor.com web page scrape (no key, best effort: the markup can change)
const cheerio = require('cheerio');
const { fetchText, fetchJson, httpError } = require('../lib/safeFetch');
const { cached } = require('../lib/cache');
const { GIPHY_API_KEY, TENOR_API_KEY } = require('../lib/config');

const PAGE = 24;

async function giphy({ q, pos }) {
  if (!GIPHY_API_KEY) throw httpError(400, 'GIPHY_API_KEY is not set');
  const offset = Math.max(0, Number(pos) || 0);
  const u = new URL(`https://api.giphy.com/v1/gifs/${q ? 'search' : 'trending'}`);
  u.searchParams.set('api_key', GIPHY_API_KEY);
  u.searchParams.set('limit', String(PAGE));
  u.searchParams.set('offset', String(offset));
  u.searchParams.set('rating', 'pg-13');
  if (q) u.searchParams.set('q', q);
  const json = await fetchJson(u.toString());
  const items = (json.data || [])
    .filter((g) => g.images?.original?.url)
    .map((g) => ({
      id: g.id,
      title: g.title || 'GIF',
      preview: g.images.fixed_height_small?.url || g.images.fixed_height?.url || g.images.original.url,
      url: g.images.original.url,
      width: Number(g.images.original.width) || null,
      height: Number(g.images.original.height) || null,
      provider: 'giphy',
    }));
  const total = json.pagination?.total_count ?? 0;
  const next = offset + (json.data?.length || 0);
  return { items, next: next < total ? next : null };
}

async function tenorApi({ q, pos }) {
  if (!TENOR_API_KEY) throw httpError(400, 'TENOR_API_KEY is not set');
  const u = new URL(`https://tenor.googleapis.com/v2/${q ? 'search' : 'featured'}`);
  u.searchParams.set('key', TENOR_API_KEY);
  u.searchParams.set('client_key', 'sticker-studio');
  u.searchParams.set('limit', String(PAGE));
  u.searchParams.set('media_filter', 'gif,tinygif');
  u.searchParams.set('contentfilter', 'medium');
  if (q) u.searchParams.set('q', q);
  if (pos) u.searchParams.set('pos', String(pos));
  const json = await fetchJson(u.toString());
  const items = (json.results || [])
    .filter((r) => r.media_formats?.gif?.url)
    .map((r) => ({
      id: r.id,
      title: r.content_description || r.title || 'GIF',
      preview: r.media_formats.tinygif?.url || r.media_formats.gif.url,
      url: r.media_formats.gif.url,
      width: r.media_formats.gif.dims?.[0] || null,
      height: r.media_formats.gif.dims?.[1] || null,
      provider: 'tenor',
    }));
  return { items, next: json.next || null };
}

// Keyless fallback: read the public tenor.com page and collect media.tenor.com URLs.
async function tenorWeb({ q }) {
  const url = q ? `https://tenor.com/search/${encodeURIComponent(q.trim().replace(/\s+/g, '-'))}-gifs` : 'https://tenor.com/';
  const html = await fetchText(url, { headers: { 'accept-language': 'en-US,en;q=0.9' } });
  const $ = cheerio.load(html);
  const found = new Map();
  const add = (src, title) => {
    if (!src || !/^https:\/\/media\.tenor\.com\//.test(src) || !/\.(gif|webp)(\?|$)/i.test(src) || found.has(src)) return;
    found.set(src, { id: src, title: title || 'GIF', preview: src, url: src, width: null, height: null, provider: 'tenor-web' });
  };
  $('img').each((_, el) => add($(el).attr('src') || $(el).attr('data-src'), $(el).attr('alt')));
  for (const m of html.match(/https:\/\/media\.tenor\.com\/[^"'\s\\]+?\.(?:gif|webp)/g) || []) add(m);
  const items = [...found.values()].slice(0, 60);
  if (!items.length) throw httpError(502, 'No GIFs found on tenor.com (page layout may have changed)');
  return { items, next: null };
}

const PROVIDERS = { giphy, tenor: tenorApi, 'tenor-web': tenorWeb };

function available() {
  return { giphy: !!GIPHY_API_KEY, tenor: !!TENOR_API_KEY, 'tenor-web': true };
}

async function searchGifs({ q = '', pos = 0, provider = 'auto' } = {}) {
  q = String(q || '').trim().slice(0, 100);
  const avail = available();
  const order = provider !== 'auto' && PROVIDERS[provider] ? [provider] : ['giphy', 'tenor', 'tenor-web'].filter((p) => avail[p]);
  let lastErr;
  for (const name of order) {
    try {
      const r = await cached(`gif:${name}:${q}:${pos}`, 5 * 60 * 1000, () => PROVIDERS[name]({ q, pos }));
      return { ...r, provider: name };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || httpError(502, 'No GIF provider available');
}

module.exports = { searchGifs, available };
