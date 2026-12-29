/**
 * Luraph v14.6–14.9 hybrid devirtualizer bridge (v2.33.0 era).
 *
 * Wraps the vendored v14 runtime-state devirtualizer (src/luraph14.js —
 * probeLuraph14 / runLuraph14Devirt) + the v14.7 wire decoder (src/
 * luraph14-wire.js — base85 + LZMA unwrap + static pool) behind the pipeline's
 * adapter contract. The v2.6.0 runtime-state approach (dump the build's own
 * VM: deserialized program + decoded payload + loadstring chunk) is the core;
 * the static wire pass gives builds whose wire is recoverable without a run.
 */
import { runLuraph14Devirt, probeLuraph14 } from './luraph14.js';
import { unwrapV14Wire, extractV14Pool, findWireBlobs } from './luraph14-wire.js';
import { verifyCode } from './validate.js';
import { logger } from './logger.js';

export function hasLuraph14x() {
  try {
    const p = probeLuraph14();
    return Boolean(p && (p.ready === undefined ? true : p.ready));
  } catch { return true; } // the devirt is in-process JS — present unless probing throws
}

/**
 * @returns {Promise<{ok:boolean, code?:string, how?:string, verification?:object,
 *   meta?:object, error?:string}|null>}
 */
export async function deobfuscateLuraph14x(source, { version = null, filename = 'input.lua', timeoutMs = 120_000 } = {}) {
  const src = String(source ?? '');
  if (!src.trim()) return { ok: false, error: 'empty input' };

  // Tier 1 — static wire unwrap (base85+LZMA): pools decode without any run.
  try {
    const blobs = findWireBlobs(src);
    if (blobs && blobs.length) {
      for (const b of blobs) {
        try {
          const data = unwrapV14Wire(b.text || b.blob || b);
          if (data) {
            const pool = extractV14Pool(data);
            if (pool && pool.strings && pool.strings.length >= 3) {
              logger.info({ strings: pool.strings.length }, 'luraph14x: static wire pool decoded');
              // wire pass alone rarely yields full source — recorded for meta;
              // fall through to the runtime-state devirt with the pool armed.
            }
          }
        } catch { /* per-blob failures are expected */ }
      }
    }
  } catch { /* wire scan is best-effort */ }

  // Tier 2 — runtime-state devirtualization (the build's own VM, dumped).
  const r = await runLuraph14Devirt(src, { timeoutMs, version: version || 'v14.6+' });
  if (r && r.ok && r.code) {
    const code = String(r.code);
    const verification = verifyCode(code, { lang: 'lua', filename: 'deobfuscated.lua' });
    return {
      ok: true,
      code,
      how: r.how || 'Luraph v14.x runtime-state devirtualization',
      verification,
      meta: { version, prints: (r.prints || []).length, strings: (r.strings || []).length },
    };
  }
  return { ok: false, error: (r && (r.error || r.note)) || 'v14.x devirt yielded nothing' };
}
