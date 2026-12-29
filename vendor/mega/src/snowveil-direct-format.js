'use strict';
 
 
const assert = require('node:assert/strict');
const { unwrap, key, walk } = require('./snowveil-initializer');
const { arithmetic } = require('./snowveil-static')._test;
const collect = (n, predicate) => { const a = []; walk(n, x => { if (predicate(x)) a.push(x); }); return a; };
const num = n => { try { return arithmetic(n); } catch { return undefined; } };
const local = (n, v) => unwrap(n)?.type === 'AstExprLocal' && key(unwrap(n)) === key(v);
function member(n, variable, field) { n = unwrap(n); return n?.type === 'AstExprIndexName' && n.index === field && local(n.expr, variable); }
function memberCall(n, variable, field, args) { n = unwrap(n); return n?.type === 'AstExprCall' && member(n.func, variable, field) && (!args || args.length === n.args.length && args.every((v, i) => num(n.args[i]) === v)); }
function one(a, label) { assert.equal(a.length, 1, `Unsupported/ambiguous direct ${label}: ${a.length}`); return a[0]; }
function shape(n) {
  n = unwrap(n); const value = num(n);
  if (value !== undefined) return String(value);
  if (n?.type === 'AstExprLocal') return key(n);
  if (n?.type === 'AstExprBinary') return `${n.op}(${shape(n.left)},${shape(n.right)})`;
  return '?';
}
function advances(fn, cursor, amount) {
  const assignments = collect(fn.body, n => n.type === 'AstStatAssign').filter(n => n.vars.some(v => local(v, cursor)));
  const compounds = collect(fn.body, n => n.type === 'AstStatCompoundAssign' && local(n.var, cursor));
  return assignments.length + compounds.length === 1 && (assignments.some(n => shape(n.values[0]) === `Add(${key(unwrap(cursor))},${amount})`)
    || compounds.some(n => n.op === 'Add' && shape(n.value) === amount));
}
function stream(profile, trimVariable) {
  const sts = profile.statements;
  const reads = sts.filter(n => n.type === 'AstStatLocal' && n.vars.length === 1 && unwrap(n.values[0])?.type === 'AstExprCall'
    && unwrap(n.values[0]).args.length === 1 && local(unwrap(n.values[0]).args[0], trimVariable));
  const invocation = one(reads, 'stream-reader invocation'), call = unwrap(invocation.values[0]);
  const definition = one(sts.filter(n => n.type === 'AstStatLocalFunction' && key(n.name) === key(unwrap(call.func))), 'stream reader').func;
  assert([1, 2].includes(definition.args.length));
  const methods = collect(definition.body, n => n.type === 'AstStatFunction' && unwrap(n.name)?.type === 'AstExprIndexName');
  const fields = methods.map(n => unwrap(n.name).index).sort();
  assert(fields.every(f => ['byte', 'bytes', 'count', 'done', 'position', 's', 'u', 'u32'].includes(f))
    && ['byte', 'bytes', 'done', 's', 'u', 'u32'].every(f => fields.includes(f)), 'Unsupported direct reader methods');
  const container = unwrap(methods[0].name).expr;
  assert(methods.every(n => local(unwrap(n.name).expr, container)), 'Unlinked stream reader methods');
  const read = invocation.vars[0];
  const comparisons = collect({ body: sts.slice(sts.indexOf(invocation) + 1) }, n => n.type === 'AstExprBinary' && ['CompareEq', 'CompareNe'].includes(n.op));
  const linked = (field, args, value) => comparisons.some(n => [[n.left, n.right], [n.right, n.left]].some(([a, b]) => memberCall(a, read, field, args) && (unwrap(b)?.value === value || num(b) === value)));
  const format = linked('bytes', [4], 'SVBG') && linked('byte', [], 28) && linked('byte', [], 10) ? 'SVBG'
    : linked('bytes', [4], 'SVCP') && linked('byte', [], 3) ? 'SVCP' : null;
  assert(format, 'Unlinked direct SnowVeil header');
  const byte = methods.find(n => unwrap(n.name).index === 'byte').func;
  const byteCalls = collect(byte, n => n.type === 'AstExprCall' && unwrap(n.func)?.type === 'AstExprIndexName' && unwrap(n.func).index === 'byte' && unwrap(unwrap(n.func).expr)?.global === 'string');
  const scalarRead = one(byteCalls, 'byte read');
  assert.equal(scalarRead.args.length, 2); assert(local(scalarRead.args[0], definition.args[0]));
  const cursor = scalarRead.args[1];
  assert(advances(byte, cursor, '1'), 'Unsupported direct byte cursor');
  const byteLocal = one(collect(byte.body, n => n.type === 'AstStatLocal' && n.values.some(v => unwrap(v) === scalarRead)), 'byte result');
  assert(collect(byte.body, n => n.type === 'AstStatReturn').some(n => n.list.length === 1 && local(n.list[0], byteLocal.vars[0])), 'Transformed direct byte result');
  const bytes = methods.find(n => unwrap(n.name).index === 'bytes').func;
  assert.equal(bytes.args.length, 1); const requested = bytes.args[0];
  const sub = one(collect(bytes.body, n => n.type === 'AstExprCall' && unwrap(n.func)?.index === 'sub' && unwrap(unwrap(n.func).expr)?.global === 'string'), 'bytes read');
  assert(sub.args.length === 3 && local(sub.args[0], definition.args[0]) && local(sub.args[1], cursor)
    && shape(sub.args[2]) === `Sub(Add(${key(unwrap(cursor))},${key(requested)}),1)` && advances(bytes, cursor, key(requested)), 'Unsupported direct bytes span/cursor');
  const bytesLocal = one(collect(bytes.body, n => n.type === 'AstStatLocal' && n.values.some(v => unwrap(v) === sub)), 'bytes result');
  assert(collect(bytes.body, n => n.type === 'AstStatReturn').some(n => n.list.length === 1 && local(n.list[0], bytesLocal.vars[0])), 'Transformed direct bytes result');
  const word = methods.find(n => unwrap(n.name).index === 'u32').func;
  const wordLocal = one(collect(word.body, n => n.type === 'AstStatLocal' && n.vars.length === 4 && unwrap(n.values[0])?.type === 'AstExprCall'), 'word reader');
  const wordCall = unwrap(wordLocal.values[0]);
  assert(wordCall.func?.index === 'byte' && unwrap(wordCall.func.expr)?.global === 'string' && memberCall(wordCall.args[0], container, 'bytes', [4]) && num(wordCall.args[1]) === 1 && num(wordCall.args[2]) === 4, 'Unsupported direct word bytes');
  const w = wordLocal.vars.map(key), expectedWord = `Add(Add(Add(${w[0]},Mul(${w[1]},256)),Mul(${w[2]},65536)),Mul(${w[3]},16777216))`;
  assert(collect(word.body, n => n.type === 'AstStatReturn').some(n => n.list.length === 1 && shape(n.list[0]) === expectedWord), 'Unsupported direct word endianness/transform');
  return { reader: definition, readerBinding: key(unwrap(call.func)), methods, container, format, invocation };
}
function constants(profile) {
  const reader = profile.directReader, candidates = [];
  for (const st of profile.statements) {
    const fn = st.type === 'AstStatLocalFunction' ? st.func : null;
    if (!fn || fn.args.length !== 2) continue;
    const locals = collect(fn.body, n => n.type === 'AstStatLocal');
    const raw = locals.find(n => n.vars.length === 1 && unwrap(n.values[0])?.type === 'AstExprCall'
      && member(unwrap(n.values[0]).func, fn.args[0], 'constantRead') && local(unwrap(n.values[0]).args[0], fn.args[1]));
    if (!raw) continue;
    const decode = locals.find(n => n.vars.length === 1 && unwrap(n.values[0])?.type === 'AstExprCall'
      && key(unwrap(unwrap(n.values[0]).func)) === reader.readerBinding && local(unwrap(n.values[0]).args[0], raw.vars[0]));
    if (!decode) continue;
    const table = decode.vars[0], calls = collect(fn.body, n => n.type === 'AstExprCall');
    assert(calls.some(n => memberCall(n, table, 'byte', [])) && calls.some(n => memberCall(n, table, 'done', [])), 'Unlinked direct constant framing');
    const unpack = one(calls.filter(n => unwrap(n.func)?.type === 'AstExprIndexName' && unwrap(n.func).index === 'unpack' && unwrap(unwrap(n.func).expr)?.global === 'string'), 'constant double reader');
    assert.equal(unwrap(unpack.args[0])?.value, '<d'); assert(memberCall(unpack.args[1], table, 'bytes', [8]));
    assert(!collect(fn.body, n => ['AstStatFor', 'AstStatWhile', 'AstStatRepeat'].includes(n.type)).length, 'Transformed direct constants are unsupported');
    assert(!collect(fn.body, n => n.type === 'AstStatAssign').some(n => n.vars.some(v => local(v, raw.vars[0]) || local(v, table))), 'Mutable direct constant reader');
    const returned = one(collect(fn.body, n => n.type === 'AstStatReturn' && unwrap(n.list[0])?.type === 'AstExprCall'
      && unwrap(n.list[0]).func?.index === 'freeze' && unwrap(unwrap(n.list[0]).args[0])?.type === 'AstExprTable'), 'constant return');
    const resultTable = unwrap(unwrap(returned.list[0]).args[0]);
    const resultItem = one(resultTable.items.filter(it => unwrap(it.key)?.value === 'value'), 'constant value field'), result = unwrap(resultItem.value);
    assert.equal(result.type, 'AstExprLocal');
    const byteString = n => { n = unwrap(n); return memberCall(n, table, 'bytes') && n.args.length === 1 && memberCall(n.args[0], table, 'u', []); };
    const assignments = collect(fn.body, n => n.type === 'AstStatAssign').filter(n => n.vars.some(v => local(v, result)));
    assert(assignments.length >= 5 && assignments.every(n => {
      const e = unwrap(n.values[0]);
      return e?.type === 'AstExprConstantNil' || e?.type === 'AstExprConstantBool' || e === unpack || byteString(e)
        || e?.type === 'AstExprCall' && unwrap(e.func)?.global === 'tonumber' && e.args.length === 1 && byteString(e.args[0]);
    }), 'Unsupported direct constant value transform');
    candidates.push({ kind: 'unmasked' });
  }
  return one(candidates, 'unmasked constant reader');
}
module.exports = { stream, constants };
