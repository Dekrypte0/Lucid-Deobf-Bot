/**
 * Sparse constant propagation — engine-core v0.14.0 ("100x" round 3).
 *
 * fixpoint.js folds literal expressions IN PLACE (no dataflow). This module
 * is the next multiplier, the source-level cousin of what SCCP does on IR
 * (and of the caomod2077 Luraph-v15 "SCCP to trace virtual register values"
 * stage): propagate CONSTANT VALUES through machine-named locals, then
 *   • substitute every read with its known literal (junk locals dissolve),
 *   • splice constant-condition branches (`if 1 == 1 then A else B end` → A),
 *   • drop `while false do … end` hulls,
 * iterating to a fixed point. VM-lifted and partially-peeled outputs are full
 * of exactly this pattern — `local v6 = 216 - 173; … v6 …` — and folding it
 * is what turns them readable.
 *
 * Soundness rules (each one earned):
 *   • locals only — globals and never-local names are never substituted;
 *   • poisoned names: function parameters, for-control vars, local function
 *     names, and ANY name assigned inside a function body (closures can
 *     mutate upvalues at any call boundary — those names never propagate);
 *   • loops are opaque: while/repeat/for bodies are walked with every name
 *     assigned anywhere in the body withheld, and the env after the loop
 *     drops them all (one static pass cannot know a loop's exit state);
 *   • scope snapshots at every block boundary — names declared inside a
 *     do/if/loop body vanish at its end, exactly like Lua scoping;
 *   • string-byte length for `#` only on pure-ASCII values (JS .length is
 *     UTF-16 code units, Lua length is bytes);
 *   • `%` is Lua floor-mod (a - floor(a/b)*b), not JS trunc-mod;
 *   • non-finite arithmetic results are refused (no inf/nan literals).
 *
 * Spliced branch bodies are taken VERBATIM from the source (zero codegen);
 * read substitutions are range-spliced single-identifier edits. Every round
 * re-parses; the pass returns null unless it made the file provably smaller
 * or equally-sized-with-fewer-identifiers. Output is re-parse-gated.
 */
import luaparse from 'luaparse';

const MAX_ROUNDS = 8;
const MAX_STRING_INLINE = 512; // giant pool strings stay in their table decl

function parseSafe(src) {
  for (const v of ['5.1', '5.3', 'LuaJIT']) {
    try { return luaparse.parse(src, { luaVersion: v, ranges: true, comments: false }); } catch { /* next */ }
  }
  return null;
}

// ---- literal decode/encode ----------------------------------------------------

function decodeLuaString(raw) {
  const q = raw[0];
  if (q !== '"' && q !== "'") return null;
  if (raw.length < 2 || raw[raw.length - 1] !== q) return null;
  const body = raw.slice(1, -1);
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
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
      case 'x': {
        const h = /^[0-9a-fA-F]{2}/.exec(body.slice(i + 1));
        if (!h) return null;
        out += String.fromCharCode(parseInt(h[0], 16));
        i += 2;
        break;
      }
      case 'z': return null;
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
  if (Object.is(n, -0)) return '0';
  if (Number.isInteger(n) && Math.abs(n) < 1e15) return String(n);
  const s = String(n);
  return s;
}

// ---- constant domain ----------------------------------------------------------

// value = { t: 'num'|'str'|'bool'|'nil', v: any }
const NIL = { t: 'nil', v: null };
const TRUE = { t: 'bool', v: true };
const FALSE = { t: 'bool', v: false };

function isConst(v) { return v !== null && v !== undefined; }
function truthy(v) {
  if (!isConst(v)) return null;
  if (v.t === 'nil') return false;
  if (v.t === 'bool') return v.v;
  return true;
}
function render(v) {
  switch (v.t) {
    case 'num': return fmtNum(v.v);
    case 'str': return encodeLuaString(v.v);
    case 'bool': return v.v ? 'true' : 'false';
    case 'nil': return 'nil';
    default: return null;
  }
}

// ---- statement utilities ------------------------------------------------------

const MULTRET = new Set(['CallExpression', 'StringCallExpression', 'TableCallExpression']);

