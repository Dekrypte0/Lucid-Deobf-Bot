'use strict';

const assert = require('node:assert/strict');
const { walk } = require('./centurion-unpack');

const KEYWORDS = new Set(('and break do else elseif end false for function if in local nil not or repeat return then true until while continue type export').split(' '));
const unwrap = node => node?.type === 'AstExprGroup' ? unwrap(node.expr) : node;

function sourceRanges(source) {
  const bytes = Buffer.from(source), lines = [0];
  assert(bytes.length <= 16 * 1024 * 1024, 'Refinement source size budget exceeded');
  for (let index = 0; index < bytes.length; index++) if (bytes[index] === 10) lines.push(index + 1);
  const range = node => {
    const match = /^(\d+),(\d+) - (\d+),(\d+)$/.exec(node.location || '');
    assert(match, 'Missing refinement source location');
    const start = lines[+match[1]] + +match[2], end = lines[+match[3]] + +match[4];
    assert(Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && start <= end && end <= bytes.length);
    return { start, end };
  };
  const text = node => { const { start, end } = range(node); return bytes.subarray(start, end).toString('utf8'); };
  return { bytes, range, text };
}

function applyEdits(source, edits) {
  const bytes = Buffer.from(source), parts = []; let end = 0;
  for (const edit of [...edits].sort((a, b) => a.start - b.start || a.end - b.end)) {
    assert(edit.start >= end && edit.end >= edit.start && edit.end <= bytes.length, 'Overlapping refinement edits');
    parts.push(bytes.subarray(end, edit.start), Buffer.from(edit.text)); end = edit.end;
  }
  parts.push(bytes.subarray(end));
  return Buffer.concat(parts).toString('utf8');
}

function registerFunctions(ast) {
  const functions = [];
  walk(ast, node => {
    if (node.type !== 'AstExprFunction') return;
    const declaration = node.body.body.find(item => item.type === 'AstStatLocal' && item.vars.length === 1
      && item.vars[0].name === 'registers' && item.values.length === 1
      && item.values[0].type === 'AstExprTable' && item.values[0].items.length === 0);
    if (declaration) functions.push({ node, declaration, bank: declaration.vars[0].location });
  });
  return functions;
}

