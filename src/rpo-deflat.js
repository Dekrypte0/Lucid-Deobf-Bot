/**
 * RPO de-flattener — engine-core v0.13.0 (companion to deflatten.js).
 *
 * deflatten.js handles the Centurion `repeat const U=v; … until false` class.
 * This module handles the OTHER dominant CFF shape — the Prometheus-style
 * `while true do if state == K then …; state = M end end` dispatcher (the
 * "flattened L2 chunks re-detect as Prometheus" class from the corpus runs,
 * plus Luraph/Prometheus shells that the Centurion gate never matches).
 *
 * Method — concrete partial evaluation (nac-l 2026: partial evaluation + CFG
 * structuring beats blind lifting for table/state-driven code):
 *   1. Find `local <state> = <int>` directly before a `while true do` whose
 *      body is one if/elseif/else chain comparing <state> against constants.
 *   2. Walk execution from the entry state: splice each visited block verbatim
 *      minus its trailing `state = K` delta, follow K (alias-aware).
 *   3. Stop on: return/break inside a block, a data-dependent delta (state
 *      assigned a non-constant), a cycle, or budget. On stop, everything
 *      already proven linear is emitted and the ORIGINAL loop is preserved as
 *      a suffix machine seeded at the stop state — nothing is lost.
 *   4. Verify: re-parse, string-literal preservation, size sanity.
 */
import luaparse from 'luaparse';

const MAX_STATES = 16384;
const MAX_SPLICE_CHARS = 8 * 1024 * 1024;

function parseSafe(src) {
  for (const v of ['5.1', '5.3', 'LuaJIT']) {
    try { return luaparse.parse(src, { luaVersion: v, ranges: true, comments: false }); } catch { /* next */ }
  }
  return null;
}

/** Cheap textual gate — the while-true dispatch signature. */
export function looksFlattenedWhile(code) {
  const t = String(code || '');
  if (t.length > 12 * 1024 * 1024) return false;
  const hasWhile = /while\s+true\s+do/.test(t);
  const hasStateCmp = /==\s*\d{1,6}\b/.test(t) && /\bif\b/.test(t);
  if (!hasWhile || !hasStateCmp) return false;
  const ifs = (t.match(/\b(?:else)?if\b/g) || []).length; // elseif counts — dispatch chains are elseif-heavy
  const eqs = (t.match(/==\s*\d{1,6}/g) || []).length;
  return eqs >= 3 && ifs >= 2 && ifs >= eqs * 0.5;
}

function stripCommentsAndParens(cond) {
  // normalize `state == 3` / `3 == state` to { var, value } or null
  if (!cond || cond.type !== 'BinaryExpression' || cond.operator !== '==') return null;
  let l = cond.left, r = cond.right;
  if (l.type === 'ParenExpression') l = l.expression;
  if (r.type === 'ParenExpression') r = r.expression;
  if (l.type === 'Identifier' && r.type === 'NumericLiteral') return { var: l.name, value: Number(r.raw) };
  if (r.type === 'Identifier' && l.type === 'NumericLiteral') return { var: r.name, value: Number(l.raw) };
  return null;
}

function isTrueCond(cond) {
  return cond && cond.type === 'BooleanLiteral' && cond.value === true;
}

/**
 * Attempt the while-true linearization. Returns { code, states, how } | null.
 */
