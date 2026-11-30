const test = require('node:test');
const assert = require('node:assert/strict');
const { parseSounds, buildUrl } = require('../scraper/myinstants');
const { extractMedia } = require('../scraper/page');
const { isPrivateIp, assertPublicUrl } = require('../lib/safeFetch');

const PAGE = 'https://www.myinstants.com/en/index/us/';
const html = `
<div id="instants_container">
  <div class="instant">
    <div class="instant-content">
      <button class="small-button" onclick="play('/media/sounds/vine-boom.mp3', 'loader-1', 'vine-boom')" style="background-color:#f00"></button>
      <a href="/en/instant/vine-boom/" class="instant-link link-secondary">Vine Boom</a>
    </div>
  </div>
  <div class="instant">
    <button class="small-button" onclick="play('/media/sounds/bruh_sound.mp3', 'loader-2', 'bruh')"></button>
    <a href="/en/instant/bruh/" class="instant-link">Bruh &amp; More</a>
  </div>
  <div class="instant">
    <button class="small-button" onclick="play('/media/sounds/vine-boom.mp3', 'loader-3', 'dupe')"></button>
    <a href="/en/instant/dupe/" class="instant-link">Duplicate</a>
  </div>
  <div class="instant"><button onclick="alert('no sound here')"></button></div>
</div>
<div class="pagination"><a href="/en/index/us/?page=2">2</a></div>`;

test('parseSounds extracts name, absolute mp3 url and page link', () => {
  const { items, hasMore } = parseSounds(html, PAGE);
  assert.equal(items.length, 2);
  assert.deepEqual(items[0], {
    id: 'vine-boom',
    name: 'Vine Boom',
    url: 'https://www.myinstants.com/media/sounds/vine-boom.mp3',
    page: 'https://www.myinstants.com/en/instant/vine-boom/',
  });
  assert.equal(items[1].name, 'Bruh & More');
  assert.equal(hasMore, true);
});

test('parseSounds falls back to data attributes and direct links', () => {
  const alt = `<div class="instant"><button data-url="/media/sounds/a.mp3"></button><a class="instant-link" href="/en/instant/a/">A</a></div>
               <a href="https://cdn.example.com/x/b.wav">Bee</a>`;
  const { items } = parseSounds(alt, PAGE);
  assert.deepEqual(items.map((i) => i.name), ['A', 'Bee']);
});

test('parseSounds returns nothing for unrelated html', () => {
  assert.equal(parseSounds('<p>hello</p>', PAGE).items.length, 0);
});

test('buildUrl handles lists, search, paging and bad input', () => {
  assert.equal(buildUrl(), 'https://www.myinstants.com/en/index/us/');
  assert.equal(buildUrl({ page: 3 }), 'https://www.myinstants.com/en/index/us/?page=3');
  assert.equal(buildUrl({ q: 'vine boom' }), 'https://www.myinstants.com/en/search/?name=vine+boom');
  assert.equal(buildUrl({ list: '../../etc', region: 'zz/../' }), 'https://www.myinstants.com/en/index/us/');
});

test('extractMedia finds gifs, video, audio and og tags', () => {
  const page = `<img src="/a.gif" alt="cat"><img data-src="b.webp"><img srcset="c1.gif 1x, c2.gif 2x">
    <video src="v.mp4"></video><a href="s.mp3">song</a><a href="/page.html">x</a>
    <meta property="og:image" content="https://x.test/og.png"><img src="data:image/gif;base64,AAAA">`;
  const items = extractMedia(page, 'https://example.com/dir/');
  const urls = items.map((i) => i.url);
  assert.ok(urls.includes('https://example.com/a.gif'));
  assert.ok(urls.includes('https://example.com/dir/b.webp'));
  assert.ok(urls.includes('https://example.com/dir/c2.gif'));
  assert.ok(urls.includes('https://example.com/dir/v.mp4'));
  assert.ok(urls.includes('https://example.com/dir/s.mp3'));
  assert.ok(urls.includes('https://x.test/og.png'));
  assert.equal(items.find((i) => i.url.endsWith('s.mp3')).type, 'audio');
  assert.equal(urls.some((u) => u.endsWith('page.html')), false);
});

test('SSRF guard rejects private and loopback targets', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.5', '172.20.0.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:7f00:1']) {
    assert.equal(isPrivateIp(ip), true, ip);
  }
  assert.equal(isPrivateIp('8.8.8.8'), false);
  for (const u of ['http://localhost:3000/', 'http://127.0.0.1/', 'http://[::1]/', 'file:///etc/passwd', 'ftp://x.test/', 'nonsense']) {
    await assert.rejects(assertPublicUrl(u), u);
  }
});
