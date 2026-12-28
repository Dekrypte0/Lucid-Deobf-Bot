/**
 * Lucid Deobf Bot — content-addressed result cache (v2.29.0).
 *
 * The same sample gets uploaded repeatedly (owner re-tests, users retry after
 * a paste failure, shared obfuscated loaders). Every pipeline run is
 * deterministic for a given input bytes + filename, so a small bounded LRU
 * turns repeat uploads into instant responses. In-flight requests for the
 * same content are de-duplicated onto one execution.
 *
 * Cache keys include the buffer hash, filename (the filename carries the
 * PlaceId prelude used by the v14 trace lane), `hintId` and the pinned family
 * identity (`forced.id` / `forced.tag` / `forced.version`). The `onStage` progress observer is
 * NOT part of the key — the Discord job always passes one, so dropping it from
 * the cache gate is what makes repeat uploads instant in production; cache
 * hits notify the observer with a `cache-hit` stage.
 */
import crypto from 'node:crypto';

const TTL_MS = 10 * 60_000;
const MAX_ENTRIES = 64;
const MAX_INPUT_BYTES = 4 * 1024 * 1024;
const MAX_RESULT_BYTES = 2 * 1024 * 1024;

const store = new Map(); // key -> { at, result }
const inflight = new Map(); // key -> Promise<result>
const stats = { hits: 0, misses: 0, stores: 0, evictions: 0, deduped: 0 };

/** Compute the cache key for a pipeline request, or null when not cacheable. */
export function cacheKeyFor({ buffer, filename = '', hintId = null, forced = null, timeoutMs = null } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > MAX_INPUT_BYTES) return null;
  // An expired/zero budget changes the contract of a run (skip lanes, return a
  // budget-limited partial) — never reuse a full-budget result for it.
  if (timeoutMs != null && !(Number(timeoutMs) > 0)) return null;
  const forcedKey = forced ? `${forced.id || ''}:${forced.tag || ''}:${forced.version || ''}` : '';
  return crypto.createHash('sha256')
    .update(buffer)
    .update('\0').update(String(filename))
    .update('\0').update(String(hintId || ''))
    .update('\0').update(forcedKey)
    .update('\0').update(timeoutMs == null ? '' : String(timeoutMs))
    .digest('hex');
}

export function cacheGet(key) {
  if (!key) return null;
  const entry = store.get(key);
  if (!entry) { stats.misses += 1; return null; }
  if (Date.now() - entry.at > TTL_MS) {
    store.delete(key);
    stats.misses += 1;
    return null;
  }
  // LRU refresh.
  store.delete(key);
  store.set(key, entry);
  stats.hits += 1;
  return entry.result;
}

export function cacheSet(key, result) {
  if (!key || !result) return false;
  const size = Number(result.recoveredSize || result.code?.length || 0);
  if (size > MAX_RESULT_BYTES) return false;
  store.delete(key);
  store.set(key, { at: Date.now(), result });
  stats.stores += 1;
  while (store.size > MAX_ENTRIES) {
    const oldest = store.keys().next().value;
    store.delete(oldest);
    stats.evictions += 1;
  }
  return true;
}

export function cacheInflightGet(key) {
  const pending = key ? (inflight.get(key) || null) : null;
  if (pending) stats.deduped += 1;
  return pending;
}
export function cacheInflightSet(key, promise) {
  if (key) inflight.set(key, promise);
}
export function cacheInflightDelete(key) {
  if (key) inflight.delete(key);
}

export function clearResultCache() {
  store.clear();
  inflight.clear();
}

export function resultCacheStats() {
  return { ...stats, entries: store.size, inflight: inflight.size };
}

/** Deep-enough clone of a pipeline result so callers can never mutate cached state. */
export function cloneResult(r) {
  if (!r || typeof r !== 'object') return r;
  const out = { ...r };
  if (Buffer.isBuffer(r.outputBuffer)) out.outputBuffer = Buffer.from(r.outputBuffer);
  else if (r.outputBuffer instanceof Uint8Array) out.outputBuffer = Buffer.from(r.outputBuffer);
  if (Array.isArray(r.stages)) out.stages = r.stages.map((s) => ({ ...s }));
  if (Array.isArray(r.layers)) out.layers = r.layers.map((l) => ({ ...l }));
  if (r.detected) {
    out.detected = {
      ...r.detected,
      evidence: Array.isArray(r.detected.evidence) ? [...r.detected.evidence] : r.detected.evidence,
      candidates: Array.isArray(r.detected.candidates)
        ? r.detected.candidates.map((c) => ({
          ...c,
          evidence: Array.isArray(c.evidence) ? [...c.evidence] : c.evidence,
        }))
        : r.detected.candidates,
    };
  }
  if (r.verification) out.verification = { ...r.verification };
  if (r.engine) out.engine = { ...r.engine };
  if (r.readability) out.readability = { ...r.readability };
  if (r.residual) {
    out.residual = {
      ...r.residual,
      signals: Array.isArray(r.residual.signals) ? [...r.residual.signals] : r.residual.signals,
    };
  }
  return out;
}