function refineBranches(ast, source) {
  const { range, text } = sourceRanges(source), edits = [];
  const stats = { foldedBranches: 0, skippedBranches: 0 };
  const UNKNOWN = Symbol('unknown'), truth = value => value !== null && value !== false;
  let operations = 0;
  for (const { node: fn } of registerFunctions(ast)) {
    const span = range(fn);
    // An enclosing folded branch already owns this function's source bytes.
    if (edits.some(edit => edit.start <= span.start && edit.end >= span.end)) continue;
    const captured = new Set();
    walk(fn.body, node => {
      if (node.type === 'AstExprFunction') walk(node.body, item => {
        if (item.type === 'AstExprLocal') captured.add(item.local.location);
      });
    });
    const id = node => {
      const variable = node?.type === 'AstExprLocal' ? node.local : node;
      return variable?.type === 'AstLocal' && /^temp_\d+$/.test(variable.name)
        && !captured.has(variable.location) ? variable.location : null;
    };
    const constant = (node, state, depth = 0) => {
      assert(++operations <= 1000000 && depth <= 256, 'Branch refinement budget exceeded');
      node = unwrap(node);
      if (!node) return UNKNOWN;
      if (node.type === 'AstExprLocal') return state.has(id(node)) ? state.get(id(node)) : UNKNOWN;
      if (node.type === 'AstExprConstantNil') return null;
      if (['AstExprConstantBool', 'AstExprConstantNumber', 'AstExprConstantString'].includes(node.type)) return node.value;
      if (node.type === 'AstExprUnary') {
        const value = constant(node.expr, state, depth + 1);
        if (value === UNKNOWN) return UNKNOWN;
        if (node.op === 'Not') return !truth(value);
        if (node.op === 'Minus' && typeof value === 'number') return -value;
      }
      if (node.type !== 'AstExprBinary') return UNKNOWN;
      const left = constant(node.left, state, depth + 1);
      if (left === UNKNOWN) return UNKNOWN;
      if (node.op === 'And') return truth(left) ? constant(node.right, state, depth + 1) : left;
      if (node.op === 'Or') return truth(left) ? left : constant(node.right, state, depth + 1);
      const right = constant(node.right, state, depth + 1);
      if (right === UNKNOWN) return UNKNOWN;
      if (node.op === 'CompareEq') return left === right;
      if (node.op === 'CompareNe') return left !== right;
      if (typeof left !== typeof right || !['number', 'string'].includes(typeof left)) return UNKNOWN;
      if (node.op === 'CompareLt') return left < right;
      if (node.op === 'CompareLe') return left <= right;
      if (node.op === 'CompareGt') return left > right;
      if (node.op === 'CompareGe') return left >= right;
      return UNKNOWN;
    };
    const assign = (variable, value, state) => {
      const key = id(variable);
      if (key === null) return;
      if (value === UNKNOWN) state.delete(key); else state.set(key, value);
    };
    const block = (node, state, suppress = false) => { for (const item of node.body) statement(item, state, suppress); };
    const statement = (node, state, suppress = false) => {
      assert(++operations <= 1000000, 'Branch refinement budget exceeded');
      if (node.type === 'AstStatBlock') { block(node, state, suppress); return; }
      if (node.type === 'AstStatLocal' || node.type === 'AstStatAssign') {
        const values = node.vars.map((_, index) => index < node.values.length ? constant(node.values[index], state)
          : node.values.length === 0 ? null : UNKNOWN);
        node.vars.forEach((variable, index) => assign(variable, values[index], state)); return;
      }
      if (node.type === 'AstStatIf') {
        const condition = constant(node.condition, state);
        if (condition !== UNKNOWN && (truth(condition) || node.elsebody?.type !== 'AstStatIf')) {
          const selected = truth(condition) ? node.thenbody : node.elsebody;
          if (!suppress) {
            edits.push({ ...range(node), text: selected ? 'do' + text(selected) + 'end' : '' });
            stats.foldedBranches++;
            if (!selected) stats.skippedBranches++;
          }
          if (selected) block(selected, state, true);
          return;
        }
        const yes = new Map(state), no = new Map(state);
        block(node.thenbody, yes, suppress);
        if (node.elsebody?.type === 'AstStatIf') statement(node.elsebody, no, suppress);
        else if (node.elsebody) block(node.elsebody, no, suppress);
        state.clear();
        for (const [key, value] of yes) if (no.has(key) && Object.is(no.get(key), value)) state.set(key, value);
        return;
      }
      if (['AstStatWhile', 'AstStatRepeat', 'AstStatFor', 'AstStatForIn'].includes(node.type)) {
        state.clear(); block(node.body, state, suppress); state.clear(); return;
      }
      if (!['AstStatExpr', 'AstStatReturn'].includes(node.type)) state.clear();
    };
    block(fn.body, new Map());
  }
  return { source: applyEdits(source, edits), stats };
}

