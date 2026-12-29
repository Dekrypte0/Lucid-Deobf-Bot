'use strict';

const assert = require('node:assert/strict');
const { Evaluator, Table, Scope, Tuple, Boundary } = require('./centurion-evaluate');
const { walk } = require('./centurion-unpack');

function externals(evaluator) {
  const byValue = new Map([[evaluator.globals, []]]);
  for (const [name, value] of evaluator.globals) {
    if (value && typeof value === 'object') byValue.set(value, [name]);
    if (value instanceof Table) for (const [field, member] of value) {
      if (member?.native) byValue.set(member, [name, field]);
    }
  }
  return byValue;
}

function save({ boundary, evaluator, entry }) {
  const external = externals(evaluator), objects = [], ids = new Map(), nodes = [];
  let entries = 0;
  const encode = value => {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number') return Object.is(value, -0) ? { number: '-0' } : Number.isFinite(value) ? value : { number: String(value) };
    assert(value && typeof value === 'object', 'Unsupported Centurion checkpoint value');
    if (external.has(value)) return { external: external.get(value) };
    assert(!value.native, 'Unmapped Centurion native in checkpoint');
    if (!ids.has(value)) { assert(objects.length < 100_000, 'Centurion checkpoint object limit'); ids.set(value, objects.length); objects.push(value); }
    return { ref: ids.get(value) };
  };
  const root = { fn: encode(boundary.fn), args: boundary.args.map(encode), entry: entry.location,
    protected: [...evaluator.protected].map(encode), operations: evaluator.limit - evaluator.remaining };
  for (let index = 0; index < objects.length; index++) {
    const value = objects[index];
    if (value instanceof Map) {
      const node = { type: value instanceof Scope ? 'scope' : 'table', entries: [] };
      for (const [key, item] of value) { assert(++entries <= 2_000_000, 'Centurion checkpoint entry limit'); node.entries.push([encode(key), encode(item)]); }
      if (value instanceof Scope) {
        node.parent = value.parent ? encode(value.parent) : null;
        if (Object.hasOwn(value, 'varargs')) node.varargs = value.varargs.map(encode);
      } else {
        assert(value instanceof Table); node.tag = value.tag;
        if (value.meta) node.meta = encode(value.meta);
        if (value.bytes) { assert(Buffer.isBuffer(value.bytes)); node.bytes = value.bytes.toString('base64'); }
      }
      nodes.push(node);
    } else if (value.ast) nodes.push({ type: 'closure', location: value.ast.location, scope: encode(value.scope) });
    else if (value instanceof Tuple) nodes.push({ type: 'tuple', values: value.values.map(encode) });
    else throw Error('Unsupported Centurion checkpoint object');
  }
  return { version: 1, root, nodes };
}

function restore(state, ast, options = {}) {
  assert(state?.version === 1 && state.nodes.length <= 100_000, 'Invalid Centurion checkpoint');
  const evaluator = new Evaluator({ maxOperations: options.maxOperations ?? 500_000_000 });
  const locations = new Map(); walk(ast, node => { if (node.type === 'AstExprFunction' || node.type === 'AstExprCall') locations.set(node.location, node); });
  const objects = state.nodes.map(node => node.type === 'scope' ? new Scope() : node.type === 'table' ? new Table([], node.tag)
    : node.type === 'closure' ? {} : node.type === 'tuple' ? new Tuple([]) : null);
  assert(objects.every(Boolean), 'Invalid Centurion checkpoint node');
  const decode = value => {
    if (!value || typeof value !== 'object') return value;
    if (Object.hasOwn(value, 'ref')) { assert(Number.isInteger(value.ref) && objects[value.ref]); return objects[value.ref]; }
    if (value.external) {
      let result = evaluator.globals;
      for (const key of value.external) { assert(result instanceof Table && result.has(key), 'Missing checkpoint native'); result = result.get(key); }
      return result;
    }
    assert(['NaN', 'Infinity', '-Infinity', '-0'].includes(value.number));
    return Number(value.number);
  };
  let bytes = 0, entries = 0;
  state.nodes.forEach((node, index) => {
    const object = objects[index];
    if (object instanceof Map) {
      for (const [key, item] of node.entries) { assert(++entries <= 2_000_000); object.set(decode(key), decode(item)); }
      if (node.type === 'scope') {
        object.parent = decode(node.parent);
        if (node.varargs) object.varargs = node.varargs.map(decode);
      } else {
        if (node.meta) object.meta = decode(node.meta);
        if (Object.hasOwn(node, 'bytes')) { bytes += Math.floor(node.bytes.length * 3 / 4); assert(bytes <= 64 * 1024 * 1024); object.bytes = Buffer.from(node.bytes, 'base64'); }
      }
    } else if (node.type === 'closure') {
      const fn = locations.get(node.location); assert(fn?.type === 'AstExprFunction', 'Missing checkpoint function');
      object.ast = fn; object.scope = decode(node.scope);
    } else object.values = node.values.map(decode);
  });
  for (const table of state.root.protected.map(decode)) evaluator.protected.add(table);
  evaluator.bufferRemaining -= bytes;
  const entry = locations.get(state.root.entry); assert(entry?.type === 'AstExprCall');
  return { evaluator, entry, boundary: new Boundary(state.root.args.map(decode), decode(state.root.fn)), bootstrapOperations: state.root.operations };
}

module.exports = { save, restore };
