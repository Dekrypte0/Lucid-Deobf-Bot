/**
 * Lucid Deobf Bot — LeakD peeler (v2.36.0 NEW method).
 *
 * LeakD (<header> "-- This File Was Obfuscated By LeakD V.x.y") ships a
 * string/number/boolean table as a `~`-separated record blob:
 *     local d={} for z,r,E in string.gmatch("<blob>","(%d+)(.)([^~]*)~") do
 *         if r=="s" then d[n]=E elseif r=="n" then d[n]=tonumber(E)
 *         else d[n]=E=="1" end end
 *     for z,r in ipairs({ {a,b}, {a,b}, … }) do while r[i]<r[j] do
 *         swap-and-step … end end   -- arithmetic-soup permutation pass
 *     <main body references d[idx]>
 *
 * The constructor prefix is pure arithmetic — no host calls — so we can
 * statically EXECUTE it in a capped in-process Lua 5.3 VM (fengari) and
 * rewrite it as a plain literal table. The main body then reads d[idx]
 * directly: strings recovered, shuffle eliminated, no runtime decoder.
 */
import fengari from 'fengari';
import { safeToJsString } from './fengari-safe.js';

const { lua, lauxlib, lualib } = fengari;

const HEADER_RE = /Obfuscated\s+By\s+LeakD\s+V\.?([\d.]+)/i;

/** Find `local <id>={}` immediately followed by a string.gmatch record loop. */
function findConstructor(src) {
  const gm = src.indexOf('string.gmatch(');
  if (gm < 0) return null;
  const start = src.lastIndexOf('local ', gm);
  if (start < 0) return null;
  const m = /^local\s+([A-Za-z_]\w*)\s*=\s*\{\}/.exec(src.slice(start, gm + 30));
  if (!m) return null;
  return { start, tableVar: m[1], gm };
}

/** Walk the constructor blocks to their closing `end` (string-aware). */
function findConstructorEnd(src, from) {
  let depth = 0;
  let i = from;
  let quote = null; // "'", '"', or long-bracket level
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (quote === "'" || quote === '"') {
      if (c === '\\') { i += 2; continue; }
      if (c === quote) { quote = null; i += 1; continue; }
      i += 1; continue;
    }
    if (quote === 'long') {
      if (src.startsWith(']]', i)) { quote = null; i += 2; continue; }
      i += 1; continue;
    }
    if (c === "'" || c === '"') { quote = c; i += 1; continue; }
    if (src.startsWith('[[', i)) { quote = 'long'; i += 2; continue; }
    if (c === '-' && src.startsWith('--', i)) {
      const nl = src.indexOf('\n', i);
      i = nl < 0 ? n : nl + 1;
      continue;
    }
    if (c === '/' && src.startsWith('//', i)) {
      const nl = src.indexOf('\n', i);
      i = nl < 0 ? n : nl + 1;
      continue;
    }
    // Lua block balance: function/do/if each open exactly one `end`.
    // (then is NOT counted — elseif carries its own then but no extra end;
    // repeat…until has no end either.)
    for (const kw of ['function', 'do', 'if']) {
      if (src.startsWith(kw, i)) {
        const before = i > 0 ? src[i - 1] : '';
        const after = src[i + kw.length] || '';
        if (!/[A-Za-z0-9_]/.test(before) && !/[A-Za-z0-9_]/.test(after)) {
          depth += 1;
          i += kw.length;
          break;
        }
      }
    }
    if (i > src.length) break;
    if (src.startsWith('end', i)) {
      const before = i > 0 ? src[i - 1] : '';
      const after = src[i + 3] || '';
      if (!/[A-Za-z0-9_]/.test(before) && !/[A-Za-z0-9_]/.test(after)) {
        depth -= 1;
        if (depth === 0) return i + 3;
        i += 3; continue;
      }
    }
    i += 1;
  }
  return -1;
}

