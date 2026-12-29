'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Evaluator, Boundary, Table, Scope, key, unwrap } = require('./centurion-evaluate');
const { detect, ROUTE } = require('./centurion-signature');

const MAX_REPORT_BYTES = 24 * 1024 * 1024;
const QUALITY = Object.freeze({
  partial: true, sourceRecovered: false, equivalenceVerified: false,
  inputCodeExecuted: true, bootstrapInterpreted: true, nativeInputExecuted: false,
  protectedPayloadExecuted: false, status: 'partial-vm-ir',
  limitation: 'The bootstrap and prototype data are unpacked. Runtime-dependent constants, self-modifying instructions and VM control flow are not lifted. This is not recovered Lua source.',
});

function walk(root, visit) {
  const stack = [root], seen = new WeakSet(); let count = 0;
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object' || seen.has(node)) continue;
    seen.add(node);
    assert(++count <= 1_000_000, 'Centurion AST size limit exceeded');
    if (node.type) visit(node);
    if (node.type === 'AstLocal') continue;
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) for (let i = value.length - 1; i >= 0; i--) stack.push(value[i]);
      else if (value && typeof value === 'object') stack.push(value);
    }
  }
}

function locateEntry(ast) {
  const entries = [];
  walk(ast, node => {
    if (node.type !== 'AstExprCall' || node.args.length < 40) return;
    const factory = unwrap(node.func);
    if (factory?.type !== 'AstExprCall' || factory.args.length !== 14) return;
    const callee = unwrap(factory.func);
    if (callee?.type !== 'AstExprIndexExpr' || unwrap(callee.expr)?.type !== 'AstExprLocal') return;
    if (unwrap(factory.args[5])?.type !== 'AstExprTable') return;
    entries.push(factory);
  });
  assert.equal(entries.length, 1, 'Unsupported Centurion layout: a unique program VM entry could not be identified');
  return entries[0];
}

function validateArgs(args) {
  assert.equal(args.length, 14, 'Invalid Centurion VM argument count');
  assert(args[0] === null || args[0] instanceof Table, 'Invalid Centurion line information');
  for (const index of [3, 6, 8, 9, 11]) assert(args[index] instanceof Table, `Invalid Centurion VM table argument ${index + 1}`);
  for (const index of [1, 2, 4, 7, 10, 12, 13]) assert(Number.isSafeInteger(args[index]), `Invalid Centurion VM numeric argument ${index + 1}`);
  assert(args[7] >= 0 && args[7] <= 100_000 && args[13] >= 0 && args[13] <= args[7], 'Invalid Centurion register/parameter count');
  const instructions = args[6].get(6);
  assert(instructions instanceof Table && instructions.get(1) instanceof Table, 'Invalid Centurion instruction columns');
}

function sourceAt(bytes, location) {
  const match = /^(\d+),(\d+) - (\d+),(\d+)$/.exec(location || '');
  assert(match, 'Invalid Centurion source location');
  const lines = [0];
  for (let i = 0; i < bytes.length; i++) if (bytes[i] === 10) lines.push(i + 1);
  const start = lines[+match[1]] + +match[2], end = lines[+match[3]] + +match[4];
  assert(Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end >= start && end <= bytes.length);
  return bytes.subarray(start, end).toString('latin1');
}

