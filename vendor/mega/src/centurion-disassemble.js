'use strict';

const assert = require('node:assert/strict');
const { Scope, Table, Tuple, first, key, unwrap, truth } = require('./centurion-evaluate');
const { walk, sourceAt } = require('./centurion-unpack');

const operators = { Add: '+', Sub: '-', Mul: '*', Div: '/', FloorDiv: '//', Mod: '%', Pow: '^',
  Concat: '..', And: 'and', Or: 'or', CompareEq: '==', CompareNe: '~=', CompareLt: '<',
  CompareLe: '<=', CompareGt: '>', CompareGe: '>=' };

class Expression {
  constructor(text, multi = false, flow = null, boolean = false) { this.text = text; this.multi = multi; this.flow = flow; this.boolean = boolean; }
}

class DeferUnroll extends Error {
  constructor(loop) { super('Runtime-dependent loop control'); this.loop = loop; }
}

function quote(text) {
  return '"' + Array.from(text, char => {
    const code = char.charCodeAt(0);
    return char === '"' ? '\\"' : char === '\\' ? '\\\\' : code >= 32 && code <= 126 ? char : '\\' + String(code).padStart(3, '0');
  }).join('') + '"';
}

function bindings(state) {
  const names = new Map(), result = new Map();
  walk(state.ast, node => { if (node.type === 'AstLocal') names.set(node.location, node.name); });
  for (let scope = state.boundary.fn.scope; scope; scope = scope.parent) {
    for (const [location, value] of scope) if (!result.has(names.get(location))) result.set(names.get(location), value);
  }
  return { names, values: result };
}

function constants(state) {
  const { values } = bindings(state), pool = values.get('ft'), decoder = values.get('TF'), sealed = values.get('ag');
  assert(pool instanceof Table && decoder?.ast, 'Unsupported Centurion constant decoder');
  const start = sealed?.get(1), end = start + (sealed?.get(2) || 0), entries = [];
  for (const [id, offset] of pool) {
    if (Number.isInteger(start) && offset >= start && offset < end) {
      entries.push({ id, offset, resolved: false, reason: 'runtime-key-encrypted-region' });
      continue;
    }
    const value = first(state.evaluator.call(decoder, [id]));
    if (typeof value === 'string') entries.push({ id, offset, resolved: true, type: 'string', value, byteLength: value.length });
    else if (typeof value === 'number') entries.push({ id, offset, resolved: true, type: 'number',
      value: Number.isFinite(value) ? value : { number: String(value) } });
    else if (value instanceof Table && value.tag === 'buffer') entries.push({ id, offset, resolved: true, type: 'buffer',
      byteLength: value.bytes.length, base64: value.bytes.toString('base64') });
    else if (value === null || typeof value === 'boolean') entries.push({ id, offset, resolved: true, type: value === null ? 'nil' : 'boolean', value });
    else throw Error('Unsupported Centurion constant type');
  }
  return entries;
}

class Specializer {
  constructor(state) {
    this.state = state;
    this.engine = state.evaluator;
    const { names, values } = bindings(state);
    this.names = names;
    this.bindings = values;
    this.references = new Map();
    this.helpers = new Set();
    this.data = [];
    this.dataIds = new Map();
    this.unresolved = [];
    this.loops = [];
    this.sealedIds = new Map();
    const sealed = values.get('ag'), pool = values.get('ft');
    for (const [id, offset] of pool || []) if (sealed && offset >= sealed.get(1) && offset < sealed.get(1) + sealed.get(2)) this.sealedIds.set(id, true);
    this.references.set(this.engine.globals, 'environment');
    for (const [name, value] of this.engine.globals) {
      if (value && typeof value === 'object' && !this.references.has(value)) this.references.set(value, name);
      if (value instanceof Table) for (const [field, member] of value) {
        if (member?.native && !this.references.has(member)) this.references.set(member, `${name}.${field}`);
      }
    }
    // These closures decode instruction words; program calls remain symbolic.
    for (const name of ['Y', 'Q', 'C', 'Z', 'B', 'U', 'M', 'I', 'cZ']) if (values.get(name)?.ast || values.get(name)?.native) this.helpers.add(values.get(name));
    const mutate = values.get('n')?.get(49);
    if (mutate) this.helpers.add(mutate);
    for (const [library, fields] of [['math', ['floor', 'ceil', 'abs', 'min', 'max']],
      ['bit32', ['band', 'bor', 'bxor', 'bnot', 'lshift', 'rshift', 'lrotate', 'rrotate', 'extract']]]) {
      for (const field of fields) {
        const fn = this.engine.globals.get(library)?.get(field);
        if (fn?.native) this.helpers.add(fn);
      }
    }
    this.references.set(values.get('eB'), 'unlock_constant_region');
    this.references.set(values.get('QT'), 'bootstrap_continuation');
  }

