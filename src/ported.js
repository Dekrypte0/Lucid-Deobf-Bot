/**
 * Vendored OmniDBF family lifters bridge (v2.24.0) — sandboxed worker route.
 *
 * The OmniDBF vendor tree (Clyde / LuaObf / Prostone / IronVeil / MoonVeil
 * static lifters) is NOT present in this deployment — the module keeps the
 * full pipeline contract so routes and tests behave identically, reports
 * honest absence, and upgrades transparently when vendor/omnidbf returns
 * (drop the tree back in place and this bridge finds it).
 */
import fs from 'node:fs';
import path from 'node:path';
import { VENDOR_ROOT, findPython, isRunnableBinary } from './py-vendor.js';
import { spawnHardened } from './security.js';

const OMNI_DIR = path.join(VENDOR_ROOT, 'omnidbf');

/** Families whose PRIMARY route is the ported lifter. Empty until the vendor
 *  tree is restored — these families then fall through to engine + jail. */
export const PORTED_FIRST = new Set(
  fs.existsSync(path.join(OMNI_DIR, 'package.json'))
    ? ['clyde', 'luao', 'prostone', 'ironveil', 'moonveil']
    : [],
);

export function portedFamilyFor(id) {
  if (!fs.existsSync(OMNI_DIR)) return null;
  const map = {
    clyde: { how: 'Clyde loader static lift' },
    luao: { how: 'LuaObf static lift' },
    prostone: { how: 'Prostone VM static lift' },
    ironveil: { how: 'IronVeil static lift' },
    moonveil: { how: 'MoonVeil static lift' },
  };
  return map[id] || null;
}

function workerPath() {
  const p = path.join(OMNI_DIR, 'worker.js');
  return fs.existsSync(p) ? p : null;
}

/**
 * @returns {Promise<{ok:boolean, output?:string, how?:string, error?:string}>}
 */
export async function runPorted(id, inputPath, { timeoutMs = 180_000 } = {}) {
  const fam = portedFamilyFor(id);
  if (!fam) return { ok: false, error: 'OmniDBF vendor tree not present in this deployment (graceful absence)' };
  const wp = workerPath();
  const py = findPython();
  if (!wp) return { ok: false, error: 'OmniDBF worker missing' };
  try {
    if (isRunnableBinary(wp)) {
      const r = await spawnHardened(process.execPath, [wp, id, inputPath], { timeoutMs, label: 'ported-worker', maxBuffer: 64 * 1024 * 1024 });
      const line = String(r.stdout || '').trim().split('\n').filter(Boolean).pop();
      if (!line) return { ok: false, error: `ported worker exit ${r.code}` };
      const data = JSON.parse(line);
      if (!data.ok) return { ok: false, error: data.error || 'no recovery' };
      return { ok: true, output: String(data.output || ''), how: fam.how };
    }
    if (py) {
      const script = path.join(OMNI_DIR, 'lift.py');
      if (fs.existsSync(script)) {
        const r = await spawnHardened(py, [script, id, inputPath], { timeoutMs, label: 'ported-py', maxBuffer: 64 * 1024 * 1024 });
        const out = String(r.stdout || '');
        if (r.code === 0 && out.trim()) return { ok: true, output: out, how: fam.how };
        return { ok: false, error: `ported py exit ${r.code}` };
      }
    }
    return { ok: false, error: 'OmniDBF worker not runnable' };
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 200) };
  }
}
