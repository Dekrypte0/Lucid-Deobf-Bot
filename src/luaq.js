/**
 * LuaQ/Luwave adapter (v2.26-era container-upgrade family).
 *
 * LuaQ/Luwave builds bridge C-SHA256 keyed Luau runtimes — the jailed dumper
 * covers the runtime class; the vendor bridge re-engages when present.
 */
import fs from 'node:fs';
import path from 'node:path';
import { VENDOR_ROOT, findPython } from './py-vendor.js';
import { spawnHardened } from './security.js';

const ENTRY = path.join(VENDOR_ROOT, 'luaq', 'deobf.py');

export function hasLuaQ() {
  return fs.existsSync(ENTRY) && Boolean(findPython());
}

/**
 * @returns {Promise<{ok:boolean, code?:string, how?:string}|null>}
 */
export async function deobfuscateLuaQ(source, { filename = 'input.lua', timeoutMs = 90_000 } = {}) {
  if (!hasLuaQ()) return null;
  try {
    const innerS = Math.max(15, Math.floor(timeoutMs / 1000) - 5);
    const r = await spawnHardened(findPython(), [ENTRY, '-', '-', '--timeout', String(innerS)], {
      timeoutMs, label: 'luaq', maxBuffer: 32 * 1024 * 1024, input: String(source ?? ''),
    });
    const out = String(r.stdout || '');
    if (r.code !== 0 || !out.trim()) {
      const why = String(r.stderr || '').trim().split('\n').slice(-3).join(' | ').slice(0, 300);
      return { ok: false, error: `luaq exit ${r.code}${why ? ` - ${why}` : ''}` };
    }
    const partial = /^--\s*(?:luaq|relua)\b.*\b(?:PARTIAL|salvaged)\b/im.test(out.slice(0, 400));
    return {
      ok: true,
      code: out,
      how: partial
        ? 'LuaQ/Luwave runtime dump (vendored Aero engine - PARTIAL: salvaged trace)'
        : 'LuaQ/Luwave runtime dump (vendored Aero engine)',
      ...(partial ? { verification: { status: 'partial', note: 'LuaQ partial runtime trace - see header' } } : {}),
    };
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 200) };
  }
}
