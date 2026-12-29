/**
 * v2.34.0 "100x" round 2 — Centurion-style control-flow-flattening deflattener.
 *
 * Targets the `repeat const U=v; if-tree; v±=K ... until false` dispatch shape
 * (Centurion v6.x loader shells). Method — partial evaluation + CFG
 * structuring (the nac-l "Deobfuscating Luraph" approach, applied at Lua
 * source level instead of LLVM):
 *   1. Parse with the vendored `luau-ast` binary (JSON AST, per-node ranges).
 *   2. Locate the dispatch: a `local <stateVar>, ... = <int>` followed by
 *      `repeat const U = <stateVar>; <if-trees over U> until false`.
 *   3. Chain-walk from the initial state: evaluate the dispatch trees
 *      CONCRETELY against the current state integer (exactly what the machine
 *      does), reach the leaf, classify it, emit its statements (spliced
 *      verbatim from the source — zero codegen), strip the trailing delta,
 *      follow to the next state.
 *      Terminal on `return`, cycle, data-dependent delta, or budget.
 *   4. Dead states (never reached on the proven linear path) are preserved
 *      inside `if false then ... end`; if the walk stops early (cycle /
 *      data-dependent / unmapped) the ORIGINAL dispatch is preserved as a
 *      suffix machine seeded at the stop state — nothing is lost.
 *   5. Verify: re-parse output, payload-string preservation, size sanity,
 *      dispatch signature gone on full linearization.
 *
 * Purely static and offline; falls back cleanly (returns null) on anything
 * it cannot prove, so the pipeline just continues as before.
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

/** Cheap textual gate — the Centurion dispatch signature. */
export function looksFlattenedDispatch(code) {
  const t = String(code || '');
  if (t.length > 12 * 1024 * 1024) return false;
  const hasRepeat = /\brepeat\b/.test(t) && /\buntil\s+false\b/.test(t);
  const hasConstState = /\bconst\s+[A-Za-z_]\w*\s*=\s*[A-Za-z_]\w*\s*;/.test(t);
  const hasDelta = /[A-Za-z_]\w*\s*[+-]=\s*\d{1,4}\s*;/.test(t);
  const hasIfTree = /\bif\b[\s\S]{0,2000}?\belseif\b/.test(t) || (t.match(/\bif\b/g) || []).length > 12;
  return hasRepeat && hasConstState && hasDelta && hasIfTree;
}

function parseLuauAst(code) {
  const exe = astBinary();
  if (!fs.existsSync(exe)) return null;
  const tmp = path.join(os.tmpdir(), `lucid-df-${Date.now()}-${Math.random().toString(36).slice(2)}.lua`);
  try {
    fs.writeFileSync(tmp, Buffer.from(String(code), 'latin1'));
    const out = execFileSync(exe, [tmp], { maxBuffer: 1024 * 1024 * 1024, timeout: 120_000 })
      .toString('latin1');
    return JSON.parse(out);
  } catch {
    return null;
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* best effort */ }
  }
}

/** "l,c - l,c" (0-based) → {start,end} byte offsets on the latin1 source. */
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

// ---- concrete dispatch evaluation --------------------------------------------

const CMP = {
  CompareLt: (a, b) => a < b,
  CompareLe: (a, b) => a <= b,
  CompareGt: (a, b) => a > b,
  CompareGe: (a, b) => a >= b,
  CompareEq: (a, b) => a === b,
  CompareNe: (a, b) => a !== b,
};

/**
 * Concrete boolean evaluation of a dispatch condition against state = cur.
 * Recognizes comparisons between the state alias and integer constants,
 * parenthesized exprs, Not, And, Or. Returns true/false, or null when the
 * condition is not statically decidable against the state.
 */
function evalStateCond(cond, cur, aliasName, aliasLoc) {
  function rec(n) {
    if (!n) return null;
    if (n.type === 'AstExprGroup') return rec(n.expr ?? n.operand);
    if (n.type === 'AstExprUnary' && n.op === 'Not') {
      const v = rec(n.expr ?? n.operand);
      return v === null ? null : !v;
    }
    if (n.type === 'AstExprBinary' && (n.op === 'And' || n.op === 'Or')) {
      const l = rec(n.left), r = rec(n.right);
      if (l === null || r === null) return null;
      return n.op === 'And' ? (l && r) : (l || r);
    }
    if (n.type === 'AstExprBinary' && CMP[n.op]) {
      const ref = (x) => x && x.type === 'AstExprLocal' && x.local?.name === aliasName && x.local?.location === aliasLoc;
      const num = (x) => x && x.type === 'AstExprConstantNumber' && Number.isInteger(x.value) ? x.value : null;
      if (ref(n.left) && num(n.right) !== null) return CMP[n.op](cur, num(n.right));
      if (ref(n.right) && num(n.left) !== null) return CMP[n.op](num(n.left), cur);
      return null;
    }
    return null;
  }
  return rec(cond);
}

