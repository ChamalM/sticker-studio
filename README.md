# Sticker Studio

Local web app: browse sounds (scraped from myinstants.com) and GIFs, upload your own MP3/GIF/video/image,
edit them, and export a WhatsApp sticker or a video with sound.

## Run

```bash
npm install
npm start          # http://localhost:3000
```

Needs Node 20+. ffmpeg is bundled (`ffmpeg-static`); set `FFMPEG_PATH` to use your own.
Optional: copy `.env.example` to `.env` and add a free `GIPHY_API_KEY` for reliable GIF search.

## Features

- **Sounds tab**: trending list from `myinstants.com/en/index/us/`, search, preview, "Use".
- **GIFs tab**: Giphy (key) → Tenor API (key) → tenor.com page scrape (no key, best effort). Also "scrape media from any web page URL".
- **My files**: upload MP3/WAV/OGG/M4A, GIF, MP4/WebM/MOV, PNG/JPG/WebP (drag & drop works). Stored in `data/`.
- **Editor**: move/zoom, rotate, flip, fill/fit, brightness/contrast/saturation/blur/B&W/sepia, text, emoji, freehand drawing, trim, speed, sound clip start/length/volume/fades, loop visuals to fill the sound.
- **Export**: animated WebP sticker (auto-compressed toward WhatsApp's 500 KB limit), static WebP (100 KB), MP4 with sound, GIF. Download or Share (Web Share API).

## Install as an app (PWA)

Open the app in Chrome/Edge and click **Install app** (top right) or the install icon in the address bar.
On iOS Safari: Share → Add to Home Screen. Installing requires `localhost` or HTTPS; over plain-http on your LAN
the browser won't offer it. The service worker caches only the app shell, so the UI opens offline, but sounds, GIFs,
uploads and exporting still need the server running.

## Standalone sound scraper

```bash
node scraper/myinstants.js --region us --pages 3 --out sounds.json
node scraper/myinstants.js --q "vine boom" --download ./sounds
```

## Important limits

- **WhatsApp stickers cannot contain sound.** A sticker + sound is exported as an MP4 (sent as a video), or send the WebP sticker and the audio separately.
- The Share button needs HTTPS or `localhost`. On a phone over plain-http LAN it falls back to download. Desktop: download, then attach in WhatsApp.
- WhatsApp's sticker maker and sticker-pack apps accept 512×512 WebP; exact behaviour differs by platform and version.
- myinstants.com and GIF sites may rate-limit or block scrapers, and their content is user-uploaded and often copyrighted. Check their terms, and be careful before publishing a public app or pack built on it. The scraper caches results and spaces out CLI requests.

## Security (local use)

Binds to `127.0.0.1`, rejects foreign Host/Origin headers, refuses private-network URLs when importing, validates upload types by probing with ffmpeg, and confines render inputs to `data/media`.

## Tests

`npm test` (parsers with mock HTML, SSRF guard, and ffmpeg render pipeline end-to-end).
