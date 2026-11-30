// Outbound HTTP helper used by every scraper / importer.
// The server fetches user-supplied URLs, so we refuse private/loopback targets
// (SSRF), re-validate on every redirect, and cap response size and time.
const dns = require('node:dns').promises;
const net = require('node:net');
const fs = require('node:fs');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { USER_AGENT } = require('./config');

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function v4Private(ip) {
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) return v4Private(ip);
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    if (l === '::' || l === '::1') return true;
    if (/^f[cd]/.test(l) || /^fe[89ab]/.test(l)) return true;
    const mapped = l.match(/^::ffff:(.+)$/);
    if (mapped) {
      if (mapped[1].includes('.')) return v4Private(mapped[1]);
      const parts = mapped[1].split(':');
      if (parts.length === 2) {
        const n = ((parseInt(parts[0], 16) << 16) | parseInt(parts[1], 16)) >>> 0;
        return v4Private([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.'));
      }
      return true;
    }
    return false;
  }
  return true;
}

async function assertPublicUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw httpError(400, 'Invalid URL');
  }
  if (!['http:', 'https:'].includes(u.protocol)) throw httpError(400, 'Only http(s) URLs are allowed');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw httpError(400, 'Private addresses are not allowed');
    return u;
  }
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    throw httpError(400, 'Local addresses are not allowed');
  }
  let addrs;
  try {
    addrs = await dns.lookup(host, { all: true });
  } catch {
    throw httpError(502, `Could not resolve ${host}`);
  }
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) {
    throw httpError(400, 'URL resolves to a private address');
  }
  return u;
}

async function safeFetch(raw, { timeoutMs = 20000, headers = {}, maxRedirects = 5 } = {}) {
  let url = raw;
  for (let i = 0; i <= maxRedirects; i++) {
    const u = await assertPublicUrl(url);
    let res;
    try {
      res = await fetch(u, {
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
        headers: { 'user-agent': USER_AGENT, accept: '*/*', ...headers },
      });
    } catch (e) {
      throw httpError(502, `Request to ${u.hostname} failed: ${e.cause?.code || e.message}`);
    }
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      url = new URL(loc, u).toString();
      await res.body?.cancel().catch(() => {});
      continue;
    }
    res.finalUrl = u.toString();
    return res;
  }
  throw httpError(502, 'Too many redirects');
}

async function readLimited(res, maxBytes) {
  const len = Number(res.headers.get('content-length') || 0);
  if (len > maxBytes) throw httpError(413, 'Remote file is too large');
  const chunks = [];
  let n = 0;
  for await (const c of res.body) {
    n += c.length;
    if (n > maxBytes) throw httpError(413, 'Remote file is too large');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

async function downloadToFile(res, dest, maxBytes) {
  const len = Number(res.headers.get('content-length') || 0);
  if (len > maxBytes) throw httpError(413, 'Remote file is too large');
  let n = 0;
  const counter = new Transform({
    transform(chunk, _enc, cb) {
      n += chunk.length;
      if (n > maxBytes) return cb(httpError(413, 'Remote file is too large'));
      cb(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(res.body), counter, fs.createWriteStream(dest));
  } catch (e) {
    await fs.promises.rm(dest, { force: true });
    throw e;
  }
  return n;
}

async function fetchText(url, opts = {}) {
  const res = await safeFetch(url, { ...opts, headers: { accept: 'text/html,application/json;q=0.9,*/*;q=0.8', ...opts.headers } });
  if (!res.ok) {
    const hint = res.status === 403 || res.status === 429 ? ' (the site is blocking automated requests)' : '';
    throw httpError(502, `${new URL(res.finalUrl).hostname} answered HTTP ${res.status}${hint}`);
  }
  return (await readLimited(res, 4 * 1024 * 1024)).toString('utf8');
}

async function fetchJson(url, opts = {}) {
  const text = await fetchText(url, { ...opts, headers: { accept: 'application/json', ...opts.headers } });
  try {
    return JSON.parse(text);
  } catch {
    throw httpError(502, 'Remote server did not return JSON');
  }
}

module.exports = { httpError, isPrivateIp, assertPublicUrl, safeFetch, readLimited, downloadToFile, fetchText, fetchJson };
