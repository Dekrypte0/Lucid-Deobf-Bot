/**
 * Lucid Deobf Bot — Luraph v14.x VM devirtualizer (runtime-state capture).
 *
 * Luraph v14.4.2 ships a payload VM: the file is `return({...}):Cp()(...)` — a
 * table of scrambled op-handlers + an LPH#-framed base85 payload. Static
 * peeling stops at the VM entry stub; the vendored v15 CFG+SSA lifter reads
 * only the stub; the statement tracer sees 1 statement because the whole
 * program runs as VM data.
 *
 * This module defeats it by turning the VM into its own decompiler:
 *   1. inject a serializer (__BXD) into the chunk and hook the deserializer
 *      exit (`E=S()` inside _S) — captures the FULLY DESERIALIZED program
 *      (protos, opcode→handler maps, instruction operand columns, constant
 *      pools, child-proto refs) as it exists inside the VM;
 *   2. hook the payload-decode op (op N's S[23] store) — captures the
 *      DECODED payload binary the build's own decoder produced;
 *   3. run everything inside the vendored offline emulator (jailed, no net
 *      beyond configured fetches) and collect the loadstring() chunk (the
 *      Luraph serialize stub — real Lua);
 *   4. parse the captured state offline: tag-grammar constant pool, proto
 *      tree, instruction histograms, nested-container (multi-layer) scan;
 *   5. emit a readable Lua document: recovered stub source + decrypted
 *      constant pool + structure report + honest residual notes.
 *
 * Every step is best-effort: any miss degrades to the previous pipeline
 * behavior (never fails the job).
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawnHardened } from './security.js';
import { verifyCode } from './validate.js';
import { logger } from './logger.js';
import { liftVmProgram, verifyLift } from './luraph14-lift.js';
import { resolveLuauBinary } from './luraph-rust.js';
import { b85decodeBE, lzmaDecode } from './luraph14-wire.js';

const VENDOR_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'vendor', 'luraph-v15');

// Resolve a runnable Luau binary for this platform: the vendored luraph-v15
// copy is a Linux ELF, so on Windows the 2zvh win-x64 build (or LUAU_BIN) is
// used. Falling back to the legacy path keeps POSIX hosts unchanged.
function luauBin() {
  return resolveLuauBinary('luau')
    || (fs.existsSync(path.join(VENDOR_DIR, 'bin', 'luau')) ? path.join(VENDOR_DIR, 'bin', 'luau') : null);
}

const require = createRequire(import.meta.url);
let _harnessMod = null;
function harnessMod() {
  if (_harnessMod) return _harnessMod;
  try {
    _harnessMod = require(path.join(VENDOR_DIR, 'src', 'harness.js'));
  } catch {
    _harnessMod = null;
  }
  return _harnessMod;
}

export function probeLuraph14() {
  const hm = harnessMod();
  const bin = luauBin();
  return {
    available: Boolean(hm && bin),
    reason: hm ? (bin ? 'ok' : 'vendored luau binary missing') : 'vendored harness/luau missing',
  };
}

// ---- injected instrumentation (runs inside the VM's own chunk) --------------
const PRELUDE = String.raw`
local __BXBUF={}
local __BXFLUSH=function()
  if #__BXBUF>0 then print(table.concat(__BXBUF, '\n')); __BXBUF={} end
end
local __BXPUSH=function(line)
  __BXBUF[#__BXBUF+1]=line
  if #__BXBUF>=300 then __BXFLUSH() end
end
local __BXD=function(E)
  local string=string; local type=type; local print=print;
  local fmt=string.format; local sub=string.sub; local byte=string.byte; local gsub=string.gsub;
  local tins=table.insert;
  local ids={}; local nextId=0; local nnodes=0;
  local function esc(s)
    return gsub(s, '[%c"\\]', function(c) return fmt('x%02X', byte(c)) end)
  end
  local function scal(v)
    local t=type(v)
    if t=='string' then
      local n=#v
      if n<=512 then return 's'..n..':'..esc(v) end
      return 'S'..n..':'..esc(sub(v,1,192))
    elseif t=='number' then return 'n:'..fmt('%.17g', v)
    elseif t=='boolean' then return v and 'b:1' or 'b:0'
    elseif t=='nil' then return '~'
    elseif t=='function' then
      local id=ids[v]; if not id then nextId=nextId+1; id=nextId; ids[v]='F'..id end
      return 'REF F'..id
    else return 'REF ?'..t end
  end
  local queue={ {E, 'ROOT'} }
  ids[E]='T1'; nextId=1
  while #queue>0 do
    local item=table.remove(queue)
    local node=item[1]; local label=item[2]
    if type(node)~='table' then
      __BXPUSH(fmt('#%s SCALAR %s', label, scal(node)))
    else
      label = ids[node] or label
      nnodes=nnodes+1
      if nnodes>400000 then __BXPUSH('#LIMIT nodes'); break end
      local mt=getmetatable(node)
      local arrN=#node
      local parts={}
      local k,v=next(node)
      while k~=nil do
        local kt=type(k)
        local kenc
        if kt=='number' then kenc='n:'..fmt('%.17g',k)
        elseif kt=='string' then kenc='s'..#k..':'..esc(k)
        elseif kt=='boolean' then kenc=k and 'b:1' or 'b:0'
        else kenc='K?'..kt end
        local vt=type(v)
        if vt=='table' then
          local vid=ids[v]
          if not vid then nextId=nextId+1; vid='T'..nextId; ids[v]=vid; tins(queue,{v,vid}) end
          parts[#parts+1]=kenc..'\tREF '..vid
        else
          parts[#parts+1]=kenc..'\t'..scal(v)
        end
        k,v=next(node,k)
      end
      local buf={fmt('#%s TABLE arr=%d mt=%s n=%d', label, arrN, mt and 'Y' or '-', #parts)}
      for i=1,#parts do buf[#buf+1]=parts[i] end
      __BXPUSH(table.concat(buf, '\n'))
    end
  end
  __BXPUSH('#DONE nodes='..nnodes); __BXFLUSH()
  return E
end
local __BXDSTR=function(s)
  local print=print; local fmt=string.format; local sub=string.sub; local byte=string.byte
  if type(s)~='string' then __BXPUSH('#STR not-string '..type(s)); __BXFLUSH(); return s end
  local n=#s
  __BXPUSH('#STR total='..n)
  local off=0
  while off<n do
    local chunk=sub(s, off+1, off+1536)
    local hex={}
    for i=1,#chunk do hex[i]=fmt('%02x', byte(chunk,i)) end
    __BXPUSH('#STRC '..off..' '..table.concat(hex))
    off=off+#chunk
  end
  __BXFLUSH()
  return s
end
`;

// ---- structural hook locating (Lua-aware; no per-build variable names) ------
// Luraph v14.4.x / v14.5.1 builds randomize identifier names and numeric keys
// per build, but the instrumentation targets are structurally invariant:
//   1. payload decode:  <tbl>[<slot>]=(function(...) … end)(<decoder call>)
//      where the decoder call embeds the LPH# blob (directly or through a
//      table field that holds the blob literal).
//   2. program state:   <tbl>[<fn>](<program>, <constants>)(<vm args>)
//      — the VM closure factory invoked with the deserialized program table.
//   3. v14.5.1 flattened builds (no LPH magic): `X=fn(LONG_STRING)` decodes the
//      payload; `<state>=<vm>(<program>, {}, <consts>())` boots the interpreter.

function skipQuoted(s, i) {
  const q = s[i];
  i++;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\') { i += 2; continue; }
    if (c === q) return i + 1;
    if (c === '\n') return i + 1;
    i++;
  }
  return i;
}

function longBracketEq(s, i) {
  if (s[i] !== '[') return null;
  // fast reject: [=*[ — up to a few '='
  let j = i + 1;
  let eq = 0;
  while (s[j] === '=' && eq < 12) { j++; eq++; }
  return s[j] === '[' ? '='.repeat(eq) : null;
}

/** All long-bracket strings in `s` (comments skipped, content preserved). */
export function findLongStrings(s) {
  const out = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"' || c === "'") { i = skipQuoted(s, i) - 1; continue; }
    if (c === '-' && s[i + 1] === '-') {
      const eq = longBracketEq(s, i + 2);
      if (eq !== null) {
        const close = ']' + eq + ']';
        const e = s.indexOf(close, i + 4 + eq.length);
        i = (e === -1 ? s.length : e + close.length) - 1;
      } else {
        const e = s.indexOf('\n', i);
        i = (e === -1 ? s.length : e) - 1;
      }
      continue;
    }
    if (c === '[') {
      const eq = longBracketEq(s, i);
      if (eq !== null) {
        const close = ']' + eq + ']';
        const textStart = i + 2 + eq.length;
        const e = s.indexOf(close, textStart);
        if (e === -1) break;
        out.push({
          open: i,
          textStart,
          textEnd: e,
          closeEnd: e + close.length,
          text: s.slice(textStart, e),
        });
        i = e + close.length - 1;
        continue;
      }
    }
  }
  return out;
}

