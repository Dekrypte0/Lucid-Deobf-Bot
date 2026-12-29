/**
 * Centurion adapter (v2.40.0) — REAL engine, vendored from the MEGA
 * lua-deobfuscator-bot archive.
 *
 * vendor/mega/src/centurion*.js is the archive's Centurion 26.2 VM unpacker:
 * banner-gated → bootstrap interpreter (bounded op/alloc/time) → prototype
 * tree / sparse instruction columns / constant descriptors / captured buffers
 * VM-IR dump. Verified on the archive's byte-exact 26.2 sample (sha256
 * 558aff1a…) — 39 prototypes / 6,966 instruction slots in ~10 s, matching the
 * archive docs (docs/mega-archive/CENTURION.md).
 *
 * Honesty contract (kept from the archive, non-negotiable): the engine is a
 * PARTIAL VM-IR unpack — it never claims recovered source. When the
 * SHA-gated refined-candidate assets (archive out/centurion/) are absent,
 * there is no verified source candidate, so this adapter reports ok:false
 * with the real unpack stats and the pipeline falls through to the standard
 * tiers (no-walls guarantee). Fabricating "source" from the IR would be a
 * lie; we don't.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// vendor/mega carries its own package.json ("type": "commonjs") — the
// archive modules are CommonJS while the repo is ESM.
const requireCjs = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const MEGA_ENTRY = path.join(HERE, '..', 'vendor', 'mega', 'src', 'centurion.js');

let cached = null;
function engine() {
  if (!cached) cached = requireCjs(MEGA_ENTRY); // { run, detect, ROUTE }
  return cached;
}

export function hasCenturion() {
  return fs.existsSync(MEGA_ENTRY);
}

/**
 * @returns {Promise<{ok:boolean, code?:string, how?:string, error?:string, verification?:object}>}
 */
export async function deobfuscateCenturion(source, { filename = 'input.lua', timeoutMs = 90_000 } = {}) {
  if (!hasCenturion()) return null;
  try {
    const bytes = Buffer.isBuffer(source) ? source : Buffer.from(String(source ?? ''), 'utf8');
    const pre = engine().detect(bytes);
    if (!pre) return { ok: false, error: 'no Centurion banner (engine is banner-gated)' };
    if (!pre.supported) return { ok: false, error: `Centurion ${pre.version} unsupported — engine unpacks recognized 26.2 bootstrap layouts only` };
    const r = await engine().run(bytes, { timeoutMs: Math.min(Math.max(timeoutMs, 100), 120_000) });
    if (!r.ok) return { ok: false, error: String(r.error || 'centurion unpack failed').slice(0, 200) };
    // Real unpack happened — but no verified source candidate exists without
    // the archive's SHA-gated refinement assets. Report honestly.
    const stats = r.stats || {};
    const kb = Math.round((r.output?.length || 0) / 1024);
    return {
      ok: false,
      error: `Centurion ${r.detected} VM-IR unpack complete: ${stats.prototypes ?? '?'} prototypes, `
        + `${stats.instructionSlots ?? '?'} instruction slots, ${(r.output?.length || 0) > 0 ? `${kb} KB IR` : 'no IR'} — `
        + 'structured source candidate not available (sourceRecovered:false, equivalenceVerified:false)',
      how: 'Centurion 26.2 VM-IR unpack (vendored MEGA engine)',
      verification: { status: 'partial-vm-ir', sourceRecovered: false, equivalenceVerified: false },
    };
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 200) };
  }
}