  text(value, active = new Set()) {
    if (value instanceof Expression) return value.text;
    if (value === null || value === undefined) return 'nil';
    if (typeof value === 'string') return quote(value);
    if (typeof value === 'boolean') return String(value);
    if (typeof value === 'number') return Number.isNaN(value) ? '(0/0)' : value === Infinity ? 'math.huge'
      : value === -Infinity ? '-math.huge' : Object.is(value, -0) ? '-0.0' : String(value);
    if (this.references.has(value)) return this.references.get(value);
    if (value instanceof Tuple) return value.values.map(v => this.text(v, active)).join(', ');
    if (value instanceof Table && value.tag !== 'buffer' && value.size < 20 && !active.has(value)) {
      active.add(value);
      const fields = [...value].map(([k, v]) => `[${this.text(k, active)}] = ${this.text(v, active)}`);
      active.delete(value);
      return '{' + fields.join(', ') + '}';
    }
    if (!this.dataIds.has(value)) {
      const id = this.data.length; this.dataIds.set(value, id);
      this.data.push(value?.ast ? { id, type: 'helper', location: value.ast.location,
        source: sourceAt(this.state.bytes, value.ast.location) } : { id, type: value?.tag || 'table', size: value?.size });
    }
    return (value?.ast || value?.native ? 'helper_' : 'data_') + this.dataIds.get(value);
  }

  binary(op, a, b) {
    if (a instanceof Expression && a.flow) {
      return this.choose(a.flow.condition, this.binary(op, a.flow.yes, b), this.binary(op, a.flow.no, b));
    }
    if (b instanceof Expression && b.flow) {
      return this.choose(b.flow.condition, this.binary(op, a, b.flow.yes), this.binary(op, a, b.flow.no));
    }
    if (!(a instanceof Expression) && !(b instanceof Expression)) {
      switch (op) {
        case 'And': return truth(a) ? b : a;
        case 'Or': return truth(a) ? a : b;
        case 'CompareEq': return a === b;
        case 'CompareNe': return a !== b;
        case 'CompareLt': return a < b;
        case 'CompareLe': return a <= b;
        case 'CompareGt': return a > b;
        case 'CompareGe': return a >= b;
        case 'Concat': return String(a) + String(b);
        default:
          assert(typeof a === 'number' && typeof b === 'number', 'Static arithmetic requires numeric operands');
          if (op === 'Add') return a + b;
          if (op === 'Sub') return a - b;
          if (op === 'Mul') return a * b;
          if (op === 'Div') return a / b;
          if (op === 'FloorDiv') return Math.floor(a / b);
          if (op === 'Mod') return a - Math.floor(a / b) * b;
          if (op === 'Pow') return a ** b;
      }
    }
    if (a instanceof Expression && a.boolean && op === 'And') return this.choose(a, b, false);
    if (a instanceof Expression && a.boolean && op === 'Or') return this.choose(a, true, b);
    assert(operators[op], `Unsupported disassembly operator ${op}`);
    return new Expression(`(${this.text(a)} ${operators[op]} ${this.text(b)})`, false, null, op.startsWith('Compare'));
  }

