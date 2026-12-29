'use strict';

const assert = require('node:assert/strict');
const { reachable } = require('./centurion-lift');

const intersect = (a, b) => new Set([...a].filter(value => b.has(value)));
const same = (a, b) => a.size === b.size && [...a].every(value => b.has(value));
const subset = (a, b) => [...a].every(value => b.has(value));
const successors = node => node.condition === undefined ? node.next === null ? [] : [node.next] : [node.yes, node.no];

function graph(prototype, options = {}) {
  const live = reachable(prototype), nodes = new Map(); let serial = 0;
  const make = (id, flow, statements) => {
    const node = { id, statements };
    if (flow.kind === 'jump') node.next = flow.target;
    else if (flow.kind === 'return') node.next = null;
    else {
      assert.equal(flow.kind, 'branch'); node.condition = flow.condition;
      const edge = child => {
        if (child.kind === 'jump') return child.target;
        const label = 'flow_' + ++serial; make(label, child, []); return label;
      };
      node.yes = edge(flow.yes); node.no = edge(flow.no);
    }
    nodes.set(id, node);
  };
  for (const pc of live) {
    const instruction = prototype.instructions[pc - 1];
    const statements = instruction.statements;
    const scoped = options.scopeInstructions !== false || instruction.controlFlow.kind === 'return';
    make(pc, instruction.controlFlow, statements.length && scoped ? ['do', ...statements.map(line => '  ' + line), 'end'] : statements.slice());
  }
  const predecessors = new Map([...nodes.keys()].map(id => [id, new Set()]));
  for (const node of nodes.values()) for (const target of successors(node)) predecessors.get(target).add(node.id);
  const leaders = new Set([1]);
  for (const node of nodes.values()) {
    if (node.condition !== undefined) for (const target of successors(node)) leaders.add(target);
    if (predecessors.get(node.id).size !== 1) leaders.add(node.id);
  }
  const blocks = new Map(), owner = new Map();
  for (const id of leaders) {
    const block = { id, statements: [], members: [] }; let at = id;
    for (;;) {
      assert(!owner.has(at), 'Overlapping basic blocks'); owner.set(at, id);
      const node = nodes.get(at); block.statements.push(...node.statements); block.members.push(at);
      if (node.condition !== undefined || node.next === null || leaders.has(node.next)) {
        if (node.condition !== undefined) Object.assign(block, { condition: node.condition, yes: node.yes, no: node.no });
        else block.next = node.next;
        break;
      }
      at = node.next;
    }
    blocks.set(id, block);
  }
  assert.equal(owner.size, nodes.size, 'Unassigned basic block members');
  return { blocks, instructions: live.size };
}

function dominators(nodes, start) {
  const ids = new Set(nodes.keys()), pred = new Map([...ids].map(id => [id, []]));
  for (const node of nodes.values()) for (const target of successors(node)) pred.get(target).push(node.id);
  const result = new Map([...ids].map(id => [id, id === start ? new Set([id]) : new Set(ids)]));
  for (let pass = 0; pass <= ids.size; pass++) {
    let changed = false;
    for (const id of ids) {
      if (id === start) continue;
      let value = new Set(ids);
      for (const p of pred.get(id)) value = intersect(value, result.get(p));
      value.add(id);
      if (!same(value, result.get(id))) { result.set(id, value); changed = true; }
    }
    if (!changed) return { sets: result, predecessors: pred };
  }
  throw Error('Dominator convergence budget exceeded');
}

function naturalLoops(nodes, start) {
  const { sets, predecessors } = dominators(nodes, start), loops = new Map();
  for (const node of nodes.values()) for (const header of successors(node)) {
    if (!sets.get(node.id).has(header)) continue;
    const members = loops.get(header)?.members || new Set([header]);
    const pending = [node.id];
    for (let at = 0; at < pending.length; at++) {
      const id = pending[at]; if (members.has(id)) continue;
      members.add(id); pending.push(...predecessors.get(id));
    }
    loops.set(header, { header, members });
  }
  const values = [...loops.values()];
  for (const a of values) for (const b of values) if (a !== b && [...a.members].some(id => b.members.has(id))) {
    assert(subset(a.members, b.members) || subset(b.members, a.members), 'Irreducible overlapping payload loops');
  }
  for (const loop of values) {
    loop.exits = new Set(); loop.returns = false;
    for (const id of loop.members) {
      const node = nodes.get(id), edges = successors(node);
      if (!edges.length) loop.returns = true;
      for (const target of edges) if (!loop.members.has(target)) loop.exits.add(target);
    }
  }
  return loops;
}