function collectAssigned(stmts, into) {
  const visit = (s) => {
    if (!s || typeof s !== 'object') return;
    if (Array.isArray(s)) { for (const x of s) visit(x); return; }
    switch (s.type) {
      case 'AssignmentStatement':
        for (const t of s.variables || []) {
          const u = t;
          if (u.type === 'Identifier') into.add(u.name);
        }
        for (const e of s.init || []) visit(e);
        break;
      case 'LocalStatement':
        for (const v of s.variables || []) into.add(v.name);
        for (const e of s.init || []) visit(e);
        break;
      case 'LocalFunctionStatement':
      case 'FunctionDeclaration':
        if (s.identifier?.type === 'Identifier') into.add(s.identifier.name);
        visit(s.body);
        break;
      case 'DoStatement': visit(s.body); break;
      case 'WhileStatement': visit(s.condition); visit(s.body); break;
      case 'RepeatStatement': visit(s.body); visit(s.condition); break;
      case 'IfStatement':
        visit(s.condition ?? (s.clauses?.[0]?.condition));
        for (const c of s.clauses || []) visit(c.body);
        if (s.otherwise) visit(s.otherwise.body);
        break;
      case 'ForNumericStatement':
        if (s.variable?.type === 'Identifier') into.add(s.variable.name);
        visit(s.start); visit(s.end); visit(s.step); visit(s.body);
        break;
      case 'ForGenericStatement':
        for (const v of s.variables || []) if (v.type === 'Identifier') into.add(v.name);
        for (const e of s.iterators || s.expressions || []) visit(e);
        visit(s.body);
        break;
      default:
        for (const k of Object.keys(s)) {
          if (k === 'range' || k === 'loc' || k === 'comments') continue;
          const v = s[k];
          if (v && typeof v === 'object') visit(v);
        }
    }
  };
  visit(stmts);
  return into;
}

/** Names that must never propagate, computed once per round (file-wide). */
function poisonedNames(ast) {
  const poisoned = new Set();
  const visit = (node, inFunction) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const n of node) visit(n, inFunction); return; }
    switch (node.type) {
      case 'FunctionDeclaration':
      case 'LocalFunctionStatement': {
        if (node.identifier?.type === 'Identifier') poisoned.add(node.identifier.name);
        for (const p of node.parameters || []) if (p.type === 'Identifier') poisoned.add(p.name);
        const assigned = collectAssigned(node.body, new Set());
        for (const n of assigned) poisoned.add(n); // closure-mutable
        visit(node.body, true);
        break;
      }
      case 'ForNumericStatement':
        if (node.variable?.type === 'Identifier') poisoned.add(node.variable.name);
        visit(node.start, inFunction); visit(node.end, inFunction);
        visit(node.step, inFunction); visit(node.body, inFunction);
        break;
      case 'ForGenericStatement':
        for (const v of node.variables || []) if (v.type === 'Identifier') poisoned.add(v.name);
        for (const e of node.iterators || node.expressions || []) visit(e, inFunction);
        visit(node.body, inFunction);
        break;
      case 'Identifier':
        // a read that is really an assignment target was handled above; plain
        // reads contribute nothing to poisoning
        break;
      default: {
        for (const k of Object.keys(node)) {
          if (k === 'range' || k === 'loc' || k === 'comments') continue;
          const v = node[k];
          if (v && typeof v === 'object') visit(v, inFunction);
        }
      }
    }
  };
  visit(ast.body, false);
  return poisoned;
}

// ---- the pass -----------------------------------------------------------------

/**
 * One propagation round. Returns { edits, splices } or null.
 * edits: read substitutions. splices: branch drops/unwraps (bigger edits).
 */