  choose(condition, yes, no) {
    if (!(condition instanceof Expression)) return truth(condition) ? yes : no;
    if (yes === no) return yes;
    return new Expression(`(if ${this.text(condition)} then ${this.text(yes)} else ${this.text(no)})`, false,
      { condition, yes, no }, [yes, no].every(value => typeof value === 'boolean' || value instanceof Expression && value.boolean));
  }

  flow(value) {
    if (value instanceof Expression && value.flow) return { kind: 'branch', condition: value.flow.condition.text,
      yes: this.flow(value.flow.yes), no: this.flow(value.flow.no) };
    return typeof value === 'number' ? { kind: 'jump', target: value } : { kind: 'unresolved', expression: this.text(value) };
  }

  index(base, index) {
    if (base === this.registers) {
      if (typeof index === 'number' && index < 0 && base.has(index)) return base.get(index);
      return new Expression(`registers[${this.text(index)}]`);
    }
    if (base instanceof Expression || index instanceof Expression) return new Expression(`${this.text(base)}[${this.text(index)}]`);
    assert(base instanceof Table, 'Cannot resolve a static non-table index');
    if (base.meta && base.get(-2) instanceof Table) {
      const id = base.get(-2).get(index);
      if (this.sealedIds.has(id)) {
        this.unresolved.push({ constant: id });
        return new Expression(`encrypted_constant_${id}`);
      }
    }
    return this.engine.get(base, index);
  }

  expr(node, scope) {
    this.engine.tick();
    if (node.type === 'AstExprGroup') {
      const value = first(this.expr(node.expr, scope));
      return value instanceof Expression ? new Expression('(' + value.text + ')', false, value.flow, value.boolean) : value;
    }
    const n = unwrap(node);
    switch (n.type) {
      case 'AstExprConstantNil': return null;
      case 'AstExprConstantBool': case 'AstExprConstantNumber': case 'AstExprConstantString': return n.value;
      case 'AstExprLocal': return scope.getLocal(key(n));
      case 'AstExprGlobal': return new Expression(n.global);
      case 'AstExprVarargs': return new Expression('...', true);
      case 'AstExprIndexExpr': return this.index(first(this.expr(n.expr, scope)), first(this.expr(n.index, scope)));
      case 'AstExprIndexName': return this.index(first(this.expr(n.expr, scope)), n.index);
      case 'AstExprUnary': {
        const value = first(this.expr(n.expr, scope));
        if (!(value instanceof Expression)) {
          if (n.op === 'Not') return !truth(value);
          if (n.op === 'Minus') { assert(typeof value === 'number'); return -value; }
          if (n.op === 'Len') return typeof value === 'string' ? value.length : value.array().length;
        }
        assert(['Not', 'Minus', 'Len'].includes(n.op));
        return new Expression(`(${n.op === 'Not' ? 'not ' : n.op === 'Minus' ? '-' : '#'}${this.text(value)})`, false, null, n.op === 'Not');
      }
      case 'AstExprBinary': {
        const left = first(this.expr(n.left, scope));
        if (!(left instanceof Expression)) {
          if (n.op === 'And' && !truth(left)) return left;
          if (n.op === 'Or' && truth(left)) return left;
        }
        return this.binary(n.op, left, first(this.expr(n.right, scope)));
      }
      case 'AstExprIfElse': {
        const condition = first(this.expr(n.condition, scope));
        if (!(condition instanceof Expression)) return first(this.expr(truth(condition) ? n.trueExpr : n.falseExpr, scope));
        return this.choose(condition, first(this.expr(n.trueExpr, scope)), first(this.expr(n.falseExpr, scope)));
      }
      case 'AstExprCall': {
        const fn = first(this.expr(n.func, scope)), args = this.list(n.args, scope);
        if (n.self) args.unshift(first(this.expr(n.func.expr, scope)));
        if (!(fn instanceof Expression) && this.helpers.has(fn) && args.every(value => !(value instanceof Expression))) return this.engine.call(fn, args);
        return new Expression(`${this.text(fn)}(${args.map(value => this.text(value)).join(', ')})`, true);
      }
      case 'AstExprTable': {
        return new Expression('{' + n.items.map(item => {
          const value = this.text(first(this.expr(item.value, scope)));
          return item.kind === 'item' ? value : `[${this.text(first(this.expr(item.key, scope)))}] = ${value}`;
        }).join(', ') + '}');
      }
      default: throw Error(`Unsupported disassembly expression ${n.type}`);
    }
  }