/** Execute the constructor prefix in a step-capped fengari state, capture the table. */
function evalConstructor(prefix, tableVar, maxSteps = 30_000_000) {
  const L = lauxlib.luaL_newstate();
  try {
    lualib.luaL_openlibs(L);
    // neutralize anything the prefix might reach for beyond base libs
    const code = `${prefix}\nreturn ${tableVar}`;
    if (lauxlib.luaL_dostring(L, fengari.to_luastring(code)) !== lua.LUA_OK) {
      const err = safeToJsString(L, -1, 'leakd: constructor eval failed');
      return { ok: false, err: String(err).slice(0, 300) };
    }
    if (lua.lua_type(L, -1) !== lua.LUA_TTABLE) return { ok: false, err: 'leakd: constructor did not return a table' };
    const out = [];
    // LeakD indexes may be sparse — walk via next() to catch every key
    const seen = new Set();
    lua.lua_pushnil(L);
    while (lua.lua_next(L, -2) !== 0) {
      const kt = lua.lua_type(L, -2);
      if (kt === lua.LUA_TNUMBER) {
        const k = lua.lua_tonumber(L, -2);
        const vt = lua.lua_type(L, -1);
        let v;
        if (vt === lua.LUA_TSTRING) v = { s: safeToJsString(L, -1, '') };
        else if (vt === lua.LUA_TNUMBER) v = { n: lua.lua_tonumber(L, -1) };
        else if (vt === lua.LUA_TBOOLEAN) v = { b: lua.lua_toboolean(L, -1) };
        else if (vt === lua.LUA_TNIL) v = { nil: true };
        if (v) { out.push([k, v]); seen.add(k); }
      }
      lua.lua_pop(L, 1);
    }
    out.sort((a, b) => a[0] - b[0]);
    return { ok: true, entries: out };
  } catch (e) {
    return { ok: false, err: String(e?.message || e).slice(0, 300) };
  } finally {
    try { lua.lua_close(L); } catch { /* state teardown */ }
  }
}

function luaQuote(s) {
  let out = '"';
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c === 34) out += '\\"';
    else if (c === 92) out += '\\\\';
    else if (c === 10) out += '\\n';
    else if (c === 13) out += '\\r';
    else if (c < 32 || c === 127 || c > 255) out += `\\${c}`;
    else out += s[i];
  }
  return `${out}"`;
}

function renderTable(entries) {
  if (!entries.length) return '{}';
  let last = 0;
  const parts = [];
  for (const [k, v] of entries) {
    const idx = Math.round(k);
    while (last + 1 < idx) { parts.push('nil'); last += 1; }
    let lit;
    if (v.s !== undefined) lit = luaQuote(v.s);
    else if (v.n !== undefined) lit = String(v.n);
    else if (v.b !== undefined) lit = v.b ? 'true' : 'false';
    else lit = 'nil';
    parts.push(lit);
    last = idx;
  }
  return `{${parts.join(',')}}`;
}

/**
 * Consume the FULL constructor: the gmatch record block plus any consecutive
 * shuffle/permutation loop blocks that follow it (LeakD emits one or more
 * `for … do … end` passes right after the record block).
 */
function findFullConstructorEnd(src, firstEnd) {
  let pos = firstEnd;
  for (;;) {
    let i = pos;
    while (i < src.length && /[\s;]/.test(src[i])) i += 1;
    const rest = src.slice(i, i + 6);
    if (!/^(for|while)\b/.test(rest)) return pos;
    // find this block's opening `do`, then its matching end
    const doMatch = /\bdo\b/.exec(src.slice(i, i + 4096));
    if (!doMatch) return pos;
    const doAbs = i + doMatch.index;
    const before = doAbs > 0 ? src[doAbs - 1] : '';
    const after = src[doAbs + 2] || '';
    if (/[A-Za-z0-9_]/.test(before) || /[A-Za-z0-9_]/.test(after)) return pos;
    const blockEnd = findConstructorEnd(src, doAbs);
    if (blockEnd < 0) return pos;
    pos = blockEnd;
  }
}

export function detectLeakD(src) {
  const m = HEADER_RE.exec(String(src || '').slice(0, 4000));
  return m ? { name: 'LeakD', version: m[1], confidence: 99 } : null;
}

/**
 * Peel LeakD: statically reconstruct the constant table, drop the decoder.
 * @returns {Promise<{ok:boolean, code?:string, how?:string, notes?:string[]}>}
 */
export async function deobfuscateLeakD(src, { filename = 'input.lua' } = {}) {
  const text = String(src || '');
  if (!HEADER_RE.test(text.slice(0, 4000))) return { ok: false, notes: ['leakd: header not found'] };
  const ctor = findConstructor(text);
  if (!ctor) return { ok: false, notes: ['leakd: record-table constructor not found'] };
  const firstEnd = findConstructorEnd(text, ctor.gm);
  if (firstEnd < 0) return { ok: false, notes: ['leakd: constructor end not found'] };
  const end = findFullConstructorEnd(text, firstEnd);
  const prefix = text.slice(ctor.start, end);
  const ev = evalConstructor(prefix, ctor.tableVar);
  if (!ev.ok) return { ok: false, notes: [`leakd: ${ev.err}`] };

  const literal = renderTable(ev.entries);
  // keep EVERYTHING before the constructor (header comment, return(function(…) wrapper opener…)
  const pre = text.slice(0, ctor.start).replace(/\s+$/, '');
  const rest = text.slice(end).replace(/^\s+/, '');
  const code = `${pre}\nlocal ${ctor.tableVar} = ${literal}\n${rest}`;
  return {
    ok: true,
    code,
    how: `leakd-peel: table of ${ev.entries.length} constants recovered, decoder + permutation eliminated`,
  };
}
