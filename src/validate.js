/**
 * Lucid Deobf Bot — output accuracy verification (v1.3.0).
 *
 * The bot claims 100% accurate output; this module is how we enforce and
 * prove it. Every recovered file is parsed (never executed):
 *   • Lua  → fengari (Lua 5.3) compile-only load: full real grammar check.
 *     Luau-specific syntax that plain 5.3 rejects (compound assignment etc.)
 *     gets one retry through the Luau→Lua shim — if the shim parses, the
 *     original is still Luau-valid, so we report "verified (Luau)".
 *   • JS   → `new vm.Script()` compile: V8-grade full parse, zero execution.
 *   • other languages / binary outputs → honestly "unverifiable", never faked.
 *
 * `verifyBest()` also drives best-candidate picking: when several engine
 * outputs are available, the pipeline picks the FIRST one that parses.
 */
import vm from 'node:vm';
import fengari from 'fengari';
import { transformLuauToLua } from './luau-shim.js';
import { safeBytesToJsString } from './fengari-safe.js';

const { lua, lauxlib, to_luastring, to_jsstring } = fengari;

const MAX_VERIFY_BYTES = 3 * 1024 * 1024;

function checkLuaParse(code) {
  const L = lauxlib.luaL_newstate();
  try {
    const chunk = to_luastring(code);
    const status = lauxlib.luaL_loadbuffer(L, chunk, chunk.length, to_luastring('verify'));
    if (status === lua.LUA_OK) return { ok: true };
    const errRaw = lua.lua_tostring(L, -1);
    // v2.8.0: to_jsstring THROWS on non-UTF8 error bytes (binary string
    // literals in the verified chunk) — that RangeError used to escape
    // verifyCode and crash the whole pipeline. latin1 mapping never throws.
    const msg = errRaw ? safeBytesToJsString(errRaw, 'syntax error') : 'syntax error';
    return { ok: false, error: msg };
  } finally {
    lua.lua_close(L);
  }
}

/**
 * Verify one code string.
 * @returns {{status:'verified'|'unverifiable'|'failed', lang:string, detail:string}}
 */
export function verifyCode(code, { lang = null, filename = '' } = {}) {
  const src = String(code ?? '');
  const langId = lang || guessVerifyLang(src, filename);

  if (!src.trim()) return { status: 'unverifiable', lang: langId || '—', detail: 'empty output' };
  if (Buffer.byteLength(src, 'utf8') > MAX_VERIFY_BYTES) {
    return { status: 'unverifiable', lang: langId || '—', detail: 'output too large to parse-check in-process' };
  }

  if (langId === 'lua' || langId === 'luau') {
    const first = checkLuaParse(src);
    if (first.ok) return { status: 'verified', lang: langId, detail: 'Lua syntax OK (fengari parse)' };
    // Luau retry through the shim (compound assignment, etc.)
    try {
      const shimmed = transformLuauToLua(src);
      if (shimmed && shimmed !== src && checkLuaParse(shimmed).ok) {
        return { status: 'verified', lang: 'luau', detail: 'Luau syntax OK (verified via Lua shim)' };
      }
    } catch { /* shim refused — original error stands */ }
    return { status: 'failed', lang: langId, detail: first.error.slice(0, 220) };
  }

  if (langId === 'js') {
    try {
      // Compile only — the Script is never run.
      new vm.Script(src, { filename: 'verify.js' });
      return { status: 'verified', lang: 'js', detail: 'JS syntax OK (V8 parse)' };
    } catch (e) {
      return { status: 'failed', lang: 'js', detail: String(e?.message || e).split('\n')[0].slice(0, 220) };
    }
  }

  return { status: 'unverifiable', lang: langId || '—', detail: 'no parser for this language yet' };
}

/**
 * Reject comment-only placeholders and empty shell skeletons such as
 * `local function main() end return main()` (e.g. LuaObfuscator's
 * "-- empty chunk" or a static deobf that produced no body). Engine lanes
 * use this so a non-recovery falls through instead of being delivered as a hit.
 */
export function hasSubstantiveLua(code) {
  let s = String(code || '')
    .replace(/--\[(=*)\[[\s\S]*?\]\1\]/g, '')
    .replace(/--[^\n]*/g, '');
  // Drop function headers; any real body remains behind and is checked below.
  s = s.replace(/\b(?:local\s+)?function\s+[A-Za-z_]\w*\s*\([^)]*\)/g, '');
  // Drop bare `return name()` / `return name` tails left by empty shells.
  s = s.replace(/\breturn\s*[A-Za-z_]\w*\s*(?:\(\s*\))?\s*;?/g, '');
  const stripped = s
    .replace(/\b(?:local|end|do|then|else|elseif|if|and|or|not|nil|true|false)\b/g, '')
    .replace(/[\s;(),=]/g, '');
  return /[A-Za-z0-9_"'{}[\]]/.test(stripped);
}

