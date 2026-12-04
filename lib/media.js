// ffmpeg helpers: run, probe, classify files.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { FFMPEG } = require('./config');

const AUDIO_EXT = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac', '.opus', '.oga']);
const VIDEO_EXT = new Set(['.mp4', '.webm', '.mov', '.m4v', '.mkv']);
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const ALLOWED_EXT = new Set([...AUDIO_EXT, ...VIDEO_EXT, ...IMAGE_EXT, '.gif']);

function run(args, { timeoutMs = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(FFMPEG, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    let stdout = '';
    p.stdout.on('data', (d) => {
      stdout = (stdout + d).slice(-200000);
    });
    const timer = setTimeout(() => {
      p.kill('SIGKILL');
      reject(Object.assign(new Error('ffmpeg timed out'), { status: 504 }));
    }, timeoutMs);
    p.stderr.on('data', (d) => {
      stderr = (stderr + d).slice(-60000);
    });
    p.on('error', (e) => {
      clearTimeout(timer);
      reject(Object.assign(new Error(`Could not start ffmpeg (${e.code || e.message}). Install ffmpeg or set FFMPEG_PATH.`), { status: 500 }));
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stderr, stdout });
    });
  });
}

/** Read duration / size / streams by parsing `ffmpeg -i` output (no ffprobe needed). */
async function probe(file) {
  const { stderr } = await run(['-hide_banner', '-i', file]);
  const dur = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  const size = /Video:.*?,\s*(\d{2,5})x(\d{2,5})/.exec(stderr);
  return {
    duration: dur ? +dur[1] * 3600 + +dur[2] * 60 + parseFloat(dur[3]) : null,
    width: size ? +size[1] : null,
    height: size ? +size[2] : null,
    hasVideo: /Stream #\d+:\d+[^\n]*: Video:/.test(stderr),
    hasAudio: /Stream #\d+:\d+[^\n]*: Audio:/.test(stderr),
  };
}

/** Animated WebP (VP8X chunk with the animation flag): ffmpeg here cannot decode it and would stall. */
function isAnimatedWebp(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(32);
    fs.readSync(fd, b, 0, 32, 0);
    fs.closeSync(fd);
    return b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' && b.toString('latin1', 12, 16) === 'VP8X' && (b[20] & 0x02) !== 0;
  } catch {
    return false;
  }
}

function classify(ext, info) {
  ext = ext.toLowerCase();
  if (AUDIO_EXT.has(ext)) return info.hasAudio ? 'audio' : null;
  if (ext === '.gif') return info.hasVideo ? 'gif' : null;
  if (VIDEO_EXT.has(ext)) {
    if (info.hasVideo) return 'video';
    return info.hasAudio ? 'audio' : null;
  }
  if (IMAGE_EXT.has(ext)) {
    if (!info.hasVideo) return null;
    return ext === '.webp' && info.duration > 0 ? 'gif' : 'image';
  }
  return null;
}

const SUBDIR = { audio: 'sounds', gif: 'gifs', video: 'videos', image: 'images' };

const MIME_EXT = {
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/ogg': '.ogg',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/mp4': '.m4a',
  'audio/aac': '.aac',
  'audio/flac': '.flac',
};

function extFromUrl(u) {
  try {
    const e = path.extname(new URL(u).pathname).toLowerCase();
    return ALLOWED_EXT.has(e) ? e : null;
  } catch {
    return null;
  }
}

async function capabilities() {
  try {
    const { stdout, code } = await run(['-hide_banner', '-encoders'], { timeoutMs: 15000 });
    return { ffmpeg: code === 0, webp: /\blibwebp\b/.test(stdout), h264: /\blibx264\b/.test(stdout) };
  } catch {
    return { ffmpeg: false, webp: false, h264: false };
  }
}

module.exports = { run, probe, classify, isAnimatedWebp, SUBDIR, MIME_EXT, ALLOWED_EXT, extFromUrl, capabilities };
