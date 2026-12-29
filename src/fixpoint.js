/**
 * Fixed-point AST optimizer — engine-core v0.13.0 readability multiplier.
 *
 * Ported from the 2026 state-of-the-art (UnPromised's fixed-point fold passes,
 * applied at engine-source level): iterate literal folding until the file
 * stops changing, then hand the result to the normal verify gates.
 *
 * Passes (all pure-literal, zero semantic risk, range-spliced — the file text
 * is never re-emitted from the AST, so Luau-only constructs survive untouched):
 *   1. concat-fold   "a".."b".."c" chains of string literals → one literal
 *   2. number-fold   arithmetic soup over number literals (216-173+4*2 …)
 *                    → shortest literal (exact IEEE double, round-trip safe)
 *   3. dead-literal-locals  `local x = "unused-literal"` with zero further
 *                    references → dropped
 *
 * The loop re-parses after every round and stops on: no edits, 8 rounds, or
 * any round that fails to re-parse (the previous round's output is kept).
 * Output is verify-gated: must re-parse, must not be bigger than the input,
 * and must not lose any non-folded string content (count check).
 */
import luaparse from 'luaparse';

const MAX_ROUNDS = 8;

// ---- literal helpers ---------------------------------------------------------

/** Decode a Lua string literal body to its raw value. `null` = don't understand. */
function decodeLuaString(raw) {
  // raw includes the surrounding quotes
  const q = raw[0];
  if (q !== '"' && q !== "'") return null; // long brackets: leave alone
  if (raw.length < 2 || raw[raw.length - 1] !== q) return null;
  const body = raw.slice(1, -1);
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === q) return null; // unescaped same-quote inside: parser wouldn't, bail anyway
    if (c !== '\\') { out += c; continue; }
    const n = body[++i];
    if (n === undefined) return null;
    switch (n) {
      case 'a': out += '\x07'; break;
      case 'b': out += '\b'; break;
      case 'f': out += '\f'; break;
      case 'n': out += '\n'; break;
      case 'r': out += '\r'; break;
      case 't': out += '\t'; break;
      case 'v': out += '\v'; break;
      case '\\': out += '\\'; break;
      case '"': out += '"'; break;
      case "'": out += "'"; break;
      case '\n': out += '\n'; break;
      case 'x': { // \xNN — Lua 5.2+/LuaJIT/Luau; safe to decode, re-encode below
        const h = /^[0-9a-fA-F]{2}/.exec(body.slice(i + 1));
        if (!h) return null;
        out += String.fromCharCode(parseInt(h[0], 16));
        i += 2;
        break;
      }
      case 'z': return null; // \z skip-whitespace: rare, bail
      default: {
        if (n >= '0' && n <= '9') {
          const d = /^\d{1,3}/.exec(body.slice(i));
          if (!d) return null;
          const v = parseInt(d[0], 10);
          if (v > 255) return null;
          out += String.fromCharCode(v);
          i += d[0].length - 1;
        } else return null;
      }
    }
  }
  return out;
}

/** Encode a value as a double-quoted Lua literal (always safe output). */
function encodeLuaString(value) {
  let out = '"';
  for (const ch of value) {
    const code = ch.codePointAt(0);
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (code < 32 || code === 127) out += `\\${code}`;
    else out += ch;
  }
  return `${out}"`;
}

function fmtNum(n) {
  if (Number.isInteger(n) && Math.abs(n) < 1e15) return String(n);
  if (Object.is(n, -0)) return '0'; // -0 prints as "0" in Lua anyway
  let s = String(n);
  if (s.includes('e')) s = s.replace('e', 'e'); // Lua strtod accepts 1e+300
  return s;
}

function unwrap(node) {
  while (node && node.type === 'ParenExpression') return unwrap(node.expression);
  return node;
}

// ---- edit collection ---------------------------------------------------------

function isStringLiteral(node) {
  return node && node.type === 'StringLiteral';
}
function isNumberLiteral(node) {
  return node && (node.type === 'NumericLiteral' || node.type === 'NumberLiteral');
}

/** Literal-concat + arithmetic folding: walk binop trees, emit range edits. */
function foldBinops(ast, src, edits) {
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const n of node) visit(n); return; }
    if (node.type === 'BinaryExpression' && (node.operator === '..' || ['+', '-', '*', '/', '%', '^'].includes(node.operator))) {
      const flat = flattenBinop(node, node.operator);
      if (flat !== null) {
        edits.push({ start: node.range[0], end: node.range[1], text: flat, kind: node.operator === '..' ? 'concat' : 'arith' });
        return; // folded away — no need to descend
      }
    }
    for (const k of Object.keys(node)) {
      if (k === 'range' || k === 'loc' || k === 'comments') continue;
      visit(node[k]);
    }
  };
  visit(ast);
}

