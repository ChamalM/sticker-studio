const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const multer = require('multer');

const cfg = require('./lib/config');
const { safeFetch, downloadToFile, httpError } = require('./lib/safeFetch');
const { probe, classify, isAnimatedWebp, SUBDIR, MIME_EXT, ALLOWED_EXT, extFromUrl, capabilities } = require('./lib/media');
const library = require('./lib/library');
const { render } = require('./lib/render');
const { fetchSounds } = require('./scraper/myinstants');
const { searchGifs, available: gifProviders } = require('./scraper/gifs');
const { scrapePage } = require('./scraper/page');

const MEDIA = path.join(cfg.DATA_DIR, 'media');
const TMP = path.join(cfg.DATA_DIR, 'tmp');
const OUT = path.join(cfg.DATA_DIR, 'out');
for (const d of [TMP, OUT, ...Object.values(SUBDIR).map((s) => path.join(MEDIA, s))]) fs.mkdirSync(d, { recursive: true });

// Rendered files are disposable: drop anything older than a day on startup.
for (const f of fs.readdirSync(OUT)) {
  const p = path.join(OUT, f);
  if (Date.now() - fs.statSync(p).mtimeMs > 24 * 3600 * 1000) fs.rmSync(p, { force: true });
}

const app = express();
app.disable('x-powered-by');