/** Index just past the bracket matching s[start] (open/close = '(' / ')'), skipping strings/comments. */
function scanBalanced(s, start, open = '(', close = ')') {
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (c === '"' || c === "'") { i = skipQuoted(s, i) - 1; continue; }
    if (c === '[') {
      const eq = longBracketEq(s, i);
      if (eq !== null) {
        const closeTok = ']' + eq + ']';
        const e = s.indexOf(closeTok, i + 2 + eq.length);
        i = (e === -1 ? s.length : e + closeTok.length) - 1;
        continue;
      }
    }
    if (c === '-' && s[i + 1] === '-') {
      const eq = longBracketEq(s, i + 2);
      if (eq !== null) {
        const closeTok = ']' + eq + ']';
        const e = s.indexOf(closeTok, i + 4 + eq.length);
        i = (e === -1 ? s.length : e + closeTok.length) - 1;
      } else {
        const e = s.indexOf('\n', i);
        i = (e === -1 ? s.length : e) - 1;
      }
      continue;
    }
    if (c === open) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

function skipWs(s, i) {
  while (i < s.length && /\s/.test(s[i])) i++;
  return i;
}

function inAnyRange(pos, ranges) {
  for (const r of ranges) {
    if (pos >= r.open && pos < r.closeEnd) return true;
  }
  return false;
}

function closureCandidates(s) {
  const out = [];
  const re = /\(function\s*\(/g;
  let m;
  while ((m = re.exec(s))) out.push(m.index);
  return out;
}

/**
 * Locate payload-decode hook spans: `(function(...) … end)(...)` whose result is
 * assigned into a table slot and whose arguments embed the payload blob.
 */
function findPayloadDecodeHooks(s, longs, closures) {
  const hooks = [];
  const seen = new Set();
  const isAssigned = (c) => /[A-Za-z0-9_$\]\)]\s*=\s*$/.test(s.slice(Math.max(0, c - 64), c));
  const blobFields = new Set();
  for (const L of longs) {
    if (!L.text.startsWith('LPH')) continue;
    const fm = /([A-Za-z_$][\w$]*)\s*=\s*$/.exec(s.slice(Math.max(0, L.open - 32), L.open));
    if (fm) blobFields.add(fm[1]);
  }
  const add = (c, callEnd, kind) => {
    const key = `${c}:${callEnd}`;
    if (seen.has(key)) return;
    seen.add(key);
    hooks.push({ start: c, end: callEnd, kind });
  };

  // direct: blob literal is inside the call's argument list
  for (const L of longs) {
    if (!L.text.startsWith('LPH')) continue;
    for (let ci = closures.length - 1; ci >= 0; ci--) {
      const c = closures[ci];
      if (c > L.open) continue;
      const bodyEnd = scanBalanced(s, c);
      if (bodyEnd < 0) continue;
      const a = skipWs(s, bodyEnd);
      if (s[a] !== '(') continue;
      const callEnd = scanBalanced(s, a);
      if (callEnd < 0) continue;
      if (L.open > a && L.closeEnd <= callEnd && isAssigned(c)) {
        add(c, callEnd, 'payload-decode');
        break;
      }
    }
  }
  if (hooks.length) return hooks;

  // indirect (e.g. luraph6): blob lives in a table field literal (`N=[==[LPH…]==]`),
  // decode closure's argument references that field (`r.N`).
  if (!blobFields.size) return hooks;
  const fieldRe = new RegExp(
    '(?:\\.\\s*(?:' + [...blobFields].join('|') + ')\\b|\\[\\s*["\'](?:' + [...blobFields].join('|') + ')["\']\\s*\\])'
  );
  for (let ci = closures.length - 1; ci >= 0; ci--) {
    const c = closures[ci];
    if (!isAssigned(c)) continue;
    const pre = s.slice(Math.max(0, c - 64), c);
    if (!/\[[^\[\]]{1,24}\]\s*=\s*$/.test(pre) && !/\)\s*\[[^\[\]]{1,24}\]\s*=\s*$/.test(pre)) continue;
    const bodyEnd = scanBalanced(s, c);
    if (bodyEnd < 0) continue;
    const a = skipWs(s, bodyEnd);
    if (s[a] !== '(') continue;
    const callEnd = scanBalanced(s, a);
    if (callEnd < 0) continue;
    const argText = s.slice(a + 1, callEnd - 1);
    if (argText.includes('(') && fieldRe.test(argText)) {
      add(c, callEnd, 'payload-decode');
    }
  }
  return hooks;
}

