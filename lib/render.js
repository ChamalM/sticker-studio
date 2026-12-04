// Turns the editor state into a finished sticker / video using ffmpeg.
//
// Pipeline (all in one filter graph):
//   source -> speed/fps -> flip -> rotate -> scale(zoom, cover|contain) -> colour fx
//          -> overlay on a 512x512 canvas at the pan offset -> overlay PNG (text/emoji/drawing)
//          -> encoder (animated WebP | static WebP | MP4 + audio | GIF)
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DATA_DIR } = require('./config');
const { run, probe, isAnimatedWebp } = require('./media');

const S = 512; // WhatsApp sticker canvas
const TMP = path.join(DATA_DIR, 'tmp');
const OUT = path.join(DATA_DIR, 'out');
const WEBP_ANIM_LIMIT = 500 * 1024;
const WEBP_STATIC_LIMIT = 100 * 1024;

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const num = (v, min, max, d) => {
  v = Number(v);
  return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d;
};
const f4 = (n) => Number(n).toFixed(4);

function resolveMedia(src) {
  if (typeof src !== 'string' || !src.startsWith('/media/')) throw bad('Invalid media path');
  const root = path.join(DATA_DIR, 'media');
  const abs = path.resolve(root, '.' + src.slice('/media'.length));
  if (!abs.startsWith(root + path.sep)) throw bad('Invalid media path');
  if (!fs.existsSync(abs)) throw bad('Media file not found (was it deleted?)', 404);
  return abs;
}

function atempoChain(speed) {
  const parts = [];
  while (speed > 2) (parts.push(2), (speed /= 2));
  while (speed < 0.5) (parts.push(0.5), (speed /= 0.5));
  parts.push(speed);
  return parts.map((s) => `atempo=${f4(s)}`).join(',');
}

// Simple counting semaphore: ffmpeg is heavy, don't run more than 2 at once.
let active = 0;
const waiters = [];
async function acquire() {
  if (active >= 2) await new Promise((r) => waiters.push(r));
  active++;
}
function release() {
  active--;
  waiters.shift()?.();
}

/** Validate + clamp everything coming from the browser. */
function normalize(body) {
  const m = body.media || {};
  if (!['video', 'gif', 'image'].includes(m.kind)) throw bad('Pick a GIF, video or image first');
  const frame = body.frame || {};
  const fx = body.fx || {};
  const timing = body.timing || {};
  const audio = body.audio || {};
  const out = body.output || {};
  const format = ['webp', 'webp-static', 'mp4', 'gif'].includes(out.format) ? out.format : 'webp';
  const bg = /^#[0-9a-fA-F]{6}$/.test(out.bg || '') ? out.bg : 'transparent';

  const rotate = [0, 90, 180, 270].includes(Number(frame.rotate)) ? Number(frame.rotate) : 0;
  const defaultFps = format === 'mp4' ? 30 : 15;
  return {
    kind: m.kind,
    src: m.src,
    frame: {
      zoom: num(frame.zoom, 0.2, 6, 1),
      offX: num(frame.offX, -3, 3, 0),
      offY: num(frame.offY, -3, 3, 0),
      rotate,
      flipH: !!frame.flipH,
      flipV: !!frame.flipV,
      fit: frame.fit === 'contain' ? 'contain' : 'cover',
    },
    fx: {
      brightness: num(fx.brightness, 0, 3, 1),
      contrast: num(fx.contrast, 0, 3, 1),
      saturation: num(fx.saturation, 0, 4, 1),
      blur: num(fx.blur, 0, 30, 0),
      gray: !!fx.gray,
      sepia: !!fx.sepia,
    },
    timing: {
      start: num(timing.start, 0, 36000, 0),
      end: timing.end == null ? null : num(timing.end, 0, 36000, null),
      speed: num(timing.speed, 0.25, 4, 1),
      loop: !!timing.loop,
    },
    audio: {
      mode: ['none', 'sound', 'original'].includes(audio.mode) ? audio.mode : 'none',
      src: audio.src,
      start: num(audio.start, 0, 36000, 0),
      duration: audio.duration == null ? null : num(audio.duration, 0.1, 600, null),
      volume: num(audio.volume, 0, 3, 1),
      fadeIn: num(audio.fadeIn, 0, 10, 0),
      fadeOut: num(audio.fadeOut, 0, 10, 0),
    },
    overlay: typeof body.overlay === 'string' ? body.overlay : null,
    format,
    bg,
    fps: Math.round(num(out.fps, 5, 30, defaultFps)),
  };
}

