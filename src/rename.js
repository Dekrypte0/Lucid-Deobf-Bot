/**
 * v2.34.0 "100x" round 2 — semantic (API-aware) identifier renamer.
 *
 * Upgrades machine-named but otherwise real recovered code — `var_12`,
 * `loop_3`, compressed LuaST names (`bV`, `ca`, `cg`) — into readable,
 * semantically named Luau:
 *   1. Parse with the vendored `luau-ast` binary (JSON AST, per-node ranges).
 *   2. Collect every local whose name matches a machine-name pattern
 *      (var_N / param_N / func_N / loop_N, or compressed short names) —
 *      identity = declaration location, so same-named locals in different
 *      scopes never collide.
 *   3. Infer semantic names from how each local is used:
 *        x = game:GetService("Players")   → Players
 *        x = Instance.new("Folder")       → folder
 *        x = a.Loaded / string.gsub / t.__index   → Loaded / gsub
 *        for loop_1 = …                   → i (i2, i3, …)
 *        everything else                  → val1, val2, …
 *      Collisions with existing identifiers, globals and keywords are
 *      resolved with numeric suffixes.
 *   4. Splice the renames into the ORIGINAL source by node ranges — zero
 *      codegen, comments/strings untouched.
 *   5. Verify: re-parse + engine verification; machine-name density must drop.
 *
 * Purely static and offline; returns null when it cannot prove progress, so
 * callers fall back to the input unchanged.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { verifyCode } from './validate.js';

// module-relative: works from any cwd (pm2 on-box, CLI, batch runners)
const HARNESS_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'vendor', 'harness-v15', 'bin');

function astBinary() {
  return path.join(HARNESS_BIN, process.platform === 'win32' ? 'luau-ast.exe' : 'luau-ast');
}

function parseLuauAst(code) {
  const exe = astBinary();
  if (!fs.existsSync(exe)) return null;
  const tmp = path.join(os.tmpdir(), `lucid-rn-${Date.now()}-${Math.random().toString(36).slice(2)}.lua`);
  try {
    fs.writeFileSync(tmp, Buffer.from(String(code), 'latin1'));
    const out = execFileSync(exe, [tmp], { maxBuffer: 1024 * 1024 * 1024, timeout: 120_000 }).toString('latin1');
    return JSON.parse(out);
  } catch {
    return null;
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* best effort */ }
  }
}

function buildOffsetTable(text) {
  const offs = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') offs.push(i + 1);
  return offs;
}
function locToRange(offs, loc) {
  const m = /^(\d+),(\d+)\s*-\s*(\d+),(\d+)$/.exec(loc || '');
  if (!m) return null;
  return { start: offs[+m[1]] + (+m[2]), end: offs[+m[3]] + (+m[4]) };
}

const MACHINE_STRICT = /^(?:var|param|func|loop|arg|blk|tmp)_(\d{1,4})$/i;
// LuaST unflattener style: aN_1__326_1 / bN_2_15 / aS_3 / cf_1 (letters + capital + _numeric chain)
const MACHINE_LUAST = /^[a-zA-Z]{1,3}[A-Z]_\d+(?:__?\d+)*$|^[A-Z]{1,2}_\d+$/;
// compressed names: 1-3 chars, at least one letter, optional digits (`bV`,`ca`,`l`,`x2`)
const MACHINE_COMPACT = /^[a-z][a-zA-Z]?$|^[a-zA-Z][a-z]?[0-9]{1,2}$/;
const RESERVED = new Set(['and','break','do','else','elseif','end','false','for','function','if','in','local','nil','not','or','repeat','return','then','true','until','while','continue','export','type','self','game','workspace','script','_G','print','warn','error','pcall','xpcall','select','type','typeof','pairs','ipairs','next','tonumber','tostring','rawget','rawset','setmetatable','getmetatable','unpack','require','string','table','math','os','coroutine','buffer','utf8','task','tick','wait','spawn','delay','Instance','Vector3','Vector2','CFrame','Color3','UDim2','Enum','getgenv','getfenv','loadstring','assert','p']);

export function isMachineName(name) {
  if (!name || typeof name !== 'string') return false;
  if (MACHINE_STRICT.test(name)) return true;
  if (MACHINE_LUAST.test(name)) return true;
  if (RESERVED.has(name)) return false;
  return MACHINE_COMPACT.test(name);
}