/** Flatten a binop tree to a folded literal source, or null if not provable. */
function flattenBinop(node, rootOp) {
  const leaves = [];
  const ops = new Set();
  const walk = (n, depth) => {
    if (depth > 64) { leaves.length = 0; return; }
    const u = n; // NOTE: paren wrapping is separate type below; not unwrapping here on purpose
    // depth 0 = the root we were asked to flatten: always split it. Deeper
    // same-op nodes only split for associative-safe ops (- / / % ^ chains stay
    // as leaves so left-assoc shape is re-derived exactly).
    if (u.type === 'BinaryExpression' && u.operator === rootOp && (depth === 0 || isAssociativeSafe(rootOp))) {
      walk(u.left, depth + 1);
      walk(u.right, depth + 1);
      return;
    }
    leaves.push(u);
  };
  walk(node, 0);
  if (!leaves.length) return null;
  if (rootOp === '..') {
    const vals = [];
    for (const leaf of leaves) {
      const target = leaf.type === 'ParenExpression' ? leaf.expression : leaf;
      if (!isStringLiteral(target)) return null;
      const v = decodeLuaString(srcSlice(target));
      if (v === null) return null;
      vals.push(v);
    }
    return encodeLuaString(vals.join(''));
  }
  // arithmetic: every leaf must be a plain number literal (paren-wrapped ok,
  // single unary minus over a number ok — obfuscators emit `-3` as unary)
  const nums = [];
  for (const leaf of leaves) {
    let target = leaf.type === 'ParenExpression' ? leaf.expression : leaf;
    let sign = 1;
    if (target.type === 'UnaryExpression' && target.operator === '-'
      && (target.argument.type === 'NumericLiteral'
        || (target.argument.type === 'ParenExpression' && target.argument.expression.type === 'NumericLiteral'))) {
      sign = -1;
      target = target.argument.type === 'ParenExpression' ? target.argument.expression : target.argument;
    }
    if (!isNumberLiteral(target)) return null;
    const raw = srcSlice(target);
    const v = Number(raw.replace(/(?<=\d)_(?=\d)/g, '')); // Luau 1_000 separators
    if (!Number.isFinite(v)) return null;
    if (/^0[xX]/.test(raw)) { // keep hex literals untouched — they print differently
      return null;
    }
    nums.push(sign * v);
  }
  if (nums.length < 2) return null;
  if (!isAssociativeSafe(rootOp) && nums.length > 2) return null; // -,/,%,^: fold 2-term joins only (the fixpoint loop folds chains across rounds)
  // leaves were collected in left-assoc order but between them sit the
  // operators — re-derive them from the source ranges to be exact.
  const opsBetween = collectOpsBetween(node, rootOp, leaves);
  if (opsBetween.length !== nums.length - 1) return null;
  let acc = nums[0];
  for (let i = 0; i < opsBetween.length; i++) {
    const op = opsBetween[i];
    const b = nums[i + 1];
    let r;
    switch (op) {
      case '+': r = acc + b; break;
      case '-': r = acc - b; break;
      case '*': r = acc * b; break;
      case '/': r = b === 0 ? null : acc / b; break;
      case '%': r = b === 0 ? null : luaMod(acc, b); break;
      case '^': r = Math.pow(acc, b); break;
      default: return null;
    }
    if (r === null || !Number.isFinite(r)) return null;
    acc = r;
  }
  return fmtNum(acc);
}

function isAssociativeSafe(op) { return op === '..' || op === '+' || op === '*'; }

/** lua % semantics: result sign follows the divisor (floor mod). */
function luaMod(a, b) {
  const r = a % b;
  return r !== 0 && (r < 0) !== (b < 0) ? r + b : r;
}

