/**
 * LuaST adapter (v2.26-era container-upgrade family).
 *
 * LuaST (luast.clv.cloud) levels 1–3 are wrapper/string-array schemes — the
 * static peel + jailed dumper already recover those (see pipeline luast wall
 * note). This adapter is the dedicated vendor bridge; honest absence keeps
 * the pipeline routing unchanged.
 */
import fs from 'node:fs';
import path from 'node:path';
import { VENDOR_ROOT, findPython } from './py-vendor.js';
import { spawnHardened } from './security.js';

const ENTRY = path.join(VENDOR_ROOT, 'luast', 'deobf.py');

export function hasLuaST() {
  return fs.existsSync(ENTRY) && Boolean(findPython());
}

/**
 * @returns {Promise<{ok:boolean, code?:string, how?:string}|null>}
 */
export async function deobfuscateLuaST(source, { filename = 'input.lua', timeoutMs = 45_000 } = {}) {
  if (!hasLuaST()) return null;
  try {
    const r = await spawnHardened(findPython(), [ENTRY, '-', '-'], {
      timeoutMs, label: 'luast', maxBuffer: 32 * 1024 * 1024, input: String(source ?? ''),
    });
    if (r.code !== 0 || !String(r.stdout || '').trim()) {
      const why = String(r.stderr || '').trim().split('\n').slice(-3).join(' | ').slice(0, 300);
      return { ok: false, error: `luast exit ${r.code}${why ? ` - ${why}` : ''}` };
    }
    return { ok: true, code: String(r.stdout), how: 'LuaST static decode (vendored)' };
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 200) };
  }
}
