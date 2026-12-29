'use strict';
 
 
 
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const config = require('../config');
const { MAX_INPUT_BYTES, getInputLimits } = require('./input-limits');

const PARSER = path.join(config.root, 'vendor', 'luau', process.platform === 'win32' ? 'luau-ast.exe' : 'luau-ast');
const MAX_INPUT = MAX_INPUT_BYTES;
const MAX_DECODED = 32 * 1024 * 1024;
const LIMIT = 1000000;
const MAX_REPORT_ITEMS = 25000;
const MOD = 4294967296;
const ROUTE = 'snowveil-v3.8-static-partial';
const QUALITY = Object.freeze({
  partial: true, sourceRecovered: false, protectedPayloadExecuted: false,
  inputCodeExecuted: false, status: 'partial-static-bootstrap-ir',
  limitation: 'Only the bootstrap VM is unpacked. Its instructions are not executed or lifted; the protected program and its VM remain unrecovered.',
});

function detect(source) {
  const text = Buffer.isBuffer(source) ? source.toString('latin1') : String(source || '');
  const head = text.slice(0, 8192);
  const bannerMatch = /This file was generated using SnowVeil\s+v?(\d+(?:\.\d+)*)(?![\d.])/i.exec(head);
  const supportedVersion = bannerMatch && ['3.8', '3.9', '4.0'].includes(bannerMatch[1]) ? bannerMatch[1] : null;
  const version = supportedVersion || '3.8';
  const banner = Boolean(supportedVersion);
  const structural = /['"]SVBG['"]/.test(text)
    && /string\.pack\s*\(\s*['"]>I4['"]/.test(text)
    && /\btable\.freeze\s*\(/.test(text)
    && /\bbuffer\.readu32\b/.test(text)
    && /\bdebug\.info\b/.test(text);
  if ((bannerMatch && !supportedVersion) || (!banner && !structural)) return null;
  const route = `snowveil-v${version}-static-partial`;
  return { name: `snowveil_v${version.replace('.', '_')}_static`, label: `SnowVeil v${version} (partial static bootstrap)`,
    version, route, supported: true, confidence: banner ? 1 : 0.98, partial: true };
}

function fail(message) { throw new Error(message); }
function check(condition, message) { if (!condition) fail(message); }
function unwrap(n) { while (n?.type === 'AstExprGroup') n = n.expr; return n; }
function key(n) {
  n = unwrap(n);
  return n?.type === 'AstExprLocal' ? n.local.location : n?.type === 'AstLocal' ? n.location : null;
}
function same(a, b) { return key(a) !== null && key(a) === key(b); }
function member(n, object, name) {
  n = unwrap(n);
  return n?.type === 'AstExprIndexName' && n.index === name
    && unwrap(n.expr)?.type === 'AstExprGlobal' && unwrap(n.expr).global === object;
}
function call(n, object, name) { n = unwrap(n); return n?.type === 'AstExprCall' && member(n.func, object, name); }
function walk(n, fn) {
  if (!n || typeof n !== 'object') return;
  if (n.type) fn(n);
  for (const [k, v] of Object.entries(n)) {
    if (['local', 'vars', 'args', 'name', 'attributes', 'generics', 'genericPacks'].includes(k) && n.type !== 'AstExprCall') continue;
    if (Array.isArray(v)) v.forEach(x => walk(x, fn)); else if (v && typeof v === 'object') walk(v, fn);
  }
}
 
function arithmetic(n, env = new Map()) {
  n = unwrap(n);
  if (n?.type === 'AstExprConstantNumber' || n?.type === 'AstExprConstantBool') return n.value;
  if (n?.type === 'AstExprLocal' && env.has(key(n))) return env.get(key(n));
  if (n?.type === 'AstExprUnary') {
    const v = arithmetic(n.expr, env);
    if (n.op === 'Minus' && typeof v === 'number') return -v;
    if (n.op === 'Not') return v === false || v === null;
  }
  if (n?.type === 'AstExprBinary') {
    const a = arithmetic(n.left, env), b = arithmetic(n.right, env);
    if (n.op === 'CompareEq') return a === b;
    if (n.op === 'CompareNe') return a !== b;
    if (n.op === 'And') return a === false || a === null ? a : b;
    if (n.op === 'Or') return a !== false && a !== null ? a : b;
    check(typeof a === 'number' && typeof b === 'number', 'non-numeric static expression');
    switch (n.op) {
      case 'Add': return a + b;
      case 'Sub': return a - b;
      case 'Mul': return a * b;
      case 'Div': return a / b;
      case 'FloorDiv': return Math.floor(a / b);
      case 'Mod': return a - Math.floor(a / b) * b;
      case 'Pow': return a ** b;
      case 'CompareLt': return a < b;
      case 'CompareLe': return a <= b;
      case 'CompareGt': return a > b;
      case 'CompareGe': return a >= b;
      default: break;
    }
  }
  fail('expression is not closed static arithmetic');
}
function numeric(n) { try { const v = arithmetic(n); return typeof v === 'number' ? v : null; } catch { return null; } }
function arithmeticShape(n) {
  n = unwrap(n);
  const value = numeric(n);
  if (value !== null) return `number:${value}`;
  if (n?.type === 'AstExprLocal') return `local:${key(n)}`;
  if (n?.type === 'AstExprBinary') return `${n.op}(${arithmeticShape(n.left)},${arithmeticShape(n.right)})`;
  if (n?.type === 'AstExprUnary') return `${n.op}(${arithmeticShape(n.expr)})`;
  fail('unsupported arithmetic shape');
}
function flatten(block) {
  const out = [];
  for (const st of block?.body || []) {
    if (st.type === 'AstStatBlock') out.push(...flatten(st));
    else if (st.type === 'AstStatIf') {
      let cond;
      try { cond = arithmetic(st.condition); } catch { out.push(st); continue; }
      const branch = cond === false || cond === null ? st.elsebody : st.thenbody;
      if (branch?.type === 'AstStatBlock') out.push(...flatten(branch));
      else if (branch) out.push(...flatten({ body: [branch] }));
    } else out.push(st);
  }
  return out;
}
function textValue(n) { n = unwrap(n); return n?.type === 'AstExprConstantString' ? n.value : null; }
function staticString(n) {
  n = unwrap(n);
  if (n?.type === 'AstExprConstantString') return n.value;
  if (n?.type === 'AstExprBinary' && n.op === 'Concat') {
    const left = staticString(n.left), right = staticString(n.right);
    return left === null || right === null ? null : left + right;
  }
  return null;
}
function literal(n) {
  n = unwrap(n);
  if (n?.type === 'AstExprTable') {
    if (n.items.every(it => it.kind === 'item')) return n.items.map(it => literal(it.value));
    const out = Object.create(null);
    for (const it of n.items) {
      check(it.kind === 'general', 'unsupported literal table field');
      const k = numeric(it.key);
      check(Number.isSafeInteger(k) && !Object.hasOwn(out, k), 'invalid or duplicate literal key');
      out[k] = literal(it.value);
    }
    return out;
  }
  if (call(n, 'table', 'freeze') && n.args.length === 1) return literal(n.args[0]);
  if (textValue(n) !== null) return textValue(n);
  return arithmetic(n);
}
function stringChunks(n) {
  n = unwrap(n);
  if (textValue(n) !== null) return [textValue(n)];
  if (!call(n, 'table', 'concat') || n.args.length !== 1) return null;
  const t = unwrap(n.args[0]);
  if (t?.type !== 'AstExprTable' || !t.items.length || !t.items.every(it => it.kind === 'item' && textValue(it.value) !== null)) return null;
  return t.items.map(it => textValue(it.value));
}
function xorStep(st, variable) {
  if (st.type !== 'AstStatAssign' || st.vars.length !== 1 || !same(st.vars[0], variable)) return null;
  const v = unwrap(st.values[0]);
  if (!call(v, 'bit32', 'bxor') || v.args.length !== 2 || !same(v.args[0], variable)) return null;
  const shift = unwrap(v.args[1]);
  if (shift?.type !== 'AstExprCall' || (!member(shift.func, 'bit32', 'lshift') && !member(shift.func, 'bit32', 'rshift'))
    || shift.args.length !== 2 || !same(shift.args[0], variable)) return null;
  const amount = numeric(shift.args[1]);
  check(Number.isInteger(amount) && amount > 0 && amount < 32, 'invalid xorshift parameter');
  return { direction: member(shift.func, 'bit32', 'lshift') ? 'left' : 'right', amount };
}

function extractStreamProfile(ast) {
  const candidates = [];
  const inspect = fn => {
    if (fn.type !== 'AstExprFunction') return;
    const statements = flatten(fn.body);
    for (let i = 0; i < statements.length; i++) {
      const st = statements[i];
      if (st.type !== 'AstStatLocal' || st.vars.length !== 1 || st.values.length !== 1) continue;
      const chunks = stringChunks(st.values[0]);
      if (!chunks || chunks.join('').length < 100) continue;
      const rest = statements.slice(i + 1, i + 12);
      const alphabetSt = rest.find(s => s.type === 'AstStatLocal' && s.values.length === 1 && textValue(s.values[0])?.length === 85);
      if (!alphabetSt) continue;
      const alphabet = textValue(alphabetSt.values[0]);
      const alphabetLoop = rest.find(s => s.type === 'AstStatFor' && numeric(s.from) === 1
        && (numeric(s.to) === 85 || (unwrap(s.to)?.type === 'AstExprUnary' && same(unwrap(s.to).expr, alphabetSt.vars[0])))
        && flatten(s.body).some(b => {
          const dest = unwrap(b.vars?.[0]), byte = unwrap(dest?.index);
          return b.type === 'AstStatAssign' && dest?.type === 'AstExprIndexExpr' && call(byte, 'string', 'byte')
            && byte.args.length === 2 && same(byte.args[0], alphabetSt.vars[0]) && same(byte.args[1], s.var);
        }));
      if (!alphabetLoop) continue;
      const mapAssignment = flatten(alphabetLoop.body).find(b => b.type === 'AstStatAssign');
      const mapVariable = unwrap(mapAssignment.vars[0]).expr;
      const mapValue = unwrap(mapAssignment.values[0]);
      if (mapValue?.op !== 'Sub' || !same(mapValue.left, alphabetLoop.var) || numeric(mapValue.right) !== 1) continue;
      const forSt = rest.find(s => s.type === 'AstStatFor' && numeric(s.from) === 1 && numeric(s.step) === 5);
      if (!forSt) continue;
      const body = flatten(forSt.body);
      const seedSt = rest.find(s => s.type === 'AstStatLocal' && s.vars.length === 1 && numeric(s.values[0]) !== null
        && body.some(b => xorStep(b, s.vars[0])));
      if (!seedSt) continue;
      const steps = body.map(b => xorStep(b, seedSt.vars[0])).filter(Boolean);
      if (steps.length !== 3 || steps.map(s => s.direction).join() !== 'left,right,left') continue;
      const packSt = body.find(s => s.type === 'AstStatAssign' && call(s.values[0], 'string', 'pack'));
       if (!packSt || staticString(unwrap(packSt.values[0]).args[0]) !== '>I4') continue;
      const packed = unwrap(unwrap(packSt.values[0]).args[1]);
      if (!call(packed, 'bit32', 'bxor') || packed.args.length !== 2 || !same(packed.args[1], seedSt.vars[0])) continue;
       
       
      const accumulate = body.find(s => s.type === 'AstStatFor' && numeric(s.from) === 0 && numeric(s.to) === 4);
      const add = flatten(accumulate?.body).find(s => s.type === 'AstStatAssign' && same(s.vars[0], packed.args[0]));
      const sum = unwrap(add?.values[0]), mul = unwrap(sum?.left), digit = unwrap(sum?.right);
      const byte = unwrap(digit?.index);
      const bytePosition = unwrap(byte?.args?.[1]);
      if (!accumulate || sum?.type !== 'AstExprBinary' || sum.op !== 'Add' || mul?.op !== 'Mul'
        || numeric(mul.right) !== 85 || !same(mul.left, packed.args[0]) || digit?.type !== 'AstExprIndexExpr'
        || !same(digit.expr, mapVariable) || !call(byte, 'string', 'byte') || !same(byte.args[0], st.vars[0])
        || bytePosition?.op !== 'Add' || !same(bytePosition.left, forSt.var) || !same(bytePosition.right, accumulate.var)) continue;
      const len = unwrap(forSt.to);
      if (len?.type !== 'AstExprUnary' || len.op !== 'Len' || !same(len.expr, st.vars[0])) continue;
      const trimSt = rest.find(s => s.type === 'AstStatLocal' && call(s.values[0], 'string', 'sub'));
      if (!trimSt) continue;
      const trim = unwrap(trimSt.values[0]), compressedLength = numeric(trim.args[2]);
      check(trim.args.length === 3 && numeric(trim.args[1]) === 1 && call(trim.args[0], 'table', 'concat'), 'unsupported bootstrap stream trim');
      check(same(unwrap(trim.args[0]).args[0], unwrap(packSt.vars[0]).expr), 'unlinked bootstrap stream output');
      check(new Set(alphabet).size === 85 && /^[\x21-\x7e]+$/.test(alphabet), 'invalid bootstrap alphabet');
      check(Number.isSafeInteger(compressedLength) && compressedLength > 0 && compressedLength <= MAX_DECODED, 'invalid compressed bootstrap length');
      const seed = numeric(seedSt.values[0]);
      check(Number.isInteger(seed) && seed >= 0 && seed < MOD, 'invalid bootstrap seed');
       
       
       const lz = statements.slice(statements.indexOf(trimSt) + 1).find(s => s.type === 'AstStatWhile');
        let lzProfile;
        if (!lz && fn.rootStream) {
          const profile = { fn, statements, chunks, alphabet, seed, steps, compressedLength, lzProfile: null,
            decodedPrefix: { start: st, end: trimSt } };
          profile.directReader = require('./snowveil-direct-format').stream(profile, trimSt.vars[0]);
          candidates.push(profile); continue;
        }
       try { lzProfile = require('./snowveil-lz').recognize(lz, trimSt.vars[0], statements.slice(statements.indexOf(trimSt) + 1, statements.indexOf(lz)), { arithmetic }); }
       catch (error) { fail(`unsupported bootstrap LZ form: ${error.message}`); }
       candidates.push({ fn, statements, chunks, alphabet, seed, steps, compressedLength, lzProfile });
    }
  };
  walk(ast, inspect);
  inspect({ type: 'AstExprFunction', body: ast, rootStream: true, args: [], location: ast.location });
  check(candidates.length === 1, `expected one supported bootstrap stream, found ${candidates.length}`);
  return candidates[0];
}

function extractMask(profile) {
  if (profile.directReader) {
    check(profile.directReader.format === 'SVBG', 'SVCP root stream requires the authenticated payload path');
    try { return require('./snowveil-direct-format').constants(profile); } catch { }
  }
  const candidates = [], diagnostics = [];
  walk(profile.fn.body, n => {
    if (n.type !== 'AstStatFunction' || n.func.args.length !== 2) return;
    const fn = n.func, sts = flatten(fn.body);
    const first = sts.find(s => s.type === 'AstStatLocal' && s.values.length === 1 && unwrap(s.values[0])?.type === 'AstExprCall');
    if (!first) return;
    const read = unwrap(first.values[0]), callee = unwrap(read.func);
    if (callee?.type !== 'AstExprIndexName' || !same(callee.expr, fn.args[0]) || read.args.length !== 1 || !same(read.args[0], fn.args[1])) return;
    const bytes = sts.find(s => s.type === 'AstStatLocal' && s.vars.length === 4 && unwrap(s.values[0])?.type === 'AstExprCall');
    if (!bytes) return;
    const byteCall = unwrap(bytes.values[0]), container = unwrap(byteCall.args[0]);
    if (byteCall.args.length !== 3 || numeric(byteCall.args[1]) !== 1 || numeric(byteCall.args[2]) !== 4
      || container?.type !== 'AstExprIndexName' || !same(container.expr, fn.args[0])) return;
    const loop = sts.find(s => s.type === 'AstStatFor' && numeric(s.from) === 1 && numeric(s.step) === 8);
    if (!loop) return;
    const length = sts.find(s => s.type === 'AstStatLocal' && s.vars.length === 1 && unwrap(s.values[0])?.type === 'AstExprUnary'
      && unwrap(s.values[0]).op === 'Len' && same(unwrap(s.values[0]).expr, first.vars[0]));
    if (!length || !same(loop.to, length.vars[0])) return;
    const seedSt = sts.slice(sts.indexOf(bytes) + 1, sts.indexOf(loop)).find(s => s.type === 'AstStatLocal'
      && s.vars.length === 1 && unwrap(s.values[0])?.type === 'AstExprBinary');
    if (!seedSt) return;
    const seedVariable = seedSt.vars[0], loopSts = flatten(loop.body);
    const recurrence = loopSts.filter(s => s.type === 'AstStatAssign' && s.vars.length === 1 && same(s.vars[0], seedVariable));
    if (recurrence.length !== 8) return;
    const env = new Map(bytes.vars.map(v => [key(v), 0]));
    env.set(key(fn.args[1]), 0);
    try {
      const seed = arithmetic(seedSt.values[0], env);
      check(Number.isInteger(seed) && seed >= 0 && seed < MOD, 'invalid constant mask seed');
      const expr = recurrence[0].values[0];
      check(recurrence.every(r => arithmeticShape(r.values[0]) === arithmeticShape(expr)), 'inconsistent constant mask expression');
      for (const value of [0, 1, 65535, MOD - 1]) {
        const e = new Map([[key(seedVariable), value]]), next = arithmetic(expr, e);
        check(Number.isInteger(next) && next >= 0 && next < MOD, 'invalid constant mask recurrence');
        check(recurrence.every(r => arithmetic(r.values[0], e) === next), 'inconsistent constant mask recurrence');
      }
      const divisors = [];
      walk(loop.body, x => {
        if (x.type === 'AstExprBinary' && x.op === 'FloorDiv' && same(x.left, seedVariable)) divisors.push(numeric(x.right));
      });
      check(divisors.length === 8 && divisors.every(d => d === divisors[0]) && [256, 65536, 16777216].includes(divisors[0]), 'unsupported constant mask byte extraction');
      const byteRead = loopSts.find(s => s.type === 'AstStatLocal' && s.vars.length === 8 && unwrap(s.values[0])?.type === 'AstExprCall');
      const readCall = unwrap(byteRead?.values[0]);
      check(byteRead && readCall.args.length === 3 && same(readCall.args[0], first.vars[0]) && same(readCall.args[1], loop.var), 'unsupported mask byte reader');
      const lastByte = unwrap(readCall.args[2]);
      check(lastByte?.op === 'Add' && same(lastByte.left, loop.var) && numeric(lastByte.right) === 7, 'unsupported mask byte reader span');
      const writes = loopSts.filter(s => s.type === 'AstStatAssign' && unwrap(s.vars[0])?.type === 'AstExprIndexExpr');
      check(writes.length === 8, 'unsupported mask output writes');
      for (let i = 0; i < 8; i++) {
        const dest = unwrap(writes[i].vars[0]), pos = unwrap(dest.index), mod = unwrap(writes[i].values[0]);
        const sub = unwrap(mod?.left), source = unwrap(sub?.left), shift = unwrap(sub?.right);
        check(pos?.op === 'Add' && same(pos.left, loop.var) && numeric(pos.right) === i
          && mod?.op === 'Mod' && numeric(mod.right) === 256 && sub?.op === 'Sub'
          && source?.op === 'Or' && same(source.left, byteRead.vars[i]) && numeric(source.right) === 0
          && shift?.op === 'FloorDiv' && same(shift.left, seedVariable) && numeric(shift.right) === divisors[0], 'unsupported constant mask byte operation');
        check(i === 0 || same(dest.expr, unwrap(writes[0].vars[0]).expr), 'inconsistent mask destination');
      }
      candidates.push({ seed: seedSt.values[0], bytes: bytes.vars, index: fn.args[1], state: seedVariable,
        recurrence: expr, divisor: divisors[0], field: container.index });
    } catch (error) { diagnostics.push(String(error.message).slice(0, 150)); }
  });
  check(candidates.length === 1, `expected one static constant mask, found ${candidates.length}${diagnostics.length ? ': ' + diagnostics.slice(0, 3).join('; ') : ''}`);
  return candidates[0];
}

function extractSelectors(profile) {
  let recipes, terminators;
  const arrays = [];
  const freezeAliases = new Set();
  for (const st of profile.statements) {
    if (st.type !== 'AstStatLocal' || st.vars.length !== 1 || !call(st.values[0], 'table', 'freeze')) continue;
    const table = unwrap(unwrap(st.values[0]).args[0]);
    for (const item of table?.items || []) {
      if (item.kind === 'record' && member(item.value, 'table', 'freeze')) freezeAliases.add(`${key(st.vars[0])}#${item.key.value}`);
    }
  }
  for (const st of profile.statements) {
    if (st.type !== 'AstStatLocal' || st.values.length !== 1) continue;
    let value;
    try {
      let expr = unwrap(st.values[0]);
      const callee = unwrap(expr?.func);
      if (expr?.type === 'AstExprCall' && expr.args.length === 1 && callee?.type === 'AstExprIndexName'
        && freezeAliases.has(`${key(callee.expr)}#${callee.index}`)) expr = expr.args[0];
      value = literal(expr);
    } catch { continue; }
    if (Array.isArray(value)) { if (value.length > 2 && value.every(Number.isInteger)) arrays.push(value); continue; }
    if (!value || typeof value !== 'object') continue;
    const all = Object.values(value);
    if (all.length < 2) continue;
    if (all.every(v => Array.isArray(v) && v.length && v.every(r => Array.isArray(r) && r.length === 5
      && Number.isInteger(r[0]) && r[0] >= 0 && Number.isInteger(r[1]) && r[1] >= 0
      && (r[2] === false || Array.isArray(r[2])) && [-1, 0, 1, 2].includes(r[3]) && typeof r[4] === 'boolean'))) {
      check(!recipes, 'ambiguous bootstrap recipes'); recipes = value;
    } else if (all.every(v => Array.isArray(v) && v.length === 2 && v.every(x => Number.isInteger(x) && x >= 0 && x <= 8))) {
      check(!terminators, 'ambiguous bootstrap terminators'); terminators = value;
    }
  }
  check(recipes && terminators, 'bootstrap selector schemas not found');
  function order(table) {
    const keys = Object.keys(table).map(Number);
    const matching = arrays.filter(a => a.length === keys.length && new Set(a).size === a.length && a.every(x => Object.hasOwn(table, x)));
    check(matching.length === 1, 'bootstrap selector order is ambiguous');
    return matching[0];
  }
  return { recipes, terminators, selectors: order(recipes), tails: order(terminators) };
}

function xorshift(value, steps) {
  for (const s of steps) value ^= s.direction === 'left' ? value << s.amount : value >>> s.amount;
  return value >>> 0;
}
function base85(encoded, alphabet) {
  check(typeof encoded === 'string' && encoded.length > 0 && encoded.length % 5 === 0, 'invalid base85 length');
  check(encoded.length / 5 * 4 <= MAX_DECODED, 'base85 stream exceeds resource limit');
  const map = new Map([...alphabet].map((c, i) => [c, i])), output = Buffer.alloc(encoded.length / 5 * 4);
  for (let i = 0; i < encoded.length; i += 5) {
    let value = 0;
    for (let j = 0; j < 5; j++) {
      const digit = map.get(encoded[i + j]);
      check(digit !== undefined, `invalid base85 character at ${i + j}`);
      value = value * 85 + digit;
    }
    check(value < MOD, `base85 word overflow at ${i}`);
    output.writeUInt32BE(value, i / 5 * 4);
  }
  return output;
}
function decompress(bytes, profile = { flagBits: 8, literalWhenSet: true, distanceMask: 15, distanceShift: 8, distanceBase: 1, lengthShift: 4, lengthBase: 3 }) {
  const output = Buffer.alloc(MAX_DECODED);
  let p = 0, n = 0;
  while (p < bytes.length) {
    const flags = bytes[p++];
    check(p < bytes.length, 'truncated LZ flag group');
     for (let bit = 0; bit < profile.flagBits && p < bytes.length; bit++) {
       if (Boolean(flags & (1 << bit)) === profile.literalWhenSet) {
        check(n < MAX_DECODED, 'decompressed stream exceeds resource limit');
        output[n++] = bytes[p++];
      } else {
        check(p + 2 <= bytes.length, 'truncated LZ back-reference');
         const lo = bytes[p++], hi = bytes[p++], distance = (lo | ((hi & profile.distanceMask) << profile.distanceShift)) + profile.distanceBase, length = (hi >>> profile.lengthShift) + profile.lengthBase;
         check(distance > 0 && distance <= n, 'invalid LZ back-reference');
        check(n + length <= MAX_DECODED, 'decompressed stream exceeds resource limit');
        for (let j = 0; j < length; j++, n++) output[n] = output[n - distance];
      }
    }
  }
  return Buffer.from(output.subarray(0, n));
}
function adler32(bytes) {
  let a = 1, b = 0;
  for (const value of bytes) { a = (a + value) % 65521; b = (b + a) % 65521; }
  return (b * 65536 + a) >>> 0;
}
function reader(bytes) {
  let p = 0;
  return {
    byte() { check(p < bytes.length, 'truncated bootstrap data'); return bytes[p++]; },
    bytes(n) { check(Number.isSafeInteger(n) && n >= 0 && n <= bytes.length - p, 'invalid bootstrap data length'); const out = bytes.subarray(p, p + n); p += n; return out; },
    u() {
      let value = 0, multiplier = 1;
      for (let i = 0; i < 8; i++) {
        const b = this.byte(); value += (b % 128) * multiplier;
        check(Number.isSafeInteger(value), 'bootstrap varint exceeds integer precision');
        if (b < 128) { check(i === 0 || b !== 0, 'non-canonical bootstrap varint'); return value; }
        multiplier *= 128;
      }
      fail('bootstrap varint is too long');
    },
    count() { const n = this.u(); check(n <= LIMIT && n <= bytes.length - p, 'bootstrap count exceeds resource limit'); return n; },
    s() { const v = this.u(); return v % 2 ? -(v + 1) / 2 : v / 2; },
    u32() { return this.bytes(4).readUInt32LE(); },
    end() { check(p === bytes.length, `trailing bootstrap data (${bytes.length - p} bytes)`); },
  };
}

function unsealConstants(bytes, id, mask) {
  check(bytes.length >= 72, 'truncated authenticated constant container');
  const count = bytes.readUInt32LE(4), size = bytes.readUInt32LE(8);
  check(bytes.readUInt32LE(0) === id && bytes.readUInt32LE(12) === 1024, 'invalid constant container header');
  check(count <= LIMIT && size <= MAX_DECODED, 'constant container exceeds resource limit');
  const header = 56 + count * 8, pages = Math.ceil(size / 1024), start = header + 16 + pages * 16;
  check(start + size === bytes.length, 'invalid constant container size');
  const keyBytes = bytes.subarray(16, 48), prefix = bytes.subarray(48, 56);
  function decrypt(ciphertext, tag, counter, aad) {
    const nonce = Buffer.alloc(12); prefix.copy(nonce); nonce.writeUInt32LE(counter, 8);
    const dec = crypto.createDecipheriv('chacha20-poly1305', keyBytes, nonce, { authTagLength: 16 });
    dec.setAAD(aad, { plaintextLength: ciphertext.length }); dec.setAuthTag(tag);
    try { return Buffer.concat([dec.update(ciphertext), dec.final()]); } catch { fail(`constant authentication failed in bootstrap prototype ${id}`); }
  }
  const headerTag = bytes.subarray(header, header + 16);
  decrypt(Buffer.alloc(0), headerTag, 0, Buffer.concat([Buffer.from('H1\0'), bytes.subarray(0, 16), bytes.subarray(56, header)]));
  const output = [];
  for (let page = 0; page < pages; page++) {
    const length = Math.min(1024, size - page * 1024), extra = Buffer.alloc(8);
    extra.writeUInt32LE(page); extra.writeUInt32LE(length, 4);
    output.push(decrypt(bytes.subarray(start + page * 1024, start + page * 1024 + length),
      bytes.subarray(header + 16 + page * 16, header + 32 + page * 16), page + 1,
      Buffer.concat([Buffer.from('P1\0'), headerTag, extra])));
  }
  const plain = Buffer.concat(output), values = [], fingerprints = [];
  let end = 0;
  for (let index = 0; index < count; index++) {
    const offset = bytes.readUInt32LE(56 + index * 8), length = bytes.readUInt32LE(60 + index * 8);
    check(offset === end && length > 0 && length <= size - offset, 'invalid constant directory');
    end += length;
    const data = Buffer.from(plain.subarray(offset, end));
    fingerprints.push(adler32(data));
    if (mask.kind !== 'unmasked') {
      const env = new Map(mask.bytes.map((v, i) => [key(v), (id >>> (i * 8)) & 255]));
      env.set(key(mask.index), index);
      let state = arithmetic(mask.seed, env);
      check(Number.isInteger(state) && state >= 0 && state < MOD, 'invalid constant seed value');
      for (let j = 0; j < data.length; j++) {
        state = arithmetic(mask.recurrence, new Map([[key(mask.state), state]]));
        data[j] = ((data[j] - Math.floor(state / mask.divisor)) % 256 + 256) % 256;
      }
    }
    const r = reader(data), tag = r.byte();
    let value, type;
    if (tag === 0) { type = 'nil'; value = null; }
    else if (tag === 1 || tag === 2) { type = 'boolean'; value = tag === 2; }
    else if (tag === 4) { type = 'number'; value = r.bytes(8).readDoubleLE(); }
    else if ([3, 5, 6].includes(tag)) {
      const b = r.bytes(r.u());
      if (tag === 3) {
        const s = b.toString('latin1');
        check(/^[+-]?(?:(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|0[xX][\da-fA-F]+)$/.test(s), 'unsupported numeric constant spelling');
        type = 'number'; value = /^[+-]?0[xX]/.test(s) ? (s[0] === '-' ? -1 : 1) * Number(s.replace(/^[+-]/, '')) : Number(s);
        check(!Number.isNaN(value), 'invalid numeric constant');
      }
      else { type = 'string'; value = b.toString('latin1'); }
    } else fail(`unsupported constant tag ${tag} in bootstrap prototype ${id}`);
    r.end();
     
    if (type === 'number' && (!Number.isFinite(value) || Object.is(value, -0))) value = String(Object.is(value, -0) ? '-0' : value);
    values.push({ type, value });
  }
  check(end === size, 'constant directory does not cover authenticated data');
  Object.defineProperty(values, 'fingerprints', { value: fingerprints });
  return values;
}

function shuffled(schema, seed) {
  check(Number.isInteger(seed) && seed > 0 && seed < 2147483647, 'invalid bootstrap selector shuffle seed');
  function shuffle(values) {
    const out = [...values];
    for (let i = out.length; i >= 2; i--) {
      seed = seed * 48271 % 2147483647;
      const j = seed % i;
      [out[i - 1], out[j]] = [out[j], out[i - 1]];
    }
    return out;
  }
  return { selectors: shuffle(schema.selectors), tails: shuffle(schema.tails) };
}

function decodeBlock(bytes, proto, schema, tokens) {
  const r = reader(bytes);
  let order = proto.operandOrder, mapping = proto.mapping;
  if (proto.mode === 3) { mapping = shuffled(schema, r.u32()); order = r.byte(); check(order <= 1, 'invalid block operand order'); }
  const depCount = r.u(); check(depCount <= 2, 'invalid bootstrap dependency count');
  const dependencies = [];
  for (let i = 0; i < depCount * 6; i++) { const v = r.u(); check(v < MOD, 'invalid bootstrap dependency value'); dependencies.push(v); }
  const scratchBound = r.u(), count = r.count(), produced = new Set(), instructions = [];
  check(scratchBound <= LIMIT && count <= MAX_REPORT_ITEMS, 'bootstrap block exceeds resource limit');
  function input(kind) {
    check(Number.isInteger(kind) && kind >= 1 && kind <= 7, 'invalid bootstrap operand kind');
    const value = kind === 5 || kind === 6 ? r.s() : kind === 7 ? 0 : r.u();
    check(kind !== 1 || (value >= 1 && value <= scratchBound && produced.has(value)), 'unbound bootstrap scratch operand');
    check(kind !== 2 || value < proto.stack, 'bootstrap register operand out of range');
    check(kind !== 3 || value < proto.captures.length, 'bootstrap capture operand out of range');
    check(kind !== 4 || value < proto.constants.length, 'bootstrap constant operand out of range');
    return { kind: ['scratch', 'register', 'capture', 'constant', 'integer', 'boolean', 'nil'][kind - 1], value };
  }
  for (let index = 0; index < count; index++) {
    const selector = mapping.selectors[r.byte() - 1], recipes = schema.recipes[selector];
    check(recipes, 'invalid bootstrap instruction selector');
    const expanded = [];
    for (const spec of recipes) {
      const scratch = r.u(); check(scratch <= scratchBound, 'bootstrap scratch destination out of range');
      const kind = spec[3] === -1 ? r.byte() : spec[3];
      check(kind <= 2, 'invalid bootstrap result kind');
      const destination = kind === 0 ? null : { kind: kind === 1 ? 'register' : 'capture', index: r.u() };
      check(!destination || (scratch === 0 && destination.index < (kind === 1 ? proto.stack : proto.captures.length)), 'bootstrap destination out of range');
      const operands = [], immediates = [];
      function operandsRead() { for (let i = 0; i < spec[0]; i++) operands.push(input(spec[2] === false ? r.byte() : spec[2][i])); }
      function immediatesRead() { for (let i = 0; i < spec[1]; i++) immediates.push(r.s()); }
      if (order === 0) { operandsRead(); immediatesRead(); } else { immediatesRead(); operandsRead(); }
      check(!spec[4] || (immediates[0] >= 0 && immediates[0] < proto.constants.length), 'bootstrap immediate constant out of range');
      if (scratch) produced.add(scratch);
      expanded.push({ scratch, destination, operands, immediates });
    }
    instructions.push({ selector, recipes: expanded });
  }
  const selector = mapping.tails[r.byte() - 1], tail = schema.terminators[selector];
  check(tail, 'invalid bootstrap terminator selector');
  const operands = [], immediates = [];
  function operandsRead() { for (let i = 0; i < tail[0]; i++) operands.push(input(1)); }
  function immediatesRead() { for (let i = 0; i < tail[1]; i++) immediates.push(r.s()); }
  if (order === 0) { operandsRead(); immediatesRead(); } else { immediatesRead(); operandsRead(); }
  const next = r.u(), target = r.u();
  check((next === 0 || tokens.has(next)) && (target === 0 || tokens.has(target)), 'bootstrap control-flow token out of range');
  r.end();
  return { dependencies, scratchBound, instructions, terminator: { selector, operands, immediates, next, target } };
}

function decodePrototypes(stream, schema, mask) {
  const r = reader(stream);
  check(r.bytes(4).toString('ascii') === 'SVBG' && r.byte() === 28 && r.byte() === 10, 'unsupported SnowVeil bootstrap format (expected SVBG 28/10)');
  const defaultOrder = r.byte(); check(defaultOrder <= 1 && r.byte() === 1, 'unsupported bootstrap header flags');
  const entry = r.u(), count = r.count(); check(count > 0 && entry < count, 'invalid bootstrap entry prototype');
  const records = [], checksums = [];
  for (let i = 0; i < count; i++) {
    const encrypted = r.byte(); check(encrypted === 0, 'encrypted bootstrap prototype records are not supported by this static path');
    const length = r.u(), checksum = r.u32(), bytes = r.bytes(length);
    check(adler32(bytes) === checksum, `bootstrap checksum mismatch in prototype ${i}`);
    records.push(bytes); checksums.push(checksum);
  }
  r.end();
  let instructionCount = 0, recipeCount = 0, blockCount = 0, constantCount = 0;
  const prototypes = records.map((bytes, id) => {
    const p = reader(bytes), mode = p.byte(); check(mode <= 3, 'unsupported bootstrap prototype mode');
    let seed, operandOrder = defaultOrder, mapping = schema;
    if (mode === 1 || mode === 2) { seed = p.u32(); mapping = shuffled(schema, seed); if (mode === 2) { operandOrder = p.byte(); check(operandOrder <= 1, 'invalid prototype operand order'); } }
    const debug = p.byte(); check(debug <= 1, 'invalid bootstrap prototype debug flag');
    if (debug) p.s();
    const args = p.u(), stack = p.u(), entryToken = p.u(), flags = p.u(), auxiliaryValue = p.u();
    check(stack <= LIMIT && args <= stack && entryToken > 0, 'invalid bootstrap prototype bounds');
    const execution = p.byte(), reserved = p.byte(); check(execution <= 1 && (mask.kind === 'unmasked' ? reserved <= 1 : reserved === 0), 'unsupported bootstrap execution profile');
    const skip = p.u(); if (skip > 0) p.bytes(skip - 1);
    const countConstants = p.u(); check(countConstants <= LIMIT, 'bootstrap constant count exceeds limit');
    const constants = countConstants ? unsealConstants(p.bytes(p.u()), id, mask) : [];
    check(constants.length === countConstants, 'bootstrap constant count mismatch'); constantCount += constants.length;
    check(constantCount <= MAX_REPORT_ITEMS, 'bootstrap constant report exceeds resource limit');
    const captures = [];
    for (let i = p.count(); i > 0; i--) {
      const slot = p.s(), kind = p.byte(), index = p.u(); check(kind <= 1, 'invalid bootstrap capture kind');
      captures.push({ slot, kind: kind === 0 ? 'register' : 'capture', index });
    }
    const locals = []; for (let i = p.count(); i > 0; i--) { const slot = p.u(); check(slot < stack, 'bootstrap local out of range'); locals.push(slot); }
    const blocks = [], tokens = new Set();
    for (let i = p.count(); i > 0; i--) {
      const token = p.u(), length = p.u(); check(token > 0 && !tokens.has(token), 'duplicate or zero bootstrap block token');
      tokens.add(token); blocks.push({ token, bytes: p.bytes(length) });
    }
    p.end(); check(tokens.has(entryToken), 'bootstrap entry block not found');
    const proto = { id, mode, seed, operandOrder, args, stack, entry: entryToken, flags, auxiliaryValue, execution, residency: reserved, constants, captures, locals, mapping };
    proto.recordAuthentication = { adler32: checksums[id], verified: true };
    if (mask.kind === 'unmasked') {
      proto.constantFingerprints = constants.fingerprints || [];
      proto.constantAuthentication = { algorithm: 'ChaCha20-Poly1305', headerAndAllPagesVerified: constants.length > 0, absent: constants.length === 0, records: constants.length };
    } else {
      proto.constantAuthentication = { algorithm: 'ChaCha20-Poly1305', headerAndAllPagesVerified: constants.length > 0, absent: constants.length === 0, records: constants.length, masked: true };
    }
    const decoded = blocks.map(block => {
      const result = decodeBlock(block.bytes, proto, schema, tokens);
      blockCount++; instructionCount += result.instructions.length;
      recipeCount += result.instructions.reduce((n, ins) => n + ins.recipes.length, 0);
      check(recipeCount + blockCount + constantCount <= MAX_REPORT_ITEMS, 'bootstrap IR report exceeds resource limit');
      return { token: block.token, ...result };
    });
    delete proto.mapping;
    return { ...proto, blocks: decoded };
  });
  return { entry, defaultOperandOrder: defaultOrder, prototypes,
    stats: { prototypes: count, constants: constantCount, blocks: blockCount, instructions: instructionCount, recipes: recipeCount } };
}

function decodeStream(profile) {
  const packed = base85(profile.chunks.join(''), profile.alphabet);
  check(profile.compressedLength <= packed.length && packed.length - profile.compressedLength < 4, 'bootstrap compressed length/padding mismatch');
  let state = profile.seed;
  for (let offset = 0; offset < packed.length; offset += 4) {
    state = xorshift(state, profile.steps);
    packed.writeUInt32BE((packed.readUInt32BE(offset) ^ state) >>> 0, offset);
  }
  check(packed.subarray(profile.compressedLength).every(v => v === 0), 'nonzero bootstrap stream padding');
  return profile.directReader ? packed.subarray(0, profile.compressedLength) : decompress(packed.subarray(0, profile.compressedLength), profile.lzProfile);
}
function unpack(ast, bytes) {
  const profile = extractStreamProfile(ast), mask = extractMask(profile), schema = extractSelectors(profile);
  const stream = decodeStream(profile);
  const bootstrap = decodePrototypes(stream, schema, mask);
  const report = { format: 'snowveil-static-bootstrap-ir-v1', quality: QUALITY,
    input: { bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') },
     profile: { format: 'SVBG', version: 28, revision: 10, seed: profile.seed, xorshift: profile.steps, lz: profile.lzProfile,
      compressedBytes: profile.compressedLength, decodedBytes: stream.length,
       decodedSha256: crypto.createHash('sha256').update(stream).digest('hex'), constantMaskDivisor: mask.divisor ?? null,
       constantEncoding: mask.kind === 'unmasked' ? 'authenticated-unmasked' : 'authenticated-masked', directRootStream: !!profile.directReader },
    selectorSchema: schema, bootstrap };
  return report;
}
function transform(ast, bytes) {
  const report = unpack(ast, bytes), bootstrap = report.bootstrap;
  const output = JSON.stringify(report, null, 2) + '\n';
  check(Buffer.byteLength(output) <= 24 * 1024 * 1024, 'static report exceeds output resource limit');
  return { output, report: { quality: QUALITY, profile: report.profile, stats: bootstrap.stats }, stats: bootstrap.stats };
}
function parse(file, timeoutMs) {
  return new Promise((resolve, reject) => execFile(PARSER, [file], { timeout: timeoutMs, maxBuffer: 96 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
    if (error) { reject(new Error(`Luau parser failed: ${String(stderr || error.message).slice(0, 400)}`)); return; }
    try { const result = JSON.parse(stdout); check(result.root && !result.errors?.length, 'invalid Luau syntax'); resolve(result.root); } catch (e) { reject(e); }
  }));
}
async function run(source, options = {}) {
  const started = Date.now(), found = detect(source);
  const base = { detected: found?.label, route: found?.route || ROUTE, ...QUALITY, artifactKind: 'bootstrap-ir', outputExtension: '.json' };
  let dir;
  try {
    check(found, 'no supported SnowVeil v3.8/v3.9 bootstrap signature detected');
    const bytes = Buffer.isBuffer(source) ? source : Buffer.from(String(source || ''), options.encoding || 'utf8');
    check(bytes.length > 0 && bytes.length <= getInputLimits().maxBytes, getInputLimits().tooLarge);
    check(fs.existsSync(PARSER), 'the Luau AST parser is not installed');
    const temp = process.env.OPENCODE_TMP || path.join(os.tmpdir(), 'opencode');
    fs.mkdirSync(temp, { recursive: true }); dir = fs.mkdtempSync(path.join(temp, 'snowveil_static_'));
    const input = path.join(dir, 'input.luau'); fs.writeFileSync(input, bytes);
    const timeout = Math.min(Math.max(Number(options.timeoutMs) || 30000, 1000), 60000);
    const ast = await parse(input, timeout), result = transform(ast, bytes);
    return { ...base, ...result, ok: true, error: null, elapsedMs: Date.now() - started };
  } catch (error) {
    return { ...base, ok: false, output: '', error: error.message, elapsedMs: Date.now() - started };
  } finally {
    if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {   } }
  }
}

module.exports = { detect, run, transform, unpack, parse, QUALITY, ROUTE,
  _test: { reader, adler32, base85, decompress, unsealConstants, shuffled, decodeBlock, decodePrototypes, arithmetic, extractStreamProfile, extractMask, extractSelectors, literal, decodeStream } };