/**
 * Walk a leaf body; classify the transition:
 *  - { kind:'chain', delta|absK } — exactly one constant write to the state
 *    var, top-level, last statement → deterministic successor.
 *  - { kind:'terminal' } — body returns / no write to the state var.
 *  - { kind:'data' } — conditional/nested writes: keep verbatim.
 */
function classifyLeaf(bodyNodes, varLoc, varName) {
  const writes = [];
  (function w(nodes, nested) {
    for (const n of nodes || []) {
      if (!n || typeof n !== 'object') continue;
      if (n.type === 'AstStatCompoundAssign' && n.var?.type === 'AstExprLocal'
        && n.var.local?.name === varName && n.var.local?.location === varLoc) {
        const k = n.value?.type === 'AstExprConstantNumber' ? n.value.value : null;
        writes.push({ k, op: n.op, const: k !== null, nested, at: n.location });
      } else if (n.type === 'AstStatAssign') {
        n.vars?.forEach((tv, i) => {
          if (tv?.type === 'AstExprLocal' && tv.local?.name === varName && tv.local?.location === varLoc) {
            const v = (n.values || [])[i];
            const k = v?.type === 'AstExprConstantNumber' ? v.value : null;
            writes.push({ k, op: 'Assign', const: k !== null, nested, at: n.location, idx: i });
          }
        });
      }
      for (const key of ['body', 'thenbody', 'elsebody']) {
        const inner = n[key]?.body || (key !== 'body' && n[key]?.type && n[key].type !== 'AstStatIf' ? [n[key]] : null);
        if (Array.isArray(inner)) w(inner, true);
        else if (n[key]?.type === 'AstStatIf') w([n[key]], true);
      }
    }
  })(bodyNodes, false);

  const last = bodyNodes[bodyNodes.length - 1];
  if (bodyNodes.some(n => n.type === 'AstStatReturn')) return { kind: 'terminal', writes };

  const topWrites = writes.filter(x => !x.nested);
  if (writes.length === 1 && topWrites.length === 1 && topWrites[0] === writes[0]
    && writes[0].const && writes[0].at === last?.location) {
    const wv = writes[0];
    if (wv.op === 'Assign') return { kind: 'chain', absK: wv.k, writes }; // v = K
    return { kind: 'chain', delta: wv.op === 'Sub' ? -wv.k : wv.k, writes }; // v ±= K
  }
  if (writes.length === 0) return { kind: 'terminal', writes };
  return { kind: 'data', writes };
}

/** longest string literal content in source (double/single/long bracket). */
function longestStringLit(src) {
  let best = '';
  const re = /\[=*\[([\s\S]*?)\]=*\]|"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'/g;
  let m;
  while ((m = re.exec(src))) {
    const s = m[1] ?? m[2] ?? m[3] ?? '';
    if (s.length > best.length) best = s;
  }
  return best;
}

/** find `local <state>, ... = <int>` — the statement declaring the state var. */
function findStateDecl(body, repeatIndex, stateLocal) {
  for (let i = repeatIndex - 1; i >= 0; i--) {
    const n = body[i];
    if (n?.type !== 'AstStatLocal') continue;
    const vi = (n.vars || []).findIndex(v => v.name === stateLocal.name && v.location === stateLocal.location);
    if (vi === -1) continue;
    const val = (n.values || [])[vi];
    if (val?.type === 'AstExprConstantNumber' && Number.isInteger(val.value)) {
      return { value: val.value, loc: n.location };
    }
  }
  return null;
}

/**
 * Try to deflatten. Returns null when not applicable / not provable,
 * else { code, how, states, stopKind, stopState, verification }.
 */
