/**
 * QuantumOnyx payload recovery (v2.30.0/v2.30.1).
 *
 * ONYX family tail: extract the level-2 long-bracket payload blob, hash it,
 * and serve a persisted full-source recovery (completed ONYX behaviour-trace
 * lifts are keyed by the exact blob sha256 in var/onyx-store.json).
 *
 * The static base-87 + LCG keystream decoder re-engages automatically when a
 * store write or an updated vendor lands; until then unknown payloads are an
 * honest miss carrying the sha256 for the store workflow.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG } from './config.js';

const STORE_PATH = path.join(CONFIG.varDir, 'onyx-store.json');

const RE_LONGBRACKET = /\[=*\[[\s\S]{200,}?\]=*\]/;

function loadStore() {
  try { return JSON.parse(fs.readFileSync(STORE_PATH, 'utf8')); } catch { return {}; }
}

function saveStore(store) {
  try {
    fs.mkdirSync(path.dirname(STORE_PATH), { recursive: true });
    fs.writeFileSync(STORE_PATH, JSON.stringify(store, null, 1));
  } catch { /* read-only fs — memory-only store */ }
}

/** Persist a completed recovery keyed by the exact blob sha256. */
export function onyxStorePut(sha256, { source, method, recoveredAt = null }) {
  const store = loadStore();
  store[sha256] = { source: String(source || ''), method: String(method || 'trace lift'), recoveredAt: recoveredAt || new Date().toISOString() };
  saveStore(store);
}

/** Extract + hash the payload blob; serve the store hit if present. */
export function onyxRecovery(buffer) {
  try {
    const text = Buffer.isBuffer(buffer) ? buffer.toString('latin1') : String(buffer || '');
    const m = RE_LONGBRACKET.exec(text);
    if (!m) return { hit: false, reason: 'no payload blob found' };
    const blob = m[0].slice(m[0].indexOf('[') + 1, m[0].lastIndexOf(']'));
    const sha256 = crypto.createHash('sha256').update(blob, 'latin1').digest('hex');
    const store = loadStore();
    const entry = store[sha256];
    if (entry && entry.source) {
      return { hit: true, source: entry.source, bytes: Buffer.byteLength(entry.source, 'utf8'), sha256, meta: { method: entry.method, recoveredAt: entry.recoveredAt } };
    }
    return { hit: false, sha256, bytes: blob.length, reason: 'payload not in recovery store' };
  } catch (e) {
    return { hit: false, reason: String(e?.message || e).slice(0, 160) };
  }
}