// A bank is private only until its table identity or a capturing closure can
// escape. Never propagate beyond that boundary, including through a branch.
function refineRegisters(ast, source) {
  const { range, text, bytes } = sourceRanges(source), edits = [], functions = registerFunctions(ast);
  const stats = { functions: 0, propagatedReads: 0, removedStores: 0, escapeBoundaries: 0 };
  let operations = 0;
  for (const { node: fn, declaration, bank } of functions) {
    stats.functions++;
    const isBank = node => node?.type === 'AstExprLocal' && node.local.location === bank;
    const index = node => {
      node = unwrap(node);
      if (node?.type !== 'AstExprIndexExpr' || !isBank(node.expr)) return null;
      const key = unwrap(node.index);
      return key.type === 'AstExprConstantNumber' && Number.isSafeInteger(key.value) && key.value >= 0 ? key.value : null;
    };
    const escapes = node => {
      const refs = new Set(), receivers = new Set(); let capture = false;
      walk(node, item => {
        if (isBank(item)) refs.add(item);
        if (item.type === 'AstExprIndexExpr' && isBank(item.expr)) receivers.add(item.expr);
        if (item.type === 'AstExprFunction') walk(item.body, child => { if (isBank(child)) capture = true; });
      });
      return capture || [...refs].some(ref => !receivers.has(ref));
    };
    const literal = node => {
      const value = unwrap(node);
      if (['AstExprConstantNil', 'AstExprConstantBool', 'AstExprConstantNumber', 'AstExprConstantString'].includes(value?.type)
        || (value?.type === 'AstExprUnary' && value.op === 'Minus' && unwrap(value.expr)?.type === 'AstExprConstantNumber')) return text(node);
      return null;
    };
    const clear = state => { state.facts.clear(); state.pending.clear(); };
    const fork = state => ({ facts: new Map(state.facts), pending: new Map(), escaped: state.escaped });
    const expr = (node, state, depth = 0) => {
      if (!node) return;
      assert(++operations <= 1000000 && depth <= 256, 'Refinement traversal budget exceeded');
      const key = index(node);
      if (key !== null) {
        if (state.facts.has(key)) {
          edits.push({ ...range(node), text: '(' + state.facts.get(key) + ')' }); stats.propagatedReads++;
        } else state.pending.delete(key);
        return;
      }
      const visit = child => expr(child, state, depth + 1);
      switch (node.type) {
        case 'AstExprGroup': case 'AstExprUnary': case 'AstExprTypeAssertion': visit(node.expr); return;
        case 'AstExprBinary': visit(node.left); visit(node.right); return;
        case 'AstExprIndexExpr':
          if (!isBank(node.expr)) visit(node.expr);
          visit(node.index);
          if (isBank(node.expr)) state.pending.clear();
          return;
        case 'AstExprIndexName': visit(node.expr); return;
        case 'AstExprCall': visit(node.func); node.args.forEach(visit); return;
        case 'AstExprTable': node.items.forEach(item => { visit(item.key); visit(item.value); }); return;
        case 'AstExprIfElse': visit(node.condition); visit(node.trueExpr); visit(node.falseExpr); return;
        case 'AstExprLocal': case 'AstExprGlobal': case 'AstExprVarargs':
        case 'AstExprConstantNil': case 'AstExprConstantBool': case 'AstExprConstantNumber': case 'AstExprConstantString': return;
        default: clear(state);
      }
    };
    const target = (node, state) => {
      node = unwrap(node);
      if (node.type === 'AstExprIndexExpr') {
        if (!isBank(node.expr)) expr(node.expr, state);
        expr(node.index, state);
      } else if (node.type === 'AstExprIndexName') expr(node.expr, state);
    };
    const remove = node => {
      let { start, end } = range(node);
      const line = bytes.lastIndexOf(10, start - 1) + 1;
      if (/^[ \t]*$/.test(bytes.subarray(line, start).toString()) && bytes[end] === 10) { start = line; end++; }
      edits.push({ start, end, text: '' }); stats.removedStores++;
    };
    const block = (node, state) => {
      for (const item of node.body) {
        if (item === declaration) continue;
        statement(item, state);
        if (state.escaped) break;
      }
    };
    const statement = (node, state) => {
      assert(++operations <= 1000000, 'Refinement traversal budget exceeded');
      if (escapes(node)) { clear(state); state.escaped = true; stats.escapeBoundaries++; return; }
      switch (node.type) {
        case 'AstStatBlock': block(node, state); return;
        case 'AstStatLocal': node.values.forEach(value => expr(value, state)); return;
        case 'AstStatAssign': {
          node.vars.forEach(value => target(value, state));
          const key = node.vars.length === 1 ? index(node.vars[0]) : null;
          const value = node.values.length === 1 ? literal(node.values[0])
            ?? state.facts.get(index(node.values[0])) ?? null : null;
          node.values.forEach(value => expr(value, state));
          if (node.vars.some(variable => { const item = unwrap(variable); return item.type === 'AstExprIndexExpr' && isBank(item.expr) && index(item) === null; })) {
            clear(state); return;
          }
          if (key !== null) {
            const pending = state.pending.get(key);
            if (pending) remove(pending);
            state.pending.delete(key); state.facts.delete(key);
            if (value !== null) state.facts.set(key, value);
            if (node.values.length === 1 && literal(node.values[0]) !== null) state.pending.set(key, node);
          } else for (const variable of node.vars) {
            const key = index(variable); state.facts.delete(key); state.pending.delete(key);
          }
          return;
        }
        case 'AstStatIf': {
          expr(node.condition, state); state.pending.clear();
          const yes = fork(state), no = fork(state);
          block(node.thenbody, yes);
          if (node.elsebody?.type === 'AstStatIf') statement(node.elsebody, no);
          else if (node.elsebody) block(node.elsebody, no);
          state.facts = new Map([...yes.facts].filter(([key, value]) => no.facts.get(key) === value));
          return;
        }
        case 'AstStatWhile': case 'AstStatRepeat':
          clear(state);
          if (node.type === 'AstStatWhile') expr(node.condition, state);
          block(node.body, state); clear(state);
          if (node.type === 'AstStatRepeat') expr(node.condition, state);
          return;
        case 'AstStatFor': case 'AstStatForIn':
          (node.values || [node.from, node.to, node.step]).forEach(value => expr(value, state));
          clear(state); block(node.body, state); clear(state); return;
        case 'AstStatExpr': expr(node.expr, state); return;
        case 'AstStatReturn': node.list.forEach(value => expr(value, state)); clear(state); return;
        default: clear(state);
      }
    };
    block(fn.body, { facts: new Map(), pending: new Map(), escaped: false });
  }
  return { source: applyEdits(source, edits), stats };
}

