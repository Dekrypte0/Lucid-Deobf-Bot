# ts a file that came from discord.gg/tbjBPTRnp
"""Group observed activations by creation site and recover their control-flow graphs."""
import re
from collections import defaultdict, deque
from dataclasses import dataclass, field, replace

from ir import Op, literal


@dataclass
class Node:
    op: Op
    edges: dict = field(default_factory=dict)

    def link(self, outcome, target):
        if self.edges.setdefault(outcome, target) != target:
            raise ValueError(f"ambiguous successor for {self.op} at {target}")


def variables(args):
    return {a.lstrip("*") for a in args if re.fullmatch(r"\*?[ru]\d+", a)}


def error_prefixes(trace):
    messages = defaultdict(set)
    for value in trace.messages:
        m = re.match(r'(s:LPH:\d+: (?:\[string "Luraph"\]:\d+: )?)(.*)', value)
        if not m:
            continue
        messages[literal("s:" + m[2])].add(literal(m[1]))
    prefixes = {}
    for frame, pc, arg in trace.error_calls:
        matches = messages.get(arg)
        if matches and len(matches) == 1:
            prefixes[frame, pc] = next(iter(matches))
    return prefixes


class Function:
    def __init__(self, number, captures):
        self.number = number
        self.captures = captures
        self.pinned = set()
        self.children = {}
        self.frames = []
        self.nodes = {}
        self.start = None
        self.params = ()
        self.vararg = None
        self.partial = []

    def build(self, trace, bits, prefixes):
        for frame in self.frames:
            previous, edge, loops = None, None, []
            for step in trace.frames[frame]:
                for part, op in enumerate(step.ops):
                    key = (step.pc, part)
                    kind = op.kind
                    if kind in ("vm", "jump"):
                        continue
                    if kind == "unknown":
                        raise ValueError(f"unrecognized handler at {step.loop}:{step.pc}: {op.detail}")
                    if kind == "args":
                        params = op.out
                        if op.detail:
                            params, self.vararg = params[:-1], params[-1]
                        if self.params and self.params != params:
                            raise ValueError("inconsistent formal parameter count")
                        self.params = params
                        continue
                    if kind == "closure":
                        child = self.children[key]
                        captured = []
                        for mode, slot in child.captures.values():
                            name = ("u" if mode == "outer" else "r") + str(slot)
                            captured.append(name)
                            if mode == "ref":
                                self.pinned.add(name)
                        op = replace(op, args=tuple(captured))
                    elif kind == "bit":
                        op = replace(op, detail=bits.get(op.detail, ""))
                    elif kind == "call" and (frame, step.pc) in prefixes:
                        op = replace(op, detail=prefixes[frame, step.pc])
                    if kind in ("for", "generic"):
                        loops.append(key)
                    if kind == "next":
                        if not loops:
                            raise ValueError("iteration without loop setup")
                        key = loops[-1]
                        header = self.nodes[key]
                        if step.taken:
                            if header.op.out and header.op.out != op.out:
                                raise ValueError("inconsistent iteration variables")
                            header.op = replace(header.op, out=op.out)
                        else:
                            loops.pop()
                        if previous == key and edge is None:
                            edge = step.taken
                            continue
                        op = header.op
                    node = self.nodes.setdefault(key, Node(op))
                    if node.op != op and kind not in ("for", "generic"):
                        raise ValueError(f"conflicting instructions at {key}: {op} / {node.op}")
                    if previous is not None:
                        prior = self.nodes[previous]
                        if prior.op.kind in ("for", "generic") and edge is None:
                            edge = True
                        prior.link(edge, key)
                    elif self.start is None:
                        self.start = key
                    elif self.start != key:
                        raise ValueError("inconsistent function entry")
                    previous = key
                    edge = step.taken if kind in ("next", "test") else None
            if previous is not None:
                self.nodes[previous].link(edge, None)
            if loops:
                raise ValueError("incomplete loop")
        for key, node in self.nodes.items():
            if node.op.kind in ("test", "for", "generic") and len(node.edges) < 2:
                self.partial.append(
                    dict(function=self.number, pc=key[0], condition=str(node.op),
                         observed=next(iter(node.edges)))
                )
        if self.partial:
            raise ValueError("incomplete observed conditional branches")
        if len(self.nodes) > 3000:
            raise ValueError("function too large for flow analysis")
        self.compact()
        self.eliminate()

    def compact(self):
        def resolve(key):
            visited = set()
            while key is not None and self.nodes[key].op.kind == "skip":
                if key in visited:
                    raise ValueError("cycle without guest operations")
                visited.add(key)
                key = next(iter(self.nodes[key].edges.values()))
            return key

        self.start = resolve(self.start)
        for node in self.nodes.values():
            node.edges = {k: resolve(v) for k, v in node.edges.items()}
        self.nodes = {k: n for k, n in self.nodes.items() if n.op.kind != "skip"}

    def build_recovered(self, proto, bits, prefixes):
        owners, visited = {}, set()
        work = [(proto.entry, ())]
        while work:
            raw, stack = work.pop()
            if raw is None or (raw, stack) in visited:
                continue
            visited.add((raw, stack))
            if len(visited) > 100000 or len(stack) > 64:
                raise ValueError("recovered loop layout exceeds limits")
            step = proto.steps[raw]
            for part, op in enumerate(step.ops):
                key = (step.loop, step.pc, part, step.opcode)
                if op.kind in ("for", "generic"):
                    if key in stack:
                        raise ValueError("loop setup reentered before loop exit")
                    stack += (key,)
                if op.kind == "next":
                    if not stack:
                        raise ValueError("recovered iteration without loop setup")
                    if owners.setdefault(raw, stack[-1]) != stack[-1]:
                        raise ValueError("ambiguous recovered loop owner")
            for outcome, targets in proto.edges[raw].items():
                after = stack[:-1] if any(op.kind == "next" for op in step.ops) and outcome is False else stack
                for target in targets:
                    work.append((target, after))
        points = {}
        for raw, step in proto.steps.items():
            items = []
            for part, op in enumerate(step.ops):
                key = (step.loop, step.pc, part, step.opcode)
                if op.kind in ("vm", "jump"):
                    continue
                if op.kind == "unknown":
                    raise ValueError(f"unrecognized recovered handler at {raw}: {op.detail}")
                if op.kind == "args":
                    params = op.out
                    if op.detail:
                        params, self.vararg = params[:-1], params[-1]
                    if self.params and self.params != params:
                        raise ValueError("inconsistent recovered formal parameters")
                    self.params = params
                    continue
                if op.kind == "test" and raw in proto.constants:
                    if set(proto.edges[raw]) != {proto.constants[raw]}:
                        raise ValueError("constant condition has conflicting edges")
                    continue
                if op.kind == "next":
                    key = owners[raw]
                    items.append(key)
                    continue
                if op.kind == "closure":
                    child = self.children[key]
                    args = []
                    for mode, slot in child.captures.values():
                        name = ("u" if mode == "outer" else "r") + str(slot)
                        args.append(name)
                        if mode == "ref":
                            self.pinned.add(name)
                    op = replace(op, args=tuple(args))
                elif op.kind == "bit":
                    op = replace(op, detail=bits.get(op.detail, ""))
                elif op.kind == "call" and step.pc in prefixes:
                    op = replace(op, detail=prefixes[step.pc])
                node = self.nodes.setdefault(key, Node(op))
                if node.op != op:
                    raise ValueError(f"conflicting recovered operations at {key}")
                items.append(key)
            points[raw] = items
        for raw, owner in owners.items():
            op = next(op for op in proto.steps[raw].ops if op.kind == "next")
            header = self.nodes[owner]
            if header.op.out and header.op.out != op.out:
                raise ValueError("inconsistent recovered iteration variables")
            header.op = replace(header.op, out=op.out)

        def resolve(raw, seen=None):
            if seen is None:
                seen = set()
            while raw is not None:
                if points[raw]:
                    return points[raw][0]
                if raw in seen:
                    raise ValueError("cycle without recovered guest operations")
                seen.add(raw)
                edges = proto.edges[raw]
                if len(edges) != 1:
                    raise ValueError("branch without recovered guest condition")
                targets = next(iter(edges.values()))
                if len(targets) == 1:
                    raw = next(iter(targets))
                    continue
                resolved = {resolve(target, seen | {raw}) for target in targets}
                if len(resolved) != 1:
                    raise ValueError("ambiguous recovered successor")
                return resolved.pop()
            return None

        self.start = resolve(proto.entry)
        for raw, items in points.items():
            if not items:
                continue
            for src, dest in zip(items, items[1:]):
                self.nodes[src].link(None, dest)
            node = self.nodes[items[-1]]
            step = proto.steps[raw]
            if any(op.kind in ("for", "generic") for op in step.ops):
                continue
            for outcome, targets in proto.edges[raw].items():
                resolved = {resolve(target) for target in targets}
                if len(resolved) != 1:
                    raise ValueError(f"ambiguous recovered successor for {node.op}")
                node.link(outcome, resolved.pop())
        for key, node in self.nodes.items():
            if node.op.kind in ("test", "for", "generic") and set(node.edges) != {True, False}:
                self.partial.append(dict(function=self.number, pc=key[1], condition=str(node.op)))
            if not node.edges:
                raise ValueError(f"missing recovered edges at PC {key[1]}")
        if self.partial:
            raise ValueError("incomplete recovered conditional branches")
        if len(self.nodes) > 20000:
            raise ValueError("function too large for flow analysis")
        self.compact()
        self.eliminate()

    def eliminate(self):
        live = defaultdict(set)
        parents = defaultdict(set)
        for key, node in self.nodes.items():
            for dest in node.edges.values():
                parents[dest].add(key)

        def transfer(node):
            op = node.op
            after = set().union(*(live[end] for end in node.edges.values()))
            used = after | self.pinned
            if op.kind in ("expr", "table", "global", "bit") and not any(
                out in used or out.startswith("u") for out in op.out
            ):
                return after, Op("skip")
            if op.kind in ("call", "pack"):
                count = max((i + 1 for i, x in enumerate(op.out) if x in used), default=0)
                op = replace(op, out=op.out[:count], kind=op.kind if count else "call")
            if op.kind == "expr" and len(op.out) > 1:
                keep = [(x, y) for x, y in zip(op.out, op.args) if x in used]
                op = replace(op, out=tuple(x for x, _ in keep), args=tuple(y for _, y in keep))
            return (after - set(op.out)) | variables(op.args), op

        queue = deque(reversed(self.nodes))
        pending = set(queue)
        while queue:
            key = queue.popleft()
            pending.discard(key)
            before, _ = transfer(self.nodes[key])
            if live[key] != before:
                live[key] = before
                for parent in parents[key] - pending:
                    queue.append(parent)
                    pending.add(parent)
        self.live = live
        for node in self.nodes.values():
            _, node.op = transfer(node)
        self.compact()

    def regions(self):
        """Recover natural loops and join forward diamonds at their nearest common exit."""
        parents, loops = defaultdict(set), defaultdict(set)
        active, visited = set(), set()
        stack = [(self.start, False)]
        while stack:
            key, done = stack.pop()
            if done:
                active.remove(key)
            elif key is not None and key not in visited:
                visited.add(key)
                active.add(key)
                stack.append((key, True))
                for dest in self.nodes[key].edges.values():
                    parents[dest].add(key)
                    if dest in active:
                        loops[dest].add(key)
                    else:
                        stack.append((dest, False))
        exits = {}
        for head, members in loops.items():
            pending = list(members)
            members.add(head)
            while pending:
                key = pending.pop()
                if key != head:
                    for src in parents[key] - members:
                        members.add(src)
                        pending.append(src)
            outside = {dest for key in members for dest in self.nodes[key].edges.values() if dest not in members}
            if len(outside) != 1:
                raise ValueError(f"non-structured loop at {head[0]}")
            exits[head] = outside.pop()

        def reach(start, boundaries):
            distance = {start: 0}
            work = deque([start])
            while work:
                key = work.popleft()
                if key is None or key in boundaries:
                    continue
                for dest in self.nodes[key].edges.values():
                    if dest not in distance:
                        distance[dest] = distance[key] + 1
                        work.append(dest)
            return distance

        indices = {key: i for i, key in enumerate([None, *self.nodes])}
        universe = (1 << len(indices)) - 1
        post = {key: universe for key in self.nodes}
        post[None] = 1
        pending = deque(reversed(self.nodes))
        queued = set(pending)
        while pending:
            key = pending.popleft()
            queued.remove(key)
            common = universe
            for dest in self.nodes[key].edges.values():
                common &= post[dest]
            value = common | (1 << indices[key])
            if value != post[key]:
                post[key] = value
                for parent in parents[key] - queued:
                    pending.append(parent)
                    queued.add(parent)

        emitted, walking = set(), set()
        emitted_count = 0

        def walk(key, stop=None, head=None, first=False):
            local = set()
            try:
                return walk_region(key, stop, head, first, local)
            finally:
                walking.difference_update(local)

        def walk_region(key, stop, head, first, local):
            nonlocal emitted_count
            sequence = []
            while key is not None and (key != stop or first):
                if key in walking:
                    raise ValueError(f"cannot structure branch at PC {key[1]}")
                if key in loops and not first:
                    leave = exits[key]
                    op = self.nodes[key].op
                    if op.kind in ("generic", "for"):
                        emitted.add(key)
                        body = walk(self.nodes[key].edges[True], key, key)
                        sequence.append(("for", key, body))
                    else:
                        body = walk(key, key, key, True)
                        sequence.append(("loop", key, body))
                    key = leave
                    continue
                first = False
                emitted.add(key)
                walking.add(key)
                local.add(key)
                emitted_count += 1
                if emitted_count > 100000:
                    raise ValueError("structured source exceeds block limit")
                node = self.nodes[key]
                if node.op.kind == "test":
                    yes, no = node.edges[True], node.edges[False]
                    if head is not None and exits[head] in (yes, no):
                        sequence.append(("break", key, yes == exits[head]))
                        key = no if yes == exits[head] else yes
                        continue
                    boundaries = {stop, head}
                    if head is not None:
                        boundaries.add(exits[head])
                    a, b = reach(yes, boundaries), reach(no, boundaries)
                    common = post[yes] & post[no]
                    shared = {k for k in a.keys() & b.keys() if common & (1 << indices[k])}
                    if stop is not None and stop in a and stop in b:
                        join = stop
                    else:
                        join = min(shared, key=lambda k: (max(a[k], b[k]), a[k] + b[k], k or (0, 0))) if shared else None
                    sequence.append(("if", key, walk(yes, join, head), walk(no, join, head)))
                    key = join
                elif len(node.edges) == 1:
                    sequence.append(("op", key))
                    key = next(iter(node.edges.values()))
                else:
                    raise ValueError("unsupported control flow")
            return sequence

        result = walk(self.start)
        if emitted != set(self.nodes):
            raise ValueError("unreachable guest blocks")
        return result

    def simplify_private_calls(self):
        """Discard unused arguments and trailing results of non-escaping local functions."""
        if not self.children:
            return
        aliases, escapes, calls = {}, set(), defaultdict(list)
        key = self.start
        seen = set()
        while key is not None:
            node = self.nodes[key]
            if len(node.edges) != 1 or key in seen:
                return
            seen.add(key)
            op = node.op
            refs = [aliases.get(arg.lstrip("*")) for arg in op.args]
            for out in op.out:
                aliases.pop(out, None)
            if op.kind == "closure":
                aliases[op.out[0]] = self.children[key]
            if op.kind == "expr" and not op.detail:
                for out, ref in zip(op.out, refs):
                    if ref:
                        aliases[out] = ref
                        if out in self.pinned or out.startswith("u"):
                            escapes.add(ref)
            else:
                if op.kind == "call" and refs[0] and not any(arg.startswith("*") for arg in op.args):
                    calls[refs[0]].append(node)
                    refs = refs[1:]
                escapes.update(refs)
            key = next(iter(node.edges.values()))
        for child, sites in calls.items():
            if child in escapes or child.vararg or any(len(n.op.args) != len(child.params) + 1 for n in sites):
                continue
            width = max(len(n.op.out) for n in sites)
            for node in child.nodes.values():
                if node.op.kind == "return" and not any(x.startswith("*") for x in node.op.args):
                    node.op = replace(node.op, args=node.op.args[:width])
            child.eliminate()
            keep = [i for i, param in enumerate(child.params) if param in child.live[child.start] or param in child.pinned]
            child.params = tuple(child.params[i] for i in keep)
            for site in sites:
                site.op = replace(site.op, args=(site.op.args[0], *(site.op.args[i + 1] for i in keep)))
        self.eliminate()

    def trim_captures(self):
        self.pinned.clear()
        for key, child in self.children.items():
            used = set().union(*(variables(n.op.args + n.op.out) for n in child.nodes.values()))
            child.captures = {i: c for i, c in child.captures.items() if "u" + str(i) in used}
            args = []
            for mode, slot in child.captures.values():
                reg = ("u" if mode == "outer" else "r") + str(slot)
                args.append(reg)
                if mode == "ref":
                    self.pinned.add(reg)
            node = self.nodes[key]
            node.op = replace(node.op, args=tuple(args))
        if self.children:
            self.eliminate()


