'use strict';

const assert = require('node:assert/strict');
const { unwrap, key } = require('./snowveil-initializer');
const UNKNOWN = Symbol('unknown');
const truth = value => value !== null && value !== false;
const scalar = value => value === null || ['number', 'boolean', 'string'].includes(typeof value);
const constant = value => ({ type: value === null ? 'AstExprConstantNil' : typeof value === 'number'
  ? 'AstExprConstantNumber' : typeof value === 'boolean' ? 'AstExprConstantBool' : 'AstExprConstantString', value });
const block = body => ({ type: 'AstStatBlock', body });
const scoped = body => body.some(n => ['AstStatLocal', 'AstStatLocalFunction'].includes(n.type)) ? [block(body)] : body;
class Choice {
  constructor(test, yes, no) { this.test = test; this.yes = yes; this.no = no; }
}
class Pool extends Map { clear() { this.unknown = true; super.clear(); } }
function same(a, b) {
  return a === b || a instanceof Choice && b instanceof Choice && signature(a) === signature(b);
}
function signature(value) {
  if (value instanceof Choice) return JSON.stringify([value.test, signature(value.yes), signature(value.no)]);
  return `${typeof value}:${String(value)}`;
}
function choice(test, yes, no) { return same(yes, no) ? yes : new Choice(test, yes, no); }
function mapChoices(a, b, op, depth = 0) {
  if (depth > 12) return UNKNOWN;
  if (a instanceof Choice && b instanceof Choice && JSON.stringify(a.test) === JSON.stringify(b.test))
    return choice(a.test, mapChoices(a.yes, b.yes, op, depth + 1), mapChoices(a.no, b.no, op, depth + 1));
  if (a instanceof Choice) return choice(a.test, mapChoices(a.yes, b, op, depth + 1), mapChoices(a.no, b, op, depth + 1));
  if (b instanceof Choice) return choice(b.test, mapChoices(a, b.yes, op, depth + 1), mapChoices(a, b.no, op, depth + 1));
  if (a === UNKNOWN || b === UNKNOWN) return UNKNOWN;
  return op(a, b);
}
function binary(op, a, b) {
  if (op === 'And' && scalar(a) && !truth(a) || op === 'Or' && scalar(a) && truth(a)) return a;
  return mapChoices(a, b, (left, right) => {
    if (op === 'CompareEq') return scalar(left) && scalar(right) ? left === right : UNKNOWN;
    if (op === 'CompareNe') return scalar(left) && scalar(right) ? left !== right : UNKNOWN;
    if (op === 'And') return truth(left) ? right : left;
    if (op === 'Or') return truth(left) ? left : right;
    if (op === 'Concat') return typeof left === 'string' && typeof right === 'string' ? left + right : UNKNOWN;
    if (typeof left !== 'number' || typeof right !== 'number') return UNKNOWN;
    let result;
    switch (op) {
      case 'Add': result = left + right; break;
      case 'Sub': result = left - right; break;
      case 'Mul': result = left * right; break;
      case 'Div': result = left / right; break;
      case 'FloorDiv': result = Math.floor(left / right); break;
      case 'Mod': result = left - Math.floor(left / right) * right; break;
      case 'Pow': result = left ** right; break;
      case 'CompareLt': return left < right;
      case 'CompareLe': return left <= right;
      case 'CompareGt': return left > right;
      case 'CompareGe': return left >= right;
      default: return UNKNOWN;
    }
    return Number.isFinite(result) ? result : UNKNOWN;
  });
}
function cloneEnv(env) {
  const seen = new Map();
  const copy = value => {
    if (!(value instanceof Pool)) return value;
    if (seen.has(value)) return seen.get(value);
    const out = new Pool(); out.stable = value.stable; out.unknown = value.unknown; seen.set(value, out);
    for (const [k, v] of value) out.set(k, copy(v));
    return out;
  };
  return new Map([...env].map(([k, v]) => [k, copy(v)]));
}
function merge(env, yes, no, test, stable) {
  const aliases = new Map();
  for (const k of new Set([...yes.keys(), ...no.keys()])) {
    const a = yes.has(k) ? yes.get(k) : UNKNOWN, b = no.has(k) ? no.get(k) : UNKNOWN;
    if (a instanceof Pool && b instanceof Pool) {
      if (!aliases.has(a)) aliases.set(a, new Map());
      let pool = aliases.get(a).get(b);
      if (!pool) {
        pool = new Pool(); pool.stable = a.stable && b.stable; pool.unknown = a.unknown || b.unknown; aliases.get(a).set(b, pool);
        for (const [index, value] of a) if (same(value, b.get(index))) pool.set(index, value);
      }
      env.set(k, pool);
    } else env.set(k, stable && scalar(a) && scalar(b) ? choice(test, a, b) : same(a, b) ? a : UNKNOWN);
  }
}
function visit(node, fn, descendFunctions = true) {
  if (!node || typeof node !== 'object') return;
  if (node.type) fn(node);
  if (!descendFunctions && node.type === 'AstExprFunction') return;
  for (const [field, value] of Object.entries(node)) {
    if (field === 'local') continue;
    if (Array.isArray(value)) value.forEach(child => visit(child, fn, descendFunctions));
    else if (value && typeof value === 'object') visit(value, fn, descendFunctions);
  }
}

