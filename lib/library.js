// Persistent index of everything the user has imported/uploaded (data/library.json).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DATA_DIR } = require('./config');

const FILE = path.join(DATA_DIR, 'library.json');
let items = null;
let writing = Promise.resolve();

function load() {
  if (items) return items;
  try {
    items = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (!Array.isArray(items)) items = [];
  } catch {
    items = [];
  }
  return items;
}

function save() {
  const snapshot = JSON.stringify(items, null, 2);
  writing = writing.then(() => fs.promises.writeFile(FILE, snapshot)).catch(() => {});
  return writing;
}

const makeId = (seed) => crypto.createHash('sha1').update(seed || crypto.randomBytes(8)).digest('hex').slice(0, 12);

function list() {
  return [...load()].sort((a, b) => b.added - a.added);
}
const get = (id) => load().find((i) => i.id === id) || null;
const getBySrc = (src) => load().find((i) => i.src === src) || null;

async function add(item) {
  load();
  const existing = items.findIndex((i) => i.id === item.id);
  if (existing >= 0) items.splice(existing, 1);
  items.push({ ...item, added: Date.now() });
  await save();
  return item;
}

async function remove(id) {
  load();
  const i = items.findIndex((x) => x.id === id);
  if (i < 0) return false;
  const [it] = items.splice(i, 1);
  const abs = path.join(DATA_DIR, 'media', it.src.replace(/^\/media\//, ''));
  await fs.promises.rm(abs, { force: true });
  await save();
  return true;
}

module.exports = { list, get, getBySrc, add, remove, makeId };