/** Distinct machine-named locals in the file (density gate). */
export function machineNameStats(code) {
  const t = String(code || '');
  const astDoc = parseLuauAst(t);
  if (!astDoc?.root) return { parseable: false, distinct: 0, names: [] };
  const locals = new Map(); // id → {name, declLoc, count}
  const collect = (l) => {
    if (!l || typeof l !== 'object') return;
    const id = `${l.name}@${l.location}`;
    if (!locals.has(id)) locals.set(id, { name: l.name, declLoc: l.location, count: 0 });
    locals.get(id).count++;
  };
  (function walk(n) {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (n.type === 'AstExprLocal' && n.local) collect(n.local);
    if (n.type === 'AstStatLocal' && n.vars) n.vars.forEach(v => v && collect({ name: v.name, location: v.location }));
    if (n.type === 'AstExprFunction' && n.args) n.args.forEach(v => v && collect({ name: v.name, location: v.location }));
    if (n.type === 'AstStatFor' && n.var?.location) collect({ name: n.var.name, location: n.var.location });
    if ((n.type === 'AstStatFor' || n.type === 'AstStatForIn') && n.vars) n.vars.forEach(v => v && collect({ name: v.name, location: v.location }));
    for (const v of Object.values(n)) walk(v);
  })(astDoc.root);
  const names = [...locals.values()].filter(x => isMachineName(x.name));
  return { parseable: true, distinct: names.length, totalUses: names.reduce((a, b) => a + b.count, 0), locals, names };
}

/**
 * Machine-name load of a parsed AST — the improvement metric.
 * strict: var_N / param_N / LuaST aS_3 / eU_16 patterns (always machine).
 * loose: compact short names that are NOT loop counters (loop counters named
 * i/i2/j are canonical, not machine noise).
 */
function machineLoad(doc) {
  const seen = new Set();
  let strict = 0, loose = 0;
  const add = (name, loc, isLoop) => {
    const id = `${name}@${loc}`;
    if (seen.has(id)) return;
    seen.add(id);
    if (MACHINE_STRICT.test(name) || MACHINE_LUAST.test(name)) { strict++; return; }
    if (isLoop) return; // canonical loop counters are fine
    if (isMachineName(name)) loose++;
  };
  (function walk(n) {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (n.type === 'AstExprLocal' && n.local) add(n.local.name, n.local.location, false);
    if (n.type === 'AstStatLocal' && n.vars) n.vars.forEach(v => v && add(v.name, v.location, false));
    if (n.type === 'AstExprFunction' && n.args) n.args.forEach(a => a && add(a.name, a.location, a ? false : false));
    if (n.type === 'AstStatFor' && n.var?.location) add(n.var.name, n.var.location, true);
    if ((n.type === 'AstStatFor' || n.type === 'AstStatForIn') && n.vars) n.vars.forEach(v => v && add(v.name, v.location, true));
    for (const v of Object.values(n)) walk(v);
  })(doc.root);
  return { strict, loose, total: strict + loose };
}

/** longest-common-casing hint extractor for one assignment value AST. */
function hintFromValue(valueNode, opts) {
  if (!valueNode || typeof valueNode !== 'object') return null;
  const strArg = (call) => {
    const a = (call?.args || [])[0];
    return a && a.type === 'AstExprConstantString' && typeof a.value === 'string' ? a.value : null;
  };
  // AST layout: AstExprIndexName = { expr: base, index: <property string> }
  if (valueNode.type === 'AstExprCall') {
    const f = valueNode.func;
    if (f?.type === 'AstExprIndexName') {
      const method = f.index;      // property name (string)
      const base = f.expr;         // receiver expression
      if (method === 'GetService' || method === 'getService') {
        const s = strArg(valueNode);
        if (s) return { name: s, kind: 'service' };
      }
      if (method === 'new' && base?.type === 'AstExprGlobal' && base.global === 'Instance') {
        const s = strArg(valueNode);
        if (s) return { name: s[0].toLowerCase() + s.slice(1), kind: 'instance' };
      }
      if (method === 'Connect' || method === 'Once' || method === 'ConnectParallel') {
        return { name: 'connection', kind: 'fn' };
      }
      if (method) return { name: method, kind: 'call' };
      return null;
    }
    return null;
  }
  if (valueNode.type === 'AstExprIndexName') {
    return { name: valueNode.index, kind: 'prop' };
  }
  if (valueNode.type === 'AstExprIndexExpr') {
    const e = valueNode.index;
    if (e?.type === 'AstExprConstantString' && e.value) return { name: String(e.value).replace(/[^\w]/g, ''), kind: 'prop' };
    return null;
  }
  if (valueNode.type === 'AstExprFunction') return { name: 'callback', kind: 'fn' };
  return null;
}

const cap = (s) => s ? s[0].toUpperCase() + s.slice(1) : s;

/**
 * Rename machine-named locals. Returns null when there is nothing to gain or
 * verification fails; else { code, renamed, totalUses, names }.
 */
