# ts a file that came from discord.gg/tbjBPTRnp
"""Emit Lua 5.1 / Luau source from structured guest operations."""
import re
from collections import Counter

from ir import IDENT, KEYWORDS
from flow import variables


def access(obj, key):
    if key.startswith('"') and key.endswith('"') and IDENT.fullmatch(key[1:-1]) and key[1:-1] not in KEYWORDS:
        return obj + "." + key[1:-1]
    return obj + "[" + key + "]"


def expression(args, operator):
    if not operator:
        return ", ".join(args)
    if operator == "not" or operator.startswith("not "):
        inner_operator = operator[4:] if operator.startswith("not ") else ""
        if len(args) == 1 and not inner_operator:
            return "not " + args[0]
        inner = expression(args, inner_operator) if len(args) > 1 or inner_operator else args[0]
        return "not (" + inner + ")"
    if len(args) == 1:
        return operator + (" " if operator == "not" or args[0].startswith("-") else "") + args[0]
    return f"{args[0]} {operator} {args[1]}"


def call_target(text):
    """Make an expression safe as Lua's callable prefix."""
    if text.startswith("(") or re.fullmatch(
        r"[A-Za-z_]\w*(?:(?:\.[A-Za-z_]\w*)|(?:\[[^\]]+\]))*", text
    ):
        return text
    return "(" + text + ")"


class Emitter:
    def __init__(self, target):
        self.bit = "bit32" if target == "Roblox" else "bit"
        self.helpers = set()

    def source(self, program):
        main = Body(self, program.functions[0], {})
        lines = main.render(0)
        helpers = []
        if "pack" in self.helpers:
            helpers += [
                "local function packValues(...)",
                "    return {n = select(\"#\", ...), ...}",
                "end",
            ]
        if "unpack" in self.helpers:
            helpers += ["local unpackValues = table.unpack or unpack"]
        if "append" in self.helpers:
            helpers += [
                "local function appendValues(t, offset, ...)",
                "    for i = 1, select(\"#\", ...) do",
                "        t[offset + i] = select(i, ...)",
                "    end",
                "end",
            ]
        if "uint32" in self.helpers:
            helpers += [
                "local function toUint32(value)",
                "    local reduced = value % 4294967296",
                "    if reduced ~= reduced then return 0 end",
                "    return reduced - reduced % 1",
                "end",
            ]
        if helpers:
            lines = helpers + [""] + lines
        return ("\n".join(lines) + "\n").encode("utf-8")


