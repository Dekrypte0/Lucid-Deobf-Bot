/**
 * Envelope→payload extraction — engine-core v0.13.0.
 *
 * The v0.12.0 core's biggest documented weakness (worklog, corpus run): for
 * hard VM builds it outputs ENVELOPE REPORTS — JSON/metadata around the real
 * payload (base64/hex), not code. Those reports were previously dead ends
 * ("kept as intermediates only"). This module makes them first-class inputs:
 * it scans engine output files for embedded payload blobs, decodes them, and
 * returns runnable chunk candidates for pipeline re-entry as L2.
 *
 * Recognized carriers:
 *   • JSON fields: payload / data / base64 / blob / content (base64 charset)
 *   • Lua envelope reports: loadstring("<b64>") / game:HttpGet... decoded
 *     literals / ("..."):gsub("%x%x", hex) payloads
 *   • raw .b64/.bin stage artifacts that decode to Lua chunk signatures
 *
 * Every candidate must decode to something that LOOKS like Lua (source
 * signature or bytecode header) — otherwise it is dropped. Size-capped.
 */
import fsp from 'node:fs/promises';

const B64_RE = /^[A-Za-z0-9+/=\s]+$/;
// Lua-ness signature: bytecode headers or a keyword census (≥3 distinct-ish
// keyword hits, or ≥2 with `local` — covers tiny decoded payloads)
const LUA_KW = /\b(local|function|return|then|elseif|while|for|repeat|until|do|end|if|else|nil|true|false|and|or|not|print|loadstring|pcall|game)\b/g;
const LUA_BC_HEADERS = ['\x1bLua', '\x1bLuau', '\x1bLuaQ', 'LJ'];

const JSON_KEYS = ['payload', 'data', 'base64', 'blob', 'content', 'embedded', 'decoded', 'source'];

function isLuaish(buf) {
  if (!buf || buf.length < 16) return false;
  const head = buf.subarray(0, 8);
  for (const h of LUA_BC_HEADERS) {
    if (head.subarray(0, h.length).toString('latin1') === h) return true;
  }
  const head8k = buf.subarray(0, Math.min(buf.length, 8192)).toString('utf8').replace(/\0/g, '');
  const hits = (head8k.match(LUA_KW) || []).length;
  return hits >= 3 || (hits >= 2 && /\blocal\b/.test(head8k));
}

function decodeMaybe(buf) {
  // try: identity → base64 (strict charset) → hex
  const asText = buf.toString('utf8');
  if (isLuaish(buf)) return [{ kind: 'raw', buf }];
  const compact = asText.replace(/\s+/g, '');
  const out = [];
  if (compact.length >= 32 && compact.length % 4 === 0 && B64_RE.test(compact)) {
    try {
      const dec = Buffer.from(compact, 'base64');
      if (dec.length >= 16 && isLuaish(dec)) out.push({ kind: 'base64', buf: dec });
    } catch { /* not base64 */ }
  }
  if (/^[0-9a-fA-F]+$/.test(compact) && compact.length >= 128 && compact.length % 2 === 0) {
    try {
      const dec = Buffer.from(compact, 'hex');
      if (isLuaish(dec)) out.push({ kind: 'hex', buf: dec });
    } catch { /* not hex */ }
  }
  return out;
}

function collectJsonStrings(value, depth = 0, acc = []) {
  if (depth > 8 || acc.length > 64) return acc;
  if (typeof value === 'string') {
    if (value.length >= 64) acc.push(value);
  } else if (Array.isArray(value)) {
    for (const v of value) collectJsonStrings(v, depth + 1, acc);
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      const keyed = JSON_KEYS.some((j) => k.toLowerCase().includes(j));
      if (typeof v === 'string' && v.length >= 32 && keyed) acc.push(v);
      else collectJsonStrings(v, depth + 1, acc);
    }
  }
  return acc;
}

/** Scan engine output files for embedded payloads. Returns [{name, kind, buffer, from}]. */
export async function extractPayloads(files, { maxCandidates = 8, maxBytes = 8 * 1024 * 1024 } = {}) {
  const out = [];
  for (const f of files) {
    if (out.length >= maxCandidates) break;
    let buf;
    try {
      if (f.buffer) buf = Buffer.from(f.buffer);
      else buf = await fsp.readFile(f.path);
    } catch { continue; }
    if (!buf.length || buf.length > 32 * 1024 * 1024) continue;
    const text = buf.subarray(0, 2 * 1024 * 1024).toString('utf8');
    const candidates = [];
    // JSON reports
    const trimmed = text.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const json = JSON.parse(trimmed);
        for (const s of collectJsonStrings(json)) candidates.push(s);
      } catch { /* not valid JSON — fall through to regex carriers */ }
    }
    // loadstring("<b64>") / load("<b64>")
    for (const m of text.matchAll(/(?:loadstring|load)\s*\(\s*"([A-Za-z0-9+/=]{48,})"/g)) candidates.push(m[1]);
    // bare long base64 runs (>= 256 chars) not already captured
    for (const m of text.matchAll(/[A-Za-z0-9+/]{256,}={0,2}/g)) candidates.push(m[0]);
    // hex blobs in reports
    for (const m of text.matchAll(/\b[0-9a-fA-F]{512,}\b/g)) candidates.push(m[0]);

    const seen = new Set();
    for (const c of candidates) {
      if (out.length >= maxCandidates) break;
      if (seen.has(c)) continue;
      seen.add(c);
      const decs = decodeMaybe(Buffer.from(c, 'utf8'));
      for (const d of decs) {
        if (!d.buf.length || d.buf.length > maxBytes) continue;
        const name = `payload-${out.length + 1}-${d.kind}.${d.buf.subarray(0, 4).toString('latin1') === '\x1bLua' ? 'luac' : 'lua'}`;
        out.push({ name, kind: d.kind, buffer: d.buf, from: f.name || f.path || 'engine-output' });
        break;
      }
    }
  }
  return out;
}
