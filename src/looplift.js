/**
 * Loop-lift deflattener — engine-core v0.14.0 ("100x" round 3).
 *
 * rpo-deflat.js linearizes while-true dispatch chains but STOPS at cycles:
 * the original machine is preserved as a flattened suffix (stop=cycle). This
 * module closes exactly that gap — the zerotistic CFF-removal insight
 * (zerotistic.blog/posts/cff-remover): a flattened dispatcher whose state
 * graph contains an SCC is a LOOP, and the loop can be reconstructed.
 *
 * Method — concrete cycle reconstruction over the dispatch shape
 * (`local s = K` / `while true do if s == N then …; s = M end end`):
 *   1. Same candidate scan as rpo-deflat (plus the seeded suffix shape
 *      `do s = X; while true do … end end` that rpo's partial output leaves
 *      behind — lifting those is how a second pass finishes the job).
 *   2. Walk execution from the entry state exactly like the machine does.
 *      Block bodies are spliced VERBATIM; the trailing `s = M` delta is KEPT,
 *      so any inner read of the state var still sees the value the original
 *      machine would have seen at that point.
 *   3. When the walk returns to an already-visited state (index i):
 *      trail[0..i-1] is the proven linear prefix, trail[i..] is the cycle.
 *      Emit  prefix blocks + `while true do <cycle blocks> end`. Semantics
 *      are EXACT: every cycle member has a concrete delta (the walk could
 *      not close otherwise), so the original machine loops these states
 *      forever or exits via a return/break inside a member body — the spliced
 *      body keeps those working (break binds to the emitted while, return to
 *      the enclosing function, both unchanged).
 *   4. Every emitted block is wrapped in `do … end` so each member keeps its
 *      original clause scoping — a local declared in one arm is just as
 *      invisible to the other arms as it was inside the if/elseif chain.
 *   5. Conservative gates: unwalked arms must contain NO string literals
 *      (they are not proven dead — a cycle never exits); output must
 *      re-parse, keep every original string, stay within the size budget.
 *
 * Returns { code, states, how } | null. Purely static, offline, falls back
 * cleanly so the pipeline continues unchanged when it cannot prove.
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

export function looksLoopLiftable(code) {
  const t = String(code || '');
  if (t.length > 12 * 1024 * 1024) return false;
  if (!/while\s+true\s+do/.test(t)) return false;
  if (!/==\s*\d{1,6}\b/.test(t)) return false;
  const eqs = (t.match(/==\s*\d{1,6}/g) || []).length;
  const ifs = (t.match(/\b(?:else)?if\b/g) || []).length;
  return eqs >= 3 && ifs >= 2 && ifs >= eqs * 0.5;
}

function stripParens(n) {
  while (n && n.type === 'ParenExpression') n = n.expression;
  return n;
}

function isTrueCond(cond) {
  const c = stripParens(cond);
  return c && c.type === 'BooleanLiteral' && c.value === true;
}

function cmpOf(cond) {
  const c = stripParens(cond);
  if (!c || c.type !== 'BinaryExpression' || c.operator !== '==') return null;
  let l = stripParens(c.left), r = stripParens(c.right);
  if (l.type === 'Identifier' && r.type === 'NumericLiteral') return { var: l.name, value: Number(r.raw) };
  if (r.type === 'Identifier' && l.type === 'NumericLiteral') return { var: r.name, value: Number(l.raw) };
  return null;
}

/**
 * Classify the trailing delta of a dispatch arm.
 *   { kind: 'goto', abs }  — absolute constant  s = M
 *   { kind: 'rel',  off }  — relative constant   s = s ± K
 *   { kind: 'data' }       — non-constant delta (unfollowable)
 *   { kind: 'none' }       — no delta statement at all
 */
function deltaOf(stmts, stateVar) {
  const last = stmts[stmts.length - 1];
  if (last?.type === 'AssignmentStatement' && last.variables?.length === 1
    && last.variables[0].type === 'Identifier' && last.variables[0].name === stateVar
    && last.init?.length === 1) {
    const v = stripParens(last.init[0]);
    if (v.type === 'NumericLiteral') return { kind: 'goto', abs: Number(v.raw), node: last };
    if (v.type === 'BinaryExpression' && (v.operator === '+' || v.operator === '-')
      && v.right.type === 'NumericLiteral' && v.left.type === 'Identifier' && v.left.name === stateVar) {
      return { kind: 'rel', off: (v.operator === '+' ? 1 : -1) * Number(v.right.raw), node: last };
    }
    return { kind: 'data', node: last };
  }
  return { kind: 'none', node: null };
}

function hasTerminal(stmts) {
  return stmts.some((s) => s.type === 'ReturnStatement' || s.type === 'BreakStatement');
}

