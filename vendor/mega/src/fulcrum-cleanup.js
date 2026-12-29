'use strict';

const { unwrap, key } = require('./snowveil-initializer');
const { visit, block } = require('./fulcrum-ast');
const inert = node => {
  const n = unwrap(node);
  return n && (n.type.startsWith('AstExprConstant') || ['AstExprLocal', 'AstExprFunction'].includes(n.type));
};
const union = (...sets) => new Set(sets.flatMap(set => [...set]));
const reads = node => {
  const out = new Set(); visit(node, n => { if (n.type === 'AstExprLocal') out.add(key(n)); }); return out;
};
const terminal = st => st && (['AstStatReturn', 'AstStatBreak', 'AstStatContinue'].includes(st.type)
  || st.type === 'AstStatBlock' && terminal(st.body.at(-1))
  || st.type === 'AstStatIf' && terminal(st.thenbody) && terminal(st.elsebody));

function cleanup(ast) {
  const stats = { removedLocals: 0, removedAssignments: 0, removedBlocks: 0, removedUnreachable: 0, simplifiedBranches: 0,
    simplifiedPredicates: 0, renamedAliases: 0, passes: 0 };
  function predicates(node) {
    if (!node || typeof node !== 'object') return node;
    for (const [field, value] of Object.entries(node)) {
      if (field === 'local') continue;
      if (Array.isArray(value)) node[field] = value.map(predicates);
      else if (value && typeof value === 'object') node[field] = predicates(value);
    }
    if (node.type === 'AstExprUnary' && node.op === 'Not') {
      const inner = unwrap(node.expr);
      if (inner.type === 'AstExprBinary' && ['CompareEq', 'CompareNe'].includes(inner.op)) {
        stats.simplifiedPredicates++; return { ...inner, op: inner.op === 'CompareEq' ? 'CompareNe' : 'CompareEq' };
      }
    }
    return node;
  }
  ast = predicates(ast);
  const budget = 1_000_000;
  let remaining = budget;
  const tick = () => { if (--remaining < 0) throw Error('Fulcrum cleanup operation budget exceeded'); };
  for (let pass = 0; pass < 8; pass++) {
    const before = JSON.stringify(stats), captured = new Set(), required = new Set();
    visit(ast, n => { if (n.type === 'AstExprFunction') {
      const owned = new Set(n.args.map(key));
      visit(n.body, child => { if (child.type === 'AstLocal') owned.add(key(child)); });
      visit(n.body, child => { if (child.type === 'AstExprLocal' && !owned.has(key(child))) captured.add(key(child)); });
    } });
    function list(body, after = new Set()) {
      let live = new Set(after), end = body.findIndex(terminal);
      if (end >= 0 && end + 1 < body.length) { stats.removedUnreachable += body.length - end - 1; body = body.slice(0, end + 1); }
      const out = [];
      for (let i = body.length - 1; i >= 0; i--) {
        tick(); let st = body[i];
        if (st.type === 'AstStatBlock') {
          const result = list(st.body, live); live = result.live;
          if (!result.body.some(n => ['AstStatLocal', 'AstStatLocalFunction'].includes(n.type))) {
            stats.removedBlocks++; out.unshift(...result.body); continue;
          }
          st = { ...st, body: result.body };
        } else if (st.type === 'AstStatIf') {
          const yes = list(st.thenbody.body, live);
          const no = list(!st.elsebody ? [] : st.elsebody.type === 'AstStatIf' ? [st.elsebody] : st.elsebody.body, live);
          live = union(yes.live, no.live, reads(st.condition));
          if (!yes.body.length && !no.body.length && inert(st.condition)) { stats.simplifiedBranches++; continue; }
          if (!yes.body.length && no.body.length) {
            st = { ...st, condition: { type: 'AstExprUnary', op: 'Not', expr: st.condition }, thenbody: block(no.body), elsebody: null };
            stats.simplifiedBranches++;
          } else st = { ...st, thenbody: block(yes.body), elsebody: no.body.length === 1 && no.body[0].type === 'AstStatIf'
            ? no.body[0] : no.body.length ? block(no.body) : null };
        } else if (['AstStatWhile', 'AstStatRepeat', 'AstStatFor', 'AstStatForIn'].includes(st.type)) {
          // Reads from every iteration and the guard remain live at loop edges.
          const loopLive = union(live, reads(st));
          const inner = list(st.body.body, loopLive);
          st = { ...st, body: block(inner.body) }; live = union(loopLive, inner.live);
        } else if (st.type === 'AstStatLocal' || st.type === 'AstStatAssign') {
          const local = st.type === 'AstStatLocal';
          const targets = st.vars.map(v => local ? v : unwrap(v));
          const localsOnly = targets.every(v => ['AstLocal', 'AstExprLocal'].includes(v.type));
          const simple = localsOnly && st.values.length === targets.length && st.values.every(inert);
          if (simple || local && !st.values.length) {
            const vars = [], values = [];
            targets.forEach((v, j) => {
              const id = key(v), value = st.values[j];
              const self = !local && unwrap(value)?.type === 'AstExprLocal' && key(unwrap(value)) === id;
              if (self || !live.has(id) && !captured.has(id) && (!local || !required.has(id))) {
                stats[local ? 'removedLocals' : 'removedAssignments']++; return;
              }
              vars.push(st.vars[j]); if (value) values.push(value);
            });
            if (!vars.length) continue;
            st = { ...st, vars, values };
          }
          // Declarations are needed even when an effectful assignment has no readers.
          st.vars.forEach(v => { const raw = local ? v : unwrap(v);
            if (['AstLocal', 'AstExprLocal'].includes(raw.type)) {
              live.delete(key(raw)); if (!local) required.add(key(raw));
            } else live = union(live, reads(raw));
          });
          st.values.forEach(value => { live = union(live, reads(value)); });
        } else if (st.type === 'AstStatLocalFunction') {
          const id = key(st.name);
          if (!live.has(id) && !captured.has(id) && !required.has(id)) { stats.removedLocals++; continue; }
          live.delete(id); live = union(live, reads(st.func));
        } else {
          if (st.type === 'AstStatReturn') live = new Set();
          if (st.type === 'AstStatFunction' && unwrap(st.name).type === 'AstExprLocal') required.add(key(unwrap(st.name)));
          if (st.type === 'AstStatCompoundAssign' && unwrap(st.var).type === 'AstExprLocal') required.add(key(unwrap(st.var)));
          live = union(live, reads(st));
        }
        out.unshift(st);
      }
      return { body: out, live };
    }
    // Function bodies have separate return paths; captured cells remain protected.
    const functions = new Set(); visit(ast, n => { if (n.type === 'AstExprFunction') functions.add(n); });
    for (const fn of [...functions].reverse()) fn.body = { ...fn.body, body: list(fn.body.body).body };
    ast.body = list(ast.body).body;
    if (JSON.stringify(stats) === before) break;
    stats.passes++;
  }
  const names = new Set(), aliases = new Map(), definitions = new Map();
  visit(ast, n => {
    if (n.type === 'AstLocal') names.add(n.name);
    if (n.type === 'AstExprGlobal') names.add(n.global);
    if (['AstStatLocal', 'AstStatAssign'].includes(n.type)) n.vars.forEach((v, i) => {
      const raw = unwrap(v); if (!['AstLocal', 'AstExprLocal'].includes(raw.type) || n.type === 'AstStatLocal' && !n.values.length) return;
      const id = key(raw), entry = definitions.get(id) || { count: 0 };
      entry.count++; entry.value = n.values.length === n.vars.length ? n.values[i] : null; definitions.set(id, entry);
    });
  });
  const libraries = new Set(['string', 'table', 'bit32', 'math', 'utf8', 'coroutine', 'buffer']);
  const native = new Set(['unpack', 'tonumber', 'tostring', 'setmetatable', 'getmetatable', 'select', 'type', 'typeof', 'pairs', 'ipairs']);
  const path = node => {
    const n = unwrap(node); if (!n) return null;
    if (n.type === 'AstExprGlobal' && (libraries.has(n.global) || native.has(n.global))) return n.global;
    if (n.type === 'AstExprLocal') return aliases.get(key(n));
    if (n.type === 'AstExprIndexName') { const base = path(n.expr); return base && /^[a-zA-Z_][\w]*$/.test(n.index) ? base + '_' + n.index : null; }
    return null;
  };
  for (let pass = 0; pass < 8; pass++) {
    let added = false;
    for (const [id, entry] of definitions) if (entry.count === 1 && !aliases.has(id)) {
      const name = path(entry.value); if (name) { aliases.set(id, name); added = true; }
    }
    if (!added) break;
  }
  const renamed = new Map();
  for (const [id, alias] of aliases) {
    let name = alias + (libraries.has(alias) ? '_lib' : '_fn'), suffix = 2;
    while (names.has(name)) name = alias + '_' + suffix++;
    names.add(name); renamed.set(id, name); stats.renamedAliases++;
  }
  const rename = node => {
    if (!node || typeof node !== 'object') return;
    tick(); if (node.type === 'AstLocal' && renamed.has(key(node))) node.name = renamed.get(key(node));
    for (const value of Object.values(node)) if (Array.isArray(value)) value.forEach(rename); else if (value && typeof value === 'object') rename(value);
  };
  rename(ast);
  return { ast, stats };
}

module.exports = { cleanup };
