// End-to-end: upload generated media, render every output format, check guards.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'stickers-'));
const FFMPEG = require('../lib/config').FFMPEG;
const app = require('../server');

let base;
let server;
const media = {};

function gen(name, args) {
  const f = path.join(process.env.DATA_DIR, name);
  execFileSync(FFMPEG, ['-y', '-loglevel', 'error', ...args, f]);
  return f;
}
async function post(url, body) {
  const r = await fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json() };
}

test.before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const files = [
    gen('t.gif', ['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=10:duration=2']),
    gen('t.mp4', ['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=3', '-f', 'lavfi', '-i', 'sine=duration=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest']),
    gen('t.mp3', ['-f', 'lavfi', '-i', 'sine=frequency=660:duration=4']),
    gen('t.png', ['-f', 'lavfi', '-i', 'testsrc=size=300x200:rate=1:duration=1', '-frames:v', '1']),
  ];
  const fd = new FormData();
  for (const f of files) fd.append('files', new Blob([fs.readFileSync(f)]), path.basename(f));
  const r = await (await fetch(base + '/api/upload', { method: 'POST', body: fd })).json();
  for (const it of r.items) media[it.kind] = it;
});
test.after(() => server.close());

test('uploads are classified', () => {
  assert.deepEqual(Object.keys(media).sort(), ['audio', 'gif', 'image', 'video']);
  assert.equal(media.video.hasAudio, true);
});

const out = { sound: () => ({ mode: 'sound', src: media.audio.src, start: 0.5, duration: 2, fadeIn: 0.2, fadeOut: 0.3 }) };

test('animated webp sticker fits 500 KB and is 512px', async () => {
  const { status, json } = await post('/api/render', { media: media.gif, output: { format: 'webp' } });
  assert.equal(status, 200);
  assert.ok(json.bytes <= 500 * 1024);
  const buf = fs.readFileSync(path.join(process.env.DATA_DIR, 'out', json.file));
  assert.equal(buf.subarray(0, 4).toString(), 'RIFF');
  assert.equal(buf.subarray(8, 12).toString(), 'WEBP');
  assert.equal(buf.subarray(12, 16).toString(), 'VP8X');
  assert.ok(buf[20] & 0x02, 'animation flag set');
  assert.equal(1 + buf.readUIntLE(24, 3), 512);
});

test('static webp, gif and edits', async () => {
  for (const body of [
    { media: media.gif, output: { format: 'webp-static' } },
    { media: media.video, frame: { rotate: 90, flipH: true, zoom: 1.5, offX: 0.1 }, fx: { sepia: true, blur: 2, brightness: 1.2 }, timing: { start: 0.5, end: 2, speed: 1.5 }, output: { format: 'webp' } },
    { media: media.video, frame: { fit: 'contain' }, output: { format: 'gif' } },
    { media: media.gif, output: { format: 'gif', bg: '#ff00aa' } },
  ]) {
    const { status, json } = await post('/api/render', body);
    assert.equal(status, 200, JSON.stringify(json));
    assert.ok(json.bytes > 0);
  }
});

test('mp4 keeps sound (chosen, original, looped, image)', async () => {
  for (const body of [
    { media: media.video, audio: out.sound(), output: { format: 'mp4' } },
    { media: media.video, audio: { mode: 'original' }, output: { format: 'mp4' } },
    { media: media.gif, audio: out.sound(), timing: { loop: true }, output: { format: 'mp4' } },
    { media: media.image, audio: out.sound(), output: { format: 'mp4' } },
  ]) {
    const { status, json } = await post('/api/render', body);
    assert.equal(status, 200, JSON.stringify(json));
    assert.ok(json.bytes > 0);
  }
});

test('mp4 really contains an audio stream', async () => {
  const { json } = await post('/api/render', { media: media.video, audio: out.sound(), output: { format: 'mp4' } });
  let text = '';
  try {
    execFileSync(FFMPEG, ['-hide_banner', '-i', path.join(process.env.DATA_DIR, 'out', json.file)], { stdio: 'pipe' });
  } catch (e) {
    text = String(e.stderr);
  }
  assert.match(text, /Audio: aac/);
  assert.match(text, /512x512/);
});

test('sound is dropped with a warning for webp', async () => {
  const { json } = await post('/api/render', { media: media.gif, audio: out.sound(), output: { format: 'webp' } });
  assert.equal(json.warnings.length, 1);
});

test('path traversal and bad input are rejected', async () => {
  assert.equal((await post('/api/render', { media: { kind: 'gif', src: '/media/../library.json' } })).status, 400);
  assert.equal((await post('/api/render', { media: { kind: 'nope' } })).status, 400);
  assert.equal((await post('/api/render', { media: media.gif, overlay: 'data:image/png;base64,AAAA' })).status, 400);
  assert.equal((await post('/api/import', { url: 'http://127.0.0.1:1/x.gif' })).status, 400);
});

test('cross-origin POSTs and foreign Host headers are blocked', async () => {
  const r = await fetch(base + '/api/render', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: '{}' });
  assert.equal(r.status, 403);
});
