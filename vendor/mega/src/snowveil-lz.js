'use strict';
 
 
const assert = require('node:assert/strict');
const unwrap = n => { while (n?.type === 'AstExprGroup') n = n.expr; return n; };
const binding = n => unwrap(n)?.type === 'AstExprLocal' ? unwrap(n).local.location : n?.location;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const pos = '@position', input = '@compressed', output = '@expanded', bit = '@bit';
function recognize(loop, compressed, preceding, helpers) {
  const { arithmetic } = helpers;
  const env = new Map([[binding(compressed), input]]);
  function constant(n) { try { return arithmetic(n); } catch { return undefined; } }
  function expr(n, s = env) {
    n = unwrap(n); const c = constant(n); if (c !== undefined) return c;
    assert(n, 'Missing LZ expression');
    if (n.type === 'AstExprLocal') return s.has(binding(n)) ? s.get(binding(n)) : '@local:' + binding(n);
    if (n.type === 'AstExprGlobal') return '@global:' + n.global;
    if (n.type === 'AstExprUnary') {
      const v = expr(n.expr, s);
      if (n.op === 'Not') {
        if (Array.isArray(v) && v[0] === 'Not') return v[1];
        if (Array.isArray(v) && ['CompareEq', 'CompareNe', 'CompareLt', 'CompareLe'].includes(v[0]))
          return v[0] === 'CompareEq' ? ['CompareNe', v[1], v[2]] : v[0] === 'CompareNe' ? ['CompareEq', v[1], v[2]]
            : v[0] === 'CompareLt' ? ['CompareLe', v[2], v[1]] : ['CompareLt', v[2], v[1]];
      }
      return [n.op, v];
    }
    if (n.type === 'AstExprBinary') {
      const a = expr(n.left, s), b = expr(n.right, s);
      if (n.op === 'CompareGt') return ['CompareLt', b, a];
      if (n.op === 'CompareGe') return ['CompareLe', b, a];
      return [n.op, a, b];
    }
    if (n.type === 'AstExprIndexName') return ['member', expr(n.expr, s), n.index];
    if (n.type === 'AstExprIndexExpr') return ['index', expr(n.expr, s), expr(n.index, s)];
    if (n.type === 'AstExprCall') {
      assert(!n.self, 'LZ method calls unsupported');
      const f = expr(n.func, s), args = n.args.map(a => expr(a, s));
      assert(Array.isArray(f) && f[0] === 'member' && ['@global:string', '@global:bit32'].includes(f[1]), 'LZ call is not a data primitive');
      assert(f[1] === '@global:string' ? f[2] === 'byte' : ['band', 'bor', 'lshift', 'rshift'].includes(f[2]), 'Unsupported LZ primitive');
      return [f[2], ...args];
    }
    throw Error('Unsupported LZ expression ' + n.type);
  }
  function flat(block) {
    const list = [];
    for (const st of block?.body || []) {
      if (st.type === 'AstStatBlock') list.push(...flat(st));
      else if (st.type === 'AstStatIf' && constant(st.condition) !== undefined) {
        const c = constant(st.condition), selected = c === false || c === null ? st.elsebody : st.thenbody;
        list.push(...flat(selected?.type === 'AstStatBlock' ? selected : { body: selected ? [selected] : [] }));
      } else list.push(st);
    }
    return list;
  }
   
   
  function affine(v, scale = 1, terms = new Map()) {
    if (typeof v === 'number') terms.set('constant', (terms.get('constant') || 0) + scale * v);
    else if (Array.isArray(v) && ['Add', 'Sub'].includes(v[0])) { affine(v[1], scale, terms); affine(v[2], v[0] === 'Sub' ? -scale : scale, terms); }
    else { const k = JSON.stringify(v); terms.set(k, (terms.get(k) || 0) + scale); }
    return [...terms].filter(([, n]) => n !== 0).sort(([a], [b]) => a.localeCompare(b));
  }
  const indexEqual = (a, b) => same(affine(a), affine(b));
  function local(st, s) {
    assert(st.type === 'AstStatLocal', 'Unexpected LZ statement');
    let values = st.values.map(n => expr(n, s));
    if (st.vars.length === 2 && values.length === 1 && values[0][0] === 'byte' && values[0].length === 4) {
      const [, bytes, start, end] = values[0]; assert(indexEqual(end, ['Add', start, 1]), 'Unsupported LZ byte span');
      values = [['byte', bytes, start], ['byte', bytes, end]];
    }
    assert.equal(st.vars.length, values.length, 'Unsupported LZ multireturn');
    st.vars.forEach((v, i) => s.set(binding(v), values[i]));
  }
  function increment(st, s, amount) {
    assert(st.type === 'AstStatAssign' && st.vars.length === 1 && st.values.length === 1, 'LZ cursor update unsupported');
    const old = expr(st.vars[0], s), next = expr(st.values[0], s);
    assert(indexEqual(old, pos) && indexEqual(next, ['Add', pos, amount]), 'Invalid LZ cursor advance');
  }
  function append(st, s, value) {
    assert(st.type === 'AstStatAssign' && st.vars.length === 1 && st.values.length === 1, 'LZ append unsupported');
    const dest = expr(st.vars[0], s); assert(Array.isArray(dest) && dest[0] === 'index' && dest[1] === output && indexEqual(dest[2], ['Add', ['Len', output], 1]), 'LZ destination is not append-only');
    const actual = expr(st.values[0], s);
    assert(value ? same(actual, value) : Array.isArray(actual) && actual[0] === 'index' && actual[1] === output, 'Invalid LZ appended value');
    return actual;
  }
  assert(loop?.type === 'AstStatWhile', 'Bootstrap LZ loop not found');
  const c = unwrap(loop.condition); let cursor;
   
  const find = n => { n = unwrap(n); if (!n) return; if (n.type === 'AstExprLocal' && binding(n) !== binding(compressed)) { assert(!cursor || binding(cursor) === binding(n)); cursor = n; }
    if (n.type === 'AstExprBinary') { find(n.left); find(n.right); } if (n.type === 'AstExprUnary') find(n.expr); };
  find(c); assert(cursor); env.set(binding(cursor), pos);
  assert(same(expr(c), ['CompareLe', pos, ['Len', input]]), 'Unsupported LZ loop bound');
  const body = flat(loop.body); assert.equal(body.length, 3, 'Unexpected LZ outer effects');
  const flags = body[0]; assert(flags.type === 'AstStatLocal' && flags.vars.length === 1);
  assert(same(expr(flags.values[0]), ['byte', input, pos]), 'Unlinked LZ flags');
  env.set(binding(flags.vars[0]), '@flags'); increment(body[1], env, 1);
  const bits = body[2]; assert(bits.type === 'AstStatFor' && constant(bits.from) === 0 && constant(bits.to) === 7 && (!bits.step || constant(bits.step) === 1), 'Unsupported LZ flag iteration');
  env.set(binding(bits.var), bit);
  const inner = flat(bits.body); assert.equal(inner.length, 2, 'Unexpected LZ flag effects');
  const guard = inner[0]; assert.equal(guard.type, 'AstStatIf');
  let gc = expr(guard.condition), gt = flat(guard.thenbody), ge = flat(guard.elsebody);
  if (!gt.length && ge.length) { gc = expr({ type: 'AstExprUnary', op: 'Not', expr: guard.condition }); [gt, ge] = [ge, gt]; }
  assert(same(gc, ['CompareLt', ['Len', input], pos]) && gt.length === 1 && gt[0].type === 'AstStatBreak' && ge.length === 0, 'Unsupported LZ truncation guard');
  const choice = inner[1]; assert.equal(choice.type, 'AstStatIf');
  let cc = expr(choice.condition), yes = flat(choice.thenbody), no = flat(choice.elsebody);
  const tested = ['band', '@flags', ['lshift', 1, bit]];
  if (Array.isArray(cc) && ['CompareEq', 'CompareNe'].includes(cc[0]) && same(cc[1], 0)) cc = [cc[0], cc[2], 0];
  assert(['CompareEq', 'CompareNe'].includes(cc?.[0]) && same(cc[1], tested) && cc[2] === 0, 'Unsupported LZ literal test');
  const literal = cc[0] === 'CompareNe' ? yes : no, reference = cc[0] === 'CompareNe' ? no : yes;
  assert.equal(literal.length, 2, 'Unexpected LZ literal effects');
  const dest = unwrap(literal[0].vars?.[0]); assert(dest?.type === 'AstExprIndexExpr'); env.set(binding(dest.expr), output);
  append(literal[0], env, ['byte', input, pos]); increment(literal[1], env, 1);
   
  const declarations = preceding.filter(st => st.type === 'AstStatLocal');
  assert(declarations.some(st => st.vars.some((v, i) => binding(v) === binding(cursor) && constant(st.values[i]) === 1)), 'LZ cursor is not initialized to one');
  assert(declarations.some(st => st.vars.some((v, i) => binding(v) === binding(dest.expr) && unwrap(st.values[i])?.type === 'AstExprTable' && unwrap(st.values[i]).items.length === 0)), 'LZ output is not a fresh table');
  assert(preceding.every(st => st.type === 'AstStatLocal'), 'Unexpected effects before bootstrap LZ');
  assert(preceding.every(st => st.values.every(v => constant(v) !== undefined || unwrap(v)?.type === 'AstExprTable' && unwrap(v).items.length === 0)), 'Effectful initializer before bootstrap LZ');
  const s = new Map(env); let advance = 0, copy;
  for (const st of reference) {
    if (st.type === 'AstStatLocal') local(st, s);
    else if (st.type === 'AstStatAssign') { increment(st, s, 2); assert(++advance === 1); }
    else { assert(st.type === 'AstStatFor' && !copy, 'Unexpected LZ reference effects'); copy = st; }
  }
  assert(copy && advance === 1 && reference.at(-1) === copy && constant(copy.from) === 1 && (!copy.step || constant(copy.step) === 1), 'Unsupported LZ copy loop');
  const copyBody = flat(copy.body); assert.equal(copyBody.length, 1, 'Unexpected LZ copy effects');
  const read = append(copyBody[0], s), distanceIndex = read[2], length = expr(copy.to, s);
   
  const candidates = [...s.values()].filter(v => Array.isArray(v) && v[0] === 'Add' && v.some(x => Array.isArray(x) && x[0] === 'bor'));
  const distance = candidates.filter(v => indexEqual(distanceIndex, ['Sub', ['Add', ['Len', output], 1], v]));
  assert.equal(distance.length, 1, 'Unsupported LZ reference distance');
  let [op, packed, distanceBase] = distance[0]; if (typeof packed === 'number') [packed, distanceBase] = [distanceBase, packed];
  assert(op === 'Add' && Number.isInteger(distanceBase) && distanceBase >= 0 && distanceBase <= 1);
  assert(packed?.[0] === 'bor' && packed.length === 3); let low = packed[1], high = packed[2]; if (low?.[0] === 'lshift') [low, high] = [high, low];
  assert(same(low, ['byte', input, pos]) && high?.[0] === 'lshift' && high[2] === 8, 'Unsupported LZ reference bytes');
  const mask = high[1]; assert(mask?.[0] === 'band' && same(mask[1], ['byte', input, ['Add', pos, 1]]), 'Unsupported LZ distance mask');
  const maskValue = mask[2]; assert(Number.isInteger(maskValue) && maskValue > 0 && maskValue <= 127 && Number.isInteger(Math.log2(maskValue + 1)), 'Invalid LZ distance bits');
  assert(length?.[0] === 'Add'); let shifted = length[1], lengthBase = length[2]; if (typeof shifted === 'number') [shifted, lengthBase] = [lengthBase, shifted];
  assert(shifted?.[0] === 'rshift' && same(shifted[1], ['byte', input, ['Add', pos, 1]]) && Number.isInteger(shifted[2]) && shifted[2] > 0 && shifted[2] < 8 && Number.isInteger(lengthBase) && lengthBase > 0 && lengthBase <= 32, 'Unsupported LZ reference length');
  return { flagBits: 8, literalWhenSet: true, distanceMask: maskValue, distanceShift: 8, distanceBase, lengthShift: shifted[2], lengthBase };
}
module.exports = { recognize };
