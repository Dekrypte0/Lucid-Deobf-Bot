"""Lift the selected dispatch handlers. Register snapshots are evidence, never source text."""

import ast
import math
import re
from collections import defaultdict
from dataclasses import dataclass, field, replace

FIELD = r"@\w+(?::\d+)?"
REG = r"REG\[" + FIELD + r"\]"
ATOM = "(?:" + REG + "|" + FIELD + ")"
OP = r"(?:\.\.|==|~=|<=|>=|//|[+*/%^<>-])"
TERM = "(?:" + ATOM + r"|[A-Za-z_]\w*|\d+(?:\.\d+)?)"
EXPR = re.compile(f"(#|not |-|)?({TERM})(?:({OP})({TERM}))?")
UINT32 = re.compile(
    r"local (\w+),(\w+),(\w+)=("
    + FIELD
    + "),("
    + REG
    + r");repeat local (\w+)=\2%4294967296;if \6~=\6 then \3=0;break;end;\3=\6-\6%1;until true;REG\[\1\]=\3;"
)
INDEX = re.compile("(" + REG + "|" + FIELD + r")\[(?:(" + ATOM + r")|(\d+))\]")
INDEX2 = re.compile("(" + REG + r")\[(" + ATOM + r")\]\[(" + ATOM + r")\]")
ESCAPE = re.compile(r"\\x([0-9a-f]{2})")
IDENT = re.compile(r"[A-Za-z_]\w*", re.ASCII)
KEYWORDS = set(
    "and break do else elseif end false for function if in local nil not or repeat return then true until while continue".split()
)


def literal(value):
    if value in ("nil", "b:true", "b:false"):
        return value.split(":")[-1]
    if value.startswith("s:"):
        text = value[2:]
        if not text.isprintable():
            raise ValueError("invalid string encoding")
        result, pos = ['"'], 0
        for match in ESCAPE.finditer(text):
            result.append(text[pos:match.start()].replace("\\", "\\\\").replace('"', '\\"'))
            result.append("\\%03d" % int(match[1], 16))
            pos = match.end()
        result.append(text[pos:].replace("\\", "\\\\").replace('"', '\\"'))
        result.append('"')
        return "".join(result)
    if value.startswith("n:"):
        n = value[2:]
        if n in ("inf", "+inf"):
            return "(1/0)"
        if n == "-inf":
            return "(-1/0)"
        if n in ("nan", "-nan", "+nan"):
            return "(0/0)"
        if re.fullmatch(r"-?\d{1,19}", n):
            return n if n != "-0" else "-0.0"
        if math.isfinite(float(n)):
            return repr(float(n))
    if value.startswith("e:") and re.fullmatch(r"[A-Za-z_]\w*\.[A-Za-z_]\w*", value[2:], re.ASCII):
        return "Enum." + value[2:]
    if value.startswith("v:"):
        _, name, components = value.split(":", 2)
        arities = dict(
            UDim=2,
            UDim2=4,
            Color3=3,
            Vector2=2,
            Vector3=3,
            CFrame=12,
            Rect=4,
            NumberRange=2,
        )
        numbers = components.split(",")
        if (
            name in arities
            and len(numbers) == arities[name]
            and all(
                re.fullmatch(r"-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?", n) and math.isfinite(float(n))
                for n in numbers
            )
        ):
            return name + ".new(" + ", ".join(literal("n:" + n) for n in numbers) + ")"
    raise ValueError("unsupported literal " + value[:40])


def registers(base, count):
    if not (0 <= count <= 256 and 0 <= base <= 0x7FFFFFFF):
        raise ValueError("invalid register range")
    return tuple("r" + str(base + k) for k in range(count))


def strip_parens(text):
    while text.startswith("(") and text.endswith(")"):
        depth = 0
        for index, char in enumerate(text):
            if char == "(":
                depth += 1
            elif char == ")":
                depth -= 1
                if depth == 0 and index != len(text) - 1:
                    return text
        text = text[1:-1].strip()
    return text