function colorFx(p) {
  const f = [];
  const { brightness: b, contrast: c, blur } = p.fx;
  if (b !== 1 || c !== 1) {
    const e = `clip((val*${f4(b)}-127.5)*${f4(c)}+127.5,0,255)`;
    f.push(`lutrgb=r='${e}':g='${e}':b='${e}'`);
  }
  const s = p.fx.gray ? 0 : p.fx.saturation;
  if (s !== 1) {
    // Same matrix CSS saturate() uses, so preview == export.
    const m = [
      0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s,
      0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s,
      0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s,
    ].map(f4);
    f.push(`colorchannelmixer=rr=${m[0]}:rg=${m[1]}:rb=${m[2]}:gr=${m[3]}:gg=${m[4]}:gb=${m[5]}:br=${m[6]}:bg=${m[7]}:bb=${m[8]}`);
  }
  if (p.fx.sepia) {
    f.push('colorchannelmixer=rr=.393:rg=.769:rb=.189:gr=.349:gg=.686:gb=.168:br=.272:bg=.534:bb=.131');
  }
  if (blur > 0) f.push(`gblur=sigma=${f4(blur)}`);
  return f;
}

function visualChain(p) {
  const f = [];
  if (p.kind !== 'image') {
    f.push(`setpts=PTS/${f4(p.timing.speed)}`, `fps=${p.fps}`);
  }
  f.push('format=rgba');
  // Order matters and mirrors the browser preview: flip first, then rotate.
  if (p.frame.flipH) f.push('hflip');
  if (p.frame.flipV) f.push('vflip');
  if (p.frame.rotate === 90) f.push('transpose=1');
  else if (p.frame.rotate === 270) f.push('transpose=2');
  else if (p.frame.rotate === 180) f.push('hflip', 'vflip');
  const pick = p.frame.fit === 'contain' ? 'min' : 'max';
  const k = `${pick}(${S}/iw,${S}/ih)*${f4(p.frame.zoom)}`;
  f.push(`scale=w='max(2,round(iw*${k}))':h='max(2,round(ih*${k}))':flags=lanczos`);
  f.push(...colorFx(p));
  return f.join(',');
}

function savePng(dataUrl, dest) {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!m) throw bad('Overlay must be a PNG data URL');
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length > 8 * 1024 * 1024 || buf.subarray(1, 4).toString() !== 'PNG') throw bad('Invalid overlay image');
  fs.writeFileSync(dest, buf);
}

