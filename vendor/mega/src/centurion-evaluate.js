'use strict';

const assert = require('node:assert/strict');
const init = require('./snowveil-initializer');
const { Evaluator: Base, Table, Tuple, Scope, native, first, key, unwrap } = init;
const truth = value => value !== false && value !== null;
const values = value => value instanceof Tuple ? value.values : [value ?? null];
class Halt extends Error {}
class Boundary extends Halt {
  constructor(args, fn) { super('Centurion decoding boundary'); this.args = args; this.fn = fn; }
}

class Evaluator extends Base {
  constructor(options = {}) {
    super();
    const budget = options.maxOperations ?? 100_000_000;
    assert(Number.isSafeInteger(budget) && budget > 0 && budget <= 500_000_000, 'Invalid Centurion operation budget');
    this.limit = this.remaining = budget;
    this.onCall = options.onCall;
    this.callSite = null;
    this.calls = 0;
    this.diagnostics = [];
    this.protected = new Set();
    const g = this.globals;
    const lib = (name, fields) => {
      let table = g.get(name);
      if (!(table instanceof Table)) g.set(name, table = new Table());
      for (const [name, fn] of Object.entries(fields)) table.set(name, native(fn));
      return table;
    };
    const num = value => { assert(typeof value === 'number' && Number.isFinite(value)); return value; };
    const integer = value => { assert(Number.isSafeInteger(value)); return value; };
    const count = value => { integer(value); if (value < 0 || value > 1_000_000) throw new Halt('Centurion table/string size budget exceeded'); this.consume(value); return value; };
    const slice = (table, start = 1, end = table.array().length) => {
      assert(table instanceof Table); count(Math.max(0, end - start + 1));
      return Array.from({ length: Math.max(0, end - start + 1) }, (_, i) => table.get(start + i) ?? null);
    };
    lib('bit32', {
      bnot: value => (~num(value)) >>> 0,
      byteswap: value => { value = num(value) >>> 0; return ((value >>> 24) | (value >>> 8 & 0xff00) | (value << 8 & 0xff0000) | (value << 24)) >>> 0; },
      rrotate: (value, shift) => { num(value); integer(shift); shift &= 31; return ((value >>> shift) | (value << ((32 - shift) & 31))) >>> 0; },
      extract: (value, field, width = 1) => { num(value); integer(field); integer(width); assert(field >= 0 && width > 0 && field + width <= 32); return ((value >>> field) & (width === 32 ? 0xffffffff : 2 ** width - 1)) >>> 0; },
      lshift: (value, shift) => { num(value); integer(shift); return Math.abs(shift) >= 32 ? 0 : shift < 0 ? value >>> -shift : (value << shift) >>> 0; },
      rshift: (value, shift) => { num(value); integer(shift); return Math.abs(shift) >= 32 ? 0 : shift < 0 ? (value << -shift) >>> 0 : value >>> shift; },
    });
    lib('math', { exp: x => Math.exp(num(x)), sqrt: x => Math.sqrt(num(x)), huge: () => Infinity });
    g.get('math').set('huge', Infinity);
    lib('string', {
      format: (format, ...args) => {
        assert(typeof format === 'string', 'Invalid Centurion string.format'); this.consume(format.length);
        let index = 0;
        return format.replace(/%([\s\S]?)/g, (_, specifier) => {
          if (specifier === '%') return '%';
          assert(['c', 'd', 'x', 'X'].includes(specifier), 'Unsupported Centurion string.format conversion');
          const value = args[index++];
          assert(Number.isSafeInteger(value), 'Centurion formatted value must be an integer');
          if (specifier === 'c') { assert(value >= 0 && value <= 255, 'Invalid formatted byte'); return String.fromCharCode(value); }
          if (specifier === 'd') { assert(value >= -2147483648 && value <= 2147483647, 'Centurion decimal format range exceeded'); return String(value); }
          assert(value >= 0 && value <= 0xffffffff, 'Centurion hexadecimal format range exceeded');
          const text = value.toString(16); return specifier === 'X' ? text.toUpperCase() : text;
        });
      },
      rep: (text, n) => { assert(typeof text === 'string'); integer(n); count(text.length * Math.max(0, n)); return text.repeat(Math.max(0, n)); },
      upper: text => { assert(typeof text === 'string'); this.consume(text.length); return text.toUpperCase(); },
      lower: text => { assert(typeof text === 'string'); this.consume(text.length); return text.toLowerCase(); },
    });
    lib('table', {
      move: (source, from, to, target, destination = source) => {
        assert(source instanceof Table && destination instanceof Table && !this.protected.has(destination));
        const data = slice(source, from, to); data.forEach((value, i) => destination.set(target + i, value)); return destination;
      },
      concat: (table, separator = '', start = 1, end = table.array().length) => {
        assert(typeof separator === 'string'); const parts = slice(table, start, end);
        assert(parts.every(value => typeof value === 'string' || typeof value === 'number'));
        this.consume(parts.reduce((size, value) => size + String(value).length, 0) + Math.max(0, parts.length - 1) * separator.length);
        return parts.join(separator);
      },
      unpack: (table, start = 1, end = table.array().length) => new Tuple(slice(table, start, end)),
      insert: (table, at, value) => {
        assert(table instanceof Table && !this.protected.has(table)); const n = table.array().length;
        if (value === undefined) { value = at; at = n + 1; }
        assert(Number.isInteger(at) && at > 0 && at <= n + 1); this.consume(n - at + 2);
        for (let i = n; i >= at; i--) table.set(i + 1, table.get(i)); table.set(at, value); return null;
      },
      remove: (table, at = table.array().length) => {
        assert(table instanceof Table && !this.protected.has(table)); const n = table.array().length;
        assert(Number.isInteger(at)); if (at <= 0 || at > n) return null;
        const out = table.get(at) ?? null; this.consume(n - at + 1);
        for (let i = at; i < n; i++) table.set(i, table.get(i + 1) ?? null); table.set(n, null); return out;
      },
      create: (size, value = null) => { count(size); const table = new Table(); if (value !== null) for (let i = 1; i <= size; i++) table.set(i, value); return table; },
      clear: table => { this.writable(table); this.consume(table.size); table.clear(); return null; },
      clone: table => { assert(table instanceof Table); this.consume(table.size); return new Table(table, table.tag); },
      freeze: table => { assert(table instanceof Table); this.protected.add(table); return table; },
      isfrozen: table => { assert(table instanceof Table); return this.protected.has(table); },
    });
    g.set('unpack', g.get('table').get('unpack'));
    g.set('select', native((index, ...args) => {
      if (index === '#') return args.length;
      assert(Number.isInteger(index) && index !== 0 && index >= -args.length);
      return new Tuple(args.slice(index < 0 ? args.length + index : index - 1));
    }));
    const buffer = g.get('buffer');
    const bytes = value => { assert(value instanceof Table && value.tag === 'buffer' && Buffer.isBuffer(value.bytes)); return value.bytes; };
    const range = (value, offset, size) => { const data = bytes(value); assert(Number.isSafeInteger(size) && size >= 0 && Number.isSafeInteger(offset) && offset >= 0 && offset <= data.length - size, 'Centurion buffer access outside bounds'); this.consume(size); return data; };
    const allocate = size => {
      if (!Number.isSafeInteger(size) || size < 0 || size > 32 * 1024 * 1024 || size > this.bufferRemaining) throw new Halt('Centurion buffer allocation budget exceeded');
      this.consume(size); this.bufferRemaining -= size;
      const table = new Table([], 'buffer'); table.bytes = Buffer.alloc(size); return table;
    };
    buffer.set('create', native(allocate));
    buffer.set('fromstring', native(value => { assert(typeof value === 'string'); const table = allocate(value.length); table.bytes.write(value, 'latin1'); return table; }));
    for (const [name, method, size] of [['readf64', 'readDoubleLE', 8], ['readf32', 'readFloatLE', 4], ['readi8', 'readInt8', 1], ['readi16', 'readInt16LE', 2], ['readi32', 'readInt32LE', 4], ['readu16', 'readUInt16LE', 2]]) {
      buffer.set(name, native((value, offset) => range(value, offset, size)[method](offset)));
    }
    for (const [name, method, size] of [['writef64', 'writeDoubleLE', 8], ['writef32', 'writeFloatLE', 4], ['writeu16', 'writeUInt16LE', 2]]) {
      buffer.set(name, native((value, offset, number) => { range(value, offset, size)[method](number, offset); return null; }));
    }
    buffer.set('readstring', native((value, offset, size) => range(value, offset, size).subarray(offset, offset + size).toString('latin1')));
    buffer.set('fill', native((value, offset, byte, size = bytes(value).length - offset) => { range(value, offset, size).fill(byte & 255, offset, offset + size); return null; }));
    g.set('next', native((table, previous = null) => {
      assert(table instanceof Table); this.consume(table.size); const keys = [...table.keys()];
      const index = previous === null ? 0 : keys.indexOf(previous) + 1;
      assert(previous === null || index > 0); const next = keys[index];
      return next === undefined ? new Tuple([]) : new Tuple([next, table.get(next)]);
    }));
    g.set('setmetatable', native((table, meta) => { assert(table instanceof Table && !this.protected.has(table) && (meta instanceof Table || meta === null)); table.meta = meta; return table; }));
    g.set('getmetatable', native(table => table instanceof Table ? table.meta || null : null));
    g.set('tostring', native(value => value === null ? 'nil' : value instanceof Table ? 'table' : typeof value === 'object' ? 'function' : String(value)));
    g.set('pcall', native((fn, ...args) => {
      try { return new Tuple([true, ...values(this.call(fn, args))]); }
      catch (error) {
        if (error instanceof Halt || this.remaining <= 0) throw error;
        if (this.diagnostics.length < 20) this.diagnostics.push({ message: error.message, location: error.location });
        return new Tuple([false, error.message]);
      }
    }));
    g.set('xpcall', native((fn, handler, ...args) => {
      try { return new Tuple([true, ...values(this.call(fn, args))]); }
      catch (error) { if (error instanceof Halt || this.remaining <= 0) throw error; return new Tuple([false, ...values(this.call(handler, [error.message]))]); }
    }));
    lib('task', { defer: () => null });
    lib('coroutine', { running: () => null, yield: () => null, resume: () => { throw new Halt('Coroutine execution is outside the Centurion decoder'); } });
    lib('debug', { info: () => { throw new Halt('Runtime inspection is outside the Centurion decoder'); } });
    this.protected.add(g);
    for (const value of g.values()) if (value instanceof Table) this.protected.add(value);
  }
  tick() { if (--this.remaining <= 0) throw new Halt('Centurion operation budget exceeded'); }
  consume(amount) {
    if (!Number.isSafeInteger(amount) || amount < 0 || amount >= this.remaining) throw new Halt('Centurion operation budget exceeded');
    this.remaining -= amount;
  }
  writable(table) {
    if (!(table instanceof Table) || this.protected.has(table)) throw new Halt('Centurion decoder library/frozen-table mutation denied');
  }
  call(fn, args) {
    this.calls++;
    if (this.onCall) { const intercepted = this.onCall(fn, args, this); if (intercepted?.handled) return intercepted.value; }
    return super.call(fn, args);
  }
  get(value, key) {
    this.tick();
    if (typeof value === 'string') return this.globals.get('string').get(key) ?? null;
    assert(value instanceof Table, `Centurion indexing ${value === null ? 'nil' : typeof value}.${String(key)}`);
    if (value.has(key)) return value.get(key);
    const index = value.meta?.get('__index');
    return index instanceof Table ? this.get(index, key) : index ? first(this.call(index, [value, key])) : null;
  }
  expr(node, scope) {
    if (node?.type === 'AstExprGroup') return first(this.expr(node.expr, scope));
    const n = unwrap(node);
    if (n?.type === 'AstExprGlobal' && !this.globals.has(n.global)) throw new Halt(`Centurion decoder capability denied: ${n.global}`);
    if (n?.type === 'AstExprIfElse') { this.tick(); return first(this.expr(truth(first(this.expr(n.condition, scope))) ? n.trueExpr : n.falseExpr, scope)); }
    if (n?.type === 'AstExprVarargs') { let owner = scope; while (owner && !Object.hasOwn(owner, 'varargs')) owner = owner.parent; return new Tuple(owner?.varargs || []); }
    if (n?.type === 'AstExprCall') {
      this.tick();
      const fn = first(this.expr(n.func, scope)), args = this.list(n.args, scope);
      if (n.self) args.unshift(first(this.expr(n.func.expr, scope)));
      const previous = this.callSite; this.callSite = n;
      try { return this.call(fn, args); }
      catch (error) { if (!error.location) error.location = n.location; throw error; }
      finally { this.callSite = previous; }
    }
    if (n?.type === 'AstExprTable') {
      this.tick();
      const table = new Table(); let index = 1;
      n.items.forEach((item, position) => {
        const value = this.expr(item.value, scope);
        if (item.kind === 'item') {
          const items = position === n.items.length - 1 && value instanceof Tuple ? value.values : [first(value)];
          for (const entry of items) table.set(index++, entry);
        } else table.set(first(this.expr(item.key, scope)), first(value));
      });
      return table;
    }
    try { return super.expr(node, scope); }
    catch (error) { if (!error.location) error.location = node.location; throw error; }
  }
  assign(node, value, scope) {
    const n = unwrap(node);
    if (n.type === 'AstExprLocal') return scope.put(key(n), value);
    assert(n.type === 'AstExprIndexName' || n.type === 'AstExprIndexExpr');
    const table = first(this.expr(n.expr, scope)); this.writable(table);
    const index = n.type === 'AstExprIndexName' ? n.index : first(this.expr(n.index, scope));
    assert(index !== null && (table.has(index) || table.size < 1_000_000)); table.set(index, value);
  }
  stat(node, scope) {
    if (node.type === 'AstStatContinue') { this.tick(); return { continue: true }; }
    if (node.type === 'AstStatAssign') {
      this.tick();
      const targets = node.vars.map(variable => {
        const target = unwrap(variable);
        if (target.type === 'AstExprLocal') return { scope: scope.find(key(target)), key: key(target) };
        if (!['AstExprIndexName', 'AstExprIndexExpr'].includes(target.type)) throw new Halt('Centurion global assignment denied');
        const table = first(this.expr(target.expr, scope)); this.writable(table);
        const index = target.type === 'AstExprIndexName' ? target.index : first(this.expr(target.index, scope));
        assert(index !== null && (table.has(index) || table.size < 1_000_000)); return { scope: table, key: index };
      });
      const results = this.list(node.values, scope);
      targets.forEach((target, index) => target.scope.set(target.key, results[index] ?? null));
      return null;
    }
    if (node.type === 'AstStatWhile' || node.type === 'AstStatRepeat') {
      this.tick();
      for (;;) {
        this.tick();
        if (node.type === 'AstStatWhile' && !truth(first(this.expr(node.condition, scope)))) return null;
        const iteration = new Scope(scope), result = this.block(node.body, iteration);
        if (result?.break) return null;
        if (result && !result.continue) return result;
        if (node.type === 'AstStatRepeat' && truth(first(this.expr(node.condition, iteration)))) return null;
      }
    }
    if (node.type === 'AstStatFor') {
      this.tick();
      const from = first(this.expr(node.from, scope)), to = first(this.expr(node.to, scope));
      const step = node.step ? first(this.expr(node.step, scope)) : 1;
      assert([from, to, step].every(Number.isFinite) && step !== 0);
      for (let index = from; step > 0 ? index <= to : index >= to; index += step) {
        this.tick(); const iteration = new Scope(scope); iteration.set(key(node.var), index);
        const result = this.block(node.body, iteration);
        if (result?.break) break;
        if (result && !result.continue) return result;
      }
      return null;
    }
    if (node.type === 'AstStatForIn') {
      this.tick(); const iterators = this.list(node.values, scope), iterator = iterators[0];
      let previous = iterators[2] ?? null, entries;
      if (iterator instanceof Table) { this.consume(iterator.size); entries = [...iterator.entries()]; }
      else if (iterator?.iterator) entries = iterator.iterator;
      assert(entries || iterator?.native || iterator?.ast, 'Unsupported Centurion iterator');
      let index = 0;
      for (;;) {
        this.tick(); const entry = entries ? entries[index++] : values(this.call(iterator, [iterators[1] ?? null, previous]));
        if (!entry || entry[0] == null) break;
        previous = entry[0]; const iteration = new Scope(scope);
        node.vars.forEach((variable, at) => iteration.set(key(variable), entry[at] ?? null));
        const result = this.block(node.body, iteration);
        if (result?.break) break;
        if (result && !result.continue) return result;
      }
      return null;
    }
    return super.stat(node, scope);
  }
}

module.exports = { Evaluator, Boundary, Halt, Table, Tuple, Scope, native, first, key, unwrap, truth, values };