  list(nodes, scope) {
    return nodes.flatMap((node, index) => {
      const value = this.expr(node, scope);
      return index === nodes.length - 1 && value instanceof Tuple ? value.values : [first(value)];
    });
  }

  localName(location) {
    return location === this.pcKey ? 'pc' : 'v_' + location.replace(/[^\d]+/g, '_');
  }

  target(node, scope) {
    const n = unwrap(node);
    if (n.type === 'AstExprLocal') return { scope: scope.find(key(n)), key: key(n), local: true };
    assert(['AstExprIndexExpr', 'AstExprIndexName'].includes(n.type));
    return { table: first(this.expr(n.expr, scope)), index: n.type === 'AstExprIndexName' ? n.index : first(this.expr(n.index, scope)) };
  }

  assign(target, value, lines, dynamic) {
    if (target.local) {
      if (target.key === this.pcKey) { target.scope.set(target.key, value); return; }
      if (this.runtimeLocals.has(target.key) || value instanceof Expression || dynamic) {
        const name = this.localName(target.key);
        lines.push(`${name} = ${this.text(value)}`);
        target.scope.set(target.key, new Expression(name));
      } else target.scope.set(target.key, value);
      return;
    }
    if (target.table instanceof Table && target.table !== this.registers && !(target.index instanceof Expression) && !(value instanceof Expression)) {
      assert(this.mutableTables.has(target.table), 'Static write outside instruction columns');
      assert(!dynamic, 'Instruction mutation depends on program data');
      this.journal.push({ table: target.table, key: target.index, had: target.table.has(target.index), value: target.table.get(target.index) });
      target.table.set(target.index, value);
    } else lines.push(`${target.table === this.registers ? 'registers' : this.text(target.table)}[${this.text(target.index)}] = ${this.text(value)}`);
  }

  block(node, scope, lines, dynamic = false) {
    if (!node) return null;
    if (node.type !== 'AstStatBlock') return this.stat(node, scope, lines, dynamic);
    for (const stat of node.body) {
      const result = this.stat(stat, scope, lines, dynamic);
      if (result) return result;
    }
    return null;
  }

  clone(scope) {
    if (scope === this.staticParent) return scope;
    const cloned = new Scope(this.clone(scope.parent));
    for (const [key, value] of scope) cloned.set(key, value);
    return cloned;
  }

  promoteAssigned(node, scope, lines) {
    if (!node) return;
    const assigned = new Set();
    walk(node, n => {
      const targets = n.type === 'AstStatAssign' ? n.vars : n.type === 'AstStatCompoundAssign' ? [n.var] : [];
      for (const target of targets) if (unwrap(target).type === 'AstExprLocal') assigned.add(key(unwrap(target)));
    });
    for (const id of assigned) {
      if (id === this.pcKey) continue;
      let owner = scope;
      while (owner && owner !== this.staticParent && !owner.has(id)) owner = owner.parent;
      if (!owner || owner === this.staticParent || owner.get(id) instanceof Expression) continue;
      const name = this.localName(id);
      lines.push(`${name} = ${this.text(owner.get(id))}`);
      owner.set(id, new Expression(name));
    }
  }

  loopBody(node, scope, lines, dynamic, loop = { unrolled: false }) {
    this.loops.push(loop);
    try { return this.block(node, scope, lines, dynamic); }
    finally { this.loops.pop(); }
  }