function collectArms(iff, stateVar) {
  const blocks = new Map();
  const collect = (clause, isElse) => {
    let cond = null;
    if (!isElse) {
      cond = cmpOf(clause.condition);
      if (!cond || cond.var !== stateVar) return false;
    }
    const stmts = clause.body || [];
    if (!stmts.length) return false;
    const d = deltaOf(stmts, stateVar);
    let kind;
    let deltaNode = null;
    if (d.kind === 'goto' || d.kind === 'rel') { kind = 'chain'; deltaNode = d.node; }
    else if (d.kind === 'data') {
      if (!hasTerminal(stmts)) return false; // data delta + no exit = unfollowable
      kind = 'terminal';
    } else { // 'none'
      if (!hasTerminal(stmts)) return false;
      kind = 'terminal';
    }
    const body = kind === 'terminal' ? stmts : stmts.slice(0, -1);
    if (!body.length) return false;
    const key = isElse ? 'else' : cond.value;
    blocks.set(key, {
      body,
      deltaNode,
      abs: d.abs ?? null,
      off: d.off ?? null,
      kind,
    });
    return true;
  };
  for (const cl of iff.clauses) if (!collect(cl, false)) return null;
  if (iff.otherwise && !collect(iff.otherwise, true)) return null;
  if (blocks.size < 2) return null;
  return blocks;
}

/** Find candidate (entryAssign, whileLoop) pairs — LocalStatement or seeded-do shapes. */
function findCandidates(ast) {
  const out = [];
  const scan = (stmts) => {
    if (!Array.isArray(stmts)) return;
    for (let i = 0; i + 1 < stmts.length; i++) {
      const pre = stmts[i], loop = stmts[i + 1];
      if (pre.type === 'LocalStatement' && pre.variables?.length === 1
        && pre.init?.length === 1 && pre.init[0] && stripParens(pre.init[0]).type === 'NumericLiteral'
        && pre.variables[0].type === 'Identifier'
        && loop.type === 'WhileStatement' && isTrueCond(loop.condition)) {
        out.push({
          loop,
          stateVar: pre.variables[0].name,
          entry: Number(stripParens(pre.init[0]).raw),
          spanStart: pre.range[0], spanEnd: loop.range[1],
          preNode: pre,
        });
      }
      // seeded suffix shape left by rpo-deflat's partial output:
      // `do state = K; while true do ... end end`
      if (pre.type === 'DoStatement' && pre.body?.length === 2
        && pre.body[0].type === 'AssignmentStatement'
        && pre.body[0].variables?.length === 1 && pre.body[0].variables[0].type === 'Identifier'
        && pre.body[0].init?.length === 1 && stripParens(pre.body[0].init[0]).type === 'NumericLiteral'
        && pre.body[1].type === 'WhileStatement' && isTrueCond(pre.body[1].condition)) {
        out.push({
          loop: pre.body[1],
          stateVar: pre.body[0].variables[0].name,
          entry: Number(stripParens(pre.body[0].init[0]).raw),
          spanStart: pre.body[1].range[0], spanEnd: pre.body[1].range[1],
          preNode: null,
        });
      }
      // bare seeded pair — (assignment s = K)(while true do … end) adjacent in
      // any sequence (what rpo's seed looks like once the scan descends into
      // its wrapping do-block). The assignment SURVIVES the replacement
      // (span starts at the loop) — it is what seeds the walk entry value.
      if (pre.type === 'AssignmentStatement'
        && pre.variables?.length === 1 && pre.variables[0].type === 'Identifier'
        && pre.init?.length === 1 && stripParens(pre.init[0]).type === 'NumericLiteral'
        && loop.type === 'WhileStatement' && isTrueCond(loop.condition)) {
        out.push({
          loop,
          stateVar: pre.variables[0].name,
          entry: Number(stripParens(pre.init[0]).raw),
          spanStart: loop.range[0], spanEnd: loop.range[1],
          preNode: null,
        });
      }
    }
    for (const s of stmts) {
      if (s.type === 'DoStatement') scan(s.body);
      else if (s.type === 'FunctionDeclaration' || s.type === 'LocalFunctionStatement') scan(s.body);
      else if (s.type === 'IfStatement') for (const c of s.clauses) scan(c.body);
      else if (s.type === 'WhileStatement' || s.type === 'RepeatStatement'
        || s.type === 'ForNumericStatement' || s.type === 'ForGenericStatement') scan(s.body || s.doBody);
    }
  };
  scan(ast.body);
  return out;
}

function stmtSrc(src, s) {
  return src.slice(s.range[0], s.range[1]);
}

function stringsIn(text) {
  return text.match(/"(?:[^"\\]|\\.)*"/g) || [];
}