def split_args(text):
    args, depth, start = [], 0, 0
    for index, char in enumerate(text):
        if char in "([{":
            depth += 1
        elif char in ")]}":
            depth -= 1
        elif char == "," and depth == 0:
            args.append(text[start:index].strip())
            start = index + 1
    tail = text[start:].strip()
    if tail:
        args.append(tail)
    return args


@dataclass(frozen=True)
class Op:
    kind: str
    out: tuple = ()
    args: tuple = ()
    detail: str = ""

    def __str__(self):
        lhs = ",".join(self.out) + " = " if self.out else ""
        return (lhs + self.kind + " " + self.detail + " " + ", ".join(self.args)).strip()


@dataclass(slots=True)
class Step:
    frame: int
    loop: int
    pc: int
    opcode: int
    regs: dict
    handler: str
    reads: dict = field(default_factory=dict)
    captures: dict = field(default_factory=dict)
    ops: list = field(default_factory=list)
    after: dict = field(default_factory=dict)
    taken: bool | None = None
    definition: int = 0
    occurrences: int = 0
    unknown: int = 0
    needs_regs: bool = False
    error_slots: tuple = ()

    def arg(self, token):
        if token.startswith("REG["):
            return "r" + str(self.index(token[4:-1]))
        if re.fullmatch(r"\d+", token):
            return token
        if re.fullmatch(r"\d+\.\d+", token):
            return token
        if IDENT.fullmatch(token):
            if token == "true" or token == "false" or token == "nil":
                return token
            return token
        return literal(self.reads[token])

    def index(self, token):
        value = self.reads[token]
        if not (value.startswith("n:") and 0 <= int(value[2:]) <= 0x7FFFFFFF):
            raise ValueError("invalid register or operand")
        return int(value[2:])

    def expression(self, text):
        m = EXPR.fullmatch(text)
        if m:
            if m[3]:
                return ((self.arg(m[2]), self.arg(m[4])), m[3])
            return ((self.arg(m[2]),), (m[1] or "").strip())
        negated = re.fullmatch(r"not\((.*)\)", text)
        if negated:
            args, operator = self.expression(negated[1])
            return args, ("not " + operator if operator else "not")
        raise ValueError("unrecognized expression")

    def environment(self, text):
        env = {}
        pattern = re.compile(
            r"(?:^|(?<=;))\s*(?:local\s+)?([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*=\s*([^;]+);"
        )
        for match in pattern.finditer(text):
            names = [name.strip() for name in match[1].split(",")]
            values = split_args(match[2])
            if len(names) == len(values):
                for name, value in zip(names, values):
                    env[name] = value.strip()
        return env

    def substitute(self, text, env):
        simple = re.compile(
            r"@\w+(?::\d+)?|REG\[@\w+(?::\d+)?\]|REG\[[A-Za-z_]\w*\]"
        )

        def replace(match):
            name = match[0]
            if name in env:
                value = env[name].strip()
                return value if simple.fullmatch(value) else "(" + value + ")"
            return name

        for _ in range(16):
            out = re.sub(r"(?<![@\w.])[A-Za-z_]\w*", replace, text)
            if out == text:
                return out
            text = out
        raise ValueError("recursive return alias")

    def number(self, text, env=None):
        if env:
            text = self.substitute(text, env)
        text = strip_parens(text.strip())
        text = re.sub(r"@\w+(?::\d+)?", lambda m: str(self.index(m[0])), text)
        try:
            tree = ast.parse(text, mode="eval")
        except SyntaxError as exc:
            raise ValueError("invalid numeric operand") from exc

        def run(node):
            if isinstance(node, ast.Expression):
                return run(node.body)
            if isinstance(node, ast.Constant) and isinstance(node.value, int):
                return node.value
            if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub):
                return -run(node.operand)
            if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.UAdd):
                return run(node.operand)
            if isinstance(node, ast.BinOp):
                left, right = run(node.left), run(node.right)
                if isinstance(node.op, ast.Add):
                    return left + right
                if isinstance(node.op, ast.Sub):
                    return left - right
                if isinstance(node.op, ast.Mult):
                    return left * right
                if isinstance(node.op, ast.FloorDiv) and right:
                    return left // right
                if isinstance(node.op, ast.Mod) and right:
                    return left % right
            raise ValueError("unsupported numeric operand")

        return run(tree)

    def value(self, text, env):
        text = strip_parens(self.substitute(text.strip(), env))
        table = re.fullmatch(rf"REG\[(.*)\]", text)
        if table:
            inner = strip_parens(table[1].strip())
            if re.fullmatch(r"@\w+(?::\d+)?", inner):
                return "r" + str(self.index(inner))
            return "r" + str(self.number(inner))
        field = re.fullmatch(r"@\w+(?::\d+)?", text)
        if field:
            return literal(self.reads[text])
        if re.fullmatch(r"-?\d+(?:\.\d+)?", text):
            return text
        if text in ("true", "false", "nil"):
            return text
        raise ValueError("unrecognized return operand")

    def statement(self, h):
        multi = re.fullmatch(rf"({REG}(?:,{REG})*)=({REG})\((.*)\)", h)
        if multi:
            outputs = tuple(self.arg(x) for x in multi[1].split(","))
            params = [self.arg(multi[2])]
            args = multi[3]
            spread = re.search(f"\\w+\\(({REG}),1,\\1\\.n\\)$", args)
            if spread:
                args = args[: spread.start()].rstrip(",")
            if args:
                params.extend(self.arg(item) for item in split_args(args))
            if spread:
                params.append("*" + self.arg(spread[1]))
            return Op("call", outputs, tuple(params))
        match = re.fullmatch(f"({REG})(?:\\[({ATOM})\\])?=(.+)", h)
        out = ()
        if match:
            dst, key, h = self.arg(match[1]), match[2], match[3]
            out = (dst,)
            if key:
                return Op("set", (), (dst, self.arg(key), self.arg(h)))
            if h == "{}":
                return Op("table", out)
            if EXPR.fullmatch(h) or (h.startswith("not(") and h.endswith(")")):
                return Op("expr", out, *self.expression(h))
            get = INDEX.fullmatch(h)
            if get:
                receiver = get[1]
                key = get[2] or get[3]
                return Op("get", out, (self.arg(receiver), self.arg(key)))
            env = re.fullmatch(f"(\\w+)(?:\\[({FIELD})\\](?:\\[({ATOM})\\])?)?", h)
            if env:
                if not env[2]:
                    if env[1] in ("true", "false", "nil"):
                        return Op("expr", out, (env[1],))
                    return Op("global", out, (), env[1])
                first = self.reads[env[2]]
                if first.startswith("n:"):
                    obj = "u" + str(self.index(env[2]))
                    if env[3]:
                        return Op("get", out, (obj, self.arg(env[3])))
                    return Op("expr", out, (obj,))
                if first.startswith("s:"):
                    key = first[2:]
                    if IDENT.fullmatch(key) and key not in KEYWORDS:
                        return Op("global", out, (self.arg(env[3]),) if env[3] else (), key)
            bit = re.fullmatch(f"(\\w+)\\(({ATOM}),({ATOM})\\)", h)
            if bit:
                return Op("bit", out, (self.arg(bit[2]), self.arg(bit[3])), bit[1])
        call = re.fullmatch(f"(?:(\\w+)\\((?:\\w+,)?)?({REG})\\((.*)\\)", h)
        if call:
            args = call[3]
            if call[1]:
                if not args.endswith(")"):
                    raise ValueError("incomplete pack")
                args = args[:-1]
            spread = re.search(f"\\w+\\(({REG}),1,\\1\\.n\\)$", args)
            if spread:
                args = args[: spread.start()].rstrip(",")
            params = [self.arg(call[2])]
            if args:
                params.extend(map(self.arg, args.split(",")))
            if spread:
                params.append("*" + self.arg(spread[1]))
            return Op("pack" if call[1] else "call", out, tuple(params))
        raise ValueError("unrecognized statement")

    def returning(self, h):
        before, sep, tail = h.rpartition("return ")
        if not sep:
            raise ValueError("missing return")
        text = tail.strip()
        if text.endswith(";"):
            text = text[:-1]
        parts = split_args(text)
        if len(parts) < 2 or parts[0] not in ("true", "false") or parts[1] not in ("true", "false"):
            raise ValueError("unsupported return")
        first, second, rest = parts[0] == "true", parts[1] == "true", parts[2:]
        env = self.environment(before)
        if not first and not second:
            if not rest:
                return Op("return")
            if len(rest) == 2:
                base, end = self.number(rest[0], env), self.number(rest[1], env)
                if end < base:
                    raise ValueError("unsupported return")
                return Op("return", (), registers(base, end - base + 1))
            raise ValueError("unsupported return")
        if not first and second:
            if len(rest) != 1:
                raise ValueError("unsupported return")
            source = strip_parens(self.substitute(rest[0].strip(), env))
            table = re.fullmatch(r"REG\[(.*)\]", source)
            if table:
                return Op("return", (), ("*r" + str(self.number(table[1], env)),))
            packed = re.fullmatch(r"J\((.*)\)", source)
            if packed:
                return Op("return", (), tuple(self.value(item, env) for item in split_args(packed[1])))
            fields = re.findall(ATOM, before.split("end;")[-1])
            args = list(map(self.arg, fields))
            if ".n" in text and len(args) >= 2 and args[-2] == args[-1]:
                args[-2:] = ["*" + args[-1]]
            return Op("return", (), tuple(args))
        if first and not second:
            if len(rest) != 2:
                raise ValueError("unsupported return")
            base, end = self.number(rest[0], env), self.number(rest[1], env)
            if end < base:
                raise ValueError("unsupported return")
            return Op("tail", (), ("r" + str(base), *registers(base + 1, end - base)))
        if len(rest) != 2:
            raise ValueError("unsupported return")
        base = self.number(rest[0], env)
        source = strip_parens(self.substitute(rest[1].strip(), env))
        table = re.fullmatch(r"REG\[(.*)\]", source)
        if table:
            return Op("tail", (), ("r" + str(base), "*r" + str(self.number(table[1], env))))
        packed = re.fullmatch(r"J\((.*)\)", source)
        if not packed:
            raise ValueError("unsupported return")
        args = []
        for item in split_args(packed[1]):
            item = strip_parens(self.substitute(item.strip(), env))
            spread = re.fullmatch(r"I\((.*)\)", item)
            if not spread:
                args.append(self.value(item, env))
                continue
            pieces = split_args(spread[1])
            if len(pieces) != 3:
                raise ValueError("unsupported return spread")
            inner = strip_parens(pieces[0].strip())
            table = re.fullmatch(r"REG\[(.*)\]", inner)
            limit = re.fullmatch(r"REG\[(.*)\]\.n", strip_parens(pieces[2].strip()))
            if not table or not limit or self.number(pieces[1], env) != 1:
                raise ValueError("unsupported return spread")
            if self.number(table[1], env) != self.number(limit[1], env):
                raise ValueError("unsupported partial return spread")
            args.append("*r" + str(self.number(table[1], env)))
        return Op("tail", (), ("r" + str(base), *args))

    def decode_part(self, h, arity):
        fields = re.findall(FIELD, h)
        mul32 = re.fullmatch(
            r"(?=.*4294967295)(?=.*65535)(?=.*repeat)(?s:local (\w+),\w+,\w+=("
            + FIELD
            + r"),REG\[("
            + FIELD
            + r")\],("
            + ATOM
            + r");.*REG\[\1\]=\w+;)",
            h,
        )
        if mul32:
            _, dest, left, right = mul32.groups()
            return Op(
                "u32mul",
                (self.arg("REG[" + dest + "]"),),
                (self.arg("REG[" + left + "]"), self.arg(right)),
            )
        conversion = UINT32.fullmatch(h)
        if conversion:
            return Op(
                "uint32",
                (self.arg("REG[" + conversion[4] + "]"),),
                (self.arg(conversion[5]),),
            )
        if re.fullmatch(r"@__local_\w+=REG\[" + FIELD + r"\];", h):
            return Op("vm")
        if "{...}" in h:
            variadic = "...))" in h
            if variadic:
                count, base = map(self.index, fields[:2])
                count -= 1
            else:
                base = self.index(fields[0])
                count = self.index(fields[1]) if len(fields) > 1 else arity
            return Op("args", registers(base, count + int(variadic)), (), "..." if variadic else "")
        closure_layout = ("/3;" in h and "*3;" in h) or (
            re.search(r"#\w+/3", h)
            and re.search(r"for \w+=1,\w+,1", h)
            and re.search(r"\[-[12]\]", h)
            and re.search(r"REG\[", h)
        )
        if closure_layout:
            return Op("closure", registers(self.index(fields[0]), 1))
        if "return " in h:
            return self.returning(h)
        if "+2]+0;" in h and "+1]+0;" in h:
            return Op("for", (), registers(self.index(fields[0]), 3))
        if "{[" in h and "+2]" in h and "PC" in h and "REG[" in h:
            return Op("generic", (), registers(self.index(fields[0]), 3))
        if "else PC=" in h and "then REG[" in h:
            branch = re.search(r"PC(?:,\w+)?=(" + FIELD + ")", h)
            self.taken = branch[1] in self.reads
            count = h.count("]=")
            base = self.index(fields[0]) if fields[0] in self.reads else None
            return Op("next", registers(base, count) if base is not None else ())
        folded = re.fullmatch(
            r"PC=if \w+==(\d+) then (?:REG\[("
            + FIELD
            + r")\]|("
            + FIELD
            + r")) else if REG\[("
            + FIELD
            + r")\] then ("
            + FIELD
            + ") else ("
            + FIELD
            + ");",
            h,
        )
        if folded:
            constant, first_reg, first_pc, condition, yes, no = folded.groups()
            if self.opcode == int(constant):
                target = first_reg or first_pc
                if first_reg:
                    return Op("jump", (), (self.arg("REG[" + target + "]"),))
                self.taken = target in self.reads
                return Op("jump")
            self.taken = yes in self.reads
            return Op("test", (), (self.arg("REG[" + condition + "]"),))
        folded = re.fullmatch(
            r"PC=if \w+==(\d+) then if REG\[("
            + FIELD
            + r")\] then ("
            + FIELD
            + ") else ("
            + FIELD
            + ") else ("
            + FIELD
            + ");",
            h,
        )
        if folded:
            constant, condition, yes, no, first = folded.groups()
            if self.opcode != int(constant):
                self.taken = first in self.reads
                return Op("jump")
            self.taken = yes in self.reads
            return Op("test", (), (self.arg("REG[" + condition + "]"),))
        test = re.match(r"(?:PC=)?if (.+?)\s*then (?:PC=)?(" + FIELD + ")", h)
        if test:
            self.taken = test[2] in self.reads
            cond = test[1].strip()
            if cond.startswith("not(") and cond.endswith(")"):
                cond = cond[4:-1]
                self.taken = not self.taken
            return Op("test", (), *self.expression(cond))
        if h.startswith("PC=") or ("break;" in h and "REG" not in h):
            return Op("jump")
        upvalue_store = re.fullmatch(
            r"\w+=\w+\[(" + FIELD + r")\];\w+\[5\]\[\w+\[4\]\]=(" + FIELD + ");",
            h,
        )
        if upvalue_store:
            return Op("vm")
        cell_write = re.fullmatch(
            r"(\w+)=(\w+)\[(" + FIELD + r")\];\1\[4\]\[\1\[6\]\]=(" + ATOM + r");", h
        )
        if cell_write:
            return Op("expr", ("u" + str(self.index(cell_write[3])),), (self.arg(cell_write[4]),))
        if re.search(r"\[\d\]\[\w+\[\d\]\]", h):
            ref = "u" + str(self.index(fields[0]))
            slot = "r" + str(self.index(fields[1]))
            if "]]=REG[" in h:
                return Op("expr", (ref,), (slot,))
            if re.fullmatch(r"\w+\[\d+\]\[\w+\[\d+\]\]=" + ATOM + ";", h):
                return Op("vm")
            return Op("expr", (slot,), (ref,))
        if re.fullmatch(r"\w+=\w+\[" + FIELD + r"\];\w+\[\d+\]\[\w+\[\d+\]\]=" + FIELD + ";", h):
            return Op("vm")
        if re.fullmatch(r"\w+=\w+\[" + FIELD + r"\];\w+\[5\]\[\w+\[4\]\]=" + FIELD + ";", h):
            return Op("vm")
        if re.fullmatch(r"\w+=\w+\[(" + FIELD + r")\];\w+\[5\]\[\w+\[4\]\]=(" + FIELD + ");", h):
            return Op("vm")
        cell_closes = h.count("[5]=")
        if (
            re.match(r"if [A-Za-z_]\w* then ", h)
            and h.endswith("end;")
            and 1 <= cell_closes <= 3
            and h.count("[6]=REG[") + h.count("[6]=5;") == cell_closes
            and h.count("[4]=") == cell_closes
            and h.count("]=nil;") == cell_closes
            and "PC" not in h
        ):
            return Op("vm")
        nested = re.fullmatch(
            r"REG\[(" + FIELD + r")\]=REG\[(" + FIELD + r")\]\[(" + ATOM + r")\];",
            h,
        )
        if nested:
            return Op(
                "get",
                (self.arg("REG[" + nested[1] + "]"),),
                (self.arg("REG[" + nested[2] + "]"), self.arg(nested[3])),
            )
        deep_set = re.fullmatch(
            r"\w+\[(" + ATOM + r")\]\[(" + ATOM + r")\]=(" + ATOM + ");",
            h,
        )
        if deep_set:
            return Op("vm")
        packed_read = re.fullmatch(
            r"\w+=REG\[(" + FIELD + r")\];REG\[(" + FIELD + r")\]=\w+\(\w+\(\w+,(" + ATOM + r"),\w+\.n\)\);",
            h,
        )
        if packed_read:
            return Op("vm")
        if re.search(r"REG\[\w+\]\(", h) and ("REG," in h or ".n" in h):
            base, count, outputs = map(self.index, fields[:3])
            params = list(registers(base, count + 1))
            if ".n" in h:
                params[-1] = "*" + params[-1]
            if re.search(r"REG\[\w+\]=", h) and "for " not in h:
                return Op("pack", registers(base, 1), tuple(params))
            return Op("call", registers(base, outputs), tuple(params))
        dynamic = re.fullmatch(f"({REG})\\((.*)\\)", h)
        if dynamic:
            args = [dynamic[2]] if dynamic[2] else []
            params = [self.arg(dynamic[1])]
            params.extend(self.arg(arg) for arg in args[0].split(",") if arg)
            return Op("call", (), tuple(params))
        if re.search(r"REG\[\w+\]=\w+\([\w,]*\)", h) and "REG[" in h:
            base = self.index(fields[0])
            args = registers(base, len(re.findall(r"REG\[\w+\+\d+\]", h)) + 1)
            return Op("call", args[:1], args)
        if "REG[" in h and ("(REG," in h or "for " in h) and len(fields) == 3 and "+1" in h:
            base, count, start = map(self.index, fields)
            params = list(registers(base, count + 1))
            if ".n" in h:
                params[-1] = "*" + params[-1]
            return Op("array", (), tuple(params), str(start))
        pair = re.search(f"\\b(\\w+)=({FIELD});REG\\[\\1\\],REG\\[\\1\\+1\\]=({ATOM}),({ATOM});", h)
        if pair:
            return Op("expr", registers(self.index(pair[2]), 2), (self.arg(pair[3]), self.arg(pair[4])))
        if "+1]=" in h and len(fields) == 3 and "REG[" in h:
            return Op(
                "method",
                registers(self.index(fields[0]), 2),
                ("r" + str(self.index(fields[1])), self.arg(fields[2])),
            )
        put = re.match(f"(?:local )?(\\w+)=({FIELD});(\\w+)=REG\\[\\1\\];", h)
        if put:
            return Op("store", (), ("r" + str(self.index(put[2])),), put[3])
        if h.startswith("REG["):
            return self.statement(h.split(";")[0])
        put = re.fullmatch(f"({FIELD})\\[({ATOM})\\]=({ATOM});(?:PC\\+=\\d+;)?", h)
        if put:
            return Op("set", (), tuple(map(self.arg, put.groups())))
        if re.fullmatch(r"(?:\w+=\w+\[\d+\];)+", h):
            return Op("vm")
        if re.fullmatch(r"\w+(?:\[" + ATOM + r"\])+=(" + ATOM + ");", h):
            return Op("vm")
        if re.fullmatch(r"\w+(?:\[" + ATOM + r"\])+=" + ATOM + ";", h):
            return Op("vm")
        raise ValueError("unsupported handler")

    @staticmethod
    def parts(h):
        parts, start, offset = [], 0, 0
        for m in re.finditer(r"@\w+:(\d+)", h):
            if int(m[1]) <= offset:
                continue
            split = h.rfind(";", start, m.start()) + 1
            if split > start:
                parts.append(h[start:split])
                start = split
            offset = int(m[1])
        parts.append(h[start:])
        return parts

    def decode(self, arity):
        h = self.handler
        if not h or ("REG[" not in h and any(x in h for x in ("536870911", "16843009", "PC,PC,PC;", "262143"))):
            return [Op("vm")]
        if (
            re.search(r"#\w+/3", h)
            and re.search(r"for \w+=1,\w+,1", h)
            and re.search(r"\[-[12]\]", h)
            and re.search(r"REG\[", h)
        ):
            fields = re.findall(FIELD, h)
            return [Op("closure", registers(self.index(fields[0]), 1))]
        result = []
        for part in self.parts(h):
            try:
                result.append(self.decode_part(part, arity))
            except (KeyError, ValueError, IndexError, TypeError, AttributeError):
                result.append(Op("unknown", detail=part[:250]))
        return result