  unroll(n, scope, lines, dynamic, from, to, step) {
    const loop = { unrolled: true }, saved = [];
    for (let owner = scope; owner && owner !== this.staticParent; owner = owner.parent) saved.push([owner, [...owner]]);
    const start = lines.length, journal = this.journal.length, unresolved = this.unresolved.length;
    try {
      for (let i = from; step > 0 ? i <= to : i >= to; i += step) {
        const iteration = new Scope(scope); iteration.set(key(n.var), i);
        const result = this.loopBody(n.body, iteration, lines, dynamic, loop);
        if (result?.break) break;
        if (result && !result.continue) return { complete: true, result };
      }
      return { complete: true, result: null };
    } catch (error) {
      if (!(error instanceof DeferUnroll) || error.loop !== loop) throw error;
      // An unknown condition can skip only part of an iteration. Keep a real
      // loop in that case, undoing all speculative locals and column writes.
      for (const entry of this.journal.splice(journal).reverse()) {
        if (entry.had) entry.table.set(entry.key, entry.value); else entry.table.delete(entry.key);
      }
      for (const [owner, entries] of saved) { owner.clear(); for (const [id, value] of entries) owner.set(id, value); }
      lines.length = start; this.unresolved.length = unresolved;
      return { complete: false };
    }
  }

  unrollWhile(n, scope, lines, dynamic) {
    const loop = { unrolled: true }, saved = [];
    for (let owner = scope; owner && owner !== this.staticParent; owner = owner.parent) saved.push([owner, [...owner]]);
    const start = lines.length, journal = this.journal.length, unresolved = this.unresolved.length;
    try {
      for (let count = 0; count < 128; count++) {
        const condition = first(this.expr(n.condition, scope));
        if (condition instanceof Expression) throw new DeferUnroll(loop);
        if (!truth(condition)) return { complete: true, result: null };
        const result = this.loopBody(n.body, new Scope(scope), lines, dynamic, loop);
        if (result?.break) return { complete: true, result: null };
        if (result && !result.continue) return { complete: true, result };
      }
      throw new DeferUnroll(loop);
    } catch (error) {
      if (!(error instanceof DeferUnroll) || error.loop !== loop) throw error;
      for (const entry of this.journal.splice(journal).reverse()) {
        if (entry.had) entry.table.set(entry.key, entry.value); else entry.table.delete(entry.key);
      }
      for (const [owner, entries] of saved) { owner.clear(); for (const [id, value] of entries) owner.set(id, value); }
      lines.length = start; this.unresolved.length = unresolved;
      return { complete: false };
    }
  }

