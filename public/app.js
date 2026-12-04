(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  // ------------------------------------------------------------ helpers
  let toastTimer;
  function toast(msg, isErr) {
    const t = $('#toast');
    t.textContent = msg;
    t.className = 'show' + (isErr ? ' err' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.className = ''), isErr ? 5000 : 2500);
  }
  async function api(url, opts = {}) {
    const init = { ...opts };
    if (opts.json) {
      init.method = opts.method || 'POST';
      init.headers = { 'content-type': 'application/json' };
      init.body = JSON.stringify(opts.json);
    }
    const res = await fetch(url, init);
    let data = {};
    try { data = await res.json(); } catch {}
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const fmt = (n) => (Number.isFinite(n) ? n.toFixed(1) : '0.0');
  const el = (tag, props = {}, ...kids) => {
    const e = Object.assign(document.createElement(tag), props);
    kids.forEach((k) => e.append(k));
    return e;
  };

  // ------------------------------------------------------------ tabs
  $$('.tabs').forEach((nav) =>
    nav.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-tab]');
      if (!b) return;
      const group = nav.dataset.group;
      $$('button', nav).forEach((x) => x.classList.toggle('active', x === b));
      $$(`section[data-group="${group}"]`).forEach((s) => (s.hidden = s.dataset.pane !== b.dataset.tab));
      if (group === 'tool') {
        state.tool = b.dataset.tab;
        if (b.dataset.tab !== 'draw') $('#drawOn').checked = false;
        refreshTimingUi();
      }
    })
  );
  function openTab(group, name) {
    $(`.tabs[data-group="${group}"] button[data-tab="${name}"]`)?.click();
  }

  // ------------------------------------------------------------ state
  const defaults = () => ({
    frame: { zoom: 1, offX: 0, offY: 0, rotate: 0, flipH: false, flipV: false, fit: 'cover' },
    fx: { brightness: 1, contrast: 1, saturation: 1, blur: 0, gray: false, sepia: false },
    timing: { start: 0, end: null, speed: 1, loop: false },
  });
  const state = {
    media: null, // library item
    sound: null, // library item (audio)
    ...defaults(),
    audio: { mode: 'none', start: 0, duration: null, volume: 1, fadeIn: 0, fadeOut: 0 },
    objects: [],
    strokes: [],
    selected: null,
    tool: 'frame',
    nat: { w: 1, h: 1 },
    result: null,
  };
  let mediaEl = null;

  // ------------------------------------------------------------ config / status
  let cfg = {};
  async function loadConfig() {
    try {
      cfg = await api('/api/config');
      const p = cfg.gifProviders || {};
      const src = p.giphy ? 'Giphy' : p.tenor ? 'Tenor' : 'Tenor (web, no key)';
      $('#status').textContent = `${cfg.ffmpeg ? 'ffmpeg ready' : 'ffmpeg MISSING'} · GIFs: ${src}`;
      if (!cfg.ffmpeg) toast('ffmpeg was not found — exporting will fail. See README.', true);
    } catch (e) {
      $('#status').textContent = 'server offline';
    }
  }

  // ------------------------------------------------------------ sounds (myinstants)
  const player = $('#player');
  let playingBtn = null;
  function togglePlay(url, btn) {
    if (playingBtn === btn && !player.paused) {
      player.pause();
      return;
    }
    if (playingBtn) playingBtn.textContent = '▶';
    playingBtn = btn;
    player.src = url;
    player.currentTime = 0;
    player.play().catch(() => toast('Could not play that sound', true));
    btn.textContent = '■';
  }
  player.addEventListener('ended', () => playingBtn && (playingBtn.textContent = '▶'));
  player.addEventListener('pause', () => playingBtn && (playingBtn.textContent = '▶'));

  const sounds = { q: '', page: 1, more: false };
  async function loadSounds(reset) {
    if (reset) {
      sounds.page = 1;
      $('#soundList').innerHTML = '';
    }
    try {
      const r = await api(`/api/sounds?q=${encodeURIComponent(sounds.q)}&page=${sounds.page}`);
      for (const s of r.items) $('#soundList').append(soundRow(s));
      if (!r.items.length && sounds.page === 1) $('#soundList').append(el('p', { className: 'muted', textContent: 'No sounds found.' }));
      sounds.more = r.hasMore;
    } catch (e) {
      sounds.more = false;
      $('#soundList').append(el('p', { className: 'muted', textContent: `Could not load sounds: ${e.message}` }));
    }
    $('#soundMore').hidden = !sounds.more;
  }
  function soundRow(s) {
    const play = el('button', { textContent: '▶', title: 'Preview' });
    play.onclick = () => togglePlay(s.url, play);
    const use = el('button', { textContent: 'Use' });
    const row = el('div', { className: 'item' }, play, el('span', { className: 'name', textContent: s.name, title: s.name }), use);
    use.onclick = async () => {
      row.classList.add('busy');
      try {
        const { item } = await api('/api/import', { json: { url: s.url, name: s.name } });
        setSound(item);
        refreshFiles();
        toast(`Sound: ${item.name}`);
      } catch (e) {
        toast(e.message, true);
      } finally {
        row.classList.remove('busy');
      }
    };
    return row;
  }
  $('#soundForm').onsubmit = (e) => {
    e.preventDefault();
    sounds.q = $('#soundQ').value.trim();
    loadSounds(true);
  };
  $('#soundMore').onclick = () => {
    sounds.page++;
    loadSounds(false);
  };

  // ------------------------------------------------------------ gifs
  const gifs = { q: '', pos: 0, next: null };
  async function loadGifs(reset) {
    if (reset) {
      gifs.pos = 0;
      $('#gifGrid').innerHTML = '';
    }
    try {
      const r = await api(`/api/gifs?q=${encodeURIComponent(gifs.q)}&pos=${encodeURIComponent(gifs.pos)}`);
      for (const g of r.items) $('#gifGrid').append(gifTile(g.preview, g.title, g.url, 'GIF'));
      gifs.next = r.next;
      if (!r.items.length && !gifs.pos) $('#gifGrid').replaceChildren(el('p', { className: 'muted', textContent: 'No GIFs found.' }));
    } catch (e) {
      gifs.next = null;
      $('#gifGrid').append(el('p', { className: 'muted', textContent: `Could not load GIFs: ${e.message}` }));
    }
    $('#gifMore').hidden = !gifs.next;
  }
  function gifTile(preview, title, url, tag, type) {
    const img = el('img', { src: preview, alt: title, loading: 'lazy', referrerPolicy: 'no-referrer' });
    const b = el('button', { title }, img, el('span', { className: 'tag', textContent: tag }));
    b.onclick = async () => {
      b.classList.add('busy');
      try {
        const { item } = await api('/api/import', { json: { url, name: title } });
        refreshFiles();
        if (item.kind === 'audio') setSound(item);
        else await setMedia(item);
      } catch (e) {
        toast(e.message, true);
      } finally {
        b.classList.remove('busy');
      }
    };
    return b;
  }
  $('#gifForm').onsubmit = (e) => {
    e.preventDefault();
    gifs.q = $('#gifQ').value.trim();
    loadGifs(true);
  };
  $('#gifMore').onclick = () => {
    gifs.pos = gifs.next;
    loadGifs(false);
  };

  $('#scrapeForm').onsubmit = async (e) => {
    e.preventDefault();
    const box = $('#scrapeResults');
    box.replaceChildren(el('p', { className: 'muted', textContent: 'Scanning…' }));
    try {
      const { items } = await api('/api/scrape', { json: { url: $('#scrapeUrl').value } });
      box.replaceChildren();
      if (!items.length) box.append(el('p', { className: 'muted', textContent: 'No media found on that page.' }));
      for (const m of items) {
        if (m.type === 'audio') {
          const play = el('button', { textContent: '♪ ' + m.title.slice(0, 14), title: m.title });
          play.onclick = () => (e.shiftKey ? null : togglePlay(m.url, play));
          play.ondblclick = async () => {
            try {
              const { item } = await api('/api/import', { json: { url: m.url, name: m.title } });
              setSound(item);
              refreshFiles();
            } catch (err) { toast(err.message, true); }
          };
          play.title = 'Click to preview, double-click to use as sound';
          box.append(play);
        } else {
          box.append(gifTile(m.type === 'video' ? '' : m.url, m.title, m.url, m.type.toUpperCase()));
        }
      }
    } catch (err) {
      box.replaceChildren(el('p', { className: 'muted', textContent: err.message }));
    }
  };

  // ------------------------------------------------------------ my files / upload
  async function refreshFiles() {
    try {
      const { items } = await api('/api/library');
      const list = $('#fileList');
      list.replaceChildren();
      if (!items.length) list.append(el('p', { className: 'muted', textContent: 'Nothing here yet. Imported GIFs/sounds and uploads show up here.' }));
      for (const it of items) {
        const thumb = it.kind === 'audio' ? el('span', { className: 'ico', textContent: '♪', style: 'display:grid;place-items:center' })
          : it.kind === 'video' ? el('video', { className: 'ico', src: it.src, muted: true, preload: 'metadata' })
          : el('img', { className: 'ico', src: it.src, loading: 'lazy' });
        const use = el('button', { textContent: 'Use' });
        use.onclick = () => (it.kind === 'audio' ? setSound(it) : setMedia(it));
        const del = el('button', { textContent: '✕', title: 'Delete' });
        del.onclick = async () => {
          try {
            await api(`/api/library/${it.id}`, { method: 'DELETE' });
            if (state.media?.id === it.id) clearMedia();
            if (state.sound?.id === it.id) setSound(null);
            refreshFiles();
          } catch (e) { toast(e.message, true); }
        };
        list.append(el('div', { className: 'item' }, thumb, el('span', { className: 'name', textContent: it.name, title: `${it.name} (${it.kind})` }), use, del));
      }
    } catch (e) {
      toast(e.message, true);
    }
  }
  async function uploadFiles(files) {
    if (!files.length) return;
    const fd = new FormData();
    [...files].forEach((f) => fd.append('files', f));
    toast('Uploading…');
    try {
      const r = await api('/api/upload', { method: 'POST', body: fd });
      await refreshFiles();
      openTab('lib', 'files');
      r.errors?.forEach((m) => toast(m, true));
      const media = r.items.find((i) => i.kind !== 'audio');
      const snd = r.items.find((i) => i.kind === 'audio');
      if (snd) setSound(snd);
      if (media) await setMedia(media);
      toast(`Added ${r.items.length} file(s)`);
    } catch (e) {
      toast(e.message, true);
    }
  }
  $('#fileInput').onchange = (e) => {
    uploadFiles(e.target.files);
    e.target.value = '';
  };
  const drop = $('#drop');
  ['dragenter', 'dragover'].forEach((ev) => document.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => document.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  document.addEventListener('drop', (e) => uploadFiles(e.dataTransfer?.files || []));

  // ------------------------------------------------------------ editor: media + frame
  const stage = $('#stage');
  const host = $('#mediaHost');

  function clearMedia() {
    state.media = null;
    host.replaceChildren();
    mediaEl = null;
    $('#stageHint').hidden = false;
    $('#playBtn').disabled = true;
    $('#renderBtn').disabled = true;
    updateSelectionLabel();
  }

  async function setMedia(item) {
    Object.assign(state, defaults());
    state.media = item;
    state.timing.end = item.duration || null;
    host.replaceChildren();
    const node = item.kind === 'video'
      ? el('video', { src: item.src, muted: true, loop: true, playsInline: true, preload: 'auto' })
      : el('img', { src: item.src, draggable: false });
    mediaEl = node;
    host.append(node);
    await new Promise((res) => {
      node.addEventListener(item.kind === 'video' ? 'loadedmetadata' : 'load', res, { once: true });
      node.addEventListener('error', res, { once: true });
    });
    state.nat = item.kind === 'video' ? { w: node.videoWidth || 1, h: node.videoHeight || 1 } : { w: node.naturalWidth || 1, h: node.naturalHeight || 1 };
    if (item.kind === 'video' && Number.isFinite(node.duration)) {
      item.duration = item.duration || node.duration;
      state.timing.end = item.duration;
    }
    $('#stageHint').hidden = true;
    $('#playBtn').disabled = false;
    $('#renderBtn').disabled = false;
    syncControls();
    applyFrame();
    updateSelectionLabel();
    refreshTimingUi();
    if (item.kind === 'image' && state.audio.mode === 'original') setAudioMode('none');
  }

  function cssFilter() {
    const { brightness, contrast, saturation, blur, gray, sepia } = state.fx;
    const D = stage.clientWidth || 512;
    return `brightness(${brightness}) contrast(${contrast}) saturate(${saturation}) grayscale(${gray ? 1 : 0}) sepia(${sepia ? 1 : 0}) blur(${(blur * D) / 512}px)`;
  }
  // Must mirror lib/render.js: flip -> rotate -> scale(cover|contain * zoom) -> offset.
  function applyFrame() {
    if (!mediaEl) return;
    const D = stage.clientWidth;
    const { zoom, offX, offY, rotate, flipH, flipV, fit } = state.frame;
    const { w, h } = state.nat;
    const swap = rotate % 180 !== 0;
    const rw = swap ? h : w;
    const rh = swap ? w : h;
    const k = (fit === 'contain' ? Math.min : Math.max)(D / rw, D / rh) * zoom;
    mediaEl.style.width = `${w * k}px`;
    mediaEl.style.height = `${h * k}px`;
    mediaEl.style.transform = `translate(-50%,-50%) translate(${offX * D}px,${offY * D}px) rotate(${rotate}deg) scale(${flipH ? -1 : 1},${flipV ? -1 : 1})`;
    mediaEl.style.filter = cssFilter();
  }
  window.addEventListener('resize', applyFrame);

  function updateSelectionLabel() {
    $('#selection').textContent = `Media: ${state.media ? state.media.name : 'none'} · Sound: ${state.sound ? state.sound.name : 'none'}`;
  }

  // ---- frame controls
  function syncControls() {
    $('#zoom').value = state.frame.zoom;
    $('#fit').value = state.frame.fit;
    $('#fxBright').value = state.fx.brightness;
    $('#fxContrast').value = state.fx.contrast;
    $('#fxSat').value = state.fx.saturation;
    $('#fxBlur').value = state.fx.blur;
    $('#speed').value = state.timing.speed;
    $('#speedV').textContent = `${state.timing.speed.toFixed(2)}×`;
    $('#loopSound').checked = state.timing.loop;
  }
  const bindRange = (id, fn) => $(id).addEventListener('input', (e) => { fn(parseFloat(e.target.value)); applyFrame(); });
  bindRange('#zoom', (v) => (state.frame.zoom = v));
  bindRange('#fxBright', (v) => (state.fx.brightness = v));
  bindRange('#fxContrast', (v) => (state.fx.contrast = v));
  bindRange('#fxSat', (v) => { state.fx.saturation = v; state.fx.gray = false; });
  bindRange('#fxBlur', (v) => (state.fx.blur = v));
  $('#fit').onchange = (e) => { state.frame.fit = e.target.value; applyFrame(); };
  $('#rotL').onclick = () => { state.frame.rotate = (state.frame.rotate + 270) % 360; applyFrame(); };
  $('#rotR').onclick = () => { state.frame.rotate = (state.frame.rotate + 90) % 360; applyFrame(); };
  $('#flipH').onclick = () => { state.frame.flipH = !state.frame.flipH; applyFrame(); };
  $('#flipV').onclick = () => { state.frame.flipV = !state.frame.flipV; applyFrame(); };
  $('#resetFrame').onclick = () => { state.frame = defaults().frame; syncControls(); applyFrame(); };
  $$('[data-preset]').forEach((b) =>
    b.addEventListener('click', () => {
      const p = b.dataset.preset;
      state.fx = defaults().fx;
      if (p === 'bw') state.fx.gray = true;
      if (p === 'sepia') state.fx.sepia = true;
      if (p === 'vivid') Object.assign(state.fx, { saturation: 1.6, contrast: 1.15 });
      syncControls();
      applyFrame();
    })
  );

  // ------------------------------------------------------------ overlay: text / emoji / drawing
  const ov = $('#overlay');
  const octx = ov.getContext('2d');
  const FONT = '"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",Impact,"Arial Black",sans-serif';

  function setFont(ctx, o, S) {
    const px = o.size * S;
    ctx.font = `${o.type === 'text' ? 'bold ' : ''}${px}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    return px;
  }
  function objLines(o) { return String(o.text).split('\n'); }
  function objBounds(ctx, o, S) {
    const px = setFont(ctx, o, S);
    const lines = objLines(o);
    const w = Math.max(...lines.map((l) => ctx.measureText(l).width));
    const h = px * 1.2 * lines.length;
    return { x: o.x * S - w / 2, y: o.y * S - h / 2, w, h };
  }
  function drawOverlay(ctx, S, withSelection) {
    ctx.clearRect(0, 0, S, S);
    ctx.lineCap = ctx.lineJoin = 'round';
    for (const s of state.strokes) {
      if (!s.pts.length) continue;
      ctx.strokeStyle = s.color;
      ctx.fillStyle = s.color;
      ctx.lineWidth = s.width * S;
      ctx.beginPath();
      s.pts.forEach(([x, y], i) => (i ? ctx.lineTo(x * S, y * S) : ctx.moveTo(x * S, y * S)));
      if (s.pts.length === 1) {
        ctx.arc(s.pts[0][0] * S, s.pts[0][1] * S, (s.width * S) / 2, 0, Math.PI * 2);
        ctx.fill();
      } else ctx.stroke();
    }
    for (const o of state.objects) {
      const px = setFont(ctx, o, S);
      const lines = objLines(o);
      lines.forEach((line, i) => {
        const y = o.y * S + (i - (lines.length - 1) / 2) * px * 1.2;
        if (o.type === 'text' && o.stroke) {
          ctx.lineWidth = px * 0.14;
          ctx.strokeStyle = '#000';
          ctx.strokeText(line, o.x * S, y);
        }
        ctx.fillStyle = o.color;
        ctx.fillText(line, o.x * S, y);
      });
    }
    if (withSelection && state.selected) {
      const b = objBounds(ctx, state.selected, S);
      ctx.save();
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#25d366';
      ctx.strokeRect(b.x - 6, b.y - 6, b.w + 12, b.h + 12);
      ctx.restore();
    }
  }
  const redraw = () => drawOverlay(octx, 512, true);
  function exportOverlay() {
    if (!state.objects.length && !state.strokes.length) return null;
    const c = document.createElement('canvas');
    c.width = c.height = 512;
    drawOverlay(c.getContext('2d'), 512, false);
    return c.toDataURL('image/png');
  }

  function addObject(o) {
    state.objects.push(o);
    selectObject(o);
  }
  function selectObject(o) {
    state.selected = o;
    if (o) {
      if (o.type === 'text') {
        $('#textInput').value = o.text;
        $('#textColor').value = o.color;
        $('#textStroke').checked = !!o.stroke;
      }
      $('#textSize').value = o.size;
    }
    redraw();
  }
  $('#addText').onclick = () => {
    const text = $('#textInput').value.trim();
    if (!text) return toast('Type some text first');
    addObject({ type: 'text', text, x: 0.5, y: 0.5, size: parseFloat($('#textSize').value), color: $('#textColor').value, stroke: $('#textStroke').checked });
  };
  $('#textInput').addEventListener('input', (e) => {
    if (state.selected?.type === 'text' && e.target.value.trim()) { state.selected.text = e.target.value; redraw(); }
  });
  $('#textSize').addEventListener('input', (e) => { if (state.selected) { state.selected.size = parseFloat(e.target.value); redraw(); } });
  $('#textColor').addEventListener('input', (e) => { if (state.selected?.type === 'text') { state.selected.color = e.target.value; redraw(); } });
  $('#textStroke').addEventListener('change', (e) => { if (state.selected?.type === 'text') { state.selected.stroke = e.target.checked; redraw(); } });
  $('#delObj').onclick = () => {
    if (!state.selected) return;
    state.objects = state.objects.filter((o) => o !== state.selected);
    state.selected = null;
    redraw();
  };
  document.addEventListener('keydown', (e) => {
    if ((e.key === 'Delete' || e.key === 'Backspace') && state.selected && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) $('#delObj').click();
  });

  const EMOJI = '😀 😂 🤣 😍 😎 🥳 😭 😡 🤔 😱 🙄 😴 🤯 🥵 🥶 😈 💀 👻 🤡 💩 👍 👎 👏 🙏 💪 👀 🔥 💯 ✨ ❤️ 💔 💥 🎉 🎵 🎶 🔊 💣 ⚡ ⭐ 🌈 🍕 🍔 🍺 ☕ 🐶 🐱 🐸 🐵 🦆 🦄 🚀 ⚽ 🎮 💸 👑 🧠 🫠 🫡 ❓ ❗ ➡️ ⬅️ ✅ ❌'.split(' ');
  $('#emojiGrid').append(...EMOJI.map((em) => {
    const b = el('button', { textContent: em });
    b.onclick = () => addObject({ type: 'emoji', text: em, x: 0.5, y: 0.5, size: 0.22, color: '#000' });
    return b;
  }));

  // ---- drawing
  $('#drawUndo').onclick = () => { state.strokes.pop(); redraw(); };
  $('#drawClear').onclick = () => { state.strokes = []; redraw(); };

  // ---- pointer interaction on the stage
  let drag = null;
  const frac = (e) => {
    const r = stage.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
  };
  function hit(x, y) {
    for (let i = state.objects.length - 1; i >= 0; i--) {
      const b = objBounds(octx, state.objects[i], 512);
      if (x * 512 >= b.x - 8 && x * 512 <= b.x + b.w + 8 && y * 512 >= b.y - 8 && y * 512 <= b.y + b.h + 8) return state.objects[i];
    }
    return null;
  }
  stage.addEventListener('pointerdown', (e) => {
    if (!state.media) return;
    stage.setPointerCapture(e.pointerId);
    const [x, y] = frac(e);
    if ($('#drawOn').checked) {
      const s = { color: $('#drawColor').value, width: parseFloat($('#drawSize').value), pts: [[x, y]] };
      state.strokes.push(s);
      drag = { mode: 'draw', s };
      redraw();
      return;
    }
    const o = hit(x, y);
    if (o) {
      selectObject(o);
      drag = { mode: 'obj', o, dx: o.x - x, dy: o.y - y };
    } else {
      if (state.selected) { state.selected = null; redraw(); }
      drag = { mode: 'pan', x, y, ox: state.frame.offX, oy: state.frame.offY };
    }
  });
  stage.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const [x, y] = frac(e);
    if (drag.mode === 'draw') { drag.s.pts.push([x, y]); redraw(); }
    else if (drag.mode === 'obj') { drag.o.x = clamp(x + drag.dx, 0, 1); drag.o.y = clamp(y + drag.dy, 0, 1); redraw(); }
    else { state.frame.offX = clamp(drag.ox + (x - drag.x), -3, 3); state.frame.offY = clamp(drag.oy + (y - drag.y), -3, 3); applyFrame(); }
  });
  ['pointerup', 'pointercancel'].forEach((ev) => stage.addEventListener(ev, () => (drag = null)));
  stage.addEventListener('wheel', (e) => {
    if (!state.media) return;
    e.preventDefault();
    state.frame.zoom = clamp(state.frame.zoom * (1 - e.deltaY * 0.001), 0.2, 6);
    $('#zoom').value = clamp(state.frame.zoom, 0.2, 4);
    applyFrame();
  }, { passive: false });

  // ------------------------------------------------------------ timing
  function refreshTimingUi() {
    const m = state.media;
    const dur = m?.duration;
    const trimmable = m && m.kind !== 'image' && dur;
    $('#timingNote').textContent = !m ? 'Pick media first.' : !trimmable ? 'Trim and speed apply to GIFs and videos with a known length.' : `Source length ${fmt(dur)}s. GIF previews always loop in full; trimming applies on export.`;
    for (const id of ['#tStart', '#tEnd', '#speed', '#loopSound']) $(id).disabled = !trimmable;
    if (!trimmable) return;
    $('#tStart').max = $('#tEnd').max = dur;
    $('#tStart').value = state.timing.start;
    $('#tEnd').value = state.timing.end ?? dur;
    $('#tStartV').textContent = fmt(state.timing.start);
    $('#tEndV').textContent = fmt(state.timing.end ?? dur);
  }
  $('#tStart').addEventListener('input', (e) => {
    state.timing.start = Math.min(parseFloat(e.target.value), (state.timing.end ?? state.media.duration) - 0.1);
    e.target.value = state.timing.start;
    $('#tStartV').textContent = fmt(state.timing.start);
    if (mediaEl?.tagName === 'VIDEO') mediaEl.currentTime = state.timing.start;
  });
  $('#tEnd').addEventListener('input', (e) => {
    state.timing.end = Math.max(parseFloat(e.target.value), state.timing.start + 0.1);
    e.target.value = state.timing.end;
    $('#tEndV').textContent = fmt(state.timing.end);
  });
  $('#speed').addEventListener('input', (e) => {
    state.timing.speed = parseFloat(e.target.value);
    $('#speedV').textContent = `${state.timing.speed.toFixed(2)}×`;
    if (mediaEl?.tagName === 'VIDEO') mediaEl.playbackRate = state.timing.speed;
  });
  $('#loopSound').onchange = (e) => (state.timing.loop = e.target.checked);

  // ------------------------------------------------------------ sound
  function setAudioMode(mode) {
    state.audio.mode = mode;
    const r = $(`input[name="amode"][value="${mode}"]`);
    if (r) r.checked = true;
  }
  function setSound(item) {
    state.sound = item;
    if (!item) {
      $('#soundName').textContent = 'No sound selected — pick one in the Sounds tab.';
      if (state.audio.mode === 'sound') setAudioMode('none');
    } else {
      const dur = item.duration || 5;
      state.audio.start = 0;
      state.audio.duration = Math.min(dur, 6);
      $('#aStart').max = Math.max(0, dur - 0.2);
      $('#aDur').max = dur;
      $('#aStart').value = 0;
      $('#aDur').value = state.audio.duration;
      $('#aStartV').textContent = '0.0';
      $('#aDurV').textContent = fmt(state.audio.duration);
      $('#soundName').textContent = `${item.name} (${fmt(dur)}s)`;
      setAudioMode('sound');
    }
    updateSelectionLabel();
  }
  $$('input[name="amode"]').forEach((r) => r.addEventListener('change', () => (state.audio.mode = r.value)));
  $('#aStart').addEventListener('input', (e) => {
    state.audio.start = parseFloat(e.target.value);
    $('#aStartV').textContent = fmt(state.audio.start);
    if (state.sound) {
      const room = (state.sound.duration || 5) - state.audio.start;
      if (state.audio.duration > room) { state.audio.duration = Math.max(0.2, room); $('#aDur').value = state.audio.duration; $('#aDurV').textContent = fmt(state.audio.duration); }
    }
  });
  $('#aDur').addEventListener('input', (e) => {
    const room = state.sound ? (state.sound.duration || 5) - state.audio.start : parseFloat(e.target.max);
    state.audio.duration = Math.min(parseFloat(e.target.value), Math.max(0.2, room));
    e.target.value = state.audio.duration;
    $('#aDurV').textContent = fmt(state.audio.duration);
  });
  $('#aVol').addEventListener('input', (e) => { state.audio.volume = parseFloat(e.target.value); player.volume = clamp(state.audio.volume, 0, 1); });
  $('#aFadeIn').addEventListener('input', (e) => (state.audio.fadeIn = parseFloat(e.target.value)));
  $('#aFadeOut').addEventListener('input', (e) => (state.audio.fadeOut = parseFloat(e.target.value)));

  let auditionTimer;
  function playSoundClip() {
    if (!state.sound) return toast('Choose a sound first');
    clearTimeout(auditionTimer);
    player.src = state.sound.src;
    player.currentTime = state.audio.start;
    player.volume = clamp(state.audio.volume, 0, 1);
    player.play().catch(() => {});
    auditionTimer = setTimeout(() => player.pause(), (state.audio.duration || 3) * 1000);
  }
  $('#auditionSound').onclick = playSoundClip;

  $('#playBtn').onclick = () => {
    if (!state.media) return;
    const btn = $('#playBtn');
    if (mediaEl.tagName === 'VIDEO') {
      if (mediaEl.paused) {
        mediaEl.currentTime = state.timing.start;
        mediaEl.playbackRate = state.timing.speed;
        mediaEl.play();
        btn.textContent = '■ Stop';
        const end = state.timing.end ?? mediaEl.duration;
        mediaEl.ontimeupdate = () => { if (mediaEl.currentTime >= end) mediaEl.currentTime = state.timing.start; };
        if (state.audio.mode === 'sound') playSoundClip();
      } else {
        mediaEl.pause();
        player.pause();
        btn.textContent = '▶ Play';
      }
    } else {
      playSoundClip();
    }
  };

  // ------------------------------------------------------------ export
  const FORMAT_NOTE = { webp: 'Animated WhatsApp sticker (512×512, ≤500 KB, silent)', 'webp-static': 'Static WhatsApp sticker (512×512, ≤100 KB)', mp4: 'Sound sticker video (square MP4 with sound)', gif: 'GIF' };
  $('#bgMode').onchange = (e) => ($('#bgColorRow').hidden = e.target.value !== 'color');

  $('#renderBtn').onclick = async () => {
    if (!state.media) return;
    const btn = $('#renderBtn');
    btn.disabled = true;
    btn.textContent = 'Rendering…';
    try {
      const a = state.audio;
      const isMp4 = $('#format').value === 'mp4';
      const timing = { ...state.timing };
      let aDur = a.duration;
      if (isMp4) {
        const end = timing.end ?? state.media.duration;
        if (Number.isFinite(end) && end - timing.start > 5.01) { timing.end = timing.start + 5; toast('Trimmed to 5 s, the length sound stickers use'); }
        if (Number.isFinite(aDur)) aDur = Math.min(aDur, 5);
      }
      const body = {
        media: { kind: state.media.kind, src: state.media.src },
        frame: state.frame,
        fx: state.fx,
        timing,
        audio: { mode: a.mode, src: state.sound?.src, start: a.start, duration: aDur, volume: a.volume, fadeIn: a.fadeIn, fadeOut: a.fadeOut },
        overlay: exportOverlay(),
        output: { format: $('#format').value, bg: $('#bgMode').value === 'color' ? $('#bgColor').value : 'transparent' },
      };
      if (a.mode === 'sound' && !state.sound) body.audio.mode = 'none';
      const r = await api('/api/render', { json: body });
      showResult(r);
    } catch (e) {
      toast(e.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Create';
    }
  };

  function showResult(r) {
    state.result = r;
    const prev = $('#resultPreview');
    const url = `${r.url}?t=${Date.now()}`;
    prev.replaceChildren(r.ext === 'mp4' ? el('video', { src: url, controls: true, autoplay: true, loop: true, playsInline: true }) : el('img', { src: url, alt: 'result' }));
    $('#resultInfo').textContent = `${FORMAT_NOTE[r.format] || r.ext} · ${(r.bytes / 1024).toFixed(0)} KB${r.format === 'webp-static' ? '' : ` · ${r.duration.toFixed(1)}s`}`;
    const w = $('#resultWarn');
    w.replaceChildren(...r.warnings.map((m) => el('li', { textContent: m })));
    const name = (state.media?.name || 'sticker').replace(/[^\w\- ]/g, '_');
    $('#dlBtn').href = `${r.url}?download=1&name=${encodeURIComponent(name)}`;
    $('#soundHow').hidden = r.ext !== 'mp4';
    $('#result').hidden = false;
    $('#result').scrollIntoView({ block: 'nearest' });
  }

  $('#shareBtn').onclick = async () => {
    const r = state.result;
    if (!r) return;
    const mime = { webp: 'image/webp', mp4: 'video/mp4', gif: 'image/gif' }[r.ext];
    try {
      const blob = await (await fetch(r.url)).blob();
      const file = new File([blob], `sticker.${r.ext}`, { type: mime });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: 'Sticker' });
      } else {
        $('#dlBtn').click();
        toast('Sharing files isn’t supported in this browser/connection — downloaded instead. Attach it in WhatsApp.');
      }
    } catch (e) {
      if (e.name !== 'AbortError') toast(e.message, true);
    }
  };

  // keep the Create button's meaning clear when sound + sticker format are mixed
  $('#format').addEventListener('change', () => {
    if ($('#format').value !== 'mp4' && state.audio.mode !== 'none') toast('Choose “🔊 Sound sticker” to keep your audio — WebP and GIF can’t carry sound.');
  });

  // ------------------------------------------------------------ PWA
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  let installEvt = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installEvt = e;
    $('#installBtn').hidden = false;
  });
  $('#installBtn').onclick = async () => {
    if (!installEvt) return;
    installEvt.prompt();
    await installEvt.userChoice.catch(() => {});
    installEvt = null;
    $('#installBtn').hidden = true;
  };
  window.addEventListener('appinstalled', () => ($('#installBtn').hidden = true));

  // ------------------------------------------------------------ voice recorder
  const recMounts = $$('[data-rec]');
  let rec = null;
  const fmtT = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  recMounts.forEach((box) => {
    box.innerHTML = '<button class="recBtn" title="Record">🎙</button><div class="recInfo"><b>Record your voice</b><span class="recTime">Tap the mic to start</span><div class="recMeter"><i></i></div></div><div class="recDone" hidden><audio controls></audio><div class="btns"><button class="recUse">Use this recording</button><button class="recDel">Discard</button></div></div>';
  });
  const recUi = (fn) => recMounts.forEach(fn);
  async function startRec() {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return toast('Recording needs a modern browser on localhost or HTTPS', true);
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
    catch { return toast('Microphone permission denied', true); }
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((m) => MediaRecorder.isTypeSupported(m)) || '';
    const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks = [];
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const an = ctx.createAnalyser(); an.fftSize = 256;
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Uint8Array(an.frequencyBinCount);
    const t0 = Date.now();
    const tick = setInterval(() => {
      an.getByteTimeDomainData(buf);
      const lvl = Math.min(100, Math.max(...buf.map((v) => Math.abs(v - 128))) * 1.6);
      recUi((b) => { $('.recMeter i', b).style.width = lvl + '%'; $('.recTime', b).textContent = '● Recording ' + fmtT((Date.now() - t0) / 1000); });
    }, 80);
    mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    mr.onstop = () => {
      clearInterval(tick); stream.getTracks().forEach((t) => t.stop()); ctx.close();
      const type = mr.mimeType || 'audio/webm';
      const blob = new Blob(chunks, { type });
      const ext = type.includes('mp4') ? '.m4a' : '.webm';
      const d = new Date();
      const file = new File([blob], `Voice ${d.getHours()}-${String(d.getMinutes()).padStart(2, '0')}-${String(d.getSeconds()).padStart(2, '0')}${ext}`, { type });
      rec = null;
      recUi((b) => {
        b.classList.remove('live'); $('.recMeter i', b).style.width = '0';
        $('.recTime', b).textContent = 'Recorded ' + fmtT((Date.now() - t0) / 1000);
        $('.recDone', b).hidden = false; $('.recDone audio', b).src = URL.createObjectURL(blob);
        $('.recUse', b).onclick = async () => { await uploadFiles([file]); $('.recDone', b).hidden = true; };
        $('.recDel', b).onclick = () => { $('.recDone', b).hidden = true; $('.recTime', b).textContent = 'Tap the mic to start'; };
      });
    };
    mr.start();
    rec = mr;
    recUi((b) => { b.classList.add('live'); $('.recDone', b).hidden = true; });
  }
  recMounts.forEach((b) => ($('.recBtn', b).onclick = () => (rec ? rec.stop() : startRec())));
  $('#micTop').onclick = () => { openTab('lib', 'files'); rec ? rec.stop() : startRec(); };

  // ------------------------------------------------------------ boot
  (async function init() {
    redraw();
    refreshTimingUi();
    updateSelectionLabel();
    await loadConfig();
    refreshFiles();
    loadSounds(true);
    loadGifs(true);
  })();
})();