function refineFields(ast, source) {
  const { range } = sourceRanges(source), edits = [];
  walk(ast, node => {
    if (node.type !== 'AstExprIndexExpr') return;
    const index = unwrap(node.index);
    if (index.type !== 'AstExprConstantString' || !/^[A-Za-z_]\w*$/.test(index.value) || KEYWORDS.has(index.value)) return;
    edits.push({ start: range(node.expr).end, end: range(node).end, text: '.' + index.value });
  });
  return { source: applyEdits(source, edits), stats: { namedFields: edits.length } };
}

function refineBooleans(ast, source) {
  const { range, text } = sourceRanges(source), candidates = [], edits = [];
  walk(ast, node => {
    if (node.type !== 'AstExprBinary' || !['And', 'Or'].includes(node.op)) return;
    const left = unwrap(node.left);
    if (!['AstExprConstantNil', 'AstExprConstantBool', 'AstExprConstantNumber', 'AstExprConstantString'].includes(left.type)) return;
    const truthy = left.type !== 'AstExprConstantNil' && !(left.type === 'AstExprConstantBool' && !left.value);
    const selected = (node.op === 'And' ? truthy : !truthy) ? node.right : node.left;
    // Logical expressions always produce one value, even in a return list.
    candidates.push({ ...range(node), text: '(' + text(selected) + ')' });
  });
  candidates.sort((a, b) => a.start - b.start || b.end - a.end);
  for (const edit of candidates) if (!edits.length || edit.start >= edits[edits.length - 1].end) edits.push(edit);
  return { source: applyEdits(source, edits), stats: { simplifiedBooleans: edits.length } };
}

function refineLocals(ast, source) {
  const { range, text, bytes } = sourceRanges(source), referenced = new Set(), declarations = [], edits = [];
  const stats = { removedTemporaries: 0, removedDeclarations: 0 };
  walk(ast, node => {
    if (node.type === 'AstExprLocal') referenced.add(node.local.location);
    if (node.type === 'AstStatLocal') declarations.push(node);
  });
  const unused = variable => /^temp_\d+$/.test(variable.name) && !referenced.has(variable.location);
  const scalar = node => {
    node = unwrap(node);
    return ['AstExprConstantNil', 'AstExprConstantBool', 'AstExprConstantNumber', 'AstExprConstantString'].includes(node.type)
      || (node.type === 'AstExprUnary' && node.op === 'Minus' && unwrap(node.expr).type === 'AstExprConstantNumber');
  };
  for (const node of declarations) {
    let replacement;
    if (!node.values.length && /^local\s+[A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*\s*$/.test(text(node))) {
      const kept = node.vars.filter(variable => !unused(variable));
      if (kept.length === node.vars.length) continue;
      stats.removedTemporaries += node.vars.length - kept.length;
      replacement = kept.length ? 'local ' + kept.map(variable => variable.name).join(', ') : '';
    } else if (node.vars.length === 1 && node.values.length === 1 && unused(node.vars[0]) && scalar(node.values[0])) {
      const prefix = bytes.subarray(range(node).start, range(node.values[0]).start).toString('utf8');
      if (!/^local\s+temp_\d+\s*=\s*$/.test(prefix)) continue;
      stats.removedTemporaries++;
      replacement = '';
    } else continue;
    let { start, end } = range(node);
    if (!replacement) {
      stats.removedDeclarations++;
      const line = bytes.lastIndexOf(10, start - 1) + 1;
      if (/^[ \t]*$/.test(bytes.subarray(line, start).toString('utf8')) && bytes[end] === 10) { start = line; end++; }
    }
    edits.push({ start, end, text: replacement });
  }
  return { source: applyEdits(source, edits), stats };
}

module.exports = { refineBranches, refineRegisters, refineFields, refineBooleans, refineLocals, applyEdits };
