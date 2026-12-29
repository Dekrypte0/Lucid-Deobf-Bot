/**
 * Voltfuscator adapter (v2.26-era container-upgrade family).
 *
 * Voltfuscator (CFF + Feistel/Nyx round key schedules) dedicated decoder.
 * The heavy CFF class is already handled in-pipeline by deflatten.js +
 * rpo-deflat.js; the vendor decoder re-engages automatically when present.
 */
import fs from 'node:fs';
import path from 'node:path';
import { VENDOR_ROOT, findPython } from './py-vendor.js';
import { spawnHardened } from './security.js';

const ENTRY = path.join(VENDOR_ROOT, 'voltdeob', 'deobf.py');

export function hasVoltdeob() {
  return fs.existsSync(ENTRY) && Boolean(findPython());
}

/**
 * @returns {Promise<{ok:boolean, code?:string, how?:string}|null>}
 */
export async function deobfuscateVoltfuscator(source, { filename = 'input.lua', timeoutMs = 120_000 } = {}) {
  if (!hasVoltdeob()) return null;
  try {
    const innerS = Math.max(15, Math.floor(timeoutMs / 1000) - 5);
    const r = await spawnHardened(findPython(), [ENTRY, '-', '-', '--timeout', String(innerS)], {
      timeoutMs, label: 'voltdeob', maxBuffer: 32 * 1024 * 1024, input: String(source ?? ''),
    });
    const out = String(r.stdout || '');
    if (r.code !== 0 || !out.trim()) {
      const why = String(r.stderr || '').trim().split('\n').slice(-3).join(' | ').slice(0, 300);
      return { ok: false, error: `voltdeob exit ${r.code}${why ? ` - ${why}` : ''}` };
    }
    // Aero's voltdeob prefixes partial results with an honest marker comment.
    const partial = /^--\s*voltfuscator\b.*\bPARTIAL\b/m.test(out);
    return {
      ok: true,
      code: out,
      how: partial
        ? 'Voltfuscator devirtualization (vendored Aero engine - PARTIAL: inner bytecode not fully decompiled)'
        : 'Voltfuscator devirtualization (vendored Aero engine)',
      ...(partial ? { verification: { status: 'partial', note: 'Voltfuscator partial recovery - see header' } } : {}),
    };
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 200) };
  }
}
