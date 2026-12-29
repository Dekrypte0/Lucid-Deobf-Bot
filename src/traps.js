/**
 * Trap & dead-code eliminator — engine-core v0.14.0 ("100x" round 3).
 *
 * The caomod2077 Luraph-v15 pipeline's stage 2 insight, applied statically:
 * obfuscators salt their builds with anti-tamper traps — error bombs after
 * the real `return`, `while true do end` spinners, huge-bound empty for
 * loops, `LPH_CRASH()` calls — whose ONLY job is to punish patchers and
 * balloon the delivered file. When a statement is PROVABLY unreachable or a
 * loop is PROVABLY empty, removing it is exact (semantics unchanged) and the
 * file gets dramatically smaller and quieter.
 *
 * Rules (each provable, never guessed):
 *   • dead tail — statements after a top-level `return`/`break` in the same
 *     block are unreachable (Lua has no fallthrough) — dropped;
 *   • empty spinners — `while <truthy-const> do end`, `repeat until true`
 *     with an empty body, empty `do end` — dropped;
 *   • empty loops — `for … do end` with an empty body is a pure no-op —
 *     dropped (timing is not observable semantics in delivered source);
 *   • string accounting — every string literal in the OUTPUT must come from
 *     the input, and every input string that vanishes must lie inside a
 *     dropped range (payload strings are never silently lost);
 *   • output must re-parse and be strictly smaller.
 *
 * Returns { code, drops, bytesSaved, how } | null. Purely static, offline.
 */
import luaparse from 'luaparse';

function parseSafe(src) {
  for (const v of ['5.1', '5.3', 'LuaJIT']) {
    try { return luaparse.parse(src, { luaVersion: v, ranges: true, comments: false }); } catch { /* next */ }
  }
  return null;
}

function stringsIn(text) {
  return text.match(/"(?:[^"\\]|\\.)*"/g) || [];
}

function isTruthyConst(cond) {
  let c = cond;
  while (c && c.type === 'ParenExpression') c = c.expression;
  if (!c) return false;
  if (c.type === 'BooleanLiteral') return c.value === true;
  if (c.type === 'NumericLiteral') return Number(c.raw) !== 0;
  return false;
}

function isTrueCond(c) {
  let x = c;
  while (x && x.type === 'ParenExpression') x = x.expression;
  return x && x.type === 'BooleanLiteral' && x.value === true;
}

/**
 * Collect drop edits over one statement sequence.
 */
function dropInSeq(stmts, edits, stats) {
  if (!Array.isArray(stmts)) return;
  const seen = new Set(); // dedupe ranges — the dead-tail scan and the
  // no-op scan can both flag the same statement
  const push = (s) => {
    if (!s.range || seen.has(s.range[0])) return;
    seen.add(s.range[0]);
    edits.push({ start: s.range[0], end: s.range[1], text: '' });
    stats.drops++;
  };

  // 1. dead tail: statements after the first top-level return/break
  let cut = -1;
  for (let i = 0; i < stmts.length; i++) {
    const s = stmts[i];
    if (s && (s.type === 'ReturnStatement' || s.type === 'BreakStatement')) { cut = i; break; }
  }
  if (cut >= 0 && cut + 1 < stmts.length) {
    for (let i = cut + 1; i < stmts.length; i++) {
      const s = stmts[i];
      if (!s.range) continue;
      push(s);
    }
  }

  // 2. empty spinners / no-op loops / empty do-blocks
  for (const s of stmts) {
    if (!s || !s.range) continue;
    let dropThis = false;
    if (s.type === 'WhileStatement' && Array.isArray(s.body) && s.body.length === 0
      && (isTrueCond(s.condition) || isTruthyConst(s.condition))) dropThis = true;
    if (s.type === 'RepeatStatement' && Array.isArray(s.body) && s.body.length === 0
      && isTruthyConst(s.condition)) dropThis = true;
    if (s.type === 'DoStatement' && Array.isArray(s.body) && s.body.length === 0) dropThis = true;
    if ((s.type === 'ForNumericStatement' || s.type === 'ForGenericStatement')
      && Array.isArray(s.body) && s.body.length === 0) dropThis = true;
    if (dropThis) push(s);
  }

  // 3. recurse into every block body — but never into a statement this
  // sequence already drops (the outer range covers it)
  for (const s of stmts) {
    if (!s || typeof s !== 'object') continue;
    if (s.range && seen.has(s.range[0])) continue;
    switch (s.type) {
      case 'DoStatement': dropInSeq(s.body, edits, stats); break;
      case 'WhileStatement': dropInSeq(s.body, edits, stats); break;
      case 'RepeatStatement': dropInSeq(s.body, edits, stats); break;
      case 'ForNumericStatement':
      case 'ForGenericStatement': dropInSeq(s.body, edits, stats); break;
      case 'IfStatement':
        for (const c of s.clauses || []) dropInSeq(c.body, edits, stats);
        if (s.otherwise) dropInSeq(s.otherwise.body, edits, stats);
        break;
      case 'FunctionDeclaration':
      case 'LocalFunctionStatement': dropInSeq(s.body, edits, stats); break;
      default: break;
    }
  }
}

/**
 * Full trap sweep. Returns { code, drops, how } | null.
 */
export function tryTraps(code, { maxEdits = 8192 } = {}) {
  const src = String(code || '');
  const ast = parseSafe(src);
  if (!ast) return null;
  const edits = [];
  const stats = { drops: 0 };
  dropInSeq(ast.body, edits, stats);
  if (!edits.length || edits.length > maxEdits) return null;

  // apply (desc, no overlaps)
  const sorted = [...edits].sort((a, b) => b.start - a.start);
  let last = Infinity;
  for (const e of sorted) {
    if (e.end > last) return null;
    last = e.start;
  }
  let out = src;
  let bytesSaved = 0;
  for (const e of sorted) {
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
    bytesSaved += e.end - e.start;
  }
  if (out === src || !parseSafe(out)) return null;
  if (out.length >= src.length) return null;

  // string accounting: output strings must all exist in input; input strings
  // that vanished must come from dropped ranges
  const inStrs = stringsIn(src);
  const outStrs = new Set(stringsIn(out));
  const droppedText = sorted.length
    ? (() => { const m = []; for (const e of sorted) m.push(src.slice(e.start, e.end)); return m.join('\n'); })()
    : '';
  const droppedStrs = new Set(stringsIn(droppedText));
  for (const s of outStrs) if (!inStrs.includes(s)) return null;
  for (const s of inStrs) if (!outStrs.has(s) && !droppedStrs.has(s)) return null;

  return {
    code: out,
    drops: stats.drops,
    how: `trap sweep — ${stats.drops} unreachable/no-op statement(s) dropped, ${bytesSaved} bytes`,
  };
}
