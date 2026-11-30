const path = require('node:path');
require('dotenv').config({ quiet: true });

const ROOT = path.resolve(__dirname, '..');

function ffmpegPath() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  try {
    return require('ffmpeg-static') || 'ffmpeg';
  } catch {
    return 'ffmpeg'; // fall back to a system-wide install
  }
}

module.exports = {
  ROOT,
  DATA_DIR: path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data')),
  PORT: Number(process.env.PORT) || 3000,
  // Loopback by default so the app is only reachable from this machine.
  HOST: process.env.HOST || '127.0.0.1',
  FFMPEG: ffmpegPath(),
  GIPHY_API_KEY: process.env.GIPHY_API_KEY || '',
  TENOR_API_KEY: process.env.TENOR_API_KEY || '',
  USER_AGENT:
    process.env.USER_AGENT ||
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
  MAX_DOWNLOAD_BYTES: 80 * 1024 * 1024,
  MAX_UPLOAD_BYTES: 100 * 1024 * 1024,
};