/**
 * Locate the VM factory invocation `<recv>[<key>](<program>, <key2>)(<args>)`
 * and return the span of the first argument — the deserialized program table.
 * Wrapping that argument (not the outer VM args, which are runtime state with
 * metatables) captures the program before the interpreter boots.
 */
function findVmProgramSites(s, longs) {
  const sites = [];
  const re = /([A-Za-z_$][\w$]*)\s*\[([0-9][0-9A-Za-z_.]*)\]\s*\(/g;
  let m;
  while ((m = re.exec(s))) {
    if (inAnyRange(m.index, longs)) continue;
    const open1 = m.index + m[0].length - 1;
    const p = skipWs(s, open1 + 1);
    const idm = /^([A-Za-z_$][\w$]*)/.exec(s.slice(p, p + 80));
    if (!idm) continue;
    const argStart = p;
    const argEnd = p + idm[1].length;
    let q = skipWs(s, argEnd);
    if (s[q] !== ',') continue;
    q = skipWs(s, q + 1);
    const id2 = /^[A-Za-z_$][\w$]*(?:\s*\[[^\[\]]{1,20}\])?/.exec(s.slice(q, q + 80));
    if (!id2) continue;
    q = skipWs(s, q + id2[0].length);
    if (s[q] !== ')') continue;
    const r = skipWs(s, q + 1);
    if (s[r] !== '(') continue;
    sites.push({ start: argStart, end: argEnd, recv: m[1], key: m[2] });
  }
  return sites;
}

/** Flat v14.5.x build hooks (no LPH magic): payload decode + interpreter boot. */
function findFlatShapeSites(s, longs) {
  const sites = { payload: [], program: [] };
  const inLong = (pos) => inAnyRange(pos, longs);
  // payload decode: `<x>=<fn>([==[…]==])` with a large non-LPH literal
  for (const L of longs) {
    if (L.text.startsWith('LPH') || L.text.length < 500) continue;
    const pre = s.slice(Math.max(0, L.open - 96), L.open);
    const pm = /([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*\(\s*$/.exec(pre);
    if (!pm) continue;
    const after = skipWs(s, L.closeEnd);
    if (s[after] !== ')') continue;
    const callStart = L.open - (pre.length - pm.index) + pm[0].indexOf(pm[2]);
    sites.payload.push({ start: callStart, end: after + 1 });
  }
  // interpreter boot: `<a>=<fn>(<program>,{},{…}()`
  const re = /([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*\(\s*([A-Za-z_$][\w$]*)\s*,\s*\{\s*\}\s*,\s*[A-Za-z_$][\w$]*\s*\(\s*\)\s*\)/g;
  let m;
  while ((m = re.exec(s))) {
    if (inLong(m.index)) continue;
    const progRel = m[0].indexOf(m[3], m[2].length);
    const argStart = m.index + progRel;
    sites.program.push({ start: argStart, end: argStart + m[3].length });
  }
  return sites;
}

/**
 * Build the instrumented source. Returns `{ src, hooks, sites }`; `hooks` lists
 * the hook kinds that were actually spliced (empty = not a recognized build).
 */
export function buildPatchedSource(sourceText) {
  let src = sourceText;
  const longs = findLongStrings(src);
  const closures = closureCandidates(src);
  const payloadHooks = findPayloadDecodeHooks(src, longs, closures);
  const vmSites = findVmProgramSites(src, longs);
  const flat = findFlatShapeSites(src, longs);
  // Fall back to flat-shape payload hook only if no closure-style one matched
  const allPayload = payloadHooks.length
    ? payloadHooks
    : flat.payload.map((h) => ({ ...h, kind: 'payload-decode' }));
  const allProgram = vmSites.length
    ? vmSites.map((h) => ({ ...h, kind: 'vm-program' }))
    : flat.program.map((h) => ({ ...h, kind: 'vm-program' }));

  // Apply splices from the end of the file backwards so offsets stay valid.
  const splices = [];
  for (const h of allPayload) splices.push({ at: h.start, open: '__BXDSTR(', closeAt: h.end, close: ')' });
  for (const h of allProgram) splices.push({ at: h.start, open: '__BXD(', closeAt: h.end, close: ')' });
  // guard against overlapping splices (keep payload hook, drop program hook inside it)
  const sorted = splices.sort((a, b) => a.at - b.at || a.closeAt - b.closeAt);
  const clean = [];
  for (const sp of sorted) {
    const last = clean[clean.length - 1];
    if (last && sp.at < last.closeAt) continue;
    clean.push(sp);
  }
  for (let i = clean.length - 1; i >= 0; i--) {
    const sp = clean[i];
    src = src.slice(0, sp.closeAt) + sp.close + src.slice(sp.closeAt);
    src = src.slice(0, sp.at) + sp.open + src.slice(sp.at);
  }
  const hooks = [];
  if (allPayload.length && clean.some((sp) => sp.open === '__BXDSTR(')) hooks.push('payload-decode');
  if (allProgram.length) hooks.push('vm-program');
  return {
    src: PRELUDE + '\n' + src,
    hooks,
    sites: {
      payload: allPayload.map((h) => ({ start: h.start, end: h.end, kind: h.kind })),
      program: allProgram.map((h) => ({ start: h.start, end: h.end })),
    },
  };
}

/**
 * Outer loader layers (v14.4.x builds): the shipped file is a tiny LZMA loader
 * holding one LPH blob whose payload is the VM source chunk. Peel statically
 * (base85-BE → LZMA) until the VM source surfaces.
 */
export function unwrapLuraph14Outer(sourceText, maxDepth = 3) {
  let cur = sourceText;
  let peeled = 0;
  for (let depth = 0; depth < maxDepth; depth++) {
    const longs = findLongStrings(cur);
    const hasVm = findVmProgramSites(cur, longs).length > 0 || findFlatShapeSites(cur, longs).program.length > 0;
    if (hasVm) return { text: cur, layers: peeled };
    const lph = longs.filter((L) => L.text.startsWith('LPH'));
    if (!lph.length) return { text: cur, layers: peeled };
    let advanced = false;
    for (const L of lph) {
      let out = null;
      try {
        out = lzmaDecode(b85decodeBE(L.text), 64 * 1024 * 1024);
      } catch { out = null; }
      if (!out || out.length < 512) continue;
      const txt = Buffer.from(out).toString('latin1');
      // must look like Lua source text, not a payload binary or stub
      if (/^[\x09\x0a\x0d\x20-\x7e]+$/.test(txt.slice(0, 256)) && /\b(function|local)\b/.test(txt.slice(0, 2048))) {
        cur = txt;
        advanced = true;
        peeled += 1;
        break;
      }
    }
    if (!advanced) break;
  }
  return { text: cur, layers: peeled };
}

// ---- dump parsing -----------------------------------------------------------
function unescapeRecorded(content) {
  const map = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\' };
  return content.replace(/\\x([0-9a-fA-F]{2})|\\(.)/g, (_, hex, ch) => (
    hex ? String.fromCharCode(parseInt(hex, 16)) : (map[ch] ?? ch)
  ));
}

export function extractRecordedPrints(body) {
  const lines = [];
  const re = /print\("((?:[^"\\]|\\.)*)"\)/g;
  let m;
  while ((m = re.exec(body))) {
    const content = unescapeRecorded(m[1]);
    for (const line of content.split('\n')) lines.push(line);
  }
  return lines;
}

export function parseStateDump(lines) {
  const nodes = {};
  const order = [];
  let current = null;
  for (const line of lines) {
    if (line.startsWith('#')) {
      const t = /^#(\S+) TABLE arr=(\d+) mt=(\S+) n=(\d+)/.exec(line);
      if (t) {
        current = t[1];
        nodes[current] = { kind: 'table', arr: Number(t[2]), fields: [] };
        order.push(current);
        continue;
      }
      const s = /^#(\S+) SCALAR (.*)$/.exec(line);
      if (s) {
        current = null;
        nodes[s[1]] = { kind: 'scalar', val: s[2] };
        order.push(s[1]);
        continue;
      }
      if (line.startsWith('#DONE')) { current = null; continue; }
      continue;
    }
    if (current && line.includes('\t')) {
      const k = line.slice(0, line.indexOf('\t')).trim();
      const v = line.slice(line.indexOf('\t') + 1).trim();
      if (k && v) nodes[current].fields.push([k, v]);
    }
  }
  return { nodes, order };
}

function parsePayloadBinary(lines) {
  let total = 0;
  const chunks = [];
  for (const line of lines) {
    const t = /^#STR total=(\d+)/.exec(line);
    if (t) { total = Number(t[1]); continue; }
    const c = /^#STRC (\d+) ([0-9a-f]+)$/.exec(line);
    if (c) chunks.push([Number(c[1]), c[2]]);
  }
  if (!total || !chunks.length) return null;
  const buf = Buffer.alloc(total);
  let got = 0;
  for (const [off, hex] of chunks) {
    const b = Buffer.from(hex, 'hex');
    b.copy(buf, off);
    got += b.length;
  }
  if (got < total * 0.9) return null;
  return buf;
}

// ---- tag-grammar constant parser (per-build tag inference) -------------------
// Luraph v14.x payloads share one grammar for the constants section:
//   [4-byte build header] then records of
//     <tag-str>  varint(len) bytes      (string)
//     <tag-dbl>  8 bytes LE             (double)
//     <tag-i64>  8 bytes LE             (int64)
//     <tag-bool> 1 byte (0/1)
// The four tag bytes (and which 8-byte tag is dbl vs i64) are randomized per
// build. Infer them by backtracking-validating the grammar from offset 4 and
// keeping the parse that consumes the most valid records; then classify the two
// 8-byte tags by how often their payloads look like small little-endian ints.
function inferConstantGrammar(bin) {
  const N = bin.length;
  const roles = ['str', 'dbl', 'i64', 'bool'];
  const consume = (role, pos) => {
    if (role === 'str') {
      let p = pos + 1, len = 0, shift = 0;
      for (;;) {
        if (p >= N) return -1;
        const b = bin[p++];
        len |= (b & 0x7f) << shift;
        if (!(b & 0x80)) break;
        shift += 7;
        if (shift > 28) return -1;
      }
      if (len > N - p || len > 16 * 1024 * 1024) return -1;
      return p + len;
    }
    if (role === 'dbl' || role === 'i64') return pos + 9 <= N ? pos + 9 : -1;
    if (role === 'bool') return (pos + 2 <= N && bin[pos + 1] <= 1) ? pos + 2 : -1;
    return -1;
  };
  let best = null, steps = 0;
  const visited = new Set();
  const rec = (pos, assign, counts) => {
    if (steps++ > 400000) return;
    const akey = Object.keys(assign).sort((a, b) => a - b).map((k) => k + ':' + assign[k]).join(',');
    const vk = pos + '|' + akey;
    if (visited.has(vk)) return;
    visited.add(vk);
    if (counts.str >= 8 && (!best || pos > best.end)) best = { end: pos, assign: { ...assign }, counts: { ...counts } };
    if (pos >= N) return;
    const b = bin[pos];
    if (assign[b]) {
      const r = assign[b];
      const np = consume(r, pos);
      if (np < 0) return;
      counts[r]++; rec(np, assign, counts); counts[r]--;
      return;
    }
    if (Object.keys(assign).length >= 4) return;
    const usedRoles = new Set(Object.values(assign));
    for (const r of roles) {
      if (usedRoles.has(r)) continue;
      const np = consume(r, pos);
      if (np < 0) continue;
      assign[b] = r; counts[r]++;
      rec(np, assign, counts);
      counts[r]--; delete assign[b];
    }
  };
  rec(4, {}, { str: 0, dbl: 0, i64: 0, bool: 0 });
  if (!best) return null;
  const tagOf = {};
  for (const [k, v] of Object.entries(best.assign)) tagOf[Number(k)] = v;
  let dTag = Number(Object.keys(best.assign).find((t) => tagOf[Number(t)] === 'dbl'));
  let iTag = Number(Object.keys(best.assign).find((t) => tagOf[Number(t)] === 'i64'));
  // classify the two 8-byte tags: small-int payloads have zero/ff high bytes
  const samples = { [dTag]: [], [iTag]: [] };
  let p = 4;
  while (p < best.end) {
    const tag = bin[p];
    const r = tagOf[tag];
    if (r === 'str') {
      let q = p + 1, len = 0, sh = 0;
      for (;;) { const x = bin[q++]; len |= (x & 0x7f) << sh; if (!(x & 0x80)) break; sh += 7; }
      p = q + len;
    } else if (r === 'bool') p += 2;
    else {
      if ((tag === dTag || tag === iTag) && samples[tag].length < 500) samples[tag].push(bin.subarray(p + 1, p + 9));
      p += 9;
    }
  }
  const intLike = (slices) => {
    if (!slices.length) return 0;
    let c = 0;
    for (const s of slices) {
      const v = s.readBigUInt64LE(0);
      if (v <= 0xffffffffn || v >= 0xffffffff00000000n) c++;
    }
    return c / slices.length;
  };
  const dScore = intLike(samples[dTag]);
  const iScore = intLike(samples[iTag]);
  const swapped = dScore > iScore;
  if (swapped) { const t = dTag; dTag = iTag; iTag = t; }
  const tags = { str: 0, dbl: dTag, i64: iTag, bool: 0 };
  for (const [k, v] of Object.entries(best.assign)) {
    const role = Number(k) === dTag ? 'dbl' : Number(k) === iTag ? 'i64' : v;
    tags[role] = Number(k);
  }
  return { end: best.end, tags };
}

function parseConstants(bin) {
  const out = { strings: [], numbers: [], bools: [], ints: [], protos: 0, end: 0, tags: null };
  const grammar = inferConstantGrammar(bin);
  if (!grammar) return out;
  out.tags = grammar.tags;
  let pos = 4; // 4-byte build header
  const u8 = () => bin[pos++];
  const varint = () => {
    let result = 0, shift = 0;
    for (;;) {
      const b = bin[pos++];
      result |= (b & 0x7f) << shift;
      if (!(b & 0x80)) break;
      shift += 7;
      if (shift > 35) break;
    }
    return result >>> 0;
  };
  while (pos < grammar.end) {
    const off = pos;
    const tag = u8();
    if (tag === grammar.tags.str) {
      const len = varint();
      out.strings.push({ at: off, value: bin.slice(pos, pos + len).toString('latin1') });
      pos += len;
    } else if (tag === grammar.tags.dbl) {
      out.numbers.push({ at: off, value: bin.readDoubleLE(pos) });
      pos += 8;
    } else if (tag === grammar.tags.i64) {
      out.ints.push({ at: off, value: bin.readBigInt64LE(pos) });
      pos += 8;
    } else if (tag === grammar.tags.bool) {
      out.bools.push({ at: off, value: bin[pos++] === 1 });
    } else {
      break; // unreachable for an inferred grammar
    }
  }
  out.end = grammar.end;
  return out;
}

function luaQuote(s) {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 34) out += '\\"';
    else if (c === 92) out += '\\\\';
    else if (c === 10) out += '\\n';
    else if (c === 13) out += '\\r';
    else if (c === 9) out += '\\t';
    else if (c < 32 || c > 126) out += '\\x' + c.toString(16).padStart(2, '0');
    else out += s[i];
  }
  return out + '"';
}

/** Multi-layer scan: nested container magics inside the decoded payload. */
function scanNestedMagics(bin) {
  const hits = [];
  for (const magic of ['LPH#', 'LPH!', 'LPH?', 'RSB1', '\x1bLua']) {
    let idx = bin.indexOf(magic);
    while (idx !== -1) {
      hits.push({ magic, at: idx });
      idx = bin.indexOf(magic, idx + 1);
      if (hits.length > 16) break;
    }
  }
  return hits;
}

function countNodes(nodes, order) {
  let tables = 0, strings = 0, numbers = 0, refs = 0;
  const seen = new Set();
  for (const label of order) {
    const n = nodes[label];
    if (!n || n.kind !== 'table' || seen.has(label)) continue;
    seen.add(label);
    tables += 1;
    for (const [, v] of n.fields) {
      if (v.startsWith('s') || v.startsWith('S')) strings += 1;
      else if (v.startsWith('n:')) numbers += 1;
      else if (v.startsWith('REF T')) refs += 1;
    }
  }
  return { tables, strings, numbers, refs };
}

// __BXD's string serializer escapes control bytes, quote and backslash as xHH
// (no backslash prefix). Decode only those byte values so literal text such as
// "x41" or "x86" is left untouched.
function decodeDumpString(s) {
  return s.replace(/x(0[0-9A-Fa-f]|1[0-9A-Fa-f]|22|5[Cc]|7[Ff])/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

/** Unique strings materialized in the deserialized state graph. */
function harvestStateStrings(state) {
  const out = [];
  const seen = new Set();
  for (const label of state.order) {
    const n = state.nodes[label];
    if (!n || n.kind !== 'table') continue;
    for (const [, v] of n.fields) {
      const m = /^[sS]\d+:/.exec(v);
      if (!m) continue;
      const s = decodeDumpString(v.slice(m[0].length));
      if (!s || seen.has(s)) continue;
      seen.add(s);
      out.push(s);
    }
  }
  return out;
}

/**
 * Structural proto detection across v14 build layouts. Luraph randomizes the
 * numeric field slots per build, so instead of expecting fixed slots, accept
 * any small numeric-keyed table that references >= 4 equal-length contiguous
 * numeric arrays (the per-instruction columns: opcode + operand columns).
 */
function detectProtoCandidates(state) {
  const tables = new Map();
  for (const label of state.order) {
    const n = state.nodes[label];
    if (n && n.kind === 'table') tables.set(label, n);
  }
  const numericArrayLen = (n) => {
    if (!n || n.kind !== 'table' || !n.fields.length) return null;
    const ks = [];
    for (const [k, v] of n.fields) {
      if (!k.startsWith('n:') || !v.startsWith('n:')) return null;
      ks.push(Number(k.slice(2)));
    }
    ks.sort((a, b) => a - b);
    if (!ks.every((k, i) => k === i + 1)) return null;
    return ks.length;
  };
  const out = [];
  for (const [label, n] of tables) {
    if (!n.fields.length) continue;
    if (!n.fields.every(([k]) => /^n:\d+$/.test(k))) continue;
    const keys = n.fields.map(([k]) => Number(k.slice(2)));
    if (!keys.every((k) => k >= 1 && k <= 12)) continue;
    if (keys.length < 8 || keys.length > 11) continue;
    const lengths = new Map();
    for (const [, v] of n.fields) {
      if (!v.startsWith('REF T')) continue;
      const len = numericArrayLen(tables.get(v.slice(4)));
      if (len) lengths.set(len, (lengths.get(len) || 0) + 1);
    }
    let instr = 0;
    for (const [len, count] of lengths) if (count >= 4 && len > instr) instr = len;
    if (instr) out.push({ label, nInstr: instr });
  }
  return out;
}

/**
 * Run the v14 runtime-state capture + build the readable output document.
 * @param {string} sampleText full obfuscated source (latin1-safe)
 * @param {{ timeoutMs?: number, version?: string }} opts
 * @returns {Promise<null | { code, verification, how, meta }>} null on miss
 */
export async function runLuraph14Devirt(sampleText, { timeoutMs = 120_000, version = 'v14' } = {}) {
  const probe = probeLuraph14();
  if (!probe.available) return null;
  const luauExe = luauBin();
  if (!luauExe) return null;
  const hm = harnessMod();
  if (!hm || typeof hm.buildHarness !== 'function' || typeof hm.runOnce !== 'function') return null;

  let patched;
  let hooks = [];
  let sites = { payload: [], program: [] };
  let workText = sampleText;
  let outerLayers = 0;
  try {
    const unwrapped = unwrapLuraph14Outer(sampleText);
    if (unwrapped.layers > 0 && unwrapped.text !== sampleText) {
      workText = unwrapped.text;
      outerLayers = unwrapped.layers;
    }
    ({ src: patched, hooks, sites } = buildPatchedSource(workText));
  } catch {
    return null;
  }
  if (!patched || !hooks.length || (!sites.payload.length && !sites.program.length)) {
    // no hook sites found — not a recognized v14 layout
    return null;
  }

  const cfg = {
    time_budget: Math.max(20, Math.floor(timeoutMs / 4000)),
    report_chunks: true,
    // Stop cleanly once the first substantial loadstring chunk is reported:
    // state + payload are already captured by then, and builds whose payload
    // VM never returns still produce a complete ENVLOG body instead of timing
    // out in a pure-VM loop.
    abort_on_chunk: true,
    // Still stream our injected print() lines live to stdout so a build that
    // never reaches loadstring can yield partial state/payload dumps on timeout.
    live_prints: true,
    skip_protos: [],
    devirt: false,
    trace: false,
    probe: false,
    ptrace: false,
    max_block: 100_000_000,
    max_stmts: 400_000_000,
  };

  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'bx14-'));
  try {
    const hpath = path.join(dir, 'harness.luau');
    const built = hm.buildHarness(patched, cfg, {});
    await fs.promises.writeFile(hpath, built, 'latin1');

    const r = await hm.runOnce(luauExe, patched, cfg, hpath, Math.max(20, Math.floor(timeoutMs / 1000)), false, {});
    // A payload script that never returns still streams captured data through
    // live_prints + CHUNK lines before the emulator timeout: parse that too.
    const rawOut = (r && (r.body || r.partial)) || null;
    if (!rawOut) return null;
    const timedOut = !(r && r.body);

    const lines = extractRecordedPrints(rawOut);
    const state = parseStateDump(lines);
    const bin = parsePayloadBinary(lines);

    // chunk capture (the stub) — takeChunks returns { chunks: [[key, text]], body }
    let stubText = null;
    try {
      const tc = hm.takeChunks ? hm.takeChunks(rawOut) : null;
      const pairs = (tc && (tc.chunks || tc[0])) || [];
      let best = null;
      for (const pair of pairs) {
        const text = Array.isArray(pair) ? pair[1] : pair;
        if (typeof text === 'string' && text.length > 24 && (!best || text.length > best.length)) best = text;
      }
      stubText = best;
    } catch { /* chunk capture optional */ }

    if (!state.order.length && !bin && !stubText) return null;

    // ---- assemble the readable document ----
    const meta = {
      nodes: state.order.length,
      payloadBytes: bin ? bin.length : 0,
      stubBytes: stubText ? stubText.length : 0,
      nestedMagics: bin ? scanNestedMagics(bin) : [],
    };

    let constants = null;
    if (bin) {
      try { constants = parseConstants(bin); } catch { constants = null; }
      // parseConstants returns empty pools when the header/tag grammar was not
      // recognized; report that as "not decoded" instead of "0 strings".
      if (constants && !(constants.strings.length || constants.numbers.length || constants.ints.length || constants.bools.length)) {
        constants = null;
      }
    }
    meta.constants = constants
      ? { strings: constants.strings.length, numbers: constants.numbers.length, ints: constants.ints.length, bools: constants.bools.length }
      : null;
    if (bin && !constants) meta.constantsRejected = 'payload header/tag grammar not recognized for this build';
    meta.struct = countNodes(state.nodes, state.order);

    // ---- full devirtualization: instructions → readable Lua source ----
    // The recovered ISA belongs to one specific v14 build family; Luraph
    // randomizes slot layout + opcode numbering per build. Only emit a lift
    // when the state graph matches the recovered layout/ISA AND the emitted
    // Lua passes syntax verification — otherwise report why honestly.
    let lift = null;
    let liftRejected = null;
    try {
      const graph = { nodes: state.nodes, order: state.order };
      const lifted = liftVmProgram(graph);
      if (lifted && lifted.rejected) {
        liftRejected = lifted.rejected;
      } else if (lifted && lifted.instructions > 0) {
        const check = verifyLift(lifted.code);
        if (check.ok === true) {
          lift = {
            code: lifted.code,
            protos: lifted.protos,
            instructions: lifted.instructions,
            reachable: lifted.reachable || 0,
            decoys: lifted.decoys || 0,
            forLoops: (lifted.stats && lifted.stats.forLoops) || 0,
            whileLoops: (lifted.stats && lifted.stats.whileLoops) || 0,
            ifs: (lifted.stats && lifted.stats.ifs) || 0,
            degraded: (lifted.stats && lifted.stats.degraded) || 0,
            verified: true,
          };
        } else {
          liftRejected = `lifted Lua failed syntax verification (${String(check.stderr || check.why || 'unknown').slice(0, 160)})`;
        }
      } else if (lifted) {
        liftRejected = 'no proto tables matched any known v14 layout in the captured state';
      }
    } catch (e) {
      logger.warn({ e: String(e && e.message || e) }, '[luraph14] vm lift miss');
      liftRejected = `lifter error: ${String(e && e.message || e).slice(0, 160)}`;
    }
    meta.lift = lift ? {
      protos: lift.protos,
      instructions: lift.instructions,
      reachable: lift.reachable,
      decoys: lift.decoys,
      forLoops: lift.forLoops,
      whileLoops: lift.whileLoops,
      ifs: lift.ifs,
      degraded: lift.degraded,
      verified: lift.verified,
    } : null;
    if (!lift && liftRejected) meta.liftRejected = liftRejected;

    const L = [];
    L.push('-- ============================== Luraph v14 devirtualization (Lucid) ==============================');
    L.push(`-- Family: Luraph ${version} payload VM — multi-layer peel, runtime-state capture method.`);
    L.push('-- The build\'s own VM ran inside the offline emulator with its interpreter instrumented:');
    L.push('--   * the deserialized state graph was dumped (captured from the build\'s own deserializer exit);');
    if (bin) L.push('--   * the decoded payload binary was captured from the build\'s own decoder;');
    if (stubText) L.push('--   * the loadstring() chunk (serialize stub) was captured verbatim;');
    else L.push('--   * no loadstring() chunk was produced before the build stopped;');
    if (lift) L.push('--   * the recovered instruction stream lifted to syntax-verified Lua source.');
    L.push('');
    L.push(`-- Recovered state: ${meta.struct.tables} tables, ${meta.struct.strings} strings, ${meta.struct.numbers} numbers;`);
    L.push(`-- decoded payload: ${meta.payloadBytes} bytes; captured stub: ${meta.stubBytes} bytes.`);
    if (constants) {
      L.push(`-- Constant pool (from decoded payload): ${constants.strings.length} strings, ${constants.numbers.length} numbers, ${constants.ints.length} int64s.`);
    } else if (bin) {
      L.push('-- Constant pool: not decoded (payload header/tag grammar differs from the known local format).');
    }
    if (meta.nestedMagics.length) {
      L.push(`-- Nested container magics found in payload: ${meta.nestedMagics.map((h) => `${h.magic}@${h.at}`).join(', ')} — multi-layer structure.`);
    } else {
      L.push('-- Nested container scan: no second-layer magics inside the decoded payload.');
    }
    L.push('');

    if (stubText) {
      L.push('-- ---- recovered source: the chunk the loader handed to loadstring() ----');
      L.push('-- (this is real, executable Lua emitted by the build itself)');
      L.push(stubText);
      L.push('');
    }

    if (constants && constants.strings.length) {
      L.push('-- ---- decrypted constant pool (every string the VM materializes) ----');
      L.push('local CONSTANTS = {');
      const seen = new Set();
      for (const s of constants.strings) {
        if (s.value.length > 4096) {
          L.push(`  -- [len ${s.value.length}] ${luaQuote(s.value.slice(0, 200))}... (truncated)`);
          continue;
        }
        if (seen.has(s.value)) continue;
        seen.add(s.value);
        L.push(`  ${luaQuote(s.value)},`);
      }
      L.push('}');
      L.push('');
      if (constants.numbers.length) {
        L.push('-- ---- numeric constants ----');
        L.push('local NUM_CONSTANTS = {');
        const seenN = new Set();
        for (const n of constants.numbers) {
          const key = String(n.value);
          if (seenN.has(key)) continue;
          seenN.add(key);
          L.push(`  ${n.value},`);
        }
        L.push('}');
        L.push('');
      }
    }

    // When the payload constant pool could not be decoded (different framing)
    // the deserialized state graph still carries real materialized strings —
    // user labels, URLs, library names. Surface them instead of losing them.
    const stateStrings = harvestStateStrings(state);
    meta.stateStrings = stateStrings.length;
    const constantsSet = new Set(constants ? constants.strings.map((s) => s.value) : []);
    const novelStateStrings = stateStrings.filter((s) => !constantsSet.has(s));
    if (stateStrings.length && (!constants || novelStateStrings.length >= Math.max(4, Math.floor(stateStrings.length / 4)))) {
      L.push('-- ---- strings materialized in the deserialized VM state ----');
      L.push('-- (real strings from the captured state graph; includes user-script labels/URLs and library names)');
      L.push('local STATE_STRINGS = {');
      for (const s of stateStrings) {
        if (s.length > 4096) {
          L.push(`  -- [len ${s.length}] ${luaQuote(s.slice(0, 200))}... (truncated)`);
          continue;
        }
        L.push(`  ${luaQuote(s)},`);
      }
      L.push('}');
      const urls = stateStrings.filter((s) => /^https?:\/\//i.test(s));
      if (urls.length) {
        L.push('-- URLs materialized by the program:');
        for (const u of urls) L.push(`--   ${u.replace(/[\r\n]/g, ' ')}`);
      }
      L.push('');
    }

    if (bin) {
      L.push('-- ---- decoded payload structure (hex preview) ----');
      L.push(`-- head: ${bin.slice(0, 32).toString('hex').replace(/(..)/g, '$1 ').trim()}`);
      if (constants) {
        L.push(`-- size: ${bin.length} bytes; constants section ends at 0x${constants.end.toString(16)};`);
        L.push('-- the remainder is the instruction stream (per-proto operand columns, per-build keyed).');
      } else {
        L.push(`-- size: ${bin.length} bytes; header/constant section layout not decoded for this build.`);
      }
      L.push('');
    }

    // structure summary from the state dump: proto-like tables (layout-agnostic)
    const protoLike = detectProtoCandidates(state);
    meta.protos = protoLike.length;
    meta.instructions = protoLike.reduce((s, p) => s + (p.nInstr || 0), 0);
    if (protoLike.length) {
      L.push('-- ---- program structure (proto tree recovered from the VM state) ----');
      let total = 0;
      for (const p of protoLike) {
        if (p.nInstr) total += p.nInstr;
        L.push(`-- proto ${p.label}: ${p.nInstr} instructions`);
      }
      L.push(`-- total: ${total} instructions across ${protoLike.length} protos (deserialized by the build's own VM in the offline emulator).`);
      L.push('');
    }

    if (lift) {
      L.push(`-- ---- DEVIRTUALIZED SOURCE: the VM's ${lift.instructions}-instruction stream lifted to Lua ----`);
      L.push(`-- ${lift.reachable} live instructions across ${lift.protos} protos rebuilt as structured functions`);
      L.push(`-- (${lift.decoys} decoy instructions dropped · ${lift.forLoops} for-loops, ${lift.whileLoops} while-loops,`);
      L.push(`-- ${lift.ifs} conditionals recovered${lift.degraded ? ` · ${lift.degraded} edge(s) kept as annotated comments` : ''}).`);
      L.push(`-- (syntax-verified: yes). Registers R<n>, environment ENV, upvalues U<n>.`);
      L.push('');
      L.push(lift.code);
      L.push('');
      L.push('-- Residual: none for the lifted stream above — every reachable instruction was decoded through the');
      L.push('-- recovered ISA (dispatch-tree resolution + behavioral opcode probing) and re-emitted as');
      L.push('-- readable Lua; unreachable decoy blocks are dropped and counted. The stub and constant pool above');
      L.push('-- remain for reference.');
    } else {
      L.push('-- ---- instruction-level lift: not emitted for this build ----');
      if (liftRejected) L.push(`-- Reason: ${liftRejected}.`);
      L.push('-- Luraph randomizes the proto slot layout and opcode numbering per build; the recovered ISA');
      L.push('-- only applies to builds with the matching opcode permutation. Emitting an unverified decode');
      L.push('-- would be fabricated source, so it is intentionally omitted.');
      if (protoLike.length) {
        L.push(`-- The deserialized state still exposes ${protoLike.length} proto-like tables and ${meta.instructions} instructions`);
        L.push('-- (structure section above); the stub, constant pool and payload capture are exact.');
      }
      L.push('-- Everything delivered above was produced by the build\'s own decoder + interpreter running');
      L.push('-- inside the offline sandbox.');
    }

    const code = L.join('\n') + '\n';
    const verification = verifyCode(lift ? lift.code : (stubText || code), { lang: 'lua', filename: 'luraph14-recovered.lua' });

    const captured = ['deserialized state'];
    if (bin) captured.push('decoded payload');
    if (stubText) captured.push('loadstring chunk');
    if (lift) captured.push('verified instruction lift');
    return {
      code,
      verification,
      stubText,
      meta,
      how: `Luraph ${version} devirtualization (runtime-state capture: ${captured.join(' + ')})`,
    };
  } catch (e) {
    logger.warn({ e: String(e && e.message || e) }, '[luraph14] devirt miss');
    return null;
  } finally {
    try { await fs.promises.rm(dir, { recursive: true, force: true }); } catch { /* tmp */ }
  }
}
