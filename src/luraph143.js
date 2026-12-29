/**
 * Luraph v14.1–14.5 adapter (v2.26-era container-upgrade family).
 *
 * These builds deserialize from a custom wire with per-build constant keys.
 * The vendored v14.3 Python toolchain (extract_dispatch/const_parser/CFG)
 * re-engages when vendor/luraph143 returns; until then the tier is honest
 * absence and the sample falls through to the harness devirt + jail tiers
 * (which lift the runtime-decrypted class).
 */
import fs from 'node:fs';
import path from 'node:path';
import { VENDOR_ROOT, findPython } from './py-vendor.js';
import { spawnHardened } from './security.js';

const ENTRY = path.join(VENDOR_ROOT, 'luraph143', 'daily_cli.py');

export function hasLuraph143() {
  return fs.existsSync(ENTRY) && Boolean(findPython());
}

/**
 * @returns {Promise<{ok:boolean, code?:string, how?:string, verification?:object}|null>}
 */
export async function deobfuscateLuraph143(source, { filename = 'input.lua', timeoutMs = 60_000, version = null } = {}) {
  if (!hasLuraph143()) return null;
  try {
    const r = await spawnHardened(findPython(), [ENTRY, '--from-stdin', '--to-stdout'], {
      timeoutMs, label: 'luraph143', maxBuffer: 64 * 1024 * 1024, input: String(source ?? ''),
    });
    const out = String(r.stdout || '');
    if (r.code !== 0 || !out.trim()) {
      const why = String(r.stderr || '').trim().split('\n').slice(-3).join(' | ').slice(0, 300);
      return { ok: false, error: `luraph143 exit ${r.code}${why ? ` - ${why}` : ''}` };
    }
    return { ok: true, code: out, how: `Luraph ${version || 'v14.1–14.5'} static devirt (vendored toolchain)` };
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 200) };
  }
}
