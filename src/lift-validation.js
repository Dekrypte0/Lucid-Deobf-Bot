/**
 * Lift validation (v2.3x) — quality gate for recovered/lifted source.
 *
 * inspectLiftText(code) scores a lift candidate BEFORE it is delivered:
 *   · is it parseable at all (balanced chunks, no raw binary)?
 *   · is it an environment-probe-only stub (the v2.32.0 x-hub class of bug —
 *     a 55-byte `return getfenv(0)` artifact accepted as "full source")?
 *   · residual-obfuscation signals (machine names, junk numerics)?
 *
 * The metrics ride along in stage lines; a failing candidate NEVER crashes
 * the pipeline — callers decide what to deliver.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));

let luaparse = null;
try { luaparse = (await import('luaparse')).default; } catch { /* optional */ }

const MACHINE_NAME = /^[_A-Za-z]?[A-Za-z0-9]{0,2}\d{2,}|^v\d+$|^_\w{18,}$/;

function balanceCheck(code) {
  // string-aware do/end/if-then/function balance (approximate but robust)
  let depth = 0;
  let inS = null; // quote char
  let i = 0;
  let longBracket = null;
  let opens = 0, closes = 0;
  const n = code.length;
  while (i < n) {
    const c = code[i];
    if (longBracket) {
      if (code.startsWith(']' + '='.repeat(longBracket - 1) + '[', i) || code[i] === ']' && code[i - 1] === ']') {
        // crude close check: matching ]====]
        if (code[i] === ']' && longBracket > 0) {
          let eq = 0; let j = i - 1;
          while (j >= 0 && code[j] === '=') { eq++; j--; }
          if (eq === longBracket - 1) { longBracket = null; i++; continue; }
        }
      }
      i++; continue;
    }
    if (inS) {
      if (c === '\\') { i += 2; continue; }
      if (c === inS) inS = null;
      i++; continue;
    }
    if (c === '"' || c === "'") { inS = c; i++; continue; }
    if (c === '-' && code[i + 1] === '-') {
      const m = /^--\[=*\[/.exec(code.slice(i, i + 16));
      if (m) { longBracket = m[0].length - 3; i += m[0].length; continue; }
      while (i < n && code[i] !== '\n') i++;
      continue;
    }
    if (c === '[' && /^\[=*\[/.test(code.slice(i, i + 12))) {
      const m = /^\[=*\[/.exec(code.slice(i, i + 12));
      longBracket = m[0].length - 2; i += m[0].length; continue;
    }
    if (/\bfunction\b/.test(code.slice(i, i + 8)) && (i === 0 || !/[\w]/.test(code[i - 1]))) { opens++; i += 8; continue; }
    if (/\bend\b/.test(code.slice(i, i + 3)) && (i === 0 || !/[\w]/.test(code[i - 1]))) { closes++; i += 3; continue; }
    i++;
  }
  return { opens, closes, balanced: Math.abs(opens - closes) <= Math.max(2, opens * 0.02) };
}

/**
 * Full inspection. Returns:
 * { ok, parseOk, balanced, metrics: { environmentProbeOnly, machineNameRatio,
 *   junkNumericRatio, size }, verdict: 'clean'|'stub'|'suspect'|'reject', notes[] }
 */
export function inspectLiftText(code) {
  const notes = [];
  const out = { ok: false, parseOk: false, balanced: false, metrics: {}, verdict: 'reject', notes };
  try {
    if (typeof code !== 'string' || code.trim().length < 8) { notes.push('empty'); return out; }
    const bal = balanceCheck(code);
    out.balanced = bal.balanced;
    if (!bal.balanced) notes.push(`unbalanced chunks (${bal.opens} opens / ${bal.closes} closes)`);

    // binary sniff
    const binHits = (code.match(/[\x00-\x08\x0e-\x1f]/g) || []).length;
    const binaryLike = binHits > code.length * 0.02;
    if (binaryLike) notes.push('binary content');

    // parse gate (luaparse is Luau-friendly for most 5.1-family output)
    if (luaparse && !binaryLike) {
      try { luaparse(code, { luaVersion: '5.3' }); out.parseOk = true; }
      catch { try { luaparse(code, { luaVersion: 'Luau' }); out.parseOk = true; } catch { out.parseOk = false; } }
    }

    const lines = code.split('\n');
    const ids = [...code.matchAll(/(?:local\s+)?(?:function\s+)?[_A-Za-z][_A-Za-z0-9]{0,24}/g)].map((m) => m[0].replace(/^\w+\s+/, ''));
    const machineIds = ids.filter((x) => MACHINE_NAME.test(x)).length;
    const machineNameRatio = ids.length ? machineIds / ids.length : 0;
    const numerics = [...code.matchAll(/\b\d{5,}\b/g)].length;
    const junkNumericRatio = lines.length ? numerics / lines.length : 0;

    // environment-probe-only stub: tiny, all probe, no payload
    const probeRe = /\b(getfenv|get_genv|type|typeof|pcall)\s*\(/;
    const payloadRe = /\b(game|GetService|Players|loadstring|while|repeat|for\b)/;
    const size = code.length;
    const probeOnly = size < 256 && probeRe.test(code) && !payloadRe.test(code);

    out.metrics = { environmentProbeOnly: probeOnly, machineNameRatio, junkNumericRatio, size, binaryLike };

    if (probeOnly) { out.verdict = 'stub'; notes.push('environment-probe-only stub'); return out; }
    if (binaryLike) return out;
    if (!bal.balanced) return out;
    if (out.parseOk === false && size > 4096) { notes.push('parse failed on large lift'); return out; }
    out.verdict = machineNameRatio > 0.6 && size > 2048 ? 'suspect' : 'clean';
    out.ok = out.verdict !== 'reject';
    return out;
  } catch (e) {
    notes.push(String(e?.message || e).slice(0, 120));
    return out;
  }
}

/** Deep verify helper kept for callers that predate the split — wraps the
 * dual-grammar gate in validate.js when present, else the static inspect. */
export async function inspectLiftDeep(code, { filename = 'lift.lua' } = {}) {
  const staticRes = inspectLiftText(code);
  try {
    const { verifyCodeDeep } = await import('./validate.js');
    if (verifyCodeDeep) {
      const deep = await verifyCodeDeep(code, { lang: 'lua', filename });
      return { ...staticRes, deep };
    }
  } catch { /* validate unavailable */ }
  return staticRes;
}

export default { inspectLiftText, inspectLiftDeep };
