/**
 * Lucid Deobf Bot — clean-input fast path (v2.29.0).
 *
 * A sizeable share of uploads are already-readable Lua/JS (people testing the
 * bot, snippets pasted after a partial manual cleanup, already-denoised
 * scripts). Running them through AntiTamper, the engine, the 14-family sweep
 * and the jailed VM lifter burns hundreds of milliseconds to seconds to
 * "recover" nothing. This module recognises those inputs up front and returns
 * the original source verbatim (syntax-verified) with an honest "no
 * obfuscation detected" label.
 *
 * The gate is deliberately conservative — false positives here would skip the
 * real deobfuscation lanes on an actual obfuscated sample, so a file qualifies
 * only when ALL of the following hold:
 *   • it is Lua or JavaScript by language guess;
 *   • no detector candidate scores ≥ 25 (no family evidence at all);
 *   • residualObfuscation() reports zero signals and confidence ≤ 10;
 *   • none of the structural wrapper markers below appear;
 *   • the code parses cleanly with the normal verifier.
 */
import { verifyCode } from './validate.js';
import { residualObfuscation } from './layers.js';

const MAX_CLEAN_BYTES = 4 * 1024 * 1024;

// Structural markers of obfuscated/wrapped code that the residual scorer can
// miss on small samples (e.g. tiny VM fixtures, dynamic loaders, prologue
// helpers). Any hit disqualifies the fast path — the normal pipeline runs.
const LUA_SUSPICIOUS = [
  /\bload(?:string)?\s*\(/,                                          // runtime load wrappers
  /\bwhile\s+(?:true|1)\s+do\b/,                                     // dispatcher loops
  /\b(?:getfenv|setfenv)\s*\(/,
  /\bdebug\s*\.\s*(?:getinfo|sethook|getupvalue|setupvalue|getlocal|setlocal)\b/,
  /\bstring\s*\.\s*char\s*\(/,                                       // string.char decoder loops
  /\bbit(?:32)?\s*\.\s*(?:bxor|band|bor|bnot|rshift|lshift|arshift)\b/, // encrypted constant pools
  /\bnewproxy\s*\(/,
  /\b_0x[0-9a-f]{3,}\b/i,
  /\bprotect(?:ed)?[\s_]+(?:by|with|using)\b/i,                      // obfuscator banners
];
const JS_SUSPICIOUS = [
  /\beval\s*\(/,
  /\bnew\s+Function\s*\(/,
  /\bwhile\s*\(\s*(?:true|1)\s*\)/,
  /\b_0x[0-9a-f]{4,}\b/i,
  /\b(?:atob|unescape|decodeURIComponent)\s*\(\s*["'][A-Za-z0-9+/=]{80,}/, // encoded payload blobs
];

/**
 * Test whether a buffer is already clean, readable source.
 * @param {Buffer} buffer uploaded bytes
 * @param {{ lang?: string|null, filename?: string, detection?: object|null }} opts
 * @returns {null | { lang: 'lua'|'js', text: string, verification: object, residual: object }}
 */
export function isCleanSource(buffer, { lang = null, filename = '', detection = null } = {}) {
  try {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > MAX_CLEAN_BYTES) return null;
    if (lang !== 'lua' && lang !== 'js') return null;

    // Any detector family evidence (even weak) sends the file down the normal lanes.
    if (detection?.best && (detection.best.confidence ?? 0) >= 25) return null;
    if ((detection?.candidates || []).some((c) => (c.confidence ?? 0) >= 25)) return null;

    const text = buffer.toString('utf8');
    if (text.includes('\u0000')) return null;
    if (text.startsWith('\x1bLua') || text.startsWith('RSB1')) return null;

    const banned = lang === 'js' ? JS_SUSPICIOUS : LUA_SUSPICIOUS;
    if (banned.some((re) => re.test(text))) return null;

    const residual = residualObfuscation(text, lang);
    if (residual.obfuscated || residual.confidence > 10 || (residual.signals || []).length > 0) return null;

    const verification = verifyCode(text, {
      lang,
      filename: filename || (lang === 'js' ? 'input.js' : 'input.lua'),
    });
    if (verification.status !== 'verified') return null;

    return { lang, text, verification, residual };
  } catch {
    return null;
  }
}