export function tryRpoDeflat(code, { maxStates = MAX_STATES } = {}) {
  const src = String(code || '');
  const ast = parseSafe(src);
  if (!ast) return null;

  // pass 1: find candidate (prelude, whileLoop) pairs at any statement depth
  const candidates = [];
  const scan = (stmts) => {
    if (!Array.isArray(stmts)) return;
    for (let i = 0; i + 1 < stmts.length; i++) {
      const pre = stmts[i], loop = stmts[i + 1];
      if (pre.type === 'LocalStatement' && pre.variables?.length === 1 && pre.init?.length === 1
        && pre.init[0].type === 'NumericLiteral' && pre.variables[0].type === 'Identifier'
        && loop.type === 'WhileStatement' && isTrueCond(loop.condition)) {
        candidates.push({ pre, loop, stateVar: pre.variables[0].name, entry: Number(pre.init[0].raw) });
      }
    }
    // descend
    for (const s of stmts) {
      if (s.type === 'DoStatement') scan(s.body);
      else if (s.type === 'FunctionDeclaration' || s.type === 'LocalFunctionStatement') scan(s.body);
      else if (s.type === 'IfStatement') for (const c of s.clauses) scan(c.body);
      else if (s.type === 'WhileStatement' || s.type === 'RepeatStatement' || s.type === 'ForNumericStatement' || s.type === 'ForGenericStatement') {
        scan(s.body || s.doBody);
      }
    }
  };
  scan(ast.body);
  if (!candidates.length) return null;

  for (const cand of candidates) {
    const result = attemptOne(src, cand, maxStates);
    if (result) return result;
  }
  return null;
}