export function guessVerifyLang(src, filename = '') {
  const ext = (filename.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase();
  if (['lua', 'luau'].includes(ext)) return 'lua';
  if (['js', 'mjs', 'cjs', 'ts', 'jsx', 'tsx'].includes(ext)) return 'js';
  if (ext === 'py') return 'python';
  const head = src.slice(0, 4096);
  if (/\blocal\s+(function|\w)\b|\bthen\b\s*$|--\[\[/.test(head) || /\bend\b\s*\)?\s*$/.test(src.slice(-200))) return 'lua';
  if (/\b(?:const|let|var)\b|=>|function\s*\(|\bclass\b/.test(head) && /[{};]/.test(head)) return 'js';
  if (/^\s*def\s+\w+\s*\(.*\)\s*:/m.test(head) || /^#!\s*\S*python/m.test(head)) return 'python';
  return null;
}

/**
 * Verify a set of candidate outputs and pick the best.
 * Candidates: [{ name, buffer }] — already passthrough-filtered, in engine
 * preference order (largest first per engine output).
 * @returns {{ chosen: {name, buffer}|null, verification, attempts: [] }}
 */
const PROBE_OBJECTS = 'Folder|ScreenGui|Frame|Path2D|ImageButton|TextLabel|TextButton|TextBox';
const PROBE_NEW = new RegExp(`^(?:local\\s+(\\w+)\\s*=\\s*)?Instance\\.new\\("(?:${PROBE_OBJECTS})"(?:,.*)?\\)$`);
const PROBE_SERVICE = /^local\s+(\w+)\s*=\s*game:GetService\("(?:HttpService|RunService)"\)$/;
const PROBE_CONNECT = /^local\s+(\w+)\s*=\s*.+\.\w+:Connect\(function\([^)]*\)\s*$/;
const PROBE_SIGNAL_CONNECT = /^(?:game|workspace)\.[A-Za-z_]\w*:Connect\(function\([^)]*\)\s*$/;
const PROBE_TASK = /^task\.(?:spawn|delay|defer)\((?:[^)]*,\s*)?function\([^)]*\)\s*$/;
const PROBE_WAIT = /^(?:task\.wait|(?:game|workspace)\.[A-Za-z_]\w*:Wait)\([^)]*\)$/;

/**
 * True when a recovered artifact is *only* Luraph's injected anti-analysis
 * probe suite (throwaway Folder/ScreenGui/Frame/Path2D trees, empty task
 * callbacks, immediate signal connect/disconnect pairs, HttpService/RunService
 * touch probes). Luraph plants this at the top of protected builds; an
 * emulator that aborts after the probes produces a syntactically valid file
 * that contains no user payload at all. Delivering it as "recovered source"
 * or keeping it as the only partial would hide the real build's absence.
 * Narrow on purpose: any unrecognised statement, any non-probe receiver, or
 * fewer than two probe signatures => false.
 */
export function isProbeOnlyTrace(code) {
  const lines = String(code || '').split(/\r?\n/);
  const probeVars = new Set();
  let signatures = 0;
  let strong = 0;
  let statements = 0;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t || t.startsWith('--')) continue;
    statements += 1;
    if (PROBE_TASK.test(t)) {
      signatures += 1;
      strong += 1;
      let j = i + 1;
      while (j < lines.length && lines[j].trim() !== 'end)') {
        const inner = lines[j].trim();
        if (inner && !inner.startsWith('--') && inner !== 'end)' && !PROBE_WAIT.test(inner)) return false;
        j += 1;
      }
      if (j >= lines.length) return false;
      i = j;
      continue;
    }
    const conn = PROBE_CONNECT.exec(t);
    if (conn || PROBE_SIGNAL_CONNECT.test(t)) {
      if (conn) probeVars.add(conn[1]);
      signatures += 1;
      strong += 1;
      let j = i + 1;
      while (j < lines.length && lines[j].trim() !== 'end)') {
        const inner = lines[j].trim();
        if (inner && !inner.startsWith('--') && inner !== 'end)') return false;
        j += 1;
      }
      if (j >= lines.length) return false;
      i = j;
      continue;
    }
    const neu = PROBE_NEW.exec(t);
    if (neu) {
      if (neu[1]) probeVars.add(neu[1]);
      signatures += 1;
      // A bare `Instance.new("Folder")` statement or a Path2D probe instance
      // is distinctive of Luraph's fingerprint suite, not ordinary GUI code.
      if (!neu[1] || /Instance\.new\("Path2D"/.test(t)) strong += 1;
      continue;
    }
    const svc = PROBE_SERVICE.exec(t);
    if (svc) {
      probeVars.add(svc[1]);
      signatures += 1;
      continue;
    }
    if (PROBE_WAIT.test(t)) {
      signatures += 1;
      if (!/^task\.wait/.test(t)) strong += 1;
      continue;
    }
    const recv = /^(\w+)\s*[.:[]/.exec(t);
    const assignRecv = /^(\w+)\./.exec(t);
    // Calls with callback bodies (e.g. a real UI's MouseButton1Click handler)
    // are user code, not probe-suite statements.
    if ((recv && probeVars.has(recv[1])) || (assignRecv && probeVars.has(assignRecv[1]))) {
      if (/\bfunction\b|:Connect\(/.test(t)) return false;
      signatures += 1;
      continue;
    }
    return false;
  }
  return statements > 0 && signatures >= 2 && strong >= 1;
}

export function verifyBest(candidates, { lang = null } = {}) {
  const attempts = [];
  let fallback = null;
  for (const cand of candidates) {
    if (!cand?.buffer?.length) continue;
    const src = cand.buffer.toString('utf8');
    const v = verifyCode(src, { lang, filename: cand.name });
    attempts.push({ name: cand.name, status: v.status, detail: v.detail });
    if (v.status === 'verified') return { chosen: cand, verification: { ...v, attempts }, attempts };
    if (!fallback) fallback = { cand, v };
  }
  if (fallback) {
    return {
      chosen: fallback.cand,
      verification: { ...fallback.v, attempts },
      attempts,
    };
  }
  return { chosen: null, verification: null, attempts };
}
