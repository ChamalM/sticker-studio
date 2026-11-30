// Tiny in-memory TTL cache so we don't hammer remote sites on every page load.
const store = new Map();

async function cached(key, ttlMs, fn) {
  const hit = store.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = await fn();
  store.set(key, { value, expires: Date.now() + ttlMs });
  if (store.size > 200) store.delete(store.keys().next().value);
  return value;
}

module.exports = { cached };