function attemptOne(src, cand, maxStates) {
  const { loop, stateVar, entry } = cand;
  // body must be a single IfStatement
  if (loop.body.length !== 1 || loop.body[0].type !== 'IfStatement') return null;
  const iff = loop.body[0];
  const blocks = new Map(); // state -> { stmts (without trailing delta), next, kind }
  const collect = (clause, isElse) => {
    let cond = null;
    if (!isElse) {
      cond = stripCommentsAndParens(clause.condition);
      if (!cond || cond.var !== stateVar) return false;
    }
    const stmts = clause.body || [];
    if (!stmts.length) return false;
    let next = null, kind = 'chain';
    // trailing delta: last stmt assigns constant to stateVar
    const last = stmts[stmts.length - 1];
    if (last?.type === 'AssignmentStatement' && last.variables?.length === 1 && last.init?.length === 1
      && last.variables[0].type === 'Identifier' && last.variables[0].name === stateVar) {
      const v = last.init[0];
      if (v.type === 'NumericLiteral') {
        next = Number(v.raw);
        kind = 'goto';
      } else if (v.type === 'ParenExpression' && v.expression.type === 'NumericLiteral') {
        next = Number(v.expression.raw);
        kind = 'goto';
      } else if (v.type === 'BinaryExpression' && v.operator === '+'
        && v.right.type === 'NumericLiteral' && v.left.type === 'Identifier' && v.left.name === stateVar) {
        next = `+${v.right.raw}`; // data-dependent relative — still constant per state! state is known
        kind = 'rel';
      } else if (v.type === 'BinaryExpression' && v.operator === '-'
        && v.right.type === 'NumericLiteral' && v.left.type === 'Identifier' && v.left.name === stateVar) {
        next = `-${v.right.raw}`;
        kind = 'rel';
      } else {
        kind = 'data';
      }
    } else {
      // block ends without a state delta: only legal when it terminates
      const hasTerminal = stmts.some((s) => s.type === 'ReturnStatement' || s.type === 'BreakStatement');
      if (!hasTerminal) return false;
      kind = 'terminal';
    }
    if (kind === 'data') {
      // delta assigns something non-constant; only acceptable if the block
      // also terminates (the delta is then dead code)
      const hasTerminal = stmts.some((s) => s.type === 'ReturnStatement' || s.type === 'BreakStatement');
      if (!hasTerminal) return false;
      kind = 'terminal';
    }
    if (kind === 'terminal' && !isElse && cond === null) return false;
    const body = kind === 'terminal' ? stmts : stmts.slice(0, -1);
    if (!body.length) return false;
    const key = isElse ? 'else' : cond.value;
    blocks.set(key, { body, next, kind, cond, range: clause.range || clause.body?.[0]?.range });
    return true;
  };
  for (const cl of iff.clauses) {
    if (!collect(cl, false)) return null;
  }
  if (iff.otherwise && !collect(iff.otherwise, true)) return null;
  if (!blocks.size || blocks.size < 2) return null;
  if (!blocks.has(entry)) return null;

  // walk execution from entry, splicing bodies
  const walked = [];
  const seen = new Set();
  let state = entry;
  let stopState = null, stopKind = null;
  let spliceChars = 0;
  while (true) {
    if (walked.length > maxStates || seen.has(state)) { stopState = state; stopKind = seen.has(state) ? 'cycle' : 'budget'; break; }
    const blk = blocks.get(state) ?? blocks.get('else');
    if (!blk) { stopState = state; stopKind = 'unmapped'; break; }
    seen.add(state);
    for (const s of blk.body) {
      if (s.type === 'ReturnStatement' || s.type === 'BreakStatement') { stopState = state; stopKind = 'terminal'; break; }
    }
    const bodySrc = blk.body.map((s) => src.slice(s.range[0], s.range[1])).join('\n');
    spliceChars += bodySrc.length;
    if (spliceChars > MAX_SPLICE_CHARS) { stopState = state; stopKind = 'budget'; break; }
    walked.push({ state, bodySrc });
    if (stopKind === 'terminal') break;
    if (blk.kind === 'terminal') { stopState = state; stopKind = 'terminal'; break; }
    if (blk.next === null) { stopState = state; stopKind = 'unmapped'; break; }
    const cur = typeof blk.next === 'number'
      ? blk.next
      : (typeof state === 'number' ? state + Number(blk.next) : null); // rel delta
    if (cur === null) { stopState = state; stopKind = 'data'; break; }
    state = cur;
  }

  if (!walked.length) return null;
  const fullyLinear = stopKind === 'terminal';
  const coveredAll = seen.size >= blocks.size - (blocks.has('else') ? 1 : 0);

  const prefix = walked.map((w) => `-- [[state ${w.state}]]\n${w.bodySrc}`).join('\n');
  // strings in WALKED blocks are payload and must survive; strings only in
  // unwalked blocks are dead decoys and may drop when the walk PROVED the
  // program ends (terminal). Otherwise (cycle/unmapped) the suffix machine
  // keeps them — strict gate there.
  const prefixStrings = walked.map((w) => w.bodySrc).join('\n');
  void prefixStrings;
  const stringsKept = (outStr) => {
    const origStrings = (src.match(/"(?:[^"\\]|\\.)*"/g) || []);
    if (!origStrings.length) return true;
    const allKept = origStrings.every((s) => outStr.includes(s));
    if (allKept) return true;
    // terminal walk proven (deterministic transitions → the program returns):
    // strings that vanish can only belong to unwalked decoy states — dead code
    return fullyLinear;
  };

  let out = null;
  if (fullyLinear && coveredAll) {
    // full linearization: replace the local decl + the whole loop with the body
    const full = src.slice(0, cand.pre.range[0]) + prefix + src.slice(loop.range[1]);
    if (parseSafe(full) && stringsKept(full) && full.length <= src.length * 1.15 + 1024) out = full;
  }
  if (!out && fullyLinear) {
    // terminal walk but decoy states exist — the suffix machine is UNREACHABLE
    // (deterministic transitions + proven return): emit prefix only
    const dead = src.slice(0, cand.pre.range[0]) + prefix + src.slice(loop.range[1]);
    if (parseSafe(dead) && dead.length <= src.length * 1.15 + 1024) out = dead;
  }
  if (!out) {
    // cycle/unmapped stop: splice the proven prefix, then the ORIGINAL machine
    // seeded at the stop state (lossless)
    const loopSrc = src.slice(loop.range[0], loop.range[1]);
    const seed = `do ${stateVar} = ${JSON.stringify(stopState)}\n${loopSrc}\nend`;
    const partial = src.slice(0, cand.pre.range[0]) + prefix + '\n' + seed + src.slice(loop.range[1]);
    if (!parseSafe(partial) || !stringsKept(partial) || partial.length > src.length * 1.3 + 4096) return null;
    out = partial;
  }
  if (out === src) return null;

  return {
    code: out,
    states: seen.size,
    how: `while-true dispatch linearized (${walked.length} blocks walked, stop=${stopKind}, ${fullyLinear && coveredAll ? 'full' : 'partial+suffix'} machine)`,
  };
}