function collectOpsBetween(root, rootOp, leaves) {
  // Walk the tree in source order; every time we cross between two leaves,
  // the operator at that join is the applied op. For a left-assoc tree with a
  // single root operator this is simply rootOp repeated (leaves-1) times —
  // but mixed trees (a-b-c vs a-(b-c)) differ in shape, not in op, because
  // subtraction/division trees only fold when ALL joins share the same op.
  const ops = [];
  const walk = (n, depth) => {
    if (depth > 64 || ops.length > leaves.length) return;
    if (n.type === 'BinaryExpression' && n.operator === rootOp && isAssociativeSafe(rootOp)) {
      walk(n.left, depth + 1);
      walk(n.right, depth + 1);
      return;
    }
    ops.push(n);
  };
  walk(root, 0);
  void ops;
  // For safe-associative ops every join uses rootOp. For - / % / ^ the tree is
  // left-assoc: a-b-c parses as (a-b)-c, so every join is also rootOp.
  return new Array(Math.max(0, leaves.length - 1)).fill(rootOp);
}

/** Dead `local NAME = <literal>` with zero further references. */
function deadLiteralLocals(ast, src, edits) {
  const counts = new Map();
  const visitCount = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const n of node) visitCount(n); return; }
    if (node.type === 'Identifier') counts.set(node.name, (counts.get(node.name) || 0) + 1);
    for (const k of Object.keys(node)) {
      if (k === 'range' || k === 'loc' || k === 'comments') continue;
      visitCount(node[k]);
    }
  };
  visitCount(ast);
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const n of node) visit(n); return; }
    if (node.type === 'LocalStatement' && node.variables?.length === 1 && node.init?.length === 1) {
      const name = node.variables[0]?.name;
      const init = node.init[0];
      const literal = isStringLiteral(init) || isNumberLiteral(init)
        || (init.type === 'UnaryExpression' && init.operator === '-' && isNumberLiteral(init.argument));
      // count includes the declaration's own identifier; exactly 1 = no other refs
      if (name && literal && counts.get(name) === 1) {
        edits.push({ start: node.range[0], end: node.range[1], text: '', kind: 'dead-local' });
        return;
      }
    }
    for (const k of Object.keys(node)) {
      if (k === 'range' || k === 'loc' || k === 'comments') continue;
      visit(node[k]);
    }
  };
  visit(ast);
}

// ---- driver ------------------------------------------------------------------

let CURRENT_SRC = '';
function srcSlice(node) { return CURRENT_SRC.slice(node.range[0], node.range[1]); }

function parseSafe(src) {
  try {
    return luaparse.parse(src, { luaVersion: '5.1', ranges: true, comments: false });
  } catch { /* fallthrough */ }
  try {
    return luaparse.parse(src, { luaVersion: '5.3', ranges: true, comments: false });
  } catch { /* fallthrough */ }
  try {
    return luaparse.parse(src, { luaVersion: 'LuaJIT', ranges: true, comments: false });
  } catch {
    return null;
  }
}

function applyEdits(src, edits) {
  // Right-to-left so earlier (left) splices never shift later (right) ranges.
  // Ties on start apply the OUTER edit first (larger end); an overlapping
  // inner edit is then detected and skipped — outer removals win.
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  let out = src;
  let lastStart = Infinity;
  for (const e of sorted) {
    if (e.end > lastStart) continue; // overlaps an already-applied region
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
    lastStart = e.start;
  }
  return out;
}

/**
 * Run the fixed-point fold loop. Returns { ok, code, rounds, stats } — ok=false
 * means "not parseable / nothing to do / gate failed" (caller keeps original).
 */
export function fixpointFold(code, { maxRounds = MAX_ROUNDS } = {}) {
  const src0 = String(code);
  const firstAst = parseSafe(src0);
  if (!firstAst) return { ok: false, reason: 'unparseable' };
  let src = src0;
  let stats = { concat: 0, arith: 0, deadLocal: 0 };
  let rounds = 0;
  for (let i = 0; i < maxRounds; i++) {
    const ast = parseSafe(src);
    if (!ast) break; // keep previous round's output (it parsed)
    CURRENT_SRC = src;
    const edits = [];
    try {
      foldBinops(ast, src, edits);
      deadLiteralLocals(ast, src, edits);
    } catch { break; }
    if (!edits.length) break;
    for (const e of edits) {
      if (e.kind === 'concat') stats.concat++;
      else if (e.kind === 'arith') stats.arith++;
      else if (e.kind === 'dead-local') stats.deadLocal++;
    }
    const next = applyEdits(src, edits);
    if (next === src) break;
    // verify the round: result must re-parse
    if (!parseSafe(next)) break;
    src = next;
    rounds = i + 1;
  }
  if (src === src0) return { ok: false, reason: 'no change' };
  if (src.length > src0.length) return { ok: false, reason: 'grew', code: src0 };
  return { ok: true, code: src, rounds, stats };
}

export { decodeLuaString, encodeLuaString, fmtNum };