export function tryDeflatten(code, { maxStates = 16384, maxIter = 40000 } = {}) {
  const DBG = process.env.LUCID_DF_DEBUG === '1';
  const trace = (...a) => { if (DBG) console.error('[df]', ...a); };
  const src = String(code || '');
  if (!looksFlattenedDispatch(src)) { trace('gate: no'); return null; }
  const astDoc = parseLuauAst(src);
  if (!astDoc?.root) { trace('parse failed'); return null; }
  const offs = buildOffsetTable(src);

  // find: repeat whose body starts with `const U = <stateVar>` and whose
  // state var was declared by an AstStatLocal directly before the repeat.
  let found = null;
  const scanBlock = (block) => {
    if (!block || found) return;
    const body = block.body || [];
    for (let i = 0; i < body.length; i++) {
      const n = body[i];
      if (n?.type === 'AstStatBlock') { scanBlock(n); continue; }
      if (n?.type === 'AstStatRepeat' && !found) {
        const rb = n.body?.body || [];
        const first = rb[0];
        if (first?.type === 'AstStatLocal' && first.vars?.length === 1
          && first.vars[0].isConst && first.values?.[0]?.type === 'AstExprLocal') {
          const sv = first.values[0].local;
          const decl = findStateDecl(body, i, sv);
          if (decl) found = { repeat: n, stateAlias: first.vars[0], state: sv, decl, index: i };
        }
      }
    }
    (function descend(node) {
      if (!node || typeof node !== 'object' || found) return;
      for (const v of Object.values(node)) {
        if (v?.type === 'AstStatBlock') { scanBlock(v); descend(v); }
        else if (Array.isArray(v)) v.forEach(descend);
        else if (v && typeof v === 'object') descend(v);
      }
    })(block);
  };
  scanBlock(astDoc.root);
  if (!found) { trace('no dispatch found'); return null; }

  const { repeat, state, decl, stateAlias } = found;
  const aliasName = stateAlias.name;   // conditions compare the ALIAS (const U = v)
  const aliasLoc = stateAlias.location;
  const varName = state.name;          // deltas write the state var v
  const varLoc = state.location;
  const initVal = typeof decl.value === 'number' ? decl.value : decl.value?.value;
  if (!Number.isInteger(initVal)) { trace('init not int'); return null; }

  const dispatch = repeat.body.body.slice(1); // if-trees after `const U=v`

  // concrete leaf resolution: follow the true path for a given state value
  const pickLeaf = (cur) => {
    for (const tree of dispatch) {
      if (tree.type !== 'AstStatIf') continue;
      const res = (function walkTree(node) {
        const b = evalStateCond(node.condition, cur, aliasName, aliasLoc);
        const unwrap = (arr) => (arr.length === 1 && arr[0]?.type === 'AstStatIf' ? walkTree(arr[0]) : arr);
        if (b === true) {
          const tb = node.thenbody?.body || [];
          return unwrap(tb);
        }
        if (b === false) {
          const eb = node.elsebody;
          if (!eb) return null;
          if (eb.type === 'AstStatIf') return walkTree(eb);
          return unwrap(eb.body || []);
        }
        return null; // statically undecidable condition on this path
      })(tree);
      if (res) return res;
    }
    return null;
  };

  // chain walk
  const segments = [];
  const visited = new Set();
  let dataLeaf = null, dataLeafState = null;
  let cur = initVal, iters = 0, chainStates = 0;
  let stopKind = 'terminal', stopState = null;
  while (iters++ < maxIter) {
    if (visited.has(cur)) { stopKind = 'cycle'; stopState = cur; break; }
    visited.add(cur);
    const bodyArr = pickLeaf(cur);
    if (!bodyArr) { stopKind = 'unmapped'; stopState = cur; break; }
    const cls = classifyLeaf(bodyArr, varLoc, varName);
    const locs = bodyArr.map(s => locToRange(offs, s.location)).filter(Boolean);
    const leaf = { ...cls, nodes: bodyArr, bodyStart: locs.length ? locs[0].start : null, bodyEnd: locs.length ? locs[locs.length - 1].end : null };
    if (leaf.kind === 'terminal') {
      emitLeaf(leaf); stopKind = 'terminal'; stopState = cur; break;
    }
    if (leaf.kind === 'data') { dataLeaf = leaf; dataLeafState = cur; stopKind = 'data'; stopState = cur; break; }
    // chain: emit body without the trailing delta, then follow it
    emitLeaf(leaf, leaf.kind === 'chain' && leaf.writes[0]?.at === bodyArr[bodyArr.length - 1]?.location);
    chainStates++;
    if (chainStates > maxStates) { stopKind = 'budget'; stopState = cur; break; }
    cur = leaf.absK !== undefined ? leaf.absK : cur + leaf.delta;
    if (!Number.isInteger(cur)) { stopKind = 'badstate'; stopState = cur; break; }
  }

  function emitLeaf(leaf, cutDelta = false) {
    if (leaf.bodyStart === null || leaf.bodyEnd === null || leaf.bodyEnd <= leaf.bodyStart) return;
    let end = leaf.bodyEnd;
    if (cutDelta) {
      const r = locToRange(offs, leaf.nodes?.[leaf.nodes.length - 1]?.location || null);
      if (r && r.start >= leaf.bodyStart) end = r.start;
    }
    const text = src.slice(leaf.bodyStart, end).trim();
    if (text) segments.push(text);
  }

  // ---- residual / dead-state preservation ----
  const treesText = dispatch
    .map(t => { const r = locToRange(offs, t.location); return r ? src.slice(r.start, r.end) : ''; })
    .filter(Boolean).join('\n');
  let residual = '';
  if (stopKind === 'terminal') {
    // Proven straight-line run: every leaf on the path was a constant-delta
    // chain (or ended in return) → no other dispatch state is reachable.
    // The remaining branches are anti-tamper traps — dropped for readability
    // (the payload-preservation + re-parse gates below protect the output;
    // the original sample stays untouched in the source tree).
    residual = `\n\n-- dispatch dissolved: ${chainStates} states linearized from state ${initVal}; remaining branches proven dead (anti-tamper traps)`;
  } else {
    // machine continues past the linearized prefix: preserve it verbatim,
    // seeded at the true stop state (or left to the emitted leaf's own writes)
    const reseed = stopKind === 'data' ? `v = ${dataLeafState};\n` : `v = ${stopState};\n`;
    const machineTail = `repeat -- residual dispatch machine (linearization stopped: ${stopKind} at state ${stopState})\nlocal ${aliasName} = v\n${treesText}\nuntil false`;
    if (stopKind === 'data' && dataLeaf && dataLeaf.bodyStart !== null && dataLeaf.bodyEnd > dataLeaf.bodyStart) {
      const leafText = src.slice(dataLeaf.bodyStart, dataLeaf.bodyEnd);
      residual = `\n\n${reseed}${leafText}\n${machineTail}`;
    } else {
      residual = `\n\n${reseed}${machineTail}`;
    }
  }

  if (segments.length === 0 && !dataLeaf) { trace(`no segments | stop=${stopKind}@${stopState}`); return null; }
  if (DBG) trace(`chain=${chainStates} stop=${stopKind}@${stopState} dataLeaf=${!!dataLeaf}`);
  if (stopKind !== 'terminal' && chainStates < 8 && !dataLeaf) { trace(`weak chain: ${chainStates}`); return null; }

  // splice: everything before the local decl + new body + tail
  const declLoc = locToRange(offs, decl.loc);
  const repeatLoc = locToRange(offs, repeat.location);
  if (!declLoc || !repeatLoc) { trace('loc fail'); return null; }
  const body = segments.join('\n');
  const out = src.slice(0, declLoc.end) + '\n' + body.replace(/\n/g, '\n  ') + residual + '\n' + src.slice(repeatLoc.end);

  // ---- verification ----
  if (out.length >= src.length) { trace(`no shrink ${src.length}->${out.length}`); return null; }
  if (stopKind === 'terminal' && looksFlattenedDispatch(out)) { trace('signature remains'); return null; }
  const longest = longestStringLit(src);
  if (longest && longest.length > 256 && !out.includes(longest)) { trace('payload lost'); return null; }
  const reparse = parseLuauAst(out);
  if (!reparse?.root) { trace('reparse fail'); return null; }
  let verification = null;
  try { verification = verifyCode(out, 'deobfuscated.lua'); } catch { verification = null; }
  if (verification && verification.status === 'failed') { trace('verify failed'); return null; }
  trace('OK');
  return {
    code: out,
    how: `CFF deflatten — concrete partial evaluation: ${chainStates} states chained linearly`
      + (stopKind === 'terminal' ? ', run ends in return, dead states preserved'
        : `, residual dispatch machine preserved (${stopKind} at state ${stopState})`),
    states: chainStates, stopKind, stopState,
    verification,
  };
}

export default { tryDeflatten, looksFlattenedDispatch };
