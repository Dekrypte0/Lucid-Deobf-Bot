'use strict';

const assert = require('node:assert/strict');
const { Specializer, Expression } = require('./centurion-disassemble');
const { Table, first, unwrap, key } = require('./centurion-evaluate');

class PayloadSpecializer extends Specializer {
  constructor(state, descriptorIds) {
    super(state);
    this.descriptorIds = descriptorIds;
    this.binders = new Map([...descriptorIds].map(([descriptor, id]) => [descriptor, { payloadBinder: id }]));
    this.knownDescriptors = new Map();
  }

  text(value, active) {
    if (value && Object.hasOwn(value, 'payloadBinder')) return `constructors[${value.payloadBinder}]`;
    if (this.descriptorIds.has(value)) return `descriptor_cells[${this.descriptorIds.get(value)}]`;
    if (value?.ast?.location === '2,349048 - 2,349101') return 'pack_results';
    return super.text(value, active);
  }

  index(base, index) {
    if (base === this.registers && this.knownDescriptors.has(index)) return this.knownDescriptors.get(index);
    if (this.descriptorIds.has(base)) {
      if (index === true) return this.binders.get(base);
      if (index === -1) return new Expression(`descriptor_cells[${this.descriptorIds.get(base)}][-1]`);
    }
    const value = super.index(base, index);
    if (value instanceof Expression) value.indexed = { base, index };
    return value;
  }

  assign(target, value, lines, dynamic) {
    if (!target.local && target.table === this.registers && typeof target.index === 'number') {
      if (this.descriptorIds.has(value)) {
        assert(!dynamic, 'Conditional payload descriptor assignment needs dataflow merging');
        this.knownDescriptors.set(target.index, value);
        lines.push(`registers[${target.index}] = ${this.text(value)}`);
        return;
      }
      this.knownDescriptors.delete(target.index);
    }
    if (!target.local && this.descriptorIds.has(target.table) && target.index === -1) {
      lines.push(`descriptor_cells[${this.descriptorIds.get(target.table)}][-1] = ${this.text(value)}`);
      return;
    }
    return super.assign(target, value, lines, dynamic);
  }

  expr(node, scope) {
    const n = unwrap(node);
    if (n.type === 'AstExprCall' && first(super.expr(n.func, scope)) === this.state.boundary.fn) {
      const firstArgument = first(this.expr(n.args[0], scope));
      assert(n.args.length === 14 && firstArgument instanceof Expression && firstArgument.indexed?.index === 7,
        'Dynamic payload constructor has an unsupported descriptor shape');
      return new Expression(`${this.text(firstArgument.indexed.base)}[true]`);
    }
    return super.expr(node, scope);
  }

  stat(node, scope, lines, dynamic = false) {
    if (node === this.fetchNode) this.knownDescriptors.clear();
    if (node.type === 'AstStatReturn') {
      const values = this.list(node.list, scope);
      if (values.length === 2 && values[1] === this.registers) {
        const count = values[0];
        if (count === -1) lines.push('return registers[1](table.unpack(registers, 3, registers[2] + 2))');
        else if (count === 0) lines.push('return');
        else {
          assert(count instanceof Expression || Number.isSafeInteger(count) && count > 0, 'Unsupported payload result count');
          lines.push(`return table.unpack(registers, 1, ${this.text(count)})`);
        }
        return { return: true };
      }
    }
    return super.stat(node, scope, lines, dynamic);
  }

  prepare(args) {
    const prepared = super.prepare(args);
    this.fetchNode = prepared.fetch;
    this.frame = [];
    const packs = new Set(), counts = new Set();
    for (const stat of prepared.fn.ast.body.body) if (stat.type === 'AstStatAssign') {
      stat.values.forEach((value, index) => {
        const n = unwrap(value), target = unwrap(stat.vars[index]);
        if (n?.type === 'AstExprTable' && n.items.length === 1 && unwrap(n.items[0].value).type === 'AstExprVarargs'
          && target?.type === 'AstExprLocal') packs.add(key(target));
        if (n?.type === 'AstExprCall' && n.args.length === 2 && unwrap(n.args[0]).type === 'AstExprConstantString'
          && unwrap(n.args[0]).value === '#' && unwrap(n.args[1]).type === 'AstExprVarargs'
          && target?.type === 'AstExprLocal') counts.add(key(target));
      });
    }
    for (const [id, value] of this.initialRuntime) this.frame.push({ name: this.localName(id),
      value: packs.has(id) ? '{...}' : counts.has(id) ? 'select("#", ...)' : this.text(value) });
    return prepared;
  }

  prototype(args, id, parent, child) {
    const result = super.prototype(args, id, parent, child);
    return { ...result, frame: this.frame };
  }
}

function targets(flow) {
  if (flow?.kind === 'jump') return [flow.target];
  if (flow?.kind === 'branch') return [...targets(flow.yes), ...targets(flow.no)];
  assert(flow?.kind === 'return', 'Unresolved specialized control flow');
  return [];
}

function reachable(prototype) {
  const pending = [1], seen = new Set();
  for (let at = 0; at < pending.length; at++) {
    const pc = pending[at];
    if (seen.has(pc)) continue;
    assert(Number.isSafeInteger(pc) && pc > 0 && pc <= prototype.slots, 'Payload jump outside instruction bounds');
    const instruction = prototype.instructions[pc - 1];
    assert(instruction && !instruction.error, `Unresolved payload instruction ${prototype.id}:${pc}: ${instruction?.error}`);
    assert(!instruction.statements.some(line => /registers\[nil\]/.test(line)), `Invalid reachable register at ${prototype.id}:${pc}`);
    pending.push(...targets(instruction.controlFlow)); seen.add(pc);
  }
  return seen;
}

module.exports = { PayloadSpecializer, targets, reachable };