function snapshot(boundary, evaluator, bytes, ast) {
  const names = new Map();
  walk(ast, node => { if (node.type === 'AstLocal') names.set(key(node), node.name); });
  const natives = new WeakMap();
  for (const [name, value] of evaluator.globals) {
    if (value?.native) natives.set(value, name);
    if (value instanceof Table) for (const [field, member] of value) if (member?.native) natives.set(member, `${name}.${field}`);
  }
  const ids = new WeakMap(), pending = [], tables = []; let entries = 0, estimatedBytes = 0, bufferBytes = 0;
  const reserve = size => { estimatedBytes += size; assert(estimatedBytes <= MAX_REPORT_BYTES, 'Centurion report size limit exceeded'); };
  const encode = value => {
    evaluator.tick();
    if (value instanceof Table) {
      if (!ids.has(value)) {
        assert(pending.length < 100_000, 'Centurion report table limit exceeded');
        ids.set(value, pending.length); pending.push(value);
      }
      return { table: ids.get(value) };
    }
    if (value?.ast) return { closure: value.ast.location };
    if (value?.native) return { native: natives.get(value) || 'modeled-native' };
    if (typeof value === 'number') return Number.isFinite(value) ? value : { number: String(value) };
    if (typeof value === 'string') { reserve(value.length * 6 + 2); return value; }
    assert(value === null || typeof value === 'boolean', 'Unsupported Centurion captured value');
    return value;
  };
  const root = boundary.args, prototypes = [], queue = [{ args: root, parent: null, child: null }], seen = new WeakSet();
  let instructions = 0;
  for (let index = 0; index < queue.length; index++) {
    assert(queue.length <= 10_000, 'Centurion prototype count limit exceeded');
    const { args, parent, child, raw } = queue[index]; validateArgs(args);
    assert(!seen.has(args[6]), 'Cyclic or aliased Centurion prototype tree'); seen.add(args[6]);
    const opcodes = args[6].get(6).get(1);
    instructions += opcodes.size; assert(instructions <= 1_000_000, 'Centurion instruction count limit exceeded');
    prototypes.push({
      id: index, parent, child, parameters: args[13], registerSlots: args[7], variant: args[4],
      instructionSlots: opcodes.size, factoryArguments: args.map(encode), raw: raw ? encode(raw) : null,
    });
    for (const [childIndex, proto] of args[3]) {
      assert(Number.isSafeInteger(childIndex) && proto instanceof Table, 'Invalid Centurion child prototype');
      queue.push({ parent: index, child: childIndex, raw: proto,
        args: [proto.get(7) ?? null, args[1], args[2], proto.get(9), proto.get(3), false, proto.get(5), proto.get(2),
          proto.get(8), proto.get(4), args[10], proto.get(6), proto.get(10), proto.get(1)] });
    }
  }
  const bindings = [], scopes = new Set();
  for (let scope = boundary.fn.scope; scope && !scopes.has(scope); scope = scope.parent) {
    scopes.add(scope);
    for (const [location, value] of scope) bindings.push({ declaration: location, name: names.get(location) || null, value: encode(value) });
  }
  for (let index = 0; index < pending.length; index++) {
    const value = pending[index], data = { id: index, kind: value.tag, entries: [] };
    if (value.tag === 'buffer') {
      assert(Buffer.isBuffer(value.bytes)); bufferBytes += value.bytes.length;
      reserve(Math.ceil(value.bytes.length / 3) * 4 + 100);
      data.byteLength = value.bytes.length; data.base64 = value.bytes.toString('base64');
    }
    for (const [key, entry] of value) {
      assert(++entries <= 1_000_000, 'Centurion report entry limit exceeded'); reserve(40);
      data.entries.push([encode(key), encode(entry)]);
    }
    if (value.meta) data.metatable = encode(value.meta);
    tables.push(data);
  }
  const vm = sourceAt(bytes, boundary.fn.ast.location); reserve(vm.length * 6);
  return {
    format: 'centurion-vm-ir', formatVersion: 1, engine: 'Centurion 26.2', route: ROUTE,
    inputSha256: crypto.createHash('sha256').update(bytes).digest('hex'), inputBytes: bytes.length,
    quality: { ...QUALITY },
    stats: { prototypes: prototypes.length, instructionSlots: instructions, tables: tables.length, bufferBytes,
      operations: evaluator.limit - evaluator.remaining, bootstrapCalls: evaluator.calls },
    interpreter: { location: boundary.fn.ast.location, encoding: 'latin1', source: vm },
    rootPrototype: 0, prototypes, capturedBindings: bindings, tables,
  };
}

function capture(ast, bytes, options = {}) {
  assert(Buffer.isBuffer(bytes), 'Centurion input must be bytes');
  assert(detect(bytes)?.version === '26.2', 'Only Centurion 26.2 bootstrap layouts are currently supported');
  const entry = locateEntry(ast);
  const evaluator = new Evaluator({ maxOperations: options.maxOperations, onCall(fn, args, engine) {
    if (engine.callSite !== entry) return;
    assert(fn?.ast?.args.length === 14, 'Unsupported Centurion VM factory'); validateArgs(args);
    throw new Boundary(args, fn);
  } });
  try { evaluator.block(ast, new Scope()); }
  catch (error) {
    if (!(error instanceof Boundary)) throw error;
    evaluator.onCall = null;
    return { boundary: error, evaluator, entry };
  }
  throw Error('Centurion program VM entry was not reached; source recovery was not performed');
}

function unpack(ast, bytes, options = {}) {
  const { boundary, evaluator } = capture(ast, bytes, options);
  const report = snapshot(boundary, evaluator, bytes, ast);
  const output = JSON.stringify(report);
  assert(Buffer.byteLength(output, 'utf8') <= MAX_REPORT_BYTES, 'Centurion report size limit exceeded');
  return { ok: true, output, stats: report.stats, report: { quality: report.quality, inputSha256: report.inputSha256 },
    route: ROUTE, detected: report.engine, artifactKind: 'vm-ir', outputExtension: '.cent.partial.json', ...QUALITY };
}

module.exports = { unpack, capture, sourceAt, locateEntry, walk, QUALITY, MAX_REPORT_BYTES };