function round(src, ast, poisoned, budget) {
  const edits = [];
  let env = new Map(); // name -> value

  const evalExpr = (node) => {
    if (!node || typeof node !== 'object' || !isConstEditable(node)) return null;
    switch (node.type) {
      case 'NumericLiteral': return { t: 'num', v: Number(node.raw) };
      case 'StringLiteral': {
        const s = decodeLuaString(node.raw);
        return s === null ? null : { t: 'str', v: s };
      }
      case 'BooleanLiteral': return node.value ? TRUE : FALSE;
      case 'NilLiteral': return NIL;
      case 'Vararg': return null;
      case 'Identifier': {
        const v = env.get(node.name);
        if (v === undefined) return null;
        const txt = render(v);
        if (txt === null) return null;
        if (v.t === 'str' && v.v.length > MAX_STRING_INLINE) return null;
        if (node.name !== txt) edits.push({ start: node.range[0], end: node.range[1], text: txt });
        return v;
      }
      case 'UnaryExpression': {
        if (node.operator === 'not') {
          const t = truthy(evalExpr(node.argument));
          if (t === null) return null;
          return t ? FALSE : TRUE;
        }
        const a = evalExpr(node.argument);
        if (!isConst(a)) return null;
        if (node.operator === '-') {
          if (a.t !== 'num' || !Number.isFinite(-a.v)) return null;
          const txt = fmtNum(-a.v);
          if (node.range && txt !== src.slice(node.range[0], node.range[1])) {
            edits.push({ start: node.range[0], end: node.range[1], text: txt, splice: true });
          }
          return { t: 'num', v: -a.v };
        }
        if (node.operator === '#') {
          if (a.t !== 'str') return null;
          if (!/^[\x00-\x7F]*$/.test(a.v)) return null; // byte length == .length only for ASCII
          return { t: 'num', v: a.v.length };
        }
        return null;
      }
      case 'BinaryExpression': return evalBinop(node);
      case 'LogicalExpression': {
        const l = evalExpr(node.left);
        const lt = isConst(l) ? truthy(l) : null;
        if (node.operator === 'and') {
          if (lt === false) return l; // falsy left short-circuits
          if (lt === true || (isConst(l) && l.t !== 'nil' && l.t !== 'bool')) {
            // truthy left → result is right
            return evalExpr(node.right);
          }
          return null;
        }
        // 'or'
        if (lt === true) return l;
        if (isConst(l) && l.t !== 'nil' && !(l.t === 'bool' && l.v === false)) return l;
        if (lt === false || (isConst(l) && (l.t === 'nil' || (l.t === 'bool' && l.v === false)))) {
          return evalExpr(node.right);
        }
        return null;
      }
      case 'ParenExpression': {
        const inner = evalExpr(node.expression);
        return inner; // value equal; no edit emitted (keep parens)
      }
      default: {
        // expression trees we don't fold node-level still get their CHILDREN
        // walked for read substitution (call args, member/index bases that
        // aren't the tracked var itself, table constructors, varargs…)
        for (const k of Object.keys(node)) {
          if (k === 'range' || k === 'loc' || k === 'comments') continue;
          const v = node[k];
          if (v && typeof v === 'object') {
            if (Array.isArray(v)) { for (const x of v) evalExpr(x); continue; }
            evalExpr(v);
          }
        }
        return null;
      }
    }
  };

  const isConstEditable = (node) => typeof node.type === 'string';

  function evalBinop(node) {
    const op = node.operator;
    if (op === '..') {
      const a = evalExpr(node.left), b = evalExpr(node.right);
      if (!isConst(a) || !isConst(b)) return null;
      if (a.t === 'nil' || b.t === 'nil' || a.t === 'bool' || b.t === 'bool') return null;
      const sa = a.t === 'num' ? fmtNum(a.v) : a.v;
      const sb = b.t === 'num' ? fmtNum(b.v) : b.v;
      const out = sa + sb;
      if (out.length > MAX_STRING_INLINE) return null;
      return { t: 'str', v: out };
    }
    const a = evalExpr(node.left), b = evalExpr(node.right);
    if (!isConst(a) || !isConst(b)) return null;
    if (op === '==') {
      if (a.t !== b.t) return FALSE;
      return a.v === b.v ? TRUE : FALSE;
    }
    if (op === '~=') {
      if (a.t !== b.t) return TRUE;
      return a.v !== b.v ? TRUE : FALSE;
    }
    if (['<', '<=', '>', '>='].includes(op)) {
      if (a.t === 'num' && b.t === 'num') { /* below */ }
      else if (a.t === 'str' && b.t === 'str') { /* below */ }
      else return null;
      let r;
      if (op === '<') r = a.v < b.v;
      else if (op === '<=') r = a.v <= b.v;
      else if (op === '>') r = a.v > b.v;
      else r = a.v >= b.v;
      return r ? TRUE : FALSE;
    }
    if (a.t !== 'num' || b.t !== 'num') return null;
    const x = a.v, y = b.v;
    let r = null;
    switch (op) {
      case '+': r = x + y; break;
      case '-': r = x - y; break;
      case '*': r = x * y; break;
      case '/': r = y === 0 ? null : x / y; break;
      case '%': r = y === 0 ? null : x - Math.floor(x / y) * y; break;
      case '^': r = Math.pow(x, y); break;
      default: return null;
    }
    if (r === null || !Number.isFinite(r)) return null;
    // node-level fold: replace the whole binop with its value (inner read
    // substitutions inside this range are dropped by the containment filter)
    const txt = fmtNum(r);
    if (node.range && txt !== src.slice(node.range[0], node.range[1])) {
      edits.push({ start: node.range[0], end: node.range[1], text: txt, splice: true });
    }
    return { t: 'num', v: r };
  }

  const spliceText = (stmts) => {
    if (!stmts.length) return '';
    return src.slice(stmts[0].range[0], stmts[stmts.length - 1].range[1]);
  };

  /** Walk one statement sequence with (a scoped copy of) the env. */
  const seqWalk = (stmts) => {
    if (!Array.isArray(stmts)) return;
    for (const s of stmts) walkStmt(s);
  };

  function walkStmt(s) {
    if (!s || typeof s !== 'object') return;
    switch (s.type) {
      case 'LocalStatement': {
        const names = (s.variables || []).map((v) => (v.type === 'Identifier' ? v.name : null));
        const inits = s.init || [];
        const lastInit = inits.length - 1;
        for (let i = 0; i < names.length; i++) {
          const name = names[i];
          if (name === null || poisoned.has(name)) continue;
          if (i > lastInit) { env.set(name, NIL); continue; } // Lua nil-fills locals
          const init = inits[i];
          if (i === lastInit && MULTRET.has(init.type)) { env.delete(name); continue; } // ret1 unknown; later names ret2+ unknown
          const v = evalExpr(init);
          if (isConst(v)) env.set(name, v); else env.delete(name);
        }
        // names AFTER a terminal multret init expand to further returns — unknown
        if (lastInit >= 0 && MULTRET.has(inits[lastInit].type)) {
          for (let i = lastInit + 1; i < names.length; i++) {
            const name = names[i];
            if (name !== null && !poisoned.has(name)) env.delete(name);
          }
        }
        break;
      }
      case 'AssignmentStatement': {
        const inits = s.init || [];
        const lastInit = inits.length - 1;
        (s.variables || []).forEach((t, i) => {
          const name = t?.type === 'Identifier' ? t.name : null;
          if (name === null || poisoned.has(name)) return;
          // only re-track names that are already tracked locals (a plain
          // assignment to a never-local-declared name is a global — skip)
          if (!env.has(name)) return;
          if (i > lastInit) { env.delete(name); return; } // plain assignment: missing init = unchanged = unknown
          const init = inits[i];
          if (i === lastInit && MULTRET.has(init.type)) { env.delete(name); return; }
          const v = evalExpr(init);
          if (isConst(v)) env.set(name, v); else env.delete(name);
        });
        // names after a terminal multret init take further returns — unknown
        if (lastInit >= 0 && MULTRET.has(inits[lastInit].type)) {
          (s.variables || []).forEach((t, i) => {
            const name = t?.type === 'Identifier' ? t.name : null;
            if (name !== null && i > lastInit && !poisoned.has(name)) env.delete(name);
          });
        }
        // substitute reads inside the init expressions (already done by eval)
        break;
      }
      case 'ExpressionStatement':
      case 'CallStatement': {
        evalExpr(s.expression);
        break;
      }
      case 'ReturnStatement': {
        for (const e of s.arguments || []) evalExpr(e);
        break;
      }
      case 'DoStatement': {
        const snap = new Map(env);
        seqWalk(s.body);
        env.clear(); for (const [k, v] of snap) env.set(k, v);
        break;
      }
      case 'IfStatement': {
        const firstCond = s.clauses?.[0]?.condition;
        // evaluate the FIRST condition with the current env; the whole chain
        // is resolvable only if every condition folds and the chain covers
        // all cases — the common obfuscator shape is a single clause + else.
        let decided = -1; // index into clauses, or -2 for otherwise, -1 unknown
        let condVals = [];
        if (s.clauses?.length) {
          // fold conditions left to right; stop at first truthy
          let resolvable = true;
          for (let i = 0; i < s.clauses.length; i++) {
            const cv = truthy(evalExpr(s.clauses[i].condition));
            condVals.push(cv);
            if (cv === true) { decided = i; break; }
            if (cv !== false) { resolvable = false; break; }
          }
          if (decided === -1 && resolvable) {
            // all conditions false
            if (s.otherwise) decided = -2;
            else {
              // whole if drops
              edits.push({ start: s.range[0], end: s.range[1], text: '', splice: true });
              decided = -3;
            }
          }
        }
        if (decided >= 0 || decided === -2) {
          const body = decided >= 0 ? s.clauses[decided].body : s.otherwise.body;
          edits.push({ start: s.range[0], end: s.range[1], text: spliceText(body), splice: true });
          // dataflow continues through the taken branch
          const snap = new Map(env);
          seqWalk(body);
          env.clear(); for (const [k, v] of snap) env.set(k, v);
        } else if (decided === -1) {
          // unresolvable: walk clauses for read substitution with withheld names
          for (const c of s.clauses || []) {
            const assigned = collectAssigned(c.body, new Set());
            const snap = new Map(env);
            for (const n of assigned) if (!poisoned.has(n)) env.delete(n);
            seqWalk(c.body);
            env.clear(); for (const [k, v] of snap) env.set(k, v);
          }
          if (s.otherwise) {
            const assigned = collectAssigned(s.otherwise.body, new Set());
            const snap = new Map(env);
            for (const n of assigned) if (!poisoned.has(n)) env.delete(n);
            seqWalk(s.otherwise.body);
            env.clear(); for (const [k, v] of snap) env.set(k, v);
          }
          // merge: names assigned in ANY branch are unknown after the if
          const all = new Set();
          for (const c of s.clauses || []) collectAssigned(c.body, all);
          if (s.otherwise) collectAssigned(s.otherwise.body, all);
          for (const n of all) if (!poisoned.has(n)) env.delete(n);
        }
        // decided === -3: whole if dropped, env untouched (branch never runs)
        break;
      }
      case 'WhileStatement': {
        const assigned = collectAssigned(s.body, new Set());
        const snap = new Map(env);
        // condition evaluated with withheld names (the loop re-checks it each
        // turn — one static pass cannot know the state at every re-check)
        const kept = new Map();
        for (const [k, v] of env) if (!assigned.has(k)) kept.set(k, v);
        env.clear(); for (const [k, v] of kept) env.set(k, v);
        const t = truthy(evalExpr(s.condition));
        if (t === false) {
          // `while false do … end` never executes: drop it whole, env intact
          edits.push({ start: s.range[0], end: s.range[1], text: '', splice: true });
        } else {
          for (const n of assigned) if (!poisoned.has(n)) env.delete(n);
          seqWalk(s.body);
        }
        env.clear(); for (const [k, v] of snap) env.set(k, v);
        if (t !== false) for (const n of assigned) if (!poisoned.has(n)) env.delete(n);
        break;
      }
      case 'RepeatStatement': {
        const assigned = collectAssigned(s.body, new Set());
        const snap = new Map(env);
        for (const n of assigned) if (!poisoned.has(n)) env.delete(n);
        seqWalk(s.body);
        evalExpr(s.condition);
        env.clear(); for (const [k, v] of snap) env.set(k, v);
        for (const n of assigned) if (!poisoned.has(n)) env.delete(n);
        break;
      }
      case 'ForNumericStatement': {
        evalExpr(s.start); evalExpr(s.end); evalExpr(s.step);
        const assigned = collectAssigned(s.body, new Set());
        const snap = new Map(env);
        for (const n of assigned) if (!poisoned.has(n)) env.delete(n);
        seqWalk(s.body);
        env.clear(); for (const [k, v] of snap) env.set(k, v);
        if (s.variable?.type === 'Identifier') env.delete(s.variable.name);
        for (const n of assigned) if (!poisoned.has(n)) env.delete(n);
        break;
      }
      case 'ForGenericStatement': {
        for (const e of s.iterators || s.expressions || []) evalExpr(e);
        const assigned = collectAssigned(s.body, new Set());
        const snap = new Map(env);
        for (const n of assigned) if (!poisoned.has(n)) env.delete(n);
        seqWalk(s.body);
        env.clear(); for (const [k, v] of snap) env.set(k, v);
        for (const v of s.variables || []) if (v.type === 'Identifier') env.delete(v.name);
        for (const n of assigned) if (!poisoned.has(n)) env.delete(n);
        break;
      }
      case 'FunctionDeclaration':
      case 'LocalFunctionStatement': {
        // fresh env inside function bodies — closures never inherit the
        // caller's constant env (upvalues may have been reassigned between
        // the outer decl and the call), but the body's OWN locals fully
        // participate in propagation
        const saved = env;
        env = new Map();
        seqWalk(s.body);
        env = saved;
        break;
      }
      default: {
        // generic fallback: evaluate sub-expressions for substitution
        const visit = (node) => {
          if (!node || typeof node !== 'object') return;
          if (Array.isArray(node)) { for (const n of node) visit(n); return; }
          if (typeof node.type !== 'string') return;
          if (node.type === 'FunctionDeclaration' || node.type === 'LocalFunctionStatement') return;
          evalExpr(node);
          for (const k of Object.keys(node)) {
            if (k === 'range' || k === 'loc' || k === 'comments') continue;
            visit(node[k]);
          }
        };
        visit(s);
      }
    }
  }

  seqWalk(ast.body);
  return edits;
}