function structure(prototype, options = {}) {
  const { blocks: nodes, instructions } = graph(prototype, options), loops = naturalLoops(nodes, 1);
  const emitted = new Set(), END = Symbol('region-end');

  const region = (start, active, indent) => {
    const allowed = active?.members || new Set(nodes.keys());
    const candidates = [...loops.values()].filter(loop => loop !== active && subset(loop.members, allowed));
    const children = candidates.filter(loop => !candidates.some(other => other !== loop && subset(loop.members, other.members)));
    const hidden = new Set(), summaries = new Map();
    for (const child of children) {
      summaries.set(child.header, child);
      for (const id of child.members) if (id !== child.header) hidden.add(id);
    }
    const visible = new Set([...allowed].filter(id => !hidden.has(id)));
    const normalize = target => active && (target === active.header || !allowed.has(target)) ? END : target;
    const edges = new Map();
    for (const id of visible) {
      const child = summaries.get(id);
      const outgoing = child ? [...child.exits] : successors(nodes.get(id));
      const targets = new Set(outgoing.map(normalize));
      if (!targets.size || child?.returns) targets.add(END);
      edges.set(id, targets);
    }
    const all = new Set([...visible, END]), post = new Map([[END, new Set([END])]]);
    for (const id of visible) post.set(id, new Set(all));
    let settled = false;
    for (let pass = 0; pass <= all.size; pass++) {
      let changed = false;
      for (const id of visible) {
        let value = new Set(all);
        for (const target of edges.get(id)) {
          assert(post.has(target), 'Payload region enters a hidden block');
          value = intersect(value, post.get(target));
        }
        value.add(id);
        if (!same(value, post.get(id))) { post.set(id, value); changed = true; }
      }
      if (!changed) { settled = true; break; }
    }
    assert(settled, 'Postdominator convergence budget exceeded');
    const join = id => [...post.get(id)].filter(value => value !== id)
      .sort((a, b) => post.get(b).size - post.get(a).size)[0] ?? END;

    const exitName = active ? 'loop_exit_' + String(active.header).replace(/\W/g, '_') : null;
    const emit = (from, stop, depth, ancestors = new Set(), entry = false) => {
      const output = []; let at = from;
      const line = text => output.push('  '.repeat(depth) + text);
      const path = new Set(ancestors);
      for (let steps = 0; steps <= nodes.size; steps++) {
        if (at === stop || at === END) return output;
        if (active && at === active.header && !entry) { line('continue'); return output; }
        entry = false;
        if (active && !allowed.has(at)) {
          assert(active.exits.has(at), 'Payload loop exit is not declared');
          if (active.exits.size > 1) line(`${exitName} = ${JSON.stringify(at)}`);
          line('break'); return output;
        }
        assert(!path.has(at), `Unstructured payload cycle ${prototype.id}:${at}`); path.add(at);
        const child = summaries.get(at);
        if (child) {
          const routeName = 'loop_exit_' + String(child.header).replace(/\W/g, '_');
          if (child.exits.size > 1) line(`local ${routeName}`);
          line('while true do'); output.push(...region(at, child, depth + 1)); line('end');
          if (!child.exits.size) return output;
          if (child.exits.size === 1) { at = [...child.exits][0]; continue; }
          const merge = join(at), exits = [...child.exits];
          exits.forEach((target, index) => {
            line(`${index ? 'elseif' : 'if'} ${routeName} == ${JSON.stringify(target)} then`);
            output.push(...emit(target, merge, depth + 1, path));
          });
          line('end'); at = merge; continue;
        }
        const node = nodes.get(at); assert(node, 'Missing payload basic block'); emitted.add(at);
        for (const statement of node.statements) line(statement);
        if (node.condition === undefined) {
          if (node.next === null) return output;
          at = node.next; continue;
        }
        const merge = join(at);
        const yes = emit(node.yes, merge, depth + 1, path), no = emit(node.no, merge, depth + 1, path);
        line(`if ${node.condition} then`); output.push(...yes);
        if (no.length) { line('else'); output.push(...no); }
        line('end'); at = merge;
      }
      throw Error('Structured payload emission budget exceeded');
    };
    return emit(start, END, indent, new Set(), true);
  };
  const lines = region(1, null, 0);
  assert.equal(emitted.size, nodes.size, 'Some reachable payload blocks were not emitted');
  return { lines, instructions, blocks: nodes.size, loops: loops.size };
}

module.exports = { graph, naturalLoops, structure };
