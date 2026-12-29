/**
 * IronBrew 1 adapter (v2.26-era container-upgrade family).
 *
 * IronBrew 1 (AztupBrew lineage) symbolic closure-capture devirtualizer.
 * The engine's `aztup-brew` family sweep + jail capture cover the common
 * builds; the vendor bridge re-engages when present.
 */
import fs from 'node:fs';
import path from 'node:path';
import { VENDOR_ROOT, findPython } from './py-vendor.js';
import { spawnHardened } from './security.js';

const ENTRY = path.join(VENDOR_ROOT, 'ironbrew1', 'deobf.py');

export function hasIronBrew1() {
  return fs.existsSync(ENTRY) && Boolean(findPython());
}

/**
 * @returns {Promise<{ok:boolean, code?:string, how?:string}|null>}
 */
export async function deobfuscateIronBrew1(source, { filename = 'input.lua', timeoutMs = 75_000 } = {}) {
  if (!hasIronBrew1()) return null;
  try {
    const innerS = Math.max(15, Math.floor(timeoutMs / 1000) - 5);
    const r = await spawnHardened(findPython(), [ENTRY, '-', '-', '--timeout', String(innerS)], {
      timeoutMs, label: 'ironbrew1', maxBuffer: 32 * 1024 * 1024, input: String(source ?? ''),
    });
    const out = String(r.stdout || '');
    if (r.code !== 0 || !out.trim()) {
      const why = String(r.stderr || '').trim().split('\n').slice(-3).join(' | ').slice(0, 300);
      return { ok: false, error: `ironbrew1 exit ${r.code}${why ? ` - ${why}` : ''}` };
    }
    const partial = /^--\s*ironbrew1\b.*\bPARTIAL\b/im.test(out.slice(0, 400));
    return {
      ok: true,
      code: out,
      how: partial
        ? 'IronBrew 1 closure-capture devirtualization (vendored Aero engine - PARTIAL)'
        : 'IronBrew 1 closure-capture devirtualization (vendored Aero engine)',
      ...(partial ? { verification: { status: 'partial', note: 'IronBrew 1 partial recovery - see header' } } : {}),
    };
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 200) };
  }
}