// --- Local-app hardening: block DNS-rebinding and cross-site POSTs to this server.
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);
const extraHosts = (process.env.ALLOWED_HOSTS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
app.use((req, res, next) => {
  const hostHeader = (req.headers.host || '').toLowerCase();
  const hostname = hostHeader.startsWith('[') ? hostHeader.slice(1, hostHeader.indexOf(']')) : hostHeader.split(':')[0];
  if (LOOPBACK.has(cfg.HOST) && !LOOPBACK.has(hostname) && !extraHosts.includes(hostname)) {
    return res.status(403).json({ error: 'Unexpected Host header' });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.origin) {
    let ok = false;
    try {
      ok = new URL(req.headers.origin).host.toLowerCase() === hostHeader;
    } catch {}
    if (!ok) return res.status(403).json({ error: 'Cross-origin request blocked' });
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});

app.use(express.json({ limit: '12mb' }));

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ------------------------------------------------------------------ config
let caps = null;
app.get('/api/config', wrap(async (_req, res) => {
  caps = caps || (await capabilities());
  res.json({ ...caps, gifProviders: gifProviders() });
}));

// ------------------------------------------------------------------ sounds (myinstants)
app.get('/api/sounds', wrap(async (req, res) => {
  const { q = '', page = 1, list = 'index', region = 'us' } = req.query;
  res.json(await fetchSounds({ q: String(q), page, list: String(list), region: String(region) }));
}));

// ------------------------------------------------------------------ gifs
app.get('/api/gifs', wrap(async (req, res) => {
  const { q = '', pos = 0, provider = 'auto' } = req.query;
  res.json(await searchGifs({ q: String(q), pos, provider: String(provider) }));
}));

app.post('/api/scrape', wrap(async (req, res) => {
  const url = String(req.body?.url || '');
  if (!url) throw httpError(400, 'Enter a page URL');
  res.json({ items: await scrapePage(url) });
}));

// ------------------------------------------------------------------ library
function describe(item) {
  return item;
}

async function ingest(tmpFile, { name, ext, origin, idSeed }) {
  ext = ext.toLowerCase();
  if (!ALLOWED_EXT.has(ext)) {
    await fs.promises.rm(tmpFile, { force: true });
    throw httpError(415, `Unsupported file type ${ext || '(none)'}`);
  }
  if (ext === '.webp' && isAnimatedWebp(tmpFile)) {
    await fs.promises.rm(tmpFile, { force: true });
    throw httpError(415, 'Animated WebP can’t be edited here. Pick the GIF or MP4 version instead.');
  }
  const info = await probe(tmpFile);
  const kind = classify(ext, info);
  if (!kind) {
    await fs.promises.rm(tmpFile, { force: true });
    throw httpError(415, 'That file could not be read as audio, video or an image');
  }
  const id = library.makeId(idSeed);
  const file = `${id}${ext}`;
  const dest = path.join(MEDIA, SUBDIR[kind], file);
  await fs.promises.rename(tmpFile, dest).catch(async () => {
    await fs.promises.copyFile(tmpFile, dest);
    await fs.promises.rm(tmpFile, { force: true });
  });
  const item = {
    id,
    kind,
    name: (name || 'untitled').replace(/\.[^.]+$/, '').replace(/[\u0000-\u001f<>]/g, '').slice(0, 80) || 'untitled',
    src: `/media/${SUBDIR[kind]}/${file}`,
    duration: info.duration,
    width: info.width,
    height: info.height,
    hasAudio: info.hasAudio,
    origin,
  };
  await library.add(item);
  return describe(item);
}

app.get('/api/library', (_req, res) => res.json({ items: library.list() }));

app.delete('/api/library/:id', wrap(async (req, res) => {
  const ok = await library.remove(String(req.params.id));
  if (!ok) throw httpError(404, 'Not found');
  res.json({ ok: true });
}));

// Download a remote GIF / sound / video into the local library so it can be edited.
app.post('/api/import', wrap(async (req, res) => {
  const url = String(req.body?.url || '');
  const name = String(req.body?.name || '').slice(0, 120);
  const id = library.makeId(`url:${url}`);
  const existing = library.get(id);
  if (existing && fs.existsSync(path.join(MEDIA, existing.src.replace(/^\/media\//, '')))) return res.json({ item: existing });

  const resp = await safeFetch(url, { timeoutMs: 60000, headers: { accept: 'image/*,video/*,audio/*,*/*;q=0.5' } });
  if (!resp.ok) throw httpError(502, `Download failed (HTTP ${resp.status})`);
  const type = (resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const ext = extFromUrl(resp.finalUrl) || MIME_EXT[type];
  if (!ext) {
    await resp.body?.cancel().catch(() => {});
    throw httpError(415, `Not a supported media file (${type || 'unknown type'})`);
  }
  const tmp = path.join(TMP, `${crypto.randomBytes(6).toString('hex')}${ext}`);
  await downloadToFile(resp, tmp, cfg.MAX_DOWNLOAD_BYTES);
  const fallbackName = decodeURIComponent(path.basename(new URL(resp.finalUrl).pathname));
  const item = await ingest(tmp, { name: name || fallbackName, ext, origin: new URL(resp.finalUrl).hostname, idSeed: `url:${url}` });
  res.json({ item });
}));

const upload = multer({
  storage: multer.diskStorage({
    destination: TMP,
    filename: (_req, file, cb) => cb(null, `${crypto.randomBytes(6).toString('hex')}${path.extname(file.originalname).toLowerCase()}`),
  }),
  limits: { fileSize: cfg.MAX_UPLOAD_BYTES, files: 10 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_EXT.has(path.extname(file.originalname).toLowerCase())) cb(null, true);
    else cb(httpError(415, `Unsupported file type: ${file.originalname}`));
  },
});

app.post('/api/upload', upload.array('files', 10), wrap(async (req, res) => {
  const items = [];
  const errors = [];
  for (const f of req.files || []) {
    try {
      items.push(await ingest(f.path, { name: f.originalname, ext: path.extname(f.originalname), origin: 'upload', idSeed: null }));
    } catch (e) {
      errors.push(`${f.originalname}: ${e.message}`);
    }
  }
  if (!items.length) throw httpError(400, errors[0] || 'No files received');
  res.json({ items, errors });
}));

// ------------------------------------------------------------------ render
app.post('/api/render', wrap(async (req, res) => {
  res.json(await render(req.body || {}));
}));

// ------------------------------------------------------------------ static
const sendFile = { dotfiles: 'deny', index: false, fallthrough: false, maxAge: '1h' };
app.use('/media', express.static(MEDIA, sendFile));
app.get('/out/:file', (req, res, next) => {
  const f = path.basename(req.params.file);
  const abs = path.join(OUT, f);
  if (!fs.existsSync(abs)) return next(httpError(404, 'Not found'));
  if (req.query.download) res.attachment(req.query.name ? String(req.query.name).replace(/[^\w.\- ]/g, '_') + path.extname(f) : f);
  res.sendFile(abs, { dotfiles: 'deny' });
});
app.use(express.static(path.join(cfg.ROOT, 'public'), { index: 'index.html', maxAge: 0 }));

// ------------------------------------------------------------------ errors
// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  const status = err.status || (err.code === 'LIMIT_FILE_SIZE' ? 413 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'File is too large' : err.message || 'Server error' });
});

if (require.main === module) {
  app.listen(cfg.PORT, cfg.HOST, () => {
    const shown = cfg.HOST === '0.0.0.0' ? 'localhost' : cfg.HOST;
    console.log(`Sticker Studio running at http://${shown}:${cfg.PORT}`);
    console.log(`  ffmpeg: ${cfg.FFMPEG}`);
    console.log(`  GIF providers: giphy=${!!cfg.GIPHY_API_KEY} tenor-api=${!!cfg.TENOR_API_KEY} tenor-web=true`);
  });
}

module.exports = app;