  stat(n, scope, lines, dynamic = false) {
    this.engine.tick();
    switch (n.type) {
      case 'AstStatLocal': {
        const values = this.list(n.values, scope);
        if (values.at(-1) instanceof Expression && values.at(-1).multi && n.vars.length > values.length) {
          const names = n.vars.map(variable => this.localName(key(variable)));
          lines.push(`local ${names.join(', ')} = ${values.map(value => this.text(value)).join(', ')}`);
          n.vars.forEach((variable, index) => scope.set(key(variable), new Expression(names[index])));
          break;
        }
        n.vars.forEach((variable, index) => {
          const value = values[index] ?? null, id = key(variable);
          if (value instanceof Expression) {
            const name = this.localName(id); lines.push(`local ${name} = ${this.text(value)}`); scope.set(id, new Expression(name));
          } else scope.set(id, value);
        });
        break;
      }
      case 'AstStatAssign': {
        const targets = n.vars.map(variable => this.target(variable, scope)), values = this.list(n.values, scope);
        if (values.at(-1) instanceof Expression && values.at(-1).multi && targets.length > values.length) {
          assert(targets.every(target => target.local || target.table === this.registers || target.table instanceof Expression), 'Static instruction write from a multivalue call');
          const names = targets.map(target => target.local ? this.localName(target.key)
            : `${target.table === this.registers ? 'registers' : this.text(target.table)}[${this.text(target.index)}]`);
          lines.push(names.join(', ') + ' = ' + values.map(value => this.text(value)).join(', '));
          targets.forEach((target, index) => { if (target.local) target.scope.set(target.key, new Expression(names[index])); });
          break;
        }
        // Preserve Lua's simultaneous assignment when any target is dynamic.
        if (targets.length > 1 && targets.some(target => !target.local && (target.table === this.registers || target.table instanceof Expression))) {
          assert(targets.every(target => !target.local && (target.table === this.registers || target.table instanceof Expression)), 'Mixed static/runtime simultaneous assignment');
          lines.push(targets.map(target => `${target.table === this.registers ? 'registers' : this.text(target.table)}[${this.text(target.index)}]`).join(', ')
            + ' = ' + values.map(value => this.text(value)).join(', '));
        } else targets.forEach((target, index) => this.assign(target, values[index] ?? null, lines, dynamic));
        break;
      }
      case 'AstStatCompoundAssign': this.assign(this.target(n.var, scope), this.binary(n.op,
        first(this.expr(n.var, scope)), first(this.expr(n.value, scope))), lines, dynamic); break;
      case 'AstStatExpr': {
        const result = this.expr(n.expr, scope); if (result instanceof Expression) lines.push(result.text); break;
      }
      case 'AstStatIf': {
        const condition = first(this.expr(n.condition, scope));
        if (!(condition instanceof Expression)) return this.block(truth(condition) ? n.thenbody : n.elsebody, new Scope(scope), lines, dynamic);
        this.promoteAssigned(n.thenbody, scope, lines);
        this.promoteAssigned(n.elsebody, scope, lines);
        const before = new Map();
        for (let p = scope; p && p !== this.staticParent; p = p.parent) for (const [key, value] of p) if (!before.has(key)) before.set(key, value);
        const thenScope = this.clone(scope), elseScope = this.clone(scope), yes = [], no = [];
        const yesResult = this.block(n.thenbody, new Scope(thenScope), yes, true);
        const noResult = this.block(n.elsebody, new Scope(elseScope), no, true);
        lines.push(`if ${condition.text} then`, ...yes.map(line => '  ' + line));
        if (no.length) lines.push('else', ...no.map(line => '  ' + line));
        lines.push('end');
        for (const [id, previous] of before) {
          const a = thenScope.getLocal(id), b = elseScope.getLocal(id);
          if (a !== previous || b !== previous) scope.put(id, id === this.pcKey ? this.choose(condition, a, b) : new Expression(this.localName(id)));
        }
        return yesResult && noResult ? yesResult : null;
      }
      case 'AstStatFor': {
        const from = first(this.expr(n.from, scope)), to = first(this.expr(n.to, scope)), step = n.step ? first(this.expr(n.step, scope)) : 1;
        const id = key(n.var);
        if ([from, to, step].every(Number.isFinite) && step !== 0 && Math.abs((to - from) / step) <= 128
          && from + step !== from) {
          const unrolled = this.unroll(n, scope, lines, dynamic, from, to, step);
          if (unrolled.complete) return unrolled.result;
        }
        this.promoteAssigned(n.body, scope, lines);
        const name = this.localName(id), iteration = new Scope(scope), output = [];
        iteration.set(id, new Expression(name));
        this.loopBody(n.body, iteration, output, true);
        lines.push(`for ${name} = ${this.text(from)}, ${this.text(to)}, ${this.text(step)} do`, ...output.map(line => '  ' + line), 'end');
        break;
      }
      case 'AstStatForIn': {
        this.promoteAssigned(n.body, scope, lines);
        const names = n.vars.map(variable => this.localName(key(variable))), iteration = new Scope(scope), output = [];
        n.vars.forEach((variable, index) => iteration.set(key(variable), new Expression(names[index])));
        const values = this.list(n.values, scope);
        this.loopBody(n.body, iteration, output, true);
        lines.push(`for ${names.join(', ')} in ${values.map(value => this.text(value)).join(', ')} do`, ...output.map(line => '  ' + line), 'end');
        break;
      }
      case 'AstStatWhile': {
        const unrolled = this.unrollWhile(n, scope, lines, dynamic);
        if (unrolled.complete) return unrolled.result;
        this.promoteAssigned(n.body, scope, lines);
        const loopScope = this.clone(scope), output = [];
        const condition = first(this.expr(n.condition, loopScope));
        this.loopBody(n.body, new Scope(loopScope), output, true);
        lines.push(`while ${this.text(condition)} do`, ...output.map(line => '  ' + line), 'end');
        for (let owner = scope; owner && owner !== this.staticParent; owner = owner.parent) {
          for (const [id, previous] of owner) if (loopScope.getLocal(id) !== previous) {
            assert(id !== this.pcKey, 'Unbounded instruction loop changes the program counter');
            owner.set(id, new Expression(this.localName(id)));
          }
        }
        break;
      }
      case 'AstStatReturn': lines.push('return ' + this.list(n.list, scope).map(value => this.text(value)).join(', ')); return { return: true };
      case 'AstStatBreak': case 'AstStatContinue': {
        const loop = this.loops.at(-1), name = n.type === 'AstStatBreak' ? 'break' : 'continue';
        if (loop?.unrolled && dynamic) throw new DeferUnroll(loop);
        if (!loop?.unrolled) lines.push(name);
        return { [name]: true };
      }
      case 'AstStatBlock': return this.block(n, new Scope(scope), lines, dynamic);
      default: throw Error(`Unsupported disassembly statement ${n.type}`);
    }
    return null;
  }

