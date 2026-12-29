'use strict';
 
 
 
const assert = require('node:assert/strict');
const { arithmetic } = require('./snowveil-static')._test;
const unwrap = n => { while (n?.type === 'AstExprGroup') n = n.expr; return n; };
const key = n => n?.type === 'AstExprLocal' ? n.local.location : n?.location;
const truth = v => v !== null && v !== false;
const OPERATION_BUDGET = 25_000_000;
const BUFFER_BUDGET = 64 * 1024 * 1024;
const MAX_BUFFER_SIZE = 32 * 1024 * 1024;
class Table extends Map {
  constructor(entries = [], tag = 'table') { super(); this.tag = tag; for (const [key, value] of entries) if (value !== null) super.set(key, value); }
  set(key, value) { if (value === null) this.delete(key); else super.set(key, value); return this; }
  array() { const a = []; for (let i = 1; this.has(i); i++) a.push(this.get(i)); return a; }
}
class Tuple { constructor(values) { this.values = values; } }
class Scope extends Map {
  constructor(parent) { super(); this.parent = parent; }
  find(k) { if (this.has(k)) return this; assert(this.parent, `Unbound initializer local ${k}`); return this.parent.find(k); }
  getLocal(k) { return this.find(k).get(k); }
  put(k, v) { this.find(k).set(k, v); }
}
const native = fn => ({ native: fn });
class DataOnlyBoundaryError extends Error {
  constructor() { super('Data-only prefix cannot invoke input-defined functions'); this.name = 'DataOnlyBoundaryError'; }
}
const table = obj => new Table(Object.entries(obj));
const array = a => new Table(a.map((v, i) => [i + 1, v]));
const first = v => v instanceof Tuple ? v.values[0] ?? null : v;
const type = v => v === null ? 'nil' : v instanceof Table ? v.tag === 'table' ? 'table' : 'userdata' : typeof v === 'object' ? 'function' : typeof v;
function vector(x = 0, y = 0, z = 0) {
  assert([x, y, z].every(Number.isFinite));
  const out = table({ X: x, Y: y, Z: z }); out.tag = 'Vector3';
  out.set('Dot', native((a, b) => ['X', 'Y', 'Z'].reduce((s, k) => s + a.get(k) * b.get(k), 0)));
  out.set('Cross', native((a, b) => vector(a.get('Y') * b.get('Z') - a.get('Z') * b.get('Y'), a.get('Z') * b.get('X') - a.get('X') * b.get('Z'), a.get('X') * b.get('Y') - a.get('Y') * b.get('X'))));
  return out;
}
function cframe(x, y, z) {
  const cx = Math.cos(x), sx = Math.sin(x), cy = Math.cos(y), sy = Math.sin(y), cz = Math.cos(z), sz = Math.sin(z);
  const r = [cy * cz, -cy * sz, sy, cx * sz + sx * sy * cz, cx * cz - sx * sy * sz, -sx * cy, sx * sz - cx * sy * cz, sx * cz + cx * sy * sz, cx * cy];
  const v = table({ UpVector: vector(r[1], r[4], r[7]) }); v.tag = 'CFrame'; v.rotation = r; return v;
}
const udim = (s, o) => table({ Scale: s, Offset: o });
const udim2 = (xs, xo, ys = xs, yo = xo) => { const out = table({ X: udim(xs, xo), Y: udim(ys, yo) }); out.tag = 'UDim2'; return out; };
const vector2 = (x, y) => { const out = table({ X: x, Y: y }); out.tag = 'Vector2'; return out; };
function pathInstance(name) {
  assert(['ScreenGui', 'Frame', 'Path2D'].includes(name), `Unsupported initializer class ${name}`);
  const out = new Table([], 'Instance'); out.className = name; out.set('ClassName', name);
  out.set('IsA', native((self, className) => className === 'Instance' || className === self.className));
  if (name === 'Path2D') {
    out.set('GetMaxControlPoints', native(() => 100));
    let points;
    out.set('SetControlPoints', native((self, list) => { points = list.array(); assert.equal(points.length, 2); return null; }));
    out.set('GetControlPoints', native(() => array(points || [])));
    const coordinates = p => [p.get('X').get('Scale'), p.get('X').get('Offset'), p.get('Y').get('Scale'), p.get('Y').get('Offset')];
    const curve = (t, derivative = false) => {
      assert(points && Number.isFinite(t));
      const a = coordinates(points[0].get('Position')), b = coordinates(points[1].get('Position'));
      const ar = coordinates(points[0].get('RightTangent')), bl = coordinates(points[1].get('LeftTangent'));
      const q = a.map((v, i) => derivative
        ? 3 * (1 - t) ** 2 * ar[i] + 6 * (1 - t) * t * (b[i] + bl[i] - v - ar[i]) - 3 * t ** 2 * bl[i]
        : (1 - t) ** 3 * v + 3 * (1 - t) ** 2 * t * (v + ar[i]) + 3 * (1 - t) * t ** 2 * (b[i] + bl[i]) + t ** 3 * b[i]);
      return udim2(...q);
    };
    out.set('GetPositionOnCurve', native((self, t) => curve(t)));
    out.set('GetTangentOnCurve', native((self, t) => { const q = coordinates(curve(t, true)); return vector2(q[1], q[3]); }));
    out.set('GetBoundingRect', native(() => {
      assert(points && points.length === 2);
      const xy = value => { const c = coordinates(value); return [c[0] * 256 + c[1], c[2] * 256 + c[3]]; };
      const start = xy(points[0].get('Position')), end = xy(points[1].get('Position'));
      const right = xy(points[0].get('RightTangent')), left = xy(points[1].get('LeftTangent'));
      const xs = [start[0], start[0] + right[0], end[0] + left[0], end[0]];
      const ys = [start[1], start[1] + right[1], end[1] + left[1], end[1]];
       const rect = table({ Min: vector2(Math.min(...xs), Math.min(...ys)), Max: vector2(Math.max(...xs), Math.max(...ys)) });
      rect.tag = 'Rect'; return rect;
    }));
    out.set('GetLength', native(() => {
       
      let length = 0, last = coordinates(curve(0));
      for (let i = 1; i <= 128; i++) { const next = coordinates(curve(i / 128)); length += Math.hypot(next[1] - last[1], next[3] - last[3]); last = next; }
      return length;
    }));
  }
  out.set('Destroy', native(() => null)); return out;
}
function globals(consume = () => {}) {
  const bits = table({ bxor: native((...xs) => xs.reduce((a, b) => (a ^ b) >>> 0, 0)), band: native((...xs) => xs.reduce((a, b) => (a & b) >>> 0, 0xffffffff)),
    bor: native((...xs) => xs.reduce((a, b) => (a | b) >>> 0, 0)), lshift: native((x, n) => n >= 32 ? 0 : (x << n) >>> 0),
    rshift: native((x, n) => n >= 32 ? 0 : x >>> n), lrotate: native((x, n) => ((x << (n & 31)) | (x >>> ((32 - n) & 31))) >>> 0) });
  const g = table({ bit32: bits, math: table(Object.fromEntries(['abs', 'acos', 'floor', 'ceil', 'min', 'max'].map(k => [k, native((...a) => Math[k](...a))]))),
    Vector3: table({ new: native(vector) }), CFrame: table({ fromEulerAnglesXYZ: native(cframe) }), Instance: table({ new: native(pathInstance) }),
    UDim2: table({ fromOffset: native((x, y) => udim2(0, x, 0, y)), new: native(udim2) }),
     Path2DControlPoint: table({ new: native((p, l, r) => { const point = table({ Position: p, LeftTangent: l, RightTangent: r }); point.tag = 'Path2DControlPoint'; return point; }) }),
    type: native(type), typeof: native(v => v instanceof Table ? v.tag : type(v)), tonumber: native(s => typeof s === 'number' ? s : s.trim() && Number.isFinite(Number(s)) ? Number(s) : null),
    error: native(message => { throw Error(typeof message === 'string' ? message : 'Constant initializer integrity check failed'); }),
    assert: native((value, message) => { if (!truth(value)) throw Error(typeof message === 'string' ? message : 'assertion failed'); return value; }),
    setmetatable: native(v => v), getmetatable: native(() => null), rawget: native((v, k) => v.get(k) ?? null), next: native(() => { throw Error('Initializer next is unsupported'); }) });
  g.set('getfenv', native(() => g));
  g.set('pairs', native(v => { assert(v instanceof Table); return { iterator: [...v.entries()] }; }));
  g.set('ipairs', native(v => { assert(v instanceof Table); return { iterator: v.array().map((x, i) => [i + 1, x]) }; }));
  g.set('rawset', native((v, k, x) => {
    assert(v instanceof Table && v.tag === 'table' && v !== g && ![...g.values()].includes(v), 'Initializer library mutation denied');
    assert(v.size < 100000, 'Initializer table budget exceeded'); v.set(k, x); return v;
  }));
  g.set('string', table({ byte: native((s, i = 1, j = i) => { assert(typeof s === 'string'); return new Tuple(Array.from({ length: Math.max(0, Math.min(j, s.length) - i + 1) }, (_, n) => s.charCodeAt(i + n - 1))); }),
    len: native(s => { assert(typeof s === 'string'); return s.length; }),
     char: native((...a) => { assert(a.every(n => Number.isInteger(n) && n >= 0 && n <= 255)); return String.fromCharCode(...a); }),
     format: native((format, ...args) => {
       assert(typeof format === 'string', 'Invalid initializer string.format'); consume(format.length);
       let index = 0;
       return format.replace(/%([\s\S]?)/g, (_, specifier) => {
         if (specifier === '%') return '%';
         assert(specifier === 'c', 'Unsupported initializer string.format conversion');
         const byte = args[index++]; assert(Number.isInteger(byte) && byte >= 0 && byte <= 255, 'Invalid formatted byte');
         return String.fromCharCode(byte);
       });
     }),
    sub: native((s, i, j = s.length) => s.slice(i < 0 ? s.length + i : i - 1, j < 0 ? s.length + j + 1 : j)),
     pack: native((format, value) => {
       const specs = { '>I4': ['UInt32BE', 4, 0, 0xffffffff], '>I2': ['UInt16BE', 2, 0, 0xffff], '>I1': ['UInt8', 1, 0, 0xff],
         '>d': ['DoubleBE', 8], '<I4': ['UInt32LE', 4, 0, 0xffffffff], '<i4': ['Int32LE', 4, -0x80000000, 0x7fffffff] };
       const spec = specs[format]; assert(spec, 'Unsupported initializer string.pack format');
       assert(typeof value === 'number' && Number.isFinite(value) && (spec.length === 2 || Number.isInteger(value) && value >= spec[2] && value <= spec[3]));
       const b = Buffer.alloc(spec[1]); b[`write${spec[0]}`](value, 0); consume(b.length); return b.toString('latin1');
     }),
     unpack: native((format, value, offset = 1) => {
       const specs = { '>I4': ['UInt32BE', 4], '>I2': ['UInt16BE', 2], '>I1': ['UInt8', 1], '>d': ['DoubleBE', 8],
         '<I4': ['UInt32LE', 4], '<i4': ['Int32LE', 4] };
       const spec = specs[format]; assert(spec, 'Unsupported initializer string.unpack format');
       assert(typeof value === 'string' && Number.isInteger(offset) && offset >= 1 && offset <= value.length - spec[1] + 1, 'Initializer string.unpack bounds error');
       const b = Buffer.from(value, 'latin1'); consume(spec[1]);
       return new Tuple([b[`read${spec[0]}`](offset - 1), offset + spec[1]]);
     }) }));
  g.set('table', table({ concat: native(v => v.array().join('')), sort: native(v => { const a = v.array().sort(); v.clear(); a.forEach((x, i) => v.set(i + 1, x)); return null; }),
    create: native((n, value = null) => { assert(Number.isInteger(n) && n >= 0 && n <= 100000, 'Initializer table budget exceeded'); return value === null ? new Table() : array(Array(n).fill(value)); }),
    freeze: native(v => v), isfrozen: native(() => true), clone: native(v => new Table(v)), clear: native(v => { v.clear(); return null; }),
    pack: native((...a) => { const v = array(a); v.set('n', a.length); return v; }), unpack: native(v => new Tuple(v.array())) }));
  g.set('buffer', new Table());
  return g;
}
class Evaluator {
  constructor(limit = OPERATION_BUDGET) {
    this.limit = Math.min(OPERATION_BUDGET, Math.max(1, Math.floor(limit))); this.remaining = this.limit; this.depth = 0; this.bufferRemaining = BUFFER_BUDGET; this.globals = globals(amount => this.consume(amount));
    const results = value => value instanceof Tuple ? value.values : value === null ? [] : [value];
    this.globals.set('pcall', native((fn, ...args) => {
      try { return new Tuple([true, ...results(this.call(fn, args))]); }
      catch (error) { if (error instanceof DataOnlyBoundaryError) throw error; return new Tuple([false, String(error?.message ?? error)]); }
    }));
    this.globals.set('xpcall', native((fn, handler, ...args) => {
      try { return new Tuple([true, ...results(this.call(fn, args))]); }
      catch (error) { if (error instanceof DataOnlyBoundaryError) throw error; return new Tuple([false, ...results(this.call(handler, [String(error?.message ?? error)]))]); }
    }));
    const buffer = this.globals.get('buffer');
    const checkBuffer = value => { assert(value instanceof Table && value.tag === 'buffer' && Buffer.isBuffer(value.bytes)); return value.bytes; };
    const range = (bytes, offset, width) => { assert(Number.isInteger(offset) && offset >= 0 && offset <= bytes.length - width, 'Buffer access out of bounds'); };
    const allocate = size => {
      assert(Number.isInteger(size) && size >= 0 && size <= MAX_BUFFER_SIZE, 'Buffer size out of bounds');
      assert(size <= this.bufferRemaining, 'Initializer buffer allocation budget exceeded'); this.bufferRemaining -= size;
      const value = new Table([], 'buffer'); value.bytes = Buffer.alloc(size); return value;
    };
    buffer.set('create', native(size => allocate(size)));
    buffer.set('fromstring', native(value => { assert(typeof value === 'string'); const data = Buffer.from(value, 'latin1'), out = allocate(data.length); data.copy(out.bytes); this.consume(data.length); return out; }));
    buffer.set('tostring', native(value => { const data = checkBuffer(value); this.consume(data.length); return data.toString('latin1'); }));
    buffer.set('len', native(value => checkBuffer(value).length));
    buffer.set('readu8', native((value, offset) => { const data = checkBuffer(value); range(data, offset, 1); this.consume(1); return data.readUInt8(offset); }));
    buffer.set('readu32', native((value, offset) => { const data = checkBuffer(value); range(data, offset, 4); this.consume(4); return data.readUInt32LE(offset); }));
    buffer.set('writeu8', native((value, offset, byte) => {
      const data = checkBuffer(value); range(data, offset, 1); assert(Number.isInteger(byte) && byte >= 0 && byte <= 255, 'Invalid buffer byte');
      this.consume(1); data.writeUInt8(byte, offset); return null;
    }));
    buffer.set('writeu32', native((value, offset, word) => {
      const data = checkBuffer(value); range(data, offset, 4); assert(Number.isInteger(word) && word >= 0 && word <= 0xffffffff, 'Invalid buffer word');
      this.consume(4); data.writeUInt32LE(word, offset); return null;
    }));
    buffer.set('copy', native((target, targetOffset, source, sourceOffset, count) => {
      const to = checkBuffer(target), from = checkBuffer(source);
      assert(Number.isInteger(count) && count >= 0, 'Invalid buffer copy length'); range(to, targetOffset, count); range(from, sourceOffset, count);
      this.consume(count); from.copy(to, targetOffset, sourceOffset, sourceOffset + count); return null;
    }));
  }
  tick() { assert(--this.remaining > 0, 'Constant initializer operation budget exceeded'); }
  consume(amount) { assert(Number.isSafeInteger(amount) && amount >= 0 && amount <= this.remaining, 'Constant initializer operation budget exceeded'); this.remaining -= amount; }
  get(v, k) { assert(v instanceof Table, 'Initializer indexing requires a data table'); return v.get(k) ?? null; }
  call(fn, args) {
    if (fn?.ast && this.callMode === 'data-only-prefix') throw new DataOnlyBoundaryError();
    this.tick(); assert(fn && !(fn instanceof Table) && ++this.depth < 64, 'Unsupported initializer call');
    try {
      if (fn.native) return fn.native(...args);
      assert(fn.ast); const scope = new Scope(fn.scope); fn.ast.args.forEach((a, i) => scope.set(key(a), args[i] ?? null)); scope.varargs = args.slice(fn.ast.args.length);
      const r = this.block(fn.ast.body, scope); return r?.return ? new Tuple(r.values) : null;
    } finally { this.depth--; }
  }
  list(nodes, scope) { return nodes.flatMap((n, i) => { const v = this.expr(n, scope); return i === nodes.length - 1 && v instanceof Tuple ? v.values : [first(v)]; }); }
  expr(n, s) {
    this.tick(); n = unwrap(n); assert(n, 'Missing initializer expression');
    switch (n.type) {
      case 'AstExprConstantNil': return null;
      case 'AstExprConstantNumber': case 'AstExprConstantString': case 'AstExprConstantBool': return n.value;
      case 'AstExprLocal': return s.getLocal(key(n));
      case 'AstExprGlobal': assert(this.globals.has(n.global), `Initializer capability denied: ${n.global}`); return this.globals.get(n.global);
      case 'AstExprVarargs': return new Tuple(s.varargs || s.parent?.varargs || []);
      case 'AstExprFunction': return { ast: n, scope: s };
      case 'AstExprTable': { const out = new Table(); let i = 1; for (const it of n.items) { const v = first(this.expr(it.value, s)); out.set(it.kind === 'item' ? i++ : first(this.expr(it.key, s)), v); } return out; }
      case 'AstExprIndexName': return this.get(first(this.expr(n.expr, s)), n.index);
      case 'AstExprIndexExpr': return this.get(first(this.expr(n.expr, s)), first(this.expr(n.index, s)));
      case 'AstExprCall': { const args = this.list(n.args, s); if (n.self) args.unshift(first(this.expr(n.func.expr, s))); try { return this.call(first(this.expr(n.func, s)), args); } catch (e) { if (!e.location) { e.location = n.location; e.message += ` at ${n.location}`; } throw e; } }
      case 'AstExprUnary': { const v = first(this.expr(n.expr, s)); if (n.op === 'Not') return !truth(v); if (n.op === 'Len') return typeof v === 'string' ? v.length : v.array().length; assert(n.op === 'Minus' && typeof v === 'number'); return -v; }
      case 'AstExprBinary': {
        const a = first(this.expr(n.left, s)); if (n.op === 'And') return truth(a) ? first(this.expr(n.right, s)) : a; if (n.op === 'Or') return truth(a) ? a : first(this.expr(n.right, s));
        const b = first(this.expr(n.right, s)); if (n.op === 'CompareEq') return a === b; if (n.op === 'CompareNe') return a !== b;
        if (n.op === 'Concat') return String(a) + String(b);
        if (n.op === 'Mul' && a instanceof Table && a.tag === 'CFrame' && b instanceof Table && b.tag === 'Vector3') {
          const r = a.rotation, v = [b.get('X'), b.get('Y'), b.get('Z')]; return vector(...[0, 3, 6].map(i => r.slice(i, i + 3).reduce((sum, x, j) => sum + x * v[j], 0)));
        }
        assert(typeof a === 'number' && typeof b === 'number', `Non-numeric initializer ${n.op}`);
        return arithmetic({ type: 'AstExprBinary', op: n.op, left: { type: 'AstExprConstantNumber', value: a }, right: { type: 'AstExprConstantNumber', value: b } });
      }
      default: throw Error(`Unsupported initializer expression ${n.type}`);
    }
  }
  assign(n, value, s) {
    n = unwrap(n); if (n.type === 'AstExprLocal') return s.put(key(n), value);
    assert(['AstExprIndexName', 'AstExprIndexExpr'].includes(n.type), 'Initializer global assignment denied');
    const v = first(this.expr(n.expr, s)); assert(v instanceof Table && v !== this.globals && ![...this.globals.values()].includes(v), 'Initializer library mutation denied');
    const k = n.type === 'AstExprIndexName' ? n.index : first(this.expr(n.index, s)); assert(v.size < 100000, 'Initializer table budget exceeded'); v.set(k, value);
  }
  block(n, s) { for (const st of n?.body || []) { const r = this.stat(st, s); if (r) return r; } return null; }
  stat(n, s) {
    this.tick(); switch (n.type) {
      case 'AstStatBlock': return this.block(n, new Scope(s));
      case 'AstStatLocal': { const values = this.list(n.values, s); n.vars.forEach((v, i) => s.set(key(v), values[i] ?? null)); break; }
      case 'AstStatLocalFunction': s.set(key(n.name), { ast: n.func, scope: s }); break;
      case 'AstStatAssign': { const values = this.list(n.values, s); n.vars.forEach((v, i) => this.assign(v, values[i] ?? null, s)); break; }
      case 'AstStatCompoundAssign': { const value = arithmetic({ type: 'AstExprBinary', op: n.op, left: { type: 'AstExprConstantNumber', value: first(this.expr(n.var, s)) }, right: { type: 'AstExprConstantNumber', value: first(this.expr(n.value, s)) } }); this.assign(n.var, value, s); break; }
      case 'AstStatExpr': first(this.expr(n.expr, s)); break;
      case 'AstStatReturn': return { return: true, values: this.list(n.list, s) };
      case 'AstStatIf': { const branch = truth(first(this.expr(n.condition, s))) ? n.thenbody : n.elsebody; return branch?.type === 'AstStatBlock' ? this.block(branch, new Scope(s)) : branch ? this.stat(branch, s) : null; }
      case 'AstStatWhile': while (truth(first(this.expr(n.condition, s)))) { const r = this.block(n.body, new Scope(s)); if (r?.break) break; if (r) return r; } break;
      case 'AstStatRepeat': for (;;) { const scope = new Scope(s), r = this.block(n.body, scope); if (r?.break) break; if (r) return r; if (truth(first(this.expr(n.condition, scope)))) break; } break;
      case 'AstStatFor': { const from = first(this.expr(n.from, s)), to = first(this.expr(n.to, s)), step = n.step ? first(this.expr(n.step, s)) : 1; assert(Number.isFinite(step) && step !== 0); for (let i = from; step > 0 ? i <= to : i >= to; i += step) { this.tick(); const scope = new Scope(s); scope.set(key(n.var), i); const r = this.block(n.body, scope); if (r?.break) break; if (r) return r; } break; }
      case 'AstStatForIn': {
        const iterator = first(this.expr(n.values[0], s));
        const entries = iterator instanceof Table ? [...iterator.entries()] : iterator?.iterator;
        assert(entries && n.values.length === 1, 'Unsupported initializer iterator');
        for (const values of entries) { const scope = new Scope(s); n.vars.forEach((v, i) => scope.set(key(v), values[i] ?? null)); const r = this.block(n.body, scope); if (r?.break) break; if (r) return r; }
        break;
      }
      case 'AstStatBreak': return { break: true };
      default: throw Error(`Unsupported initializer statement ${n.type}`);
    }
    return null;
  }
}
function walk(n, fn) { if (!n || typeof n !== 'object') return; if (n.type) fn(n); for (const [k, v] of Object.entries(n)) { if (['local', 'vars', 'name'].includes(k)) continue; if (Array.isArray(v)) v.forEach(x => walk(x, fn)); else walk(v, fn); } }
function initialize(main, binding, strings, operationBudget = OPERATION_BUDGET) {
  const candidates = [];
  walk(main.body, n => {
    if (n.type !== 'AstExprCall' || unwrap(n.func)?.type !== 'AstExprGlobal' || unwrap(n.func).global !== 'pcall' || n.args.length !== 1) return;
    const fn = unwrap(n.args[0]); if (fn?.type !== 'AstExprFunction') return;
    const ret = fn.body.body.at(-1); if (ret?.type === 'AstStatReturn' && unwrap(ret.list[0])?.type === 'AstExprTable' && unwrap(ret.list[0]).items.length > 15) candidates.push(fn);
  });
  assert.equal(candidates.length, 1, 'Unsupported constant initializer layout');
  const fn = candidates[0], evaluator = new Evaluator(operationBudget), scope = new Scope(); scope.set(binding, array(strings));
   
   
  const declared = new Set(); walk(fn, n => { if (n.type === 'AstStatLocal') n.vars.forEach(v => declared.add(key(v))); if (n.type === 'AstStatLocalFunction') declared.add(key(n.name)); if (n.type === 'AstExprFunction') n.args.forEach(v => declared.add(key(v))); if (n.type === 'AstStatFor') declared.add(key(n.var)); if (n.type === 'AstStatForIn') n.vars.forEach(v => declared.add(key(v))); });
  const external = new Set(); walk(fn, n => { if (n.type === 'AstExprLocal' && !declared.has(key(n)) && key(n) !== binding) external.add(key(n)); });
  assert.equal(external.size, 1, 'Unsupported initializer captures');
  scope.set([...external][0], native(v => { assert(v instanceof Table && v.tag === 'Instance', 'Initializer tracker accepts only modeled instances'); return v; }));
  const value = first(evaluator.call({ ast: fn, scope }, [])); assert(value instanceof Table);
  return { value, evaluator, binding, scope, operations: evaluator.limit - evaluator.remaining };
}
function stream(main, initialized, strings, decodedStream) {
  const statements = main.body.body;
  const cut = statements.findIndex(n => n.type === 'AstStatLocal' && n.vars.length > 15 && n.values.length === n.vars.length && n.values.every(v => v.type === 'AstExprIndexName'));
  assert(cut >= 0, 'Unsupported main library boundary');
  const evaluator = initialized.evaluator, scope = new Scope(initialized.scope); scope.set(initialized.binding, array(strings));
  scope.set(key(unwrap(statements[cut].values[0].expr)), initialized.value);
  const previousCallMode = evaluator.callMode;
  evaluator.callMode = 'data-only-prefix';
  try {
     
     
     
    let prefixStart = -1, prefixEnd = -1;
    if (decodedStream) {
      const { profile, bytes } = decodedStream;
      assert(profile.directReader && profile.decodedPrefix && Buffer.isBuffer(bytes), 'Invalid independently decoded stream');
      prefixStart = statements.indexOf(profile.decodedPrefix.start);
      prefixEnd = statements.indexOf(profile.decodedPrefix.end);
      assert(prefixStart >= cut && prefixEnd > prefixStart, 'Unlinked decoded prefix');
      const scratch = new Set();
      statements.slice(prefixStart, prefixEnd).forEach(st => walk(st, n => {
        if (n.type === 'AstStatLocal') n.vars.forEach(v => scratch.add(key(v)));
        if (n.type === 'AstStatLocalFunction') scratch.add(key(n.name));
        if (n.type === 'AstStatFor') scratch.add(key(n.var));
        if (n.type === 'AstStatForIn') n.vars.forEach(v => scratch.add(key(v)));
      }));
       
       
       
      const pure = new Set(['table.concat', 'table.create', 'string.byte', 'string.pack', 'string.sub',
        'bit32.bxor', 'bit32.lshift', 'bit32.rshift']);
      const inspect = node => walk(node, n => {
        assert(!['AstExprFunction', 'AstStatLocalFunction', 'AstStatFunction', 'AstStatReturn', 'AstStatWhile',
          'AstStatRepeat', 'AstStatCompoundAssign'].includes(n.type), 'Unsupported decoded prefix effect');
        if (n.type === 'AstExprLocal') assert(scratch.has(key(n)), 'Decoded prefix reads external binding');
        if (n.type === 'AstExprGlobal') assert(['table', 'string', 'bit32'].includes(n.global), 'Decoded prefix reads external global');
        if (n.type === 'AstExprCall') {
          const fn = unwrap(n.func), base = unwrap(fn?.expr);
          assert(!n.self && fn?.type === 'AstExprIndexName' && base?.type === 'AstExprGlobal'
            && pure.has(base.global + '.' + fn.index), 'Unsupported decoded prefix call');
        }
        if (n.type === 'AstStatAssign') for (const target of n.vars) {
          let root = unwrap(target);
          while (['AstExprIndexExpr', 'AstExprIndexName'].includes(root?.type)) root = unwrap(root.expr);
          assert(root?.type === 'AstExprLocal' && scratch.has(key(root)), 'Decoded prefix writes external binding');
          inspect(target);  
        }
      });
      statements.slice(prefixStart, prefixEnd + 1).forEach(inspect);
      statements.slice(prefixEnd + 1).forEach(st => walk(st, n => {
        assert(n.type !== 'AstExprLocal' || !scratch.has(key(n)), 'Decoded prefix scratch binding escapes');
      }));
    }
    let stop = -1;
    for (let i = cut; i < statements.length; i++) {
      if (i === prefixStart) {
        const output = statements[prefixEnd];
        assert(output.type === 'AstStatLocal' && output.vars.length === 1, 'Invalid decoded prefix output');
        scope.set(key(output.vars[0]), decodedStream.bytes.toString('latin1'));
        i = prefixEnd; continue;
      }
      let usesBuffer = false;
      walk(statements[i], n => {
        if (n.type === 'AstExprIndexName' && unwrap(n.expr)?.type === 'AstExprGlobal' && unwrap(n.expr).global === 'buffer') usesBuffer = true;
      });
      if (usesBuffer) { stop = i; break; }
      assert(!evaluator.stat(statements[i], scope), 'Unexpected return in data-only main prefix');
    }
    assert(stop > cut, 'Unsupported main cipher boundary');
    const bytes = [...scope.values()].filter(v => typeof v === 'string' && v.startsWith('SVCP'));
    assert.equal(bytes.length, 1, 'Main stream did not decode to a unique SVCP');
    const tables = [...initialized.value.values()].filter(v => v instanceof Table && v.array().includes('SVCP'));
    assert.equal(tables.length, 1); const values = tables[0].array(), context = values[values.indexOf('SVCP') + 1]; assert(typeof context === 'string');
    return { bytes: Buffer.from(bytes[0], 'latin1'), context: Buffer.from(context, 'latin1'), operations: evaluator.limit - evaluator.remaining };
  } finally {
    evaluator.callMode = previousCallMode;
  }
}
module.exports = { initialize, stream, Evaluator, Scope, Table, Tuple, array, native, first, key, unwrap, walk,
  OPERATION_BUDGET };
