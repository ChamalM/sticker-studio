// Generic "scrape media from any web page" helper: finds GIFs, videos, images and audio files.
const cheerio = require('cheerio');
const { fetchText } = require('../lib/safeFetch');

const EXT_TYPE = {
  gif: 'gif',
  webp: 'image',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  mp4: 'video',
  webm: 'video',
  mov: 'video',
  m4v: 'video',
  mp3: 'audio',
  wav: 'audio',
  ogg: 'audio',
  m4a: 'audio',
};

function typeOf(url) {
  const m = /\.([a-z0-9]{2,4})(?:[?#]|$)/i.exec(new URL(url).pathname + '#');
  return m ? EXT_TYPE[m[1].toLowerCase()] || null : null;
}

function extractMedia(html, pageUrl) {
  const $ = cheerio.load(html);
  const out = new Map();
  const add = (raw, title) => {
    if (!raw || raw.startsWith('data:')) return;
    let url;
    try {
      url = new URL(raw.trim(), pageUrl).toString();
    } catch {
      return;
    }
    if (!/^https?:/.test(url) || out.has(url)) return;
    const type = typeOf(url);
    if (type) out.set(url, { url, type, title: (title || '').trim().slice(0, 100) || decodeURIComponent(url.split('/').pop().split('?')[0]) });
  };

  $('img').each((_, el) => {
    const $el = $(el);
    add($el.attr('src') || $el.attr('data-src') || $el.attr('data-original'), $el.attr('alt'));
    for (const part of ($el.attr('srcset') || '').split(',')) add(part.trim().split(/\s+/)[0], $el.attr('alt'));
  });
  $('video[src],source[src],audio[src]').each((_, el) => add($(el).attr('src'), $(el).attr('title')));
  $('a[href]').each((_, el) => add($(el).attr('href'), $(el).text()));
  $('meta[property="og:image"],meta[property="og:video"],meta[property="og:audio"],meta[name="twitter:image"]').each((_, el) =>
    add($(el).attr('content'), null)
  );
  return [...out.values()].slice(0, 300);
}

async function scrapePage(url) {
  const html = await fetchText(url, { headers: { 'accept-language': 'en-US,en;q=0.9' } });
  return extractMedia(html, url);
}

module.exports = { extractMedia, scrapePage };