class Program:
    def __init__(self, trace, recovery=None):
        self.recovery = recovery
        if recovery is not None:
            self.recovered_functions(trace, recovery)
            return
        self.functions = [Function(1, {})]
        bindings = {trace.functions.get(1): self.functions[0]}
        for frame in trace.frames:
            fn = bindings.get(trace.functions.get(frame))
            if fn is None or (frame != 1 and frame not in trace.functions):
                raise ValueError(f"no matching closure for frame {frame}")
            fn.frames.append(frame)
            for step in trace.closures.get(frame, ()):
                for part, op in enumerate(step.ops):
                    if op.kind != "closure":
                        continue
                    key = (step.loop, step.pc, part)
                    if key not in fn.children:
                        child = Function(len(self.functions) + 1, step.captures)
                        self.functions.append(child)
                        fn.children[key] = child
                    child = fn.children[key]
                    if child.captures != step.captures:
                        raise ValueError("capture layout changed between instances")
                    identity = step.after.get(int(op.out[0][1:]))
                    if not identity or not identity.startswith("function#"):
                        raise ValueError(f"missing closure identity at PC {step.pc}")
                    bindings[identity] = child
        self.missing = [
            dict(function=child.number, parent=parent.number, pc=key[0], part=key[1])
            for parent in self.functions
            for key, child in parent.children.items()
            if not child.frames
        ]

    def build(self, trace):
        if self.recovery is not None:
            self.build_recovered(trace)
            return
        if self.missing:
            site = self.missing[0]
            raise ValueError(
                f"no VM body recorded for function {site['function']} (created by function "
                f"{site['parent']} at PC {site['pc']})"
            )
        bits = {name: next(iter(opts)) for name, opts in trace.bit_candidates.items() if len(opts) == 1}
        prefixes = error_prefixes(trace)
        for fn in self.functions:
            fn.build(trace, bits, prefixes)
        for fn in reversed(self.functions):
            fn.trim_captures()
            fn.simplify_private_calls()
        self.partial = [item for fn in self.functions for item in fn.partial]

    def recovered_functions(self, trace, recovery):
        root = recovery.frames.get(1)
        if root is None:
            raise ValueError("missing root prototype")
        self.functions, self.missing = [], []

        def create(proto_id, captures, ancestors):
            if proto_id in ancestors or len(self.functions) >= 2048:
                raise ValueError("cyclic or excessive prototype graph")
            proto = recovery.prototypes[proto_id]
            fn = Function(len(self.functions) + 1, dict(sorted(captures.items())))
            fn.prototype = proto_id
            fn.frames = proto.frames
            self.functions.append(fn)
            for raw, step in proto.steps.items():
                for part, op in enumerate(step.ops):
                    if op.kind == "closure":
                        child = proto.children.get(raw)
                        if child is None:
                            self.missing.append(dict(function=fn.number, pc=step.pc))
                            continue
                        site = (step.loop, step.pc, part, step.opcode)
                        if site in fn.children:
                            existing = fn.children[site]
                            if existing.prototype != child or existing.captures != proto.captures[raw]:
                                raise ValueError("inconsistent contextual closure prototype")
                        else:
                            fn.children[site] = create(child, proto.captures[raw], ancestors | {proto_id})
            return fn

        create(root, {}, set())

    def build_recovered(self, trace):
        if self.recovery.failures:
            raise ValueError("prototype recovery incomplete: " + str(self.recovery.failures[0]))
        if self.missing:
            raise ValueError("missing recovered child prototype")
        bits = {name: next(iter(opts)) for name, opts in trace.bit_candidates.items() if len(opts) == 1}
        bits.update(self.recovery.bits)
        observed_prefixes = error_prefixes(trace)
        for fn in self.functions:
            prefixes = {}
            for (frame, pc), text in observed_prefixes.items():
                if frame in fn.frames:
                    if prefixes.setdefault(pc, text) != text:
                        raise ValueError("inconsistent error decoration")
            fn.build_recovered(self.recovery.prototypes[fn.prototype], bits, prefixes)
        for fn in reversed(self.functions):
            fn.trim_captures()
            fn.simplify_private_calls()
        self.partial = [item for fn in self.functions for item in fn.partial]
