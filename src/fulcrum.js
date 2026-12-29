/**
 * Fulcrum adapter (v2.40.0) — REAL engine, vendored from the MEGA
 * lua-deobfuscator-bot archive.
 *
 * vendor/mega/src/fulcrum*.js is the archive's Fulcrum static engine:
 * banner-gated → Luau AST (vendored luau-ast) → SSA normalize → payload
 * envelope peel → bounded static evaluation (scalar folding, constant
 * branches, bounded init loops, dispatcher recovery) → CFG structuring →
 * beautified Luau candidate. Verified live: folds `local a = 2 + 3` into `5`
 * inside the envelope, keeps honest "PARTIAL … whole-program equivalence is
 * unverified" headers, and never labels a candidate as recovered source.
 *
 * The archive's dynamic (envlog runtime) and decode tasks need the archive's
 * simulated-Roblox runtime — not vendored. This adapter routes the static
 * task only; the pipeline falls through to the standard tiers otherwise.
 *
 * v2.43.0: when the MEGA engine misses (or is absent), a banner-gated
 * fallback drives the vendored Aero Fulcrum Python engine
 * (vendor/aero/fulcrum/fulcrum_cli.py) — pure-Python SSA + bounded constant
 * evaluation + CFG structuring, delivered as an honest PARTIAL candidate.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { hasAeroFulcrum, deobfuscateAeroFulcrum } from './aero-lanes.js';

const requireCjs = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const MEGA_ENTRY = path.join(HERE, '..', 'vendor', 'mega', 'src', 'fulcrum.js');
const BANNER_RE = /^\s*--[^\r\n]*\bobfuscated by Fulcrum\b/im;

let cached = null;
function engine() {
  if (!cached) cached = requireCjs(MEGA_ENTRY); // { detect, runStatic, STATIC_ROUTE }
  return cached;
}

export function hasFulcrum() {
  return fs.existsSync(MEGA_ENTRY) || hasAeroFulcrum();
}

/**
 * @returns {Promise<{ok:boolean, code?:string, how?:string, error?:string, verification?:object}>}
 */
export async function deobfuscateFulcrum(source, { filename = 'input.lua', timeoutMs = 90_000 } = {}) {
  const text = Buffer.isBuffer(source) ? source.toString('utf8') : String(source ?? '');
  if (!BANNER_RE.test(text.slice(0, 4096))) {
    return { ok: false, error: 'no Fulcrum banner (engine is banner-gated)' };
  }
  let megaError = null;
  if (fs.existsSync(MEGA_ENTRY)) {
    try {
      const bytes = Buffer.isBuffer(source) ? source : Buffer.from(text, 'utf8');
      if (engine().detect(bytes)) {
        const r = await engine().runStatic(bytes, { timeoutMs: Math.min(Math.max(timeoutMs, 100), 120_000) });
        if (r.ok && r.output) {
          return {
            ok: true,
            code: String(r.output),
            how: 'Fulcrum static engine: SSA + payload envelope peel + bounded evaluation + CFG structuring (vendored MEGA engine)',
            verification: { status: 'partial', sourceRecovered: false, equivalenceVerified: false, note: String(r.output).split('\n')[0] },
          };
        }
        megaError = String(r.error || 'fulcrum static pass produced no candidate').slice(0, 200);
      }
    } catch (e) {
      megaError = String(e?.message || e).slice(0, 200);
    }
  }
  if (hasAeroFulcrum()) {
    const aero = await deobfuscateAeroFulcrum(text, { filename, timeoutMs });
    if (aero && aero.ok) return aero;
    if (!aero || aero.error) megaError = megaError ? `${megaError}; ${aero?.error || 'aero fallback missed'}` : (aero?.error || megaError);
  }
  return { ok: false, error: megaError || 'no Fulcrum engine available' };
}