async function render(body) {
  const p = normalize(body);
  fs.mkdirSync(TMP, { recursive: true });
  fs.mkdirSync(OUT, { recursive: true });

  const id = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const temps = [];
  const warnings = [];
  const mediaFile = resolveMedia(p.src);
  if (isAnimatedWebp(mediaFile)) throw bad('Animated WebP can’t be edited here. Pick the GIF or MP4 version instead.');
  const info = await probe(mediaFile);
  if (p.kind !== 'image' && !info.hasVideo) throw bad('That file has no video stream');

  // ---- audio selection
  let audioMode = p.audio.mode;
  let soundFile = null;
  let aStart = p.audio.start;
  let aDur = p.audio.duration;
  if (audioMode === 'sound') {
    soundFile = resolveMedia(p.audio.src);
    if (aDur == null) {
      const si = await probe(soundFile);
      aDur = Math.max(0.1, (si.duration || 5) - aStart);
    }
  }
  if (audioMode === 'original' && (!info.hasAudio || p.kind !== 'video')) {
    warnings.push('This file has no audio track, so the original audio was skipped.');
    audioMode = 'none';
  }
  if (audioMode !== 'none' && (p.format === 'webp' || p.format === 'webp-static' || p.format === 'gif')) {
    warnings.push(`${p.format === 'gif' ? 'GIFs' : 'WhatsApp stickers'} cannot carry sound, so audio was left out. Export as MP4 to keep it.`);
    audioMode = 'none';
  }
  let format = p.format;
  if (p.kind === 'image' && format === 'webp') {
    format = 'webp-static';
    warnings.push('A still image can only make a static sticker.');
  }

  // ---- durations
  const mediaDur = info.duration && info.duration > 0 ? info.duration : null;
  const tStart = p.kind === 'image' ? 0 : Math.min(p.timing.start, mediaDur ? Math.max(0, mediaDur - 0.05) : p.timing.start);
  const tEnd = p.timing.end != null && p.timing.end > tStart ? (mediaDur ? Math.min(p.timing.end, mediaDur) : p.timing.end) : mediaDur;
  const clipLen = p.kind === 'image' ? null : tEnd ? tEnd - tStart : null;
  const visualDur = clipLen ? clipLen / p.timing.speed : null;
  const loopToSound = audioMode === 'sound' && p.timing.loop && p.kind !== 'image';

  let outDur;
  if (audioMode === 'sound' && (loopToSound || p.kind === 'image')) outDur = aDur;
  else if (visualDur) outDur = visualDur;
  else outDur = p.kind === 'image' ? 3 : 10;
  const cap = format === 'webp' ? 10 : 60;
  if (outDur > cap) {
    outDur = cap;
    warnings.push(`Output was trimmed to ${cap}s${format === 'webp' ? ' (WhatsApp animated sticker limit)' : ''}.`);
  }

  // ---- overlay PNG
  let overlayFile = null;
  if (p.overlay) {
    overlayFile = path.join(TMP, `${id}-overlay.png`);
    savePng(p.overlay, overlayFile);
    temps.push(overlayFile);
  }

  // ---- optional pre-cut when the (trimmed) clip must loop to fill the sound
  let visualInput = mediaFile;
  let visualArgs = [];
  if (p.kind === 'image') {
    visualArgs = ['-loop', '1', '-framerate', String(p.fps)];
  } else if (loopToSound) {
    const pre = path.join(TMP, `${id}-pre.mkv`);
    temps.push(pre);
    const preArgs = ['-y', '-hide_banner', '-loglevel', 'error'];
    if (tStart > 0) preArgs.push('-ss', String(tStart));
    if (clipLen) preArgs.push('-t', String(clipLen));
    preArgs.push('-i', mediaFile, '-an', '-c:v', 'ffv1', '-pix_fmt', 'bgra', pre);
    const r = await run(preArgs);
    if (r.code !== 0) throw bad(`Could not prepare clip: ${r.stderr.split('\n').slice(-3).join(' ')}`, 500);
    visualInput = pre;
    visualArgs = ['-stream_loop', '-1'];
  } else {
    if (tStart > 0) visualArgs.push('-ss', String(tStart));
    if (clipLen) visualArgs.push('-t', String(clipLen));
  }

  const opaque = format === 'mp4' || p.bg !== 'transparent';
  const bgColor = p.bg === 'transparent' ? (format === 'mp4' ? '#000000' : 'black@0') : p.bg;
  const ox = f4(p.frame.offX * S);
  const oy = f4(p.frame.offY * S);

  // ---- assemble inputs + graph
  const inputs = [...visualArgs, '-i', visualInput, '-f', 'lavfi', '-i', `color=c=${bgColor}:s=${S}x${S}:r=${p.fps}`];
  let idx = 2;
  const graph = [];
  graph.push(`[0:v]${visualChain(p)}[v]`);
  graph.push(`[1:v]format=rgba[bg]`);
  graph.push(`[bg][v]overlay=x='(W-w)/2+${ox}':y='(H-h)/2+${oy}':shortest=1:format=auto[c1]`);
  if (overlayFile) {
    inputs.push('-loop', '1', '-framerate', String(p.fps), '-i', overlayFile);
    graph.push(`[${idx}:v]format=rgba[ov]`, `[c1][ov]overlay=0:0:shortest=1:format=auto[c2]`);
    idx++;
  } else {
    graph.push('[c1]null[c2]');
  }

  let audioMap = null;
  if (audioMode === 'sound') {
    inputs.push('-ss', String(aStart), '-t', String(aDur), '-i', soundFile);
    const af = [`volume=${f4(p.audio.volume)}`];
    if (p.audio.fadeIn > 0) af.push(`afade=t=in:st=0:d=${f4(Math.min(p.audio.fadeIn, aDur))}`);
    if (p.audio.fadeOut > 0) {
      const d = Math.min(p.audio.fadeOut, aDur);
      af.push(`afade=t=out:st=${f4(aDur - d)}:d=${f4(d)}`);
    }
    af.push('apad');
    graph.push(`[${idx}:a]${af.join(',')}[a]`);
    audioMap = '[a]';
    idx++;
  } else if (audioMode === 'original') {
    const af = [`atempo=1`];
    if (p.timing.speed !== 1) af[0] = atempoChain(p.timing.speed);
    af.push(`volume=${f4(p.audio.volume)}`, 'apad');
    graph.push(`[0:a]${af.join(',')}[a]`);
    audioMap = '[a]';
  }

  const ext = format === 'webp-static' ? 'webp' : format;
  const outFile = path.join(OUT, `${id}.${ext}`);

  async function encode(extraArgs, finalFilter) {
    const g = [...graph, finalFilter];
    const args = ['-y', '-hide_banner', '-loglevel', 'error', ...inputs, '-filter_complex', g.join(';'), '-map', '[out]'];
    if (audioMap) args.push('-map', audioMap);
    args.push(...extraArgs, '-t', String(outDur), outFile);
    const r = await run(args, { timeoutMs: 180000 });
    if (r.code !== 0) {
      throw bad(`ffmpeg failed: ${r.stderr.split('\n').filter(Boolean).slice(-4).join(' | ')}`, 500);
    }
    return fs.statSync(outFile).size;
  }

  await acquire();
  try {
    let bytes;
    if (format === 'mp4') {
      bytes = await encode(
        ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-profile:v', 'main', '-pix_fmt', 'yuv420p', '-r', String(p.fps),
          ...(audioMap ? ['-c:a', 'aac', '-b:a', '128k'] : ['-an']), '-movflags', '+faststart'],
        '[c2]format=yuv420p[out]'
      );
    } else if (format === 'gif') {
      const gifFilter = opaque
        ? '[c2]split[a][b];[a]palettegen=stats_mode=diff[pal];[b][pal]paletteuse=dither=bayer:bayer_scale=4[out]'
        : '[c2]split[a][b];[a]palettegen=reserve_transparent=1[pal];[b][pal]paletteuse=alpha_threshold=128[out]';
      bytes = await encode(['-an', '-loop', '0'], gifFilter);
    } else {
      // WebP sticker: walk down a quality/fps ladder until it fits WhatsApp's size limits.
      const animated = format === 'webp';
      const limit = animated ? WEBP_ANIM_LIMIT : WEBP_STATIC_LIMIT;
      const ladder = animated
        ? [{ q: 70, fps: p.fps }, { q: 55, fps: Math.min(p.fps, 12) }, { q: 40, fps: Math.min(p.fps, 10) }, { q: 28, fps: 8 }, { q: 18, fps: 6 }]
        : [{ q: 85 }, { q: 65 }, { q: 45 }, { q: 30 }, { q: 18 }];
      for (const step of ladder) {
        const fpsFilter = animated && step.fps !== p.fps ? `fps=${step.fps},` : '';
        bytes = await encode(
          ['-an', '-c:v', 'libwebp', '-lossless', '0', '-q:v', String(step.q), '-compression_level', '5', ...(animated ? ['-loop', '0'] : ['-frames:v', '1'])],
          `[c2]${fpsFilter}format=yuva420p[out]`
        );
        if (bytes <= limit) break;
      }
      if (bytes > limit) {
        warnings.push(
          `Sticker is ${Math.round(bytes / 1024)} KB; WhatsApp wants ≤ ${Math.round(limit / 1024)} KB. Shorten the clip or lower the speed/frame rate and export again.`
        );
      }
    }
    return { url: `/out/${path.basename(outFile)}`, file: path.basename(outFile), format, ext, bytes, duration: format === 'webp-static' ? 0 : outDur, warnings };
  } finally {
    release();
    for (const t of temps) fs.rm(t, { force: true }, () => {});
  }
}

module.exports = { render, normalize, resolveMedia };