class Body:
    def __init__(self, emitter, fn, upvalues):
        self.emitter = emitter
        self.fn = fn
        self.names = dict(upvalues)
        self.names.update(
            {
                reg: (f"param{fn.number}_{i}" if reg in fn.pinned else f"arg{i}")
                for i, reg in enumerate(fn.params, 1)
            }
        )
        self.locals = []
        self.lines = []
        self.inline = {}
        self.packed = set()
        self.defs = Counter(x for node in fn.nodes.values() for x in node.op.out)
        self.closures = {
            node.op.out[0]: child.number
            for key, child in fn.children.items()
            if (node := fn.nodes.get(key)) and node.op.kind == "closure"
        }

    def name(self, reg):
        if reg not in self.names:
            if reg.startswith("u"):
                raise ValueError("unresolved upvalue " + reg)
            if reg in self.closures and self.defs[reg] == 1:
                name = "fn" + str(self.closures[reg])
            elif reg in self.fn.pinned:
                name = f"shared{self.fn.number}_{reg[1:]}"
            else:
                name = "v" + str(len(self.locals) + 1)
            self.names[reg] = name
            self.locals.append(name)
        return self.names[reg]

    def read(self, arg):
        if arg.startswith("*"):
            reg = arg[1:]
            if reg in self.packed:
                self.packed.remove(reg)
                return self.inline.pop(reg)
            self.emitter.helpers.add("unpack")
            name = self.read(reg)
            return f"unpackValues({name}, 1, {name}.n)"
        if not re.fullmatch(r"[ru]\d+", arg):
            return arg
        if arg in self.inline:
            return self.inline.pop(arg)
        return self.name(arg)

    def line(self, depth, text):
        if text.startswith("("):
            text = ";" + text
        self.lines.append("    " * depth + text)

    def render(self, depth):
        seq = self.fn.regions()
        if (
            seq
            and seq[-1][0] == "op"
            and self.fn.nodes[seq[-1][1]].op.kind == "return"
            and not self.fn.nodes[seq[-1][1]].op.args
        ):
            seq.pop()
        self.sequence(seq, depth)
        if self.inline:
            raise ValueError("unused inline value")
        prefix = []
        if self.fn.vararg in self.fn.live[self.fn.start]:
            self.emitter.helpers.add("pack")
            prefix.append("    " * depth + self.name(self.fn.vararg) + " = packValues(...)")
        if self.locals:
            prefix.insert(0, "    " * depth + "local " + ", ".join(self.locals))
        return prefix + self.lines

    def uses(self, reg, op, rest):
        if reg in self.fn.pinned or reg.startswith("u"):
            return False
        deps = variables(op.args)
        for i, item in enumerate(rest):
            kind, key = item[:2]
            nxt = self.fn.nodes[key]
            if kind == "loop" or nxt.op.kind == "closure":
                return False
            if reg in variables(nxt.op.args):
                if sum(a.lstrip("*") == reg for a in nxt.op.args) != 1:
                    return False
                if op.kind != "pack" and "*" + reg in nxt.op.args:
                    return False
                if reg not in nxt.op.out and any(reg in self.fn.live[x] for x in nxt.edges.values()):
                    return False
                if op.kind == "pack":
                    return i == 0 and nxt.op.args[-1] == "*" + reg
                if op.kind == "call":
                    return i == 0 and nxt.op.kind in ("call", "return", "expr", "set", "test")
                return True
            if kind != "op" or dep_conflict(nxt.op, deps | {reg}):
                return False
            if op.kind in ("call", "pack", "get", "bit") or (op.kind == "expr" and op.detail):
                return False
        return False

    def assign(self, depth, op, values):
        lhs = ", ".join(self.name(x) for x in op.out)
        if lhs != values:
            self.line(depth, (lhs + " = " if lhs else "") + values)

    def operation(self, depth, key, rest):
        node = self.fn.nodes[key]
        op = node.op
        k = op.kind
        args = [self.read(x) for x in op.args]
        inline = op.out and all(self.uses(x, op, rest) for x in op.out)
        if k == "closure":
            child = self.fn.children[key]
            captured = {}
            for (index, (how, slot)), text in zip(child.captures.items(), args, strict=True):
                if how == "value":
                    alias = f"captured{child.number}_{index}"
                    self.line(depth, f"local {alias} = {text}")
                    text = alias
                captured["u" + str(index)] = text
            body = Body(self.emitter, child, captured)
            params = [body.name(x) for x in child.params]
            if child.vararg:
                params.append("...")
            self.line(depth, self.name(op.out[0]) + " = function(" + ", ".join(params) + ")")
            self.lines.extend(body.render(depth + 1))
            self.line(depth, "end")
            return
        if k == "table":
            self.assign(depth, op, "{}")
            return
        if k == "array":
            if op.args[-1].startswith("*"):
                self.emitter.helpers.add("append")
                self.line(depth, "appendValues(" + ", ".join([args[0], op.detail] + args[1:]) + ")")
            else:
                for index, value in enumerate(args[1:], int(op.detail) + 1):
                    self.line(depth, f"{args[0]}[{index}] = {value}")
            return
        if k == "set":
            self.line(depth, access(*args[:2]) + " = " + args[2])
            return
        if k in ("global", "store"):
            if not IDENT.fullmatch(op.detail) or op.detail in KEYWORDS:
                raise ValueError("invalid global identifier")
            if k == "store":
                self.line(depth, op.detail + " = " + args[0])
                return
            rhs = access(op.detail, args[0]) if args else op.detail
        elif k == "expr":
            if inline and not op.detail:
                self.inline.update(zip(op.out, args, strict=True))
                return
            rhs = expression(args, op.detail)
            if inline:
                rhs = "(" + rhs + ")"
        elif k == "get":
            rhs = access(*args)
        elif k == "method":
            self.assign(depth, op, access(*args) + ", " + args[0])
            return
        elif k == "bit":
            if not op.detail:
                raise ValueError("unresolved bit operation")
            rhs = self.emitter.bit + "." + op.detail + "(" + ", ".join(args) + ")"
        elif k == "uint32":
            self.emitter.helpers.add("uint32")
            rhs = "toUint32(" + args[0] + ")"
        elif k == "u32mul":
            self.emitter.helpers.add("uint32")
            rhs = "toUint32((" + args[0] + " * " + args[1] + "))"
        elif k in ("call", "pack", "tail"):
            if op.detail:
                args = [args[0], op.detail + " .. " + args[1], "0"]
            rhs = call_target(args[0]) + "(" + ", ".join(args[1:]) + ")"
            if k == "tail":
                self.line(depth, "return " + rhs)
                return
            if k == "pack" and not inline:
                self.emitter.helpers.add("pack")
                rhs = "packValues(" + rhs + ")"
            elif k == "pack":
                self.packed.add(op.out[0])
            elif k == "call" and inline:
                rhs = "(" + rhs + ")"
        elif k == "return":
            self.line(depth, ("return " + ", ".join(args)).rstrip())
            return
        else:
            raise ValueError("unsupported operation " + k)
        if inline and len(op.out) == 1:
            self.inline[op.out[0]] = rhs
            return
        self.assign(depth, op, rhs)

    def sequence(self, seq, depth):
        for pos, item in enumerate(seq):
            kind, key, *blocks = item
            node = self.fn.nodes[key]
            op = node.op
            if kind == "op":
                self.operation(depth, key, seq[pos + 1 : pos + 25])
                continue
            if kind == "loop":
                body = blocks[0]
                if body[-1][0] == "break" and sum(i[0] == "break" for i in body) == 1:
                    self.line(depth, "repeat")
                    self.sequence(body[:-1], depth + 1)
                    cond = self.fn.nodes[body[-1][1]].op
                    test = expression([self.read(a) for a in cond.args], cond.detail)
                    self.line(depth, "until " + (test if body[-1][2] else "not (" + test + ")"))
                else:
                    self.line(depth, "while true do")
                    self.sequence(body, depth + 1)
                    self.line(depth, "end")
                continue
            args = [self.read(x) for x in op.args]
            if kind == "for":
                numeric = op.kind == "for"
                if numeric and args[-1] == "1":
                    args.pop()
                outputs = [self.name(x) for x in op.out]
                if not outputs:
                    raise ValueError("missing iteration register")
                indices = [
                    f"index{depth + 1}" if numeric else f"item{depth + 1}_{k + 1}"
                    for k in range(len(outputs))
                ]
                self.line(
                    depth,
                    "for " + ", ".join(indices) + (" = " if numeric else " in ") + ", ".join(args) + " do",
                )
                self.line(depth + 1, ", ".join(outputs) + " = " + ", ".join(indices))
                self.sequence(blocks[0], depth + 1)
                self.line(depth, "end")
                continue
            test = expression(args, op.detail)
            if kind == "break":
                if not blocks[0]:
                    test = "not (" + test + ")"
                self.line(depth, "if " + test + " then break end")
            elif kind == "if":
                yes, no = blocks
                if not yes:
                    yes, no = no, yes
                    test = "not (" + test + ")"
                self.line(depth, "if " + test + " then")
                self.sequence(yes, depth + 1)
                if no:
                    self.line(depth, "else")
                    self.sequence(no, depth + 1)
                self.line(depth, "end")


def dep_conflict(op, deps):
    return op.kind not in ("expr", "global", "table") or bool(set(op.out) & deps)