  prepare(args) {
    const actual = args.slice(); actual[5] = new Table();
    const fn = first(this.engine.call(this.state.boundary.fn, actual));
    assert(fn?.ast, 'Centurion factory did not return a program closure');
    // The factory's last closure captures the program's upvalue cells.
    for (const [id, value] of fn.scope) if (value === actual[5]) fn.scope.set(id, new Expression('upvalues'));
    const outer = new Scope(fn.scope); outer.varargs = [];
    let interpreter;
    for (const stat of fn.ast.body.body) {
      if (stat.type === 'AstStatLocal' || stat.type === 'AstStatAssign' && stat.values.every(value => unwrap(value).type === 'AstExprFunction')) {
        this.engine.stat(stat, outer);
        for (const value of outer.values()) if (value?.ast?.body?.body?.some(node => ['AstStatRepeat', 'AstStatWhile'].includes(node.type))) interpreter = value;
        if (interpreter) break;
      } else break;
    }
    assert(interpreter, 'Centurion interpreter body not found');
    const inner = new Scope(interpreter.scope); inner.varargs = [];
    let loop;
    for (const stat of interpreter.ast.body.body) {
      if (['AstStatRepeat', 'AstStatWhile'].includes(stat.type)) { loop = stat; break; }
      this.engine.stat(stat, inner);
    }
    assert(loop, 'Centurion dispatch loop not found');
    const fetch = loop.body.body[0];
    assert(fetch.type === 'AstStatAssign' && fetch.values.length === 1, 'Centurion opcode fetch not found');
    const index = unwrap(fetch.values[0]);
    assert(index.type === 'AstExprIndexExpr' && unwrap(index.index).type === 'AstExprLocal', 'Unsupported Centurion opcode fetch');
    this.pcKey = key(unwrap(index.index));
    this.staticParent = fn.scope;
    this.runtimeLocals = new Set();
    this.initialRuntime = new Map();
    for (let scope = inner.parent; scope && scope !== this.staticParent; scope = scope.parent) {
      for (const [id, value] of scope) if (id !== this.pcKey && !(value?.ast) && !(value instanceof Table)) {
        this.initialRuntime.set(id, value);
        this.runtimeLocals.add(id); scope.set(id, new Expression(this.localName(id)));
      }
    }
    const regEntry = [...inner].find(([, value]) => value instanceof Table && [...value.keys()].some(key => typeof key === 'number' && key < 0));
    assert(regEntry, 'Centurion register bank not found');
    this.registers = regEntry[1];
    this.references.set(this.registers, 'registers');
    for (const [id, value] of inner) if (!(value instanceof Table) && id !== key(fetch.vars[0])) {
      this.initialRuntime.set(id, value);
      this.runtimeLocals.add(id); inner.set(id, new Expression(this.localName(id)));
    }
    this.mutableTables = new Set();
    const pending = [args[6]];
    for (let at = 0; at < pending.length; at++) {
      const table = pending[at]; if (this.mutableTables.has(table)) continue;
      this.mutableTables.add(table);
      for (const value of table.values()) if (value instanceof Table) pending.push(value);
    }
    return { fn, inner, loop, fetch, opcode: this.engine.expr(index.expr, inner) };
  }