class Trace:
    def __init__(self, vm, lines):
        self.frames, self.args, self.functions = {}, {}, {}
        self.count = self.unknown = 0
        self.evidence, self.definitions, self.messages = [], [], set()
        self.overrides = []
        registers, variants = {}, {}
        last_frame = None
        for line in lines:
            if line.startswith("D\t"):
                _, frame, ident, *delta = line.split("\t")
                frame, ident = int(frame), int(ident)
                steps = self.frames[frame]
                if not (1 <= ident <= len(self.definitions)):
                    raise ValueError("invalid trace definition reference")
                step = self.definitions[ident - 1]
                if "{...}" in step.handler:
                    arity = len(self.args[frame])
                    if (ident, arity) not in variants:
                        variant = replace(step, occurrences=0)
                        self.decode(variant, arity)
                        variants[(ident, arity)] = variant
                    step = variants[(ident, arity)]
                if frame not in registers:
                    registers[frame] = {}
                regs = registers[frame]
                for item in delta:
                    slot, value = item.split("=", 1)
                    if value == "nil":
                        regs.pop(int(slot), None)
                    else:
                        regs[int(slot)] = value
                        if value.startswith("s:LPH:"):
                            self.messages.add(value)
                if steps and steps[-1].frame:
                    steps[-1].after = regs.copy()
                step.occurrences += 1
                if step.needs_regs or (
                    step.error_slots and any(regs.get(i) == "global:error" for i in step.error_slots)
                ):
                    step = replace(step, frame=frame, regs=regs.copy(), captures={}, after={}, occurrences=0)
                    self.evidence.append(step)
                steps.append(step)
                last_frame = frame
                self.count += 1
                continue
            tag, *fields = line.split("\t")
            if tag == "ENTER":
                key, count = map(int, fields[:2])
                if key != len(self.frames) + 1 or len(fields) != count + 2:
                    raise ValueError("invalid frame")
                self.frames[key] = []
                self.args[key] = fields[2:]
            elif tag == "FUNCTION":
                self.functions[int(fields[0])] = fields[1]
            elif tag == "DEF":
                ident, loop, pc, opcode = map(int, fields[:4])
                if ident != len(self.definitions) + 1:
                    raise ValueError("out-of-order trace definition")
                step = Step(0, loop, pc, opcode, {}, vm.handler(loop, opcode), definition=ident)
                for item in fields[4:]:
                    name, value = item.split("=", 1)
                    step.reads.setdefault("@" + name, value)
                self.decode(step, 0)
                self.definitions.append(step)
            elif tag == "CAPTURE":
                index, mode, slot = fields
                step = self.materialize(last_frame, registers)
                step.captures[int(index)] = (mode, int(slot))
            elif tag == "STEP":
                frame, loop, pc, opcode = map(int, fields[:4])
                if frame in registers:
                    raise ValueError("unexpected full snapshot after delta")
                regs = {int(k): v for k, v in (x.split("=", 1) for x in fields[4:])}
                self.messages.update(v for v in regs.values() if v.startswith("s:LPH:"))
                step = Step(frame, loop, pc, opcode, regs, vm.handler(loop, opcode))
                frame_steps = self.frames[frame]
                if frame_steps:
                    frame_steps[-1].after = regs
                frame_steps.append(step)
                self.evidence.append(step)
                self.count += 1
                last_frame = frame
            elif tag == "READ":
                name, value = fields[-2:]
                frame = int(fields[0]) if len(fields) == 3 else last_frame
                step = self.materialize(frame, registers)
                if step.definition and "@" + name not in step.reads:
                    if not step.occurrences:
                        step.reads = step.reads.copy()
                        step.occurrences = 1
                        self.overrides.append((step, len(self.frames[frame])))
                    step.reads["@" + name] = value
                    self.decode(step, len(self.args[frame]))
                step.reads.setdefault("@" + name, value)
        if not self.count or not self.frames.get(1):
            raise ValueError("no guest instructions recorded")
        for step in self.evidence:
            if step.definition:
                continue
            self.decode(step, len(self.args[step.frame]))
        self.variants = variants
        self.unknown = sum(step.unknown for steps in self.frames.values() for step in steps)
        self.bit_candidates, self.error_calls = defaultdict(set), []
        self.closures = defaultdict(list)
        for frame, steps in self.frames.items():
            for step in steps:
                if any(op.kind == "closure" for op in step.ops):
                    self.closures[frame].append(step)
                for op in step.ops:
                    if (
                        op.kind == "call"
                        and len(op.args) == 2
                        and op.args[0].startswith("r")
                        and step.regs.get(int(op.args[0][1:])) == "global:error"
                    ):
                        self.error_calls.append((frame, step.pc, op.args[1]))

    @staticmethod
    def decode(step, arity):
        step.taken = None
        step.ops = step.decode(arity)
        step.needs_regs = any(op.kind in ("bit", "closure") for op in step.ops)
        step.error_slots = tuple(
            int(op.args[0][1:])
            for op in step.ops
            if op.kind == "call" and len(op.args) == 2 and op.args[0].startswith("r")
        )
        step.unknown = sum(op.kind == "unknown" for op in step.ops)

    def materialize(self, frame, registers):
        step = self.frames[frame][-1]
        if not step.frame:
            step = replace(step, frame=frame, regs=registers[frame].copy(), captures={}, after={}, occurrences=0)
            self.frames[frame][-1] = step
            self.evidence.append(step)
        return step

    def listing(self):
        yield "# Frame | loop:PC | opcode | inferred operations | reads | changed registers\n"

        def row(label, step):
            reads = " ".join(k + "=" + v for k, v in step.reads.items())
            regs = " ".join(f"r{i}={v}" for i, v in step.after.items() if step.regs.get(i) != v)
            ops = " / ".join(map(str, step.ops))
            return f"{label}\t{step.loop}:{step.pc}\t{step.opcode}\t{ops}\t{reads}\t{regs}\n"

        for step in self.evidence:
            if step.definition:
                continue
            yield row(step.frame, step)
        if self.definitions:
            yield "# D rows in trace.log use these definitions. Late reads override a single frame step.\n"
            for step in self.definitions:
                if not step.occurrences:
                    continue
                yield row(f"DEF {step.definition} x{step.occurrences}", step)
            for (ident, arity), step in self.variants.items():
                yield row(f"DEF {ident} args={arity} x{step.occurrences}", step)
            for step, pos in self.overrides:
                yield row(f"READ {step.frame}:{pos} DEF {step.definition}", step)