class Normalizer {
  constructor(options = {}) {
    this.remaining = options.maxOperations || 2_000_000;
    this.stats = { foldedExpressions: 0, prunedBranches: 0, unrolledLoops: 0, dispatchers: 0, scalarDispatchers: 0, states: 0, structuredDispatchers: 0, normalizedDispatchers: 0 };
    this.diagnostics = []; this.serial = 0; this.capturedWrites = new Set(); this.sites = new Map();
    this.evaluator = options.evaluator; this.functionEnvs = new WeakMap();
  }
  tick() { assert(--this.remaining > 0, 'Fulcrum static operation budget exceeded'); }
  temporary(prefix) {
    let name;
    do { name = `__fulcrum_${prefix}${++this.serial}`; } while (this.names.has(name));
    this.names.add(name);
    return { type: 'AstLocal', name, location: `fulcrum:${this.serial}` };
  }
  stableTest(node) {
    const n = unwrap(node);
    return n && (['AstExprLocal', 'AstExprVarargs'].includes(n.type) || n.type.startsWith('AstExprConstant')
      || n.type === 'AstExprUnary' && n.op === 'Not' && this.stableTest(n.expr));
  }
  invalidateCalls(node, env) {
    let call = false; visit(node, n => {
      if (n.type === 'AstExprCall' && !this.evaluator?.pureCall(this.value(n.func, env))) call = true;
    }, false);
    if (call) for (const [k, v] of env) {
      if (v instanceof Pool && !v.stable) v.clear();
      if (this.capturedWrites.has(k)) env.set(k, UNKNOWN);
    }
  }
  value(node, env) {
    this.tick(); const n = unwrap(node); if (!n) return UNKNOWN;
    if (n.type === 'AstExprConstantNil') return null;
    if (n.type === 'AstExprConstantString' && /[^\x00-\x7f]/.test(n.value) && !n.fulcrumBytes) return UNKNOWN;
    if (n.type.startsWith('AstExprConstant')) return n.value;
    if (n.type === 'AstExprLocal') return env.has(key(n)) ? env.get(key(n)) : UNKNOWN;
    if (n.type === 'AstExprGlobal') return this.evaluator?.global(n.global) ?? UNKNOWN;
    if (n.type === 'AstExprFunction') return this.evaluator?.function(n, env) ?? UNKNOWN;
    if (n.type === 'AstExprCall' && this.evaluator && !n.self) {
      const result = this.returns(n, env);
      return result ? result.length ? result[0] : null : UNKNOWN;
    }
    if (n.type === 'AstExprTable') {
      const out = new Pool(); let i = 1;
      n.items.forEach((it, position) => {
        const values = it.kind === 'item' && position === n.items.length - 1 && this.returns(it.value, env);
        if (values) for (const value of values) out.set(i++, value);
        else out.set(it.kind === 'item' ? i++ : this.value(it.key, env), this.value(it.value, env));
      });
      return out;
    }
    if (n.type === 'AstExprIndexExpr' || n.type === 'AstExprIndexName') {
      const table = this.value(n.expr, env), index = n.type === 'AstExprIndexName' ? n.index : this.value(n.index, env);
      return table instanceof Pool && table.has(index) ? table.get(index) : this.evaluator?.member(table, index) ?? UNKNOWN;
    }
    if (n.type === 'AstExprBinary') return binary(n.op, this.value(n.left, env), this.value(n.right, env));
    if (n.type === 'AstExprUnary') {
      return mapChoices(this.value(n.expr, env), null, value => {
        if (n.op === 'Not') return scalar(value) ? !truth(value) : UNKNOWN;
        if (n.op === 'Minus') return typeof value === 'number' ? -value : UNKNOWN;
        if (n.op === 'Len') return typeof value === 'string' ? value.length : UNKNOWN;
        return UNKNOWN;
      });
    }
    if (n.type === 'AstExprIfElse') {
      const test = this.value(n.condition, env);
      if (scalar(test)) return this.value(truth(test) ? n.trueExpr : n.falseExpr, env);
      return this.stableTest(n.condition) ? choice(this.expr(n.condition, env), this.value(n.trueExpr, env), this.value(n.falseExpr, env)) : UNKNOWN;
    }
    return UNKNOWN;
  }
  returns(node, env) {
    if (!this.evaluator || node?.type !== 'AstExprCall' || node.self) return null;
    const result = this.evaluator.call(this.value(node.func, env), this.valuesList(node.args, env));
    return result?.values instanceof Array ? result.values : null;
  }
  valuesList(nodes, env) {
    return nodes.flatMap((node, i) => i === nodes.length - 1 ? this.returns(node, env) || [this.value(node, env)] : [this.value(node, env)]);
  }
  exprList(nodes, env) {
    return nodes.flatMap((node, i) => {
      const values = i === nodes.length - 1 && this.returns(node, env);
      if (values && values.every(scalar)) { this.stats.foldedExpressions++; return values.map(constant); }
      return [this.expr(node, env, i === nodes.length - 1)];
    });
  }
  expr(node, env, expanding = false) {
    this.tick(); if (node?.type === 'AstExprGroup') return { ...node, expr: this.expr(node.expr, env) };
    const n = unwrap(node); if (!n) return n;
    if (n.type === 'AstExprFunction') {
      if (this.evaluator) this.functionEnvs.set(n, this.evaluator.inherited(env));
      return n;
    }
    const value = this.value(n, env);
    const returns = expanding && this.returns(n, env);
    if (scalar(value) && !n.type.startsWith('AstExprConstant') && !(returns && returns.length !== 1)) { this.stats.foldedExpressions++; return constant(value); }
    if (n.type === 'AstExprLocal' && value instanceof Choice) return n;
    if (n.type === 'AstExprIfElse') {
      const test = this.value(n.condition, env);
      if (scalar(test)) return this.expr(truth(test) ? n.trueExpr : n.falseExpr, env);
    }
    const out = { ...n };
    for (const field of ['left', 'right', 'expr', 'index', 'func', 'condition', 'trueExpr', 'falseExpr'])
      if (n[field] && typeof n[field] === 'object') out[field] = this.expr(n[field], env);
    if (n.type === 'AstExprCall') out.args = this.exprList(n.args, env);
    if (n.type === 'AstExprTable') out.items = n.items.flatMap((it, i) => {
      const values = it.kind === 'item' && i === n.items.length - 1 && this.returns(it.value, env);
      if (values && values.every(scalar)) return values.map(value => ({ kind: 'item', value: constant(value) }));
      return [{ ...it, ...(it.key ? { key: this.expr(it.key, env) } : {}), value: this.expr(it.value, env, it.kind === 'item' && i === n.items.length - 1) }];
    });
    return out;
  }
  assign(target, value, env) {
    const n = unwrap(target);
    if (n.type === 'AstLocal' || n.type === 'AstExprLocal') {
      const depends = v => v instanceof Choice && (depends(v.yes) || depends(v.no) || (() => {
        let found = false; visit(v.test, ref => { if (ref.type === 'AstExprLocal' && key(ref) === key(n)) found = true; }); return found;
      })());
      for (const [k, v] of env) if (depends(v)) env.set(k, UNKNOWN);
      env.set(key(n), value); return;
    }
    if (n.type === 'AstExprIndexExpr' || n.type === 'AstExprIndexName') {
      const table = this.value(n.expr, env), index = n.type === 'AstExprIndexName' ? n.index : this.value(n.index, env);
      if (table instanceof Pool) {
        if (scalar(index)) table.set(index, value);
        else {
          const indices = this.indices(n.index, env);
          if (indices) for (const candidate of indices) table.set(candidate, UNKNOWN);
          else table.clear();
        }
      }
    }
  }
  indices(node, env, seen = new Set()) {
    const n = unwrap(node); if (!n || seen.has(n)) return null;
    seen = new Set(seen); seen.add(n);
    if (seen.size > 16) return null;
    const value = this.value(n, env);
    if (scalar(value)) return [value];
    if (value instanceof Choice) {
      const flatten = v => v instanceof Choice ? [...flatten(v.yes), ...flatten(v.no)] : [v];
      const values = flatten(value); return values.length <= 32 && values.every(scalar) ? values : null;
    }
    if (n.type === 'AstExprIfElse') {
      const a = this.indices(n.trueExpr, env, seen), b = this.indices(n.falseExpr, env, seen);
      return a && b && a.length + b.length <= 32 ? [...new Set([...a, ...b])] : null;
    }
    if (n.type === 'AstExprLocal') {
      const definitions = this.definitions?.get(key(n));
      if (definitions?.length === 1) return this.indices(definitions[0], env, seen);
    }
    return null;
  }
  assignAll(targets, values, env) {
    const addresses = targets.map(target => {
      const raw = unwrap(target);
      return raw.type === 'AstExprIndexExpr' || raw.type === 'AstExprIndexName'
        ? { pool: this.value(raw.expr, env), index: raw.type === 'AstExprIndexName' ? raw.index : this.value(raw.index, env),
          indices: raw.type === 'AstExprIndexName' ? [raw.index] : this.indices(raw.index, env) } : null;
    });
    targets.forEach((target, i) => {
      const address = addresses[i];
      if (!address) this.assign(target, values[i], env);
      else if (address.pool instanceof Pool) {
        if (scalar(address.index)) address.pool.set(address.index, values[i]);
        else {
          const indices = address.indices;
          if (indices) for (const candidate of indices) address.pool.set(candidate, UNKNOWN);
          else address.pool.clear();
        }
      }
    });
  }
  killWrites(node, env) {
    visit(node, n => {
      const vars = n.type === 'AstStatAssign' ? n.vars : n.type === 'AstStatCompoundAssign' ? [n.var] : [];
      vars.forEach(v => this.assign(v, UNKNOWN, env));
    }, false);
    this.invalidateCalls(node, env);
  }
  list(nodes, env, options = {}) {
    const out = [];
    for (const n of nodes) {
      this.tick();
      if (n.type === 'AstStatReturn' && options.exits) {
        const call = n.list.length === 1 && unwrap(n.list[0]);
        options.exits.push(call?.type === 'AstExprCall' && unwrap(call.func).type === 'AstExprLocal' ? cloneEnv(env) : null);
      }
      // Unknown calls can mutate captured locals and any table reachable by them.
      if (!['AstStatIf', 'AstStatBlock', 'AstStatFor', 'AstStatWhile', 'AstStatRepeat', 'AstStatForIn'].includes(n.type)) this.invalidateCalls(n, env);
      if (n.type === 'AstStatLocal' || n.type === 'AstStatAssign') {
        const targets = n.vars, values = this.valuesList(n.values, env);
        const rewritten = this.exprList(n.values, env);
        const vars = n.type === 'AstStatAssign' ? targets.map(v => {
          const raw = unwrap(v); return raw.type === 'AstExprLocal' || raw.type === 'AstExprGlobal' ? raw
            : { ...raw, expr: this.expr(raw.expr, env), index: raw.type === 'AstExprIndexExpr' ? this.expr(raw.index, env) : raw.index };
        }) : targets;
        this.assignAll(targets, targets.map((_, i) => i < values.length ? values[i]
          : n.values.length && ['AstExprCall', 'AstExprVarargs'].includes(n.values.at(-1).type) && !this.returns(n.values.at(-1), env) ? UNKNOWN : null), env);
        out.push({ ...n, vars, values: rewritten });
      } else if (n.type === 'AstStatIf') {
        this.invalidateCalls(n.condition, env);
        const test = this.value(n.condition, env);
        if (scalar(test)) {
          this.stats.prunedBranches++;
          const selected = truth(test) ? n.thenbody : n.elsebody;
          if (selected) out.push(...scoped(this.list(selected.type === 'AstStatBlock' ? selected.body : [selected], env, options)));
        } else {
          const a = cloneEnv(env), b = cloneEnv(env), condition = this.expr(n.condition, env);
          const yes = this.list(n.thenbody.body, a, options);
          const no = n.elsebody ? this.list(n.elsebody.type === 'AstStatBlock' ? n.elsebody.body : [n.elsebody], b, options) : [];
          const refs = new Set(); visit(condition, r => { if (r.type === 'AstExprLocal') refs.add(key(r)); });
          let stable = this.stableTest(condition);
          visit(n, r => { const vars = r.type === 'AstStatAssign' ? r.vars : r.type === 'AstStatCompoundAssign' ? [r.var] : [];
            if (vars.some(v => refs.has(key(unwrap(v))))) stable = false;
          }, false);
          merge(env, a, b, condition, stable);
          out.push({ ...n, condition, thenbody: block(yes), elsebody: no.length ? block(no) : null });
        }
      } else if (n.type === 'AstStatBlock') out.push({ ...n, body: this.list(n.body, env, options) });
      else if (n.type === 'AstStatFor') {
        const from = this.value(n.from, env), to = this.value(n.to, env), step = n.step ? this.value(n.step, env) : 1;
        const count = [from, to, step].every(v => typeof v === 'number' && Number.isFinite(v)) && step !== 0 ? Math.max(0, Math.floor((to - from) / step) + 1) : Infinity;
        let unsafe = false;
        visit(n.body, st => { if (['AstStatBreak', 'AstStatContinue'].includes(st.type)) unsafe = true; }, false);
        if (!unsafe && count <= 256 && options.unroll !== false) {
          this.stats.unrolledLoops++;
          const body = [];
          for (let i = 0; i < count; i++) {
            env.set(key(n.var), from + step * i);
            const iteration = this.list(n.body.body, env, options);
            body.push(block([{ type: 'AstStatLocal', vars: [n.var], values: [constant(from + step * i)] }, ...iteration]));
            const returns = st => st?.type === 'AstStatReturn' || st?.type === 'AstStatBlock' && returns(st.body.at(-1));
            if (returns(iteration.at(-1))) break;
          }
          out.push(block(body));
        } else {
          const next = cloneEnv(env); this.killWrites(n.body, next); next.set(key(n.var), UNKNOWN);
          out.push({ ...n, from: this.expr(n.from, env), to: this.expr(n.to, env), step: n.step ? this.expr(n.step, env) : null,
            body: block(this.list(n.body.body, next, { ...options, unroll: false })) }); this.killWrites(n.body, env);
        }
      } else if (n.type === 'AstStatWhile' || n.type === 'AstStatRepeat') {
        const guarded = cloneEnv(env); this.killWrites(n.body, guarded);
        const guard = this.value(n.condition, n.type === 'AstStatRepeat' ? guarded : env);
        if (n.type === 'AstStatWhile' && scalar(guard) && !truth(guard)) { this.stats.prunedBranches++; continue; }
        if (n.type === 'AstStatRepeat' && scalar(guard) && truth(guard)) {
          let transfer = false;
          visit(n.body, st => { if (['AstStatBreak', 'AstStatContinue'].includes(st.type)) transfer = true; }, false);
          if (!transfer) { out.push(block(this.list(n.body.body, env, options))); continue; }
        }
        const scaffold = this.scaffold(n, env);
        if (scaffold) { out.push(...scaffold); continue; }
        const recovered = options.graph === false ? null : this.dispatch(n, env);
        if (recovered) out.push(...recovered);
        else {
          const next = cloneEnv(env); this.killWrites(n.body, next);
          out.push({ ...n, condition: this.expr(n.condition, next), body: block(this.list(n.body.body, next, { ...options, graph: false, unroll: false })) });
        }
        this.killWrites(n.body, env);
      } else if (n.type === 'AstStatReturn') { out.push({ ...n, list: this.exprList(n.list, env) }); break; }
      else if (n.type === 'AstStatExpr') {
        if (this.returns(n.expr, env)) { this.stats.foldedExpressions++; continue; }
        out.push({ ...n, expr: this.expr(n.expr, env) });
      } else if (n.type === 'AstStatForIn') {
        const next = cloneEnv(env); this.killWrites(n.body, next); n.vars.forEach(v => next.set(key(v), UNKNOWN));
        out.push({ ...n, values: n.values.map(v => this.expr(v, env)), body: block(this.list(n.body.body, next, { ...options, unroll: false })) }); this.killWrites(n.body, env);
      } else if (n.type === 'AstStatLocalFunction') {
        if (this.evaluator) this.functionEnvs.set(n.func, this.evaluator.inherited(env));
        env.set(key(n.name), this.evaluator?.function(n.func, env) ?? UNKNOWN); out.push(n);
      } else if (n.type === 'AstStatFunction') {
        this.assign(n.name, UNKNOWN, env); out.push(n);
      } else { this.killWrites(n, env); out.push(n); }
    }
    return out;
  }
  scaffold(loop, env) {
    let unsupported = false;
    visit(loop.body, n => {
      if (['AstExprCall', 'AstExprFunction', 'AstStatReturn', 'AstStatBreak', 'AstStatContinue', 'AstStatWhile', 'AstStatRepeat', 'AstStatFor', 'AstStatForIn'].includes(n.type)) unsupported = true;
    }, false);
    if (unsupported) return null;
    const values = cloneEnv(env), saved = { ...this.stats }, output = [];
    const execute = statements => {
      const code = [];
      for (const n of statements) {
        if (n.type === 'AstStatIf') {
          const condition = this.value(n.condition, values); assert(scalar(condition));
          const selected = truth(condition) ? n.thenbody : n.elsebody;
          if (selected) code.push(...execute(selected.type === 'AstStatBlock' ? selected.body : [selected]));
        } else if (n.type === 'AstStatBlock') code.push(block(execute(n.body)));
        else if (['AstStatAssign', 'AstStatLocal'].includes(n.type)) {
          assert(n.values.every(v => this.value(v, values) !== UNKNOWN));
          code.push(...this.list([n], values, { graph: false }));
        } else throw Error('non-constant scaffold');
      }
      return code;
    };
    try {
      for (let i = 0; i < 128; i++) {
        if (loop.type === 'AstStatWhile') {
          const guard = this.value(loop.condition, values); assert(scalar(guard));
          if (!truth(guard)) { env.clear(); for (const [k, v] of values) env.set(k, v); this.stats.unrolledLoops++; return output; }
        }
        output.push(block(execute(loop.body.body)));
        if (loop.type === 'AstStatRepeat') {
          const guard = this.value(loop.condition, values); assert(scalar(guard));
          if (truth(guard)) { env.clear(); for (const [k, v] of values) env.set(k, v); this.stats.unrolledLoops++; return output; }
        }
      }
    } catch { }
    this.stats = saved; return null;
  }
  dispatch(loop, initialEnv) {
    const first = loop.body.body[0];
    let derived = first?.type === 'AstStatLocal' && first.vars.length === 1 && first.values.length === 1 ? unwrap(first.values[0]) : null;
    const scalarDispatcher = !derived || derived.type !== 'AstExprBinary' || !['Add', 'Sub'].includes(derived.op);
    if (scalarDispatcher) {
      const candidates = new Map();
      const decision = nodes => {
        for (const n of nodes) {
          if (n.type === 'AstStatBlock') decision(n.body);
          if (n.type !== 'AstStatIf') continue;
          visit(n.condition, expr => {
            if (expr.type !== 'AstExprBinary' || !/^Compare/.test(expr.op)) return;
            const a = unwrap(expr.left), b = unwrap(expr.right);
            const ref = a.type === 'AstExprLocal' && b.type === 'AstExprConstantNumber' ? a
              : b.type === 'AstExprLocal' && a.type === 'AstExprConstantNumber' ? b : null;
            if (ref) { const entry = candidates.get(key(ref)) || { ref, count: 0 }; entry.count++; candidates.set(key(ref), entry); }
          }, false);
          decision(n.thenbody.body);
          if (n.elsebody) decision(n.elsebody.type === 'AstStatBlock' ? n.elsebody.body : [n.elsebody]);
        }
      };
      decision(loop.body.body);
      const valid = [...candidates.values()].filter(entry => entry.count >= 2);
      if (valid.length !== 1) return null;
      derived = valid[0].ref;
    }
    const kind = scalarDispatcher ? 'scalar' : 'arithmetic';
    this.sites.set(loop.location, { location: loop.location, kind, status: 'retained', reason: 'Unknown initial state or captured control binding' });
    const controls = new Set();
    visit(derived, n => { if (n.type === 'AstExprLocal') controls.add(key(n)); }, false);
    if (!controls.size || controls.size > 2) return null;
    if ([...controls].some(k => initialEnv.get(k) === UNKNOWN || !initialEnv.has(k))) return null;
    if ([...controls].some(k => this.capturedWrites.has(k))) return null;
    let captured = false;
    visit(loop.body, n => { if (n.type === 'AstExprFunction') visit(n.body, r => { if (r.type === 'AstExprLocal' && controls.has(key(r))) captured = true; }); });
    if (captured) return null;
    const graph = new Map(), entries = [], limits = 4096;
    const base = cloneEnv(initialEnv);
      // Data registers vary between visits; only control registers select CFG nodes.
      this.killWrites(loop.body, base);
      controls.forEach(k => base.set(k, initialEnv.get(k)));
    const target = env => {
      const state = this.value(derived, env);
      assert(typeof state === 'number' && Number.isSafeInteger(state), `dynamic dispatcher state (${[...controls].map(k => signature(env.get(k))).join(',').slice(0,200)})`);
      const id = [...controls].map(k => signature(env.get(k))).join('|');
      if (!graph.has(id)) {
        assert(entries.length < limits, 'Fulcrum dispatcher state limit exceeded');
        const values = cloneEnv(base);
        controls.forEach(k => values.set(k, env.get(k)));
        graph.set(id, entries.length + 1); entries.push({ id: entries.length + 1, env: values, state });
      }
      return graph.get(id);
    };
    const resolvedTarget = env => {
      if ([...controls].every(k => typeof env.get(k) === 'number')) return { code: [], term: { kind: 'goto', target: target(env) } };
      const k = [...controls].find(k => env.get(k) instanceof Choice);
      assert(k, `dynamic dispatcher state (${[...controls].map(k => signature(env.get(k))).join(',').slice(0,200)})`);
      const value = env.get(k), yes = cloneEnv(env), no = cloneEnv(env);
      yes.set(k, value.yes); no.set(k, value.no);
      for (const other of controls) {
        const v = env.get(other);
        if (other !== k && v instanceof Choice && JSON.stringify(v.test) === JSON.stringify(value.test)) {
          yes.set(other, v.yes); no.set(other, v.no);
        }
      }
      return fork([], value.test, resolvedTarget(yes), resolvedTarget(no));
    };
    const relevant = node => {
      let found = false;
      visit(node, n => {
        if (n.type === 'AstStatAssign' && n.vars.some(v => controls.has(key(unwrap(v))))) found = true;
        if (['AstStatReturn', 'AstStatContinue', 'AstStatBreak'].includes(n.type)) found = true;
      }, false);
      return found;
    };
    const nodes = new Map(); let branchSerial = 0;
    const compile = (statements, env) => {
      const code = [];
      for (let i = 0; i < statements.length; i++) {
        this.tick(); const n = statements[i], rest = statements.slice(i + 1);
        this.lastDispatcherStatement = n.location;
        if (n.type === 'AstStatIf') {
          this.invalidateCalls(n.condition, env);
          const test = this.value(n.condition, env), parts = b => !b ? [] : b.type === 'AstStatBlock' ? b.body : [b];
          if (scalar(test)) {
            this.stats.prunedBranches++;
            return append(code, compile([...parts(truth(test) ? n.thenbody : n.elsebody), ...rest], env));
          }
          if (relevant(n)) return fork(code, this.expr(n.condition, env), compile([...parts(n.thenbody), ...rest], cloneEnv(env)), compile([...parts(n.elsebody), ...rest], cloneEnv(env)));
        }
        if (n.type === 'AstStatBlock') return append(code, compile([...n.body, ...rest], env));
        if (n.type === 'AstStatWhile' || n.type === 'AstStatRepeat') {
          const after = cloneEnv(env); this.killWrites(n.body, after);
          const condition = this.value(n.condition, n.type === 'AstStatRepeat' ? after : env);
          if (scalar(condition) && n.type === 'AstStatWhile' && !truth(condition)) continue;
          if (scalar(condition) && n.type === 'AstStatRepeat' && truth(condition)) {
            let transfers = false;
            visit(n.body, st => { if (['AstStatBreak', 'AstStatContinue'].includes(st.type)) transfers = true; }, false);
            if (!transfers) return append(code, compile([...n.body.body, ...rest], env));
          }
        }
        if (n.type === 'AstStatReturn') return { code: [...code, { ...n, list: n.list.map(v => this.expr(v, env)) }], term: { kind: 'exit' } };
        if (n.type === 'AstStatBreak') return { code, term: { kind: 'exit' } };
        if (n.type === 'AstStatContinue') return append(code, finish(env));
        if (n.type === 'AstStatAssign' && n.vars.some(v => controls.has(key(unwrap(v))))) {
          assert(n.values.length === n.vars.length, 'multi-result dispatcher assignment');
          const values = n.values.map(v => this.value(v, env));
          const uncertain = values.find((v, j) => controls.has(key(unwrap(n.vars[j]))) && v instanceof Choice);
          let predicate = uncertain?.test;
          if (uncertain) {
            const declaration = this.temporary('choice');
            predicate = { type: 'AstExprLocal', local: declaration };
            code.push({ type: 'AstStatLocal', vars: [declaration], values: [uncertain.test] });
          }
          const extra = n.vars.map((v, j) => ({ v, value: n.values[j] }));
          if (extra.length) code.push({ ...n, vars: extra.map(({ v }) => {
            const raw = unwrap(v); return raw.type === 'AstExprLocal' || raw.type === 'AstExprGlobal' ? raw
              : { ...raw, expr: this.expr(raw.expr, env), index: raw.type === 'AstExprIndexExpr' ? this.expr(raw.index, env) : raw.index };
          }), values: extra.map(({ value }) => this.expr(value, env)) });
          if (uncertain) {
            const yes = cloneEnv(env), no = cloneEnv(env);
            const select = (v, field) => v instanceof Choice && JSON.stringify(v.test) === JSON.stringify(uncertain.test) ? v[field] : v;
            this.assignAll(n.vars, values.map(v => select(v, 'yes')), yes);
            this.assignAll(n.vars, values.map(v => select(v, 'no')), no);
            return fork(code, predicate, compile(rest, yes), compile(rest, no));
          }
          assert(values.every((v, j) => !controls.has(key(unwrap(n.vars[j]))) || typeof v === 'number'), 'unknown dispatcher assignment');
          this.assignAll(n.vars, values, env); continue;
        }
        code.push(...this.list([n], env, { graph: false }));
      }
      return append(code, finish(env));
    };
    const append = (code, flow) => ({ code: [...code, ...flow.code], term: flow.term });
    const fork = (code, condition, yes, no) => {
      const a = `branch${++branchSerial}`, b = `branch${++branchSerial}`;
      nodes.set(a, { id: a, ...yes }); nodes.set(b, { id: b, ...no });
      return { code, term: { kind: 'branch', condition, yes: a, no: b } };
    };
    const finish = env => {
      let condition = this.value(loop.condition, env);
      condition = mapChoices(condition, null, v => truth(v));
      assert(scalar(condition), `dynamic dispatcher guard ${loop.condition.type}:${loop.condition.local?.name || ''} controls=${[...controls].map(k => signature(env.get(k))).join(',').slice(0,200)}`);
      const done = loop.type === 'AstStatRepeat' ? condition : !condition;
      return done ? { code: [], term: { kind: 'exit' } } : resolvedTarget(env);
    };
    const saved = { ...this.stats };
    try {
      const entryFlow = resolvedTarget(initialEnv);
      const entryId = entryFlow.term.kind === 'goto' ? entryFlow.term.target : 'entry';
      if (entryId === 'entry') nodes.set(entryId, { id: entryId, ...entryFlow });
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        nodes.set(entry.id, { id: entry.id, ...compile(loop.body.body, entry.env) });
      }
      const astKey = value => JSON.stringify(value, (k, v) => k === 'location' ? undefined : v);
      let partitions = new Map([...nodes].map(([id, node]) => [id, `${astKey(node.code)}|${node.term.kind}|${astKey(node.term.condition)}`]));
      for (let pass = 0; pass <= nodes.size; pass++) {
        const groups = new Map(), next = new Map();
        for (const [id, node] of nodes) {
          const t = node.term, sig = `${astKey(node.code)}|${t.kind}|${astKey(t.condition)}|${t.kind === 'goto' ? partitions.get(t.target) : t.kind === 'branch' ? partitions.get(t.yes) + '/' + partitions.get(t.no) : ''}`;
          if (!groups.has(sig)) groups.set(sig, groups.size);
          next.set(id, groups.get(sig));
        }
        const stable = [...next].every(([id, group]) => partitions.get(id) === group);
        partitions = next; if (stable) break;
      }
      const representatives = new Map();
      for (const [id, group] of partitions) if (!representatives.has(group)) representatives.set(group, id);
      const representative = id => representatives.get(partitions.get(id));
      const reduced = new Map();
      for (const id of representatives.values()) {
        const node = nodes.get(id), t = node.term;
        let term = t.kind === 'goto' ? { ...t, target: representative(t.target) }
          : t.kind === 'branch' ? { ...t, yes: representative(t.yes), no: representative(t.no) } : t;
        if (term.kind === 'branch' && term.yes === term.no && this.stableTest(term.condition)) term = { kind: 'goto', target: term.yes };
        reduced.set(id, { ...node, term });
      }
      const graphData = { entry: representative(entryId), nodes: reduced };
      let structured;
      try {
        structured = require('./snowveil-register')._test.structure(graphData);
        if (structured.emitted > reduced.size * 2) structured = null;
      }
      catch { structured = null; }
      const convert = statements => statements.map(s => {
        if (s.kind === 'raw') return s.text;
        if (s.kind === 'if') return { type: 'AstStatIf', condition: s.condition, thenbody: block(convert(s.yes)), elsebody: s.no.length ? block(convert(s.no)) : null };
        if (s.kind === 'while') return { type: 'AstStatWhile', condition: constant(true), body: block(convert(s.body)) };
        return { type: s.kind === 'break' ? 'AstStatBreak' : 'AstStatContinue' };
      });
      this.stats.dispatchers++; this.stats.states += reduced.size;
      if (scalarDispatcher) this.stats.scalarDispatchers++;
      this.sites.set(loop.location, { location: loop.location, kind, status: structured ? 'structured' : 'normalized', states: reduced.size });
      if (structured) { this.stats.structuredDispatchers++; return convert(structured.body); }
      this.stats.normalizedDispatchers++;
      const declaration = this.temporary('state');
      const ref = { type: 'AstExprLocal', local: declaration };
      const ids = new Map([...reduced.keys()].map((id, i) => [id, i + 1]));
      const flow = id => {
        const node = reduced.get(id), t = node.term;
        if (t.kind === 'exit') return [...node.code, ...(node.code.at(-1)?.type === 'AstStatReturn' ? [] : [{ type: 'AstStatBreak' }])];
        const assign = target => ({ type: 'AstStatAssign', vars: [ref], values: [constant(ids.get(target))] });
        return [...node.code, ...(t.kind === 'goto' ? [assign(t.target)] : [{ type: 'AstStatIf', condition: t.condition,
          thenbody: block([assign(t.yes)]), elsebody: block([assign(t.no)]) }]), { type: 'AstStatContinue' }];
      };
      let chain = null;
      for (const id of [...reduced.keys()].reverse()) chain = { type: 'AstStatIf',
        condition: { type: 'AstExprBinary', op: 'CompareEq', left: ref, right: constant(ids.get(id)) },
        thenbody: block(flow(id)), elsebody: chain };
      return [{ type: 'AstStatLocal', vars: [declaration], values: [constant(ids.get(graphData.entry))] },
        { type: 'AstStatWhile', condition: constant(true), body: block([chain]) }];
    } catch (error) {
      this.stats = saved;
      this.diagnostics.push({ location: loop.location, reason: error.message, statement: this.lastDispatcherStatement });
      this.sites.set(loop.location, { location: loop.location, kind, status: 'retained', reason: error.message });
      return null;
    }
  }
  normalize(root, inherited = new Map()) {
    if (!this.prepared) {
      this.prepared = true;
      // Unique names preserve lexical bindings when CFG blocks are combined.
      const names = new Set(), renamed = new Map(), reserved = new Set();
      visit(root, n => { if (n.type === 'AstLocal') reserved.add(n.name); if (n.type === 'AstExprGlobal') reserved.add(n.global); });
      this.names = reserved;
      visit(root, n => { if (n.type === 'AstLocal') {
        const id = key(n); if (renamed.has(id)) return;
        let name = n.name;
        if (names.has(name)) do { name = `${n.name}_${++this.serial}`; } while (reserved.has(name));
        names.add(name); reserved.add(name); renamed.set(id, name);
      }});
      const rename = n => {
        if (!n || typeof n !== 'object') return;
        if (n.type === 'AstLocal' && renamed.has(key(n))) n.name = renamed.get(key(n));
        for (const value of Object.values(n)) if (Array.isArray(value)) value.forEach(rename); else if (value && typeof value === 'object') rename(value);
      };
      rename(root);
      this.definitions = new Map();
      visit(root, n => {
        const vars = ['AstStatLocal', 'AstStatAssign'].includes(n.type) ? n.vars : n.type === 'AstStatCompoundAssign' ? [n.var] : [];
        vars.forEach((v, i) => {
          const raw = unwrap(v); if (!['AstLocal', 'AstExprLocal'].includes(raw.type)) return;
          const id = key(raw), entries = this.definitions.get(id) || [];
          if (n.type !== 'AstStatLocal' || n.values.length) entries.push(n.values?.[i] || null);
          this.definitions.set(id, entries);
        });
      });
      visit(root, n => { if (n.type === 'AstExprFunction') {
        const owned = new Set(n.args.map(key));
        visit(n.body, r => { if (r.type === 'AstLocal') owned.add(key(r)); }, false);
        visit(n.body, r => {
          const vars = r.type === 'AstStatAssign' ? r.vars : r.type === 'AstStatCompoundAssign' ? [r.var] : [];
          vars.forEach(v => { const raw = unwrap(v); if (raw.type === 'AstExprLocal' && !owned.has(key(raw))) this.capturedWrites.add(key(raw)); });
        }, false);
      } });
    }
    const env = cloneEnv(inherited);
    const exits = [];
    const out = { ...root, body: this.list(root.body, env, { exits }) };
    const functions = new Set();
    visit(out, n => { if (n.type === 'AstExprFunction') functions.add(n); }, false);
    // A constructor with one tail call can initialize a private constant pool
    // before entering its closures. Exclude every slot those closures may write.
    const capturedPools = exits.length === 1 && exits[0] ? new Map([...exits[0]].filter(([, v]) => v instanceof Pool)) : new Map();
    const excludeEscapes = (node, parent, field) => {
      if (!node || typeof node !== 'object') return;
      if (node.type === 'AstExprIfElse' || node.type === 'AstStatIf') {
        const test = this.value(node.condition, capturedPools);
        excludeEscapes(node.condition, node, 'condition');
        if (scalar(test)) {
          const selected = node.type === 'AstExprIfElse' ? truth(test) ? node.trueExpr : node.falseExpr : truth(test) ? node.thenbody : node.elsebody;
          excludeEscapes(selected, node, 'selected'); return;
        }
      }
      const targets = node.type === 'AstStatAssign' ? node.vars : node.type === 'AstStatCompoundAssign' ? [node.var] : [];
      targets.forEach(target => this.assign(target, UNKNOWN, capturedPools));
      if (['AstExprLocal', 'AstExprIndexExpr', 'AstExprIndexName'].includes(node.type)) {
        const value = this.value(node, capturedPools);
        if (value instanceof Pool && !(field === 'expr' && ['AstExprIndexExpr', 'AstExprIndexName'].includes(parent?.type))) value.clear();
      }
      for (const [key, value] of Object.entries(node)) {
        if (key === 'local') continue;
        if (Array.isArray(value)) value.forEach(child => excludeEscapes(child, node, key));
        else if (value && typeof value === 'object') excludeEscapes(value, node, key);
      }
    };
    const known = () => {
      const seen = new Set();
      const count = value => {
        if (!(value instanceof Pool)) return value === UNKNOWN ? 0 : 1;
        if (seen.has(value)) return 0;
        seen.add(value); return [...value.values()].reduce((sum, entry) => sum + count(entry), 0);
      };
      return [...capturedPools.values()].reduce((sum, value) => sum + count(value), 0);
    };
    const pruneCaptured = node => {
      if (!node || typeof node !== 'object') return node;
      if (node.type === 'AstExprIfElse' || node.type === 'AstStatIf') {
        const test = this.value(node.condition, capturedPools);
        if (scalar(test)) {
          if (node.type === 'AstExprIfElse') return pruneCaptured(truth(test) ? node.trueExpr : node.falseExpr);
          const selected = truth(test) ? node.thenbody : node.elsebody;
          return selected ? selected.type === 'AstStatBlock' ? pruneCaptured(selected) : block([pruneCaptured(selected)]) : block([]);
        }
      }
      const copy = { ...node };
      for (const [field, value] of Object.entries(copy)) {
        if (field === 'local') continue;
        if (Array.isArray(value)) copy[field] = value.map(pruneCaptured);
        else if (value && typeof value === 'object') copy[field] = pruneCaptured(value);
      }
      return copy;
    };
    for (let pass = 0; pass < 8; pass++) {
      const before = known();
      if (![...capturedPools.values()].some(value => value instanceof Pool)) break;
      // A discarded local alias is not an escape. Rebuild this view after
      // invalidation so a newly unknown guard exposes both original branches.
      for (const fn of functions) excludeEscapes(require('./fulcrum-cleanup').cleanup(pruneCaptured(structuredClone(fn.body))).ast);
      if (known() === before) break;
      if (pass === 7) for (const pool of capturedPools.values()) if (pool instanceof Pool) pool.clear();
    }
    for (const fn of functions) {
      const captured = new Map([...(this.functionEnvs.get(fn) || []), ...cloneEnv(capturedPools)]); fn.args.forEach(arg => captured.set(key(arg), UNKNOWN));
      for (const value of captured.values()) if (value instanceof Pool) value.stable = true;
      fn.body = this.normalize(fn.body, captured);
    }
    return out;
  }
}
module.exports = { Normalizer, UNKNOWN, Pool, constant, block, visit };
