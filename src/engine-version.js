/**
 * Engine layer version — zero-dependency module so engine.js and engine-core.js
 * can both reference it without an import cycle.
 *
 * v0.14.0 ("100x" round 3): on top of the full-CLI surface of 0.13.0, the
 * layer now fuses the 2026 research stack into every delivered file —
 * looplift (zerotistic-style cycle reconstruction for while-true dispatch
 * machines), sccp (source-level sparse constant propagation + branch
 * splicing, loop-safe and closure-safe), traps (unreachable-code + trap-bomb
 * elimination), all verify-gated as one polish chain, plus the affinity
 * sweep matrix extension for the Obfuscator-Samples corpus families.
 */
export const ENGINE_CORE_VERSION = '0.14.0';

/** Parse the semver out of a core banner like "bypassx_deobf 0.12.0 (…)" */
export function extractSemver(banner) {
  const m = /(\d+\.\d+\.\d+)/.exec(String(banner || ''));
  return m ? m[1] : null;
}

/** The composite version reported to health/dashboard: our layer over the core. */
export function composeVersion(coreBanner) {
  const core = extractSemver(coreBanner) || 'unknown';
  return `${ENGINE_CORE_VERSION} (core ${core})`;
}