/**
 * Attempt the loop lift. Returns { code, states, how } | null.
 */
export function tryLoopLift(code, { maxStates = MAX_STATES } = {}) {
  const src = String(code || '');
  const ast = parseSafe(src);
  if (!ast) return null;

  for (const cand of findCandidates(ast)) {
    const res = attemptOne(src, cand, maxStates);
    if (res) return res;
  }
  return null;
}

function attemptOne(src, cand, maxStates) {
  const { loop, stateVar, entry } = cand;
  if (loop.body.length !== 1 || loop.body[0].type !== 'IfStatement') return null;
  const blocks = collectArms(loop.body[0], stateVar);
  if (!blocks || !blocks.has(entry)) return null;

  // Walk from entry recording the trail. Returns the resolved successor or
  // null when the arm cannot be followed.
  const resolveNext = (state, blk) => {
    if (blk.kind !== 'chain') return null;
    if (blk.abs !== null) return blk.abs;
    if (blk.off !== null) return state + blk.off;
    return null;
  };

  const trail = []; // { state, bodySrc, deltaSrc, blk }
  const seenAt = new Map();
  let state = entry;
  let cycleAt = -1;
  let stopKind = null;
  let spliceChars = 0;

  while (true) {
    if (trail.length > maxStates) { stopKind = 'budget'; break; }
    if (seenAt.has(state)) { cycleAt = seenAt.get(state); stopKind = 'cycle'; break; }
    const blk = blocks.get(state) ?? blocks.get('else');
    if (!blk) { stopKind = 'unmapped'; break; }
    seenAt.set(state, trail.length);
    const bodySrc = blk.body.map((s) => stmtSrc(src, s)).join('\n');
    const deltaSrc = blk.deltaNode ? stmtSrc(src, blk.deltaNode) : '';
    spliceChars += bodySrc.length + deltaSrc.length;
    if (spliceChars > MAX_SPLICE_CHARS) { stopKind = 'budget'; break; }
    trail.push({ state, bodySrc, deltaSrc, blk });
    if (blk.kind === 'terminal') { stopKind = 'terminal'; break; }
    const nxt = resolveNext(state, blk);
    if (nxt === null) { stopKind = 'data'; break; }
    state = nxt;
  }

  if (stopKind !== 'cycle') return null; // loop-lift ONLY takes the cycle class

  const cycle = trail.slice(cycleAt);
  if (!cycle.length) return null;
  // The walk already proved the chain (it followed resolveNext); assert the
  // closure: the last member must lead back to the cycle entry.
  const lastBlk = cycle[cycle.length - 1].blk;
  const lastNext = resolveNext(cycle[cycle.length - 1].state, lastBlk);
  if (lastNext !== cycle[0].state) return null;

  // Unwalked arms must be string-free (they are not proven dead — a constant
  // cycle never exits, so anything with payload strings stays unreachable-
  // unproven and the lift refuses).
  const walkedKeys = new Set(trail.map((t) => t.state));
  for (const [key, blk] of blocks) {
    if (walkedKeys.has(key) || key === 'else') continue;
    const txt = blk.body.map((s) => stmtSrc(src, s)).join('\n');
    if (stringsIn(txt).length) return null;
  }

  // Assemble. Every block wrapped in do…end (clause scoping preserved); every
  // delta kept (exact inner-read semantics); cycle closes in a real while.
  // Shape (a) re-emits the `local s = entry` decl — it lives inside the
  // replaced span, and dropping it would un-shadow an outer `s` for any code
  // that follows the (now provably non-exiting) machine.
  const wrap = (t) => `do -- [[state ${t.state}]]\n${t.bodySrc}\n${t.deltaSrc}\nend`;
  const prefixSrc = trail.slice(0, cycleAt).map(wrap).join('\n');
  const cycleSrc = cycle.map(wrap).join('\n');
  const declSrc = cand.preNode
    ? `local ${stateVar} = ${entry}`
    : '';
  const replacement = (declSrc ? declSrc + '\n' : '')
    + (prefixSrc ? prefixSrc + '\n' : '')
    + `while true do\n${cycleSrc}\nend`;

  const out = src.slice(0, cand.spanStart) + replacement + src.slice(cand.spanEnd);
  if (out === src) return null;
  if (!parseSafe(out)) return null;

  // Every original string must survive (cycle + prefix + untouched code).
  for (const s of stringsIn(src)) if (!out.includes(s)) return null;
  if (out.length > src.length * 1.15 + 4096) return null;

  return {
    code: out,
    states: cycle.length,
    how: `cycle reconstructed — ${cycle.length}-state loop lifted (${trail.length} blocks walked, prefix ${cycleAt})`,
  };
}