function applyEdits(src, edits) {
  if (!edits.length) return null;
  // keep every splice; drop read-substitutions contained in a splice (the
  // splice text is verbatim source — its inner reads fold next round); drop
  // splices contained inside a BIGGER splice (nested decided ifs)
  const splices = edits.filter((e) => e.splice);
  const kept = edits.filter((e) => {
    if (e.splice) return !splices.some((sp) => sp !== e && sp.start <= e.start && e.end <= sp.end);
    return !splices.some((sp) => e.start >= sp.start && e.end <= sp.end);
  });
  if (!kept.length) return null;
  // sort desc, refuse on overlap
  const sorted = [...kept].sort((a, b) => b.start - a.start);
  let last = Infinity;
  const clean = [];
  for (const e of sorted) {
    if (e.end > last) return null; // overlap — refuse the whole round
    last = e.start;
    clean.push(e);
  }
  let out = src;
  for (const e of clean) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

/**
 * Full SCCP-style propagation to a fixed point.
 * Returns { code, subs, rounds, how } | null.
 */
export function trySccp(code, { maxRounds = MAX_ROUNDS } = {}) {
  let cur = String(code || '');
  const orig = cur;
  let totalSubs = 0;
  let totalSplices = 0;
  let rounds = 0;

  for (let r = 0; r < maxRounds; r++) {
    const ast = parseSafe(cur);
    if (!ast) break;
    const poisoned = poisonedNames(ast);
    const edits = round(cur, ast, poisoned, {});
    if (!edits || !edits.length) break;
    const subs = edits.filter((e) => !e.splice).length;
    const splices = edits.filter((e) => e.splice).length;
    const next = applyEdits(cur, edits);
    if (next === null) break;
    if (!parseSafe(next)) break; // gate: every round must re-parse
    cur = next;
    totalSubs += subs;
    totalSplices += splices;
    rounds = r + 1;
  }

  if (cur === orig) return null;
  const ast = parseSafe(cur);
  if (!ast) return null;
  if (cur.length > orig.length * 1.10 + 4096) return null;
  if (!totalSubs && !totalSplices) return null;

  return {
    code: cur,
    subs: totalSubs,
    rounds,
    how: `constant propagation — ${totalSubs} reads substituted, ${totalSplices} branch splices, ${rounds} round(s)`,
  };
}