export function tryRename(code, { minDistinct = 5, maxRenames = 20000 } = {}) {
  const DBG = process.env.LUCID_RN_DEBUG === '1';
  const trace = (...a) => { if (DBG) console.error('[rn]', ...a); };
  const src = String(code || '');
  const astDoc = parseLuauAst(src);
  if (!astDoc?.root) { trace('parse fail'); return null; }
  const beforeLoad = machineLoad(astDoc);
  if (beforeLoad.total < minDistinct) { trace(`gate: machineLoad=${beforeLoad.total} (strict=${beforeLoad.strict})`); return null; }
  const offs = buildOffsetTable(src);

  // id → entry; id = name@declLoc
  const entries = new Map();
  const get = (l) => {
    const id = `${l.name}@${l.location}`;
    if (!entries.has(id)) entries.set(id, { id, name: l.name, declLoc: l.location, uses: [], hint: null, isLoop: false, isParam: false, localDecl: false });
    return entries.get(id);
  };

  // ---- pass 1: collect declarations + uses ----
  const renameRanges = []; // {start,end,entry}
  const addUse = (loc, entry) => {
    const r = locToRange(offs, loc);
    if (r && r.end > r.start) { entry.uses.push(r); renameRanges.push({ start: r.start, end: r.end, entry }); }
  };
  (function walk(n) {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(walk); return; }
    switch (n.type) {
      case 'AstExprLocal':
        // n.location = the use-site range; n.local.location = declaration (identity)
        if (n.local && n.location) addUse(n.location, get(n.local));
        break;
      case 'AstStatLocal':
        n.vars?.forEach((v) => {
          if (!v) return;
          const e = get({ name: v.name, location: v.location });
          e.localDecl = true;
          addUse(v.location, e);
          const val = (n.values || [])[n.vars.indexOf(v)];
          const h = hintFromValue(val);
          if (h && !e.hint) e.hint = h;
        });
        break;
      case 'AstStatAssign':
        // declared-then-assigned style: x = <value> — infer from the value
        n.vars?.forEach((tv, i) => {
          if (tv?.type !== 'AstExprLocal' || !tv.local) return;
          const e = get(tv.local);
          const val = (n.values || [])[i];
          let h = hintFromValue(val);
          const gname = val?.type === 'AstExprGlobal' ? (val.global || val.name) : null;
          if (!h && gname && ['game', 'workspace', 'script', 'Players', 'shared', '_G'].includes(gname)) {
            h = { name: `${gname}Ref`, kind: 'global' };
          }
          if (h && !e.hint) e.hint = h;
        });
        break;
      case 'AstStatLocalFunction': {
        const e = get({ name: n.name?.name, location: n.name?.location });
        e.localDecl = true;
        addUse(n.name.location, e);
        break;
      }
      case 'AstExprFunction':
        n.args?.forEach((a, i) => {
          if (!a) return;
          const e = get({ name: a.name, location: a.location });
          e.isParam = true;
          addUse(a.location, e);
        });
        break;
      case 'AstStatFor':
      case 'AstStatForIn':
        // numeric for: `var` (singular); generic for-in: `vars[]`
        if (n.var?.location) {
          const e1 = get({ name: n.var.name, location: n.var.location });
          e1.isLoop = true;
          addUse(n.var.location, e1);
        }
        n.vars?.forEach((v) => {
          if (!v) return;
          const e = get({ name: v.name, location: v.location });
          e.isLoop = true;
          addUse(v.location, e);
        });
        break;
      default: break;
    }
    for (const v of Object.values(n)) walk(v);
  })(astDoc.root);

  const targets = [...entries.values()].filter(e => isMachineName(e.name));
  if (targets.length === 0 || targets.length > maxRenames) { trace(`targets=${targets.length}`); return null; }

  // ---- pass 2: occupied names + hint assignment ----
  const occupied = new Set();
  (function walk2(n) {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(walk2); return; }
    if (n.type === 'AstExprGlobal' && (n.global || n.name)) occupied.add(n.global || n.name);
    if (n.type === 'AstExprIndexName' && n.index && !isMachineName(n.index)) occupied.add(n.index);
    if (n.type === 'AstStatFunction' && n.name?.name) {
      // global function name — occupy base
      occupied.add(String(n.name.name).split('.')[0]);
    }
    if (n.type === 'AstExprConstantString' && typeof n.value === 'string' && n.value.length <= 40) {
      // don't collide with string literals used as keys? too aggressive — skip
    }
    for (const v of Object.values(n)) walk2(v);
  })(astDoc.root);
  for (const r of RESERVED) occupied.add(r);
  // existing non-machine local names also occupy
  for (const e of entries.values()) if (!isMachineName(e.name)) occupied.add(e.name);

  const taken = new Set(occupied);
  let fallbackCounter = 0;
  const loopCounter = { n: 0 };
  const finalName = new Map(); // id → newName

  // sort targets: hints first (deterministic by declLoc)
  targets.sort((a, b) => (a.declLoc < b.declLoc ? -1 : 1));

  function unique(base) {
    if (!base) return null;
    let name = base.replace(/[^\w]/g, '');
    if (!name || /^[0-9]/.test(name)) name = 'v' + name;
    if (!taken.has(name)) { taken.add(name); return name; }
    for (let i = 2; i < 1000; i++) {
      const c = `${name}${i}`;
      if (!taken.has(c)) { taken.add(c); return c; }
    }
    return null;
  }

  for (const e of targets) {
    let base = null;
    if (e.isLoop && !e.hint) { loopCounter.n++; base = loopCounter.n === 1 ? 'i' : `i${loopCounter.n}`; }
    else if (e.hint) {
      const h = e.hint;
      if (h.kind === 'service') base = h.name;
      else if (h.kind === 'instance') base = h.name;
      else if (h.kind === 'global') base = h.name;
      else if (h.kind === 'prop') base = /^[A-Z]/.test(h.name) ? h.name : `${h.name}`;
      else if (h.kind === 'call') base = `${h.name}Result`;
      else if (h.kind === 'fn') base = 'callback';
      else if (h.kind === 'ctor') base = h.name;
    }
    if (e.isParam && !base) base = 'arg';
    if (!base) { fallbackCounter++; base = `val${fallbackCounter}`; }
    if (e.isParam && base) {
      const n2 = unique(base);
      if (n2) finalName.set(e.id, n2);
      continue;
    }
    const n2 = unique(cap(base) === base && e.hint?.kind === 'service' ? base : base);
    if (n2) finalName.set(e.id, n2);
  }
  if (finalName.size === 0) { trace('finalName empty'); return null; }
  if (DBG) {
    const odd = [...finalName.entries()].filter(([id, nm]) => /^(undefined|callback2?|val\d+)$/.test(nm)).slice(0, 8);
    for (const [id, nm] of odd) {
      const e = entries.get(id);
      console.error('[rn] odd:', id, '->', nm, '| hint:', JSON.stringify(e?.hint), '| param:', e?.isParam, '| loop:', e?.isLoop);
    }
  }

  // ---- pass 3: splice ----
  const ops = [];
  for (const r of renameRanges) {
    const newName = finalName.get(r.entry.id);
    if (!newName || newName === r.entry.name) continue;
    ops.push({ start: r.start, end: r.end, name: newName });
  }
  if (ops.length === 0) { trace('no ops'); return null; }
  ops.sort((a, b) => a.start - b.start);
  for (let i = 1; i < ops.length; i++) if (ops[i].start < ops[i - 1].end) { trace(`overlap at ${i}: ${ops[i-1].start}-${ops[i-1].end} vs ${ops[i].start}-${ops[i].end}`); return null; }

  let out = '';
  let pos = 0;
  for (const o of ops) {
    out += src.slice(pos, o.start) + o.name;
    pos = o.end;
  }
  out += src.slice(pos);

  // ---- verification ----
  const reparse = parseLuauAst(out);
  if (!reparse?.root) { trace('reparse fail'); return null; }
  const after = machineLoad(reparse);
  if (after.total >= beforeLoad.total) { trace(`no improve ${beforeLoad.total}->${after.total}`); return null; }
  // The engine gate (fengari) has known false positives on Luau-only artifacts;
  // reject only when the rename makes verification WORSE than the input.
  let before = null, verification = null;
  try { before = verifyCode(src, 'input.lua'); } catch { before = null; }
  try { verification = verifyCode(out, 'deobfuscated.lua'); } catch (e) { trace('verify threw', e.message); verification = null; }
  if (verification && verification.status === 'failed'
    && (!before || before.status === 'verified' || before.status === 'unverifiable')) {
    trace(`verify failed: ${verification.detail?.slice(0,120)}`); return null;
  }
  trace(`OK ${finalName.size} renames ${beforeLoad.total}->${after.total}`);

  return {
    code: out,
    how: `semantic rename — ${finalName.size} machine locals renamed (API-aware hints; machine load ${beforeLoad.total} → ${after.total})`,
    renamed: finalName.size,
    before: beforeLoad.total,
    after: after.total,
    verification,
  };
}

export default { tryRename, machineNameStats, isMachineName };