  prototype(args, id, parent, child) {
    const prepared = this.prepare(args), instructions = [], errors = [], visited = new Map();
    const slots = prepared.opcode.size;
    let changed = true, passes = 0;
    while (changed && ++passes <= 8) {
      changed = false;
      for (let pc = 1; pc <= slots; pc++) {
        const opcode = prepared.opcode.get(pc);
        const signature = JSON.stringify([...args[6]].map(([key, value]) => key === 6 ? opcode : value.get(pc)), (key, value) => value instanceof Map ? [...value] : value);
        if (visited.get(pc) === signature) continue;
        visited.set(pc, signature); changed = true;
        const scope = this.clone(prepared.inner), lines = [];
        scope.put(this.pcKey, pc);
        this.journal = [];
        try {
          let result;
          for (const stat of prepared.loop.body.body) {
            result = this.stat(stat, scope, lines);
            if (result) break;
          }
          const next = scope.getLocal(this.pcKey);
          instructions[pc - 1] = { pc, opcode, statements: lines, next: result?.return ? null : next instanceof Expression ? next.text : next,
            controlFlow: result?.return ? { kind: 'return' } : this.flow(next) };
        } catch (error) {
          for (const entry of this.journal.reverse()) { if (entry.had) entry.table.set(entry.key, entry.value); else entry.table.delete(entry.key); }
          instructions[pc - 1] = { pc, opcode, error: error.message, sourceLocation: error.location || null };
        }
      }
    }
    for (const instruction of instructions) if (instruction.error) errors.push({ pc: instruction.pc, opcode: instruction.opcode, error: instruction.error });
    return { id, parent, child, registers: args[7], parameters: args[13], variant: args[4], slots, passes, instructions, errors };
  }
}

function disassemble(state, options = {}) {
  const specializer = options.specializer ?? new Specializer(state), pending = [{ args: state.boundary.args, parent: null, child: null }], prototypes = [];
  const maxPrototypes = options.maxPrototypes ?? 10_000;
  for (let id = 0; id < pending.length && id < maxPrototypes; id++) {
    const { args, parent, child } = pending[id];
    prototypes.push(specializer.prototype(args, id, parent, child));
    for (const [child, value] of args[3]) {
      const proto = value instanceof Table ? value : options.resolveChild?.(value, { parent: id, child, args });
      assert(proto instanceof Table, `Unresolved lazy child descriptor at prototype ${id}, child ${child}`);
      pending.push({ parent: id, child,
        args: [proto.get(7) ?? null, args[1], args[2], proto.get(9), proto.get(3), false, proto.get(5), proto.get(2),
          proto.get(8), proto.get(4), args[10], proto.get(6), proto.get(10), proto.get(1)] });
    }
  }
  return { format: 'centurion-specialized-disassembly', formatVersion: 1, inputSha256: state.sha256,
    partial: true, sourceRecovered: false, protectedPayloadExecuted: false,
    prototypes, references: specializer.data, unresolved: specializer.unresolved,
    stats: { prototypes: prototypes.length, instructionSlots: prototypes.reduce((sum, proto) => sum + proto.slots, 0),
      unresolvedInstructions: prototypes.reduce((sum, proto) => sum + proto.errors.length, 0) } };
}

module.exports = { constants, disassemble, Specializer, Expression, quote, bindings };
