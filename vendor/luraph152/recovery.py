# ts a file that came from discord.gg/tbjBPTRnp
"""Generate decoding-only VM walkers and build graphs from their complete paths."""
import re
from collections import defaultdict
from dataclasses import dataclass, field

from ir import ATOM, EXPR, FIELD, REG, UINT32, Step


def concrete(vm, text):
    text = re.sub(r"REG\[(" + FIELD + r")\]", lambda m: vm.reg + "[" + operand(vm, m[1]) + "]", text)
    return re.sub(FIELD, lambda m: operand(vm, m[0]), text)


def comparison_slot(vm, text):
    """Return (slot expression, operator, value expression) for a register test."""
    match = EXPR.fullmatch(text)
    if not match or not match[4]:
        return None
    operator = match[3]
    if operator not in ("==", "~="):
        return None
    left, right = match[2], match[4]
    register = re.fullmatch(r"REG\[(" + FIELD + r")\]", left)
    other = re.fullmatch(r"(" + FIELD + r"|\d+(?:\.\d+)?)", right)
    if register and other:
        return concrete(vm, register[1]), operator, concrete(vm, other[1])
    register = re.fullmatch(r"REG\[(" + FIELD + r")\]", right)
    other = re.fullmatch(r"(" + FIELD + r"|\d+(?:\.\d+)?)", left)
    if register and other:
        return concrete(vm, register[1]), operator, concrete(vm, other[1])
    return None


def abstract(vm, text):
    compare = comparison_slot(vm, text)
    if compare:
        slot, operator, value = compare
        return (
            "__cmpreg152(" + vm.reg + "," + slot + ',"' + operator + '",' + value + ")"
        )
    match = EXPR.fullmatch(text)
    if match:
        operator = match[3] or (match[1] or "").strip()
        args = [match[2]] + ([match[4]] if match[4] else [])
        return '__abstract152("' + operator + '",' + ",".join(concrete(vm, arg) for arg in args) + ")"
    negated = re.fullmatch(r"not\((.*)\)", text)
    if negated:
        inner = abstract(vm, negated[1])
        if inner == "__unknown152":
            return inner
        return '__abstract152("not",' + inner + ")"
    if text in ("true", "false"):
        return text
    if text == "nil":
        return "__nil152"
    if text == "{}":
        return "__table152"
    bit = re.fullmatch(rf"(\w+)\(({ATOM}),({ATOM})\)", text)
    if bit:
        return "__bit152(" + bit[1] + "," + concrete(vm, bit[2]) + "," + concrete(vm, bit[3]) + ")"
    lookup = re.fullmatch(r"([A-Za-z_]\w*)\[(" + FIELD + r")\]", text)
    if lookup and lookup[1] in parameters(vm):
        return "__lookup152(" + lookup[1] + "," + concrete(vm, lookup[2]) + ")"
    index = re.fullmatch(r"([A-Za-z_]\w*\[" + FIELD + r"\])\[(" + FIELD + r")\]", text)
    if index and re.fullmatch(FIELD, index[1][index[1].index("["):][1:-1]):
        owner = index[1][:index[1].index("[")]
        if owner == "REG" or owner in parameters(vm):
            return "__field152(" + concrete(vm, index[1]) + "," + concrete(vm, index[2]) + ")"
    return "__unknown152"


def parameters(vm):
    cached = getattr(vm, "_decode_parameters", None)
    if cached is None:
        cached = frozenset(factory_parameters(vm))
        vm._decode_parameters = cached
    return cached


def updates(vm, handler, kinds):
    result = []
    for part in Step.parts(handler):
        fields = tuple(dict.fromkeys(re.findall(FIELD, part)))
        probe = Step(0, 1, 1, 0, {}, part, reads={f: "n:4" for f in fields})
        kind = {op.kind for op in probe.decode(0)}
        result.append(update_part(vm, part, kind))
    return "".join(result)


def update_part(vm, handler, kinds):
    result = []
    mul32 = re.fullmatch(
        r"(?=.*4294967295)(?=.*65535)(?=.*repeat)(?s:local (\w+),\w+,\w+=("
        + FIELD
        + r"),REG\[("
        + FIELD
        + r")\],("
        + ATOM
        + r");.*REG\[\1\]=\w+;)",
        handler,
    )
    if mul32:
        _, dest, left, right = mul32.groups()
        target = operand(vm, dest)
        a, b = operand(vm, left), concrete(vm, right)
        return (
            "__depends152(" + target + "," + a + "," + b + ");"
            + vm.reg + "[" + target + "]=__uint32152(" + vm.reg + "[" + a + "]*" + b + ");"
        )
    conversion = UINT32.fullmatch(handler)
    if conversion:
        dest = operand(vm, conversion[4])
        source = conversion[5]
        dependency = re.fullmatch(r"REG\[(" + FIELD + r")\]", source)[1]
        return (
            "__depends152(" + dest + "," + operand(vm, dependency) + ");"
            + vm.reg + "[" + dest + "]=__uint32152(" + concrete(vm, source) + ");"
        )
    multi_call = re.fullmatch(
        r"REG\[(" + FIELD + r")\],REG\[(" + FIELD + r")\]=REG\[(" + FIELD + r")\]\((.*)\);?",
        handler.strip(),
    )
    if multi_call:
        dests = [multi_call[1], multi_call[2]]
        deps = [operand(vm, multi_call[3])]
        deps += [operand(vm, name) for name in re.findall(r"REG\[(" + FIELD + r")\]", multi_call[4])]
        entries = []
        for dest in dests:
            target = operand(vm, dest)
            entries.append(
                "__depends152(" + ",".join([target, *deps]) + ");"
                + vm.reg + "[" + target + "]=__unknown152;"
            )
        for dest in dests:
            entries.append("__invalidate152(" + vm.reg + "," + operand(vm, dest) + ",1);")
        return "".join(entries)
    cell_read = re.fullmatch(
        r"(\w+)=(\w+)\[(" + FIELD + r")\];REG\[(" + FIELD + r")\]=\1\[4\]\[\1\[6\]\];?",
        handler.strip(),
    )
    if cell_read:
        _, owner, index, dest = cell_read.groups()
        target = operand(vm, dest)
        if owner in parameters(vm):
            return (
                "__depends152(" + target + "," + operand(vm, index) + ");"
                + vm.reg + "[" + target + "]=__cell152(" + owner + "," + operand(vm, index) + ");"
            )
    pattern = rf"\b(\w+)=({FIELD});REG\[\1\],REG\[\1\+1\]=({ATOM}),({ATOM});|REG\[({FIELD})\]=(.*?);"
    for match in re.finditer(pattern, handler):
        if match[1]:
            dest = operand(vm, match[2])
            for shift, expr in enumerate((match[3], match[4])):
                deps = re.findall(r"REG\[(" + FIELD + r")\]", expr)
                result.append(
                    "__depends152("
                    + dest
                    + ("+" + str(shift) if shift else "")
                    + "".join("," + operand(vm, d) for d in deps)
                    + ");"
                )
            result.append(
                vm.reg + "[" + dest + "]," + vm.reg + "[" + dest + "+1]="
                + abstract(vm, match[3]) + "," + abstract(vm, match[4]) + ";"
            )
        else:
            deps = re.findall(r"REG\[(" + FIELD + r")\]", match[6])
            result.append(
                "__depends152("
                + operand(vm, match[5])
                + "".join("," + operand(vm, d) for d in deps)
                + ");"
            )
            result.append(vm.reg + "[" + operand(vm, match[5]) + "]=" + abstract(vm, match[6]) + ";")
    fields = re.findall(FIELD, handler)
    if kinds & {"pack", "call", "method", "args"} and fields:
        if "args" in kinds:
            if "...))" in handler:
                count, base = fields[:2]
            else:
                base, count = (fields + [None])[:2]
            width = operand(vm, count) if count else "0"
        elif "method" in kinds:
            base, width = fields[0], "2"
        elif len(fields) >= 3 and re.search(r"REG\[\w+\]\(", handler):
            base, width = fields[0], operand(vm, fields[2])
        else:
            base, width = fields[0], "1"
        result.append("__invalidate152(" + vm.reg + "," + operand(vm, base) + "," + width + ");")
    return "".join(result)


def instruction(vm, loop, opcode):
    raw = vm.raw_handler(loop, opcode)
    handler = vm.handler(loop, opcode)
    if re.fullmatch(r"@__local_\w+=REG\[" + FIELD + r"\];", handler):
        return raw
    if re.fullmatch(r"(?:\w+=\w+\[\d+\];)+", handler):
        return ""
    if re.fullmatch(r"\w+=\w+\[" + FIELD + r"\];\w+\[5\]\[\w+\[4\]\]=" + FIELD + ";", handler):
        return ""
    cell_write = re.fullmatch(
        r"(\w+)=(\w+)\[(" + FIELD + r")\];\1\[4\]\[\1\[6\]\]=(" + ATOM + r");", handler
    )
    if cell_write and cell_write[2] in parameters(vm):
        fields = tuple(dict.fromkeys(re.findall(FIELD, handler)))
        reads = []
        for name in fields:
            column, _, offset = name[1:].partition(":")
            reads.append(column + "[" + vm.pc + ("+" + offset if offset else "") + "]")
        return (
            "__instruction152({"
            + ",".join('"' + f + '"' for f in fields)
            + "},{},"
            + ",".join(reads)
            + ");"
            + "__setcell152("
            + cell_write[2]
            + ","
            + operand(vm, cell_write[3])
            + ","
            + abstract(vm, cell_write[4])
            + ");"
        )
    if not handler or (not re.search(r"\bREG\b", handler) and "return " not in handler):
        return raw
    fields = tuple(dict.fromkeys(re.findall(FIELD, handler)))
    probe = Step(0, loop, 1, opcode, {}, handler, reads={f: "n:4" for f in fields})
    ops = probe.decode(0)
    kinds = {op.kind for op in ops}
    if "unknown" in kinds:
        return '__unsupported152("unsupported decode handler ' + str(loop) + ":" + str(opcode) + '");'
    if "closure" in kinds:
        closure = Step.parts(handler)[0]
        fields = (re.findall(FIELD, closure)[0],) + tuple(
            dict.fromkeys(re.findall(FIELD, handler[len(closure):]))
        )
    elif "next" in kinds:
        fields = tuple(f for f in fields if not f.startswith("@__local_"))
    reads = []
    for name in fields:
        column, _, offset = name[1:].partition(":")
        index = vm.pc + ("+" + offset if offset else "")
        reads.append(column[len("__local_"):] if column.startswith("__local_") else column + "[" + index + "]")
    helpers = ",".join(op.detail + "=" + op.detail for op in ops if op.kind == "bit")
    result = (
        "__instruction152({"
        + ",".join('"' + f + '"' for f in fields)
        + "},{"
        + helpers
        + "}"
        + ("," + ",".join(reads) if reads else "")
        + ");"
    )
    folded = re.fullmatch(
        r"PC=if \w+==(\d+) then (?:REG\[("
        + FIELD
        + r")\]|("
        + FIELD
        + r")) else if REG\[("
        + FIELD
        + r")\] then ("
        + FIELD
        + r") else ("
        + FIELD
        + r");",
        handler,
    )
    folded_nested = re.fullmatch(
        r"PC=if \w+==(\d+) then if REG\[("
        + FIELD
        + r")\] then ("
        + FIELD
        + r") else ("
        + FIELD
        + r") else ("
        + FIELD
        + r");",
        handler,
    )
    if folded or folded_nested:
        if folded:
            constant, first_reg, first_pc, condition, yes, no = folded.groups()
            if opcode == int(constant):
                if first_reg:
                    return result + vm.pc + "=__jump152(" + vm.reg + "," + operand(vm, first_reg) + ");"
                return result + vm.pc + "=" + operand(vm, first_pc) + ";"
        else:
            constant, condition, yes, no, first = folded_nested.groups()
            if opcode != int(constant):
                return result + vm.pc + "=" + operand(vm, first) + ";"
        result += "if __branch152(" + vm.reg + "[" + operand(vm, condition) + "]) then "
        result += vm.pc + "=" + operand(vm, yes) + ";else " + vm.pc + "=" + operand(vm, no) + ";end;"
        return result
    if "closure" in kinds:
        base = operand(vm, fields[0])
        raw_closure = concrete(vm, closure)
        raw_closure = re.sub(r"\bREG\b", vm.reg, raw_closure)
        raw_closure = re.sub(r"\bPC\b", vm.pc, raw_closure)
        result += (
            vm.track_captures(raw_closure)
            + "__depends152(" + base + ");"
            + vm.reg + "[" + base + "]=__function152;"
            + updates(vm, handler[len(closure):], kinds - {"closure"})
        )
    elif kinds & {"return", "tail"}:
        return result + "__end152();return;"
    elif "test" in kinds:
        test = re.match(r"(?:PC=)?if (.+?)\s*then (?:PC=)?(" + FIELD + ")", handler)
        if not test:
            return result + '__unsupported152("unsupported conditional decoding");'
        target = test[2]
        condition = test[1]
        invert = condition.startswith("not(") and condition.endswith(")")
        if invert:
            condition = condition[4:-1]
        other = re.search(r"else (?:PC=)?(" + FIELD + ")", handler)
        result += (
            "if "
            + ("not " if invert else "")
            + "__branch152("
            + abstract(vm, condition)
            + ") then "
            + vm.pc
            + "="
            + operand(vm, target)
            + ";"
        )
        if other:
            result += "else " + vm.pc + "=" + operand(vm, other[1]) + ";"
        result += "end;"
    elif "next" in kinds:
        yes = re.search(r"then REG\[.*?;PC(?:,\w+)?=(" + FIELD + ")", handler)
        no = re.search(r"else PC=(" + FIELD + ")", handler)
        if not yes or not no:
            return result + '__unsupported152("unsupported iteration decoding");'
        base = operand(vm, fields[0])
        numeric = "true" if re.search(r"\b\w+(?:=\w+\+|\+=)\w+;", handler) else "false"
        result += (
            "if __next152(" + vm.reg + "," + base + "," + str(handler.count("]=")) + "," + numeric + ") then "
            + vm.pc + "=" + operand(vm, yes[1]) + ";else " + vm.pc + "=" + operand(vm, no[1]) + ";end;"
        )
    elif kinds & {"for", "generic"}:
        jump = re.search(r"PC(?:,\w+)?=(" + FIELD + ")", handler)
        if not jump:
            return result + '__unsupported152("unsupported loop setup decoding");'
        result += (
            "__for152(" + vm.reg + "," + operand(vm, fields[0]) + "," + ("true" if "for" in kinds else "false") + ");"
            + vm.pc + "=" + operand(vm, jump[1]) + ";"
        )
    elif "jump" in kinds:
        indirect = re.fullmatch(r"PC=REG\[(" + FIELD + r")\];", handler)
        if indirect:
            return result + vm.pc + "=__jump152(" + vm.reg + "," + operand(vm, indirect[1]) + ");"
        return (
            result
            + "if type("
            + raw.split("=", 1)[1].rstrip(";")
            + ')~="number" then __unsupported152("unresolved indirect VM jump");end;'
            + raw
        )
    else:
        result += updates(vm, handler, kinds)
    extra = sum(map(int, re.findall(r"\bPC(?:\+=|(?:,\w+)*=PC\+)(\d+)[;,]", handler)))
    return result + (vm.pc + "=" + vm.pc + "+" + str(extra) + ";" if extra else "")


def operand(vm, name):
    column, _, offset = name[1:].partition(":")
    if column.startswith("__local_"):
        return column[len("__local_"):]
    return column + "[" + vm.pc + ("+" + offset if offset else "") + "]"


def factory_parameters(vm):
    factory = list(re.finditer(r"\[\d+\]=function\(([\w,]+)\)", vm.code[:vm.entry]))[-1]
    end = vm.code.rindex("local function ", factory.end(), vm.entry)
    return visible_locals(vm.code[factory.end():end], factory[1].split(","))


def visible_locals(prefix, parameters):
    """Collect only bindings still in scope at the inserted VM walker."""
    token_pattern = re.compile(
        r'--\[(?P<c>=*)\[.*?\](?P=c)\]|--[^\r\n]*|\[(?P<s>=*)\[.*?\](?P=s)\]|"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'|[A-Za-z_]\w*|[^\s]',
        re.S,
    )
    tokens = [m[0] for m in token_pattern.finditer(prefix) if not m[0].startswith("--")]
    scopes = [dict.fromkeys(parameters)]
    index = 0
    while index < len(tokens):
        token = tokens[index]
        if token == "local":
            cursor = index + 1
            if tokens[cursor] == "function":
                scopes[-1][tokens[cursor + 1]] = None
            else:
                while cursor < len(tokens) and re.fullmatch(r"[A-Za-z_]\w*", tokens[cursor]):
                    scopes[-1][tokens[cursor]] = None
                    cursor += 1
                    if cursor >= len(tokens) or tokens[cursor] != ",":
                        break
                    cursor += 1
        elif token == "function":
            cursor = index + 1
            while cursor < len(tokens) and tokens[cursor] != "(":
                cursor += 1
            bindings = {}
            cursor += 1
            while cursor < len(tokens) and tokens[cursor] != ")":
                if re.fullmatch(r"[A-Za-z_]\w*", tokens[cursor]):
                    bindings[tokens[cursor]] = None
                cursor += 1
            scopes.append(bindings)
            index = cursor
        elif token in ("if", "do", "repeat"):
            scopes.append({})
        elif token in ("else", "elseif"):
            scopes[-1] = {}
        elif token in ("end", "until"):
            if len(scopes) == 1:
                raise ValueError("VM factory scope ended before closure")
            scopes.pop()
        index += 1
    return list(dict.fromkeys(name for scope in scopes for name in scope))


def walker(vm):
    edits = []
    from vm import dispatch_limit, loop_body

    fetched = {m.start() for m in vm.fetch.finditer(vm.body)}
    for match in re.finditer("while true do ", vm.body):
        if match.start() in fetched:
            continue
        tail = loop_body(vm.body[match.end():])
        if tail.endswith("return false,false;") and tail.count("return ") == 1:
            edits.append((match.start(), match.end() + len(tail), "do __end152();return;"))
        else:
            raise ValueError("unrecognized terminal VM loop")
    for loop, match in enumerate(vm.fetch.finditer(vm.body), 1):
        desc = vm.loops[loop - 1]
        limit = dispatch_limit(desc)
        cases = []
        for opcode in range(limit + 1):
            body = instruction(vm, loop, opcode)
            if cases and cases[-1][1] == body:
                cases[-1] = (opcode, body)
            else:
                cases.append((opcode, body))
        fallback = instruction(vm, loop, limit + 1) if limit < 255 else '__unsupported152("invalid decode opcode");'
        dispatch = ""
        for index, (upper, body) in enumerate(cases):
            if len(cases) == 1 and body == fallback:
                dispatch += "do " + body + "end;"
            else:
                dispatch += ("elseif " if index else "if ") + desc.variable + "<=" + str(upper) + " then " + body
        if len(cases) == 1 and cases[0][1] != fallback:
            dispatch += "else " + fallback + "end;"
        elif len(cases) > 1:
            dispatch += "else " + fallback + "end;"
        replacement = (
            match[0]
            + "if not __visit152("
            + str(loop)
            + ","
            + vm.pc
            + ","
            + match[1]
            + ","
            + vm.reg
            + ") then return;end;"
            + dispatch
            + vm.pc
            + "="
            + vm.pc
            + "+1;"
        )
        edits.append((match.start(), match.end() + len(desc.body), replacement))
    body = vm.body
    for start, end, replacement in sorted(edits, reverse=True):
        body = body[:start] + replacement + body[end:]
    setup = vm.code[vm.entry:vm.dispatch]
    setup = setup[:setup.rfind("local ")]
    upvalues = set()
    for loop in range(1, len(vm.loops) + 1):
        limit = dispatch_limit(vm.loops[loop - 1])
        for opcode in range(limit + 1):
            h = vm.handler(loop, opcode)
            if "/3;" in h:
                upvalues.update(re.findall(r"\w+\[\w+\]=(\w+)\[\w+\];", h))
    parameters = set(factory_parameters(vm))
    prelude = "".join(
        "local " + name + "={};"
        for name in sorted(upvalues)
        if name not in vm.cols and name != "REG" and name not in parameters
    )
    return "function(" + ",".join(factory_parameters(vm)) + ")" + prelude + setup + vm.reg + "=__registers152();" + body + "end"


def instrument(vm, code):
    factory = list(re.finditer(r"\[\d+\]=function\(([\w,]+)\)", vm.code[:vm.entry]))[-1]
    local = vm.code.rindex("local function ", factory.end(), vm.entry)
    marker = vm.code[local:vm.code.index("(", local) + 1]
    params = factory_parameters(vm)
    insertion = (
        "local __proto152=__prototype152("
        + vm.loops[0].column
        + ","
        + walker(vm)
        + ",{n="
        + str(len(params))
        + ","
        + ",".join(params)
        + "});"
    )
    pos = code.index(marker, factory.end())
    code = code[:pos] + insertion + code[pos:]
    frame = f"__frame152({vm.reg},__fn152,...);"
    return code.replace(frame, frame + f"__link152({vm.reg},__proto152);")


def location(value):
    return None if value == "end" else tuple(map(int, value.split(":")))


@dataclass
class Prototype:
    steps: dict = field(default_factory=dict)
    edges: dict = field(default_factory=lambda: defaultdict(dict))
    constants: dict = field(default_factory=dict)
    children: dict = field(default_factory=dict)
    captures: dict = field(default_factory=lambda: defaultdict(dict))
    entry: tuple | None = None
    frames: list = field(default_factory=list)
    done: bool = False


class Recovery:
    def __init__(self, vm, lines, trace):
        self.prototypes = defaultdict(Prototype)
        self.frames, self.bits, self.failures = {}, {}, []
        alternatives = defaultdict(lambda: defaultdict(set))
        read_parts = defaultdict(dict)
        read_counts = {}
        self.complete = None
        for line in lines:
            tag, *args = line.split("\t")
            if not tag.startswith("R") or tag in ("READ", "RESULT"):
                continue
            if tag == "RFRAME":
                frame, proto = map(int, args)
                self.frames[frame] = proto
                self.prototypes[proto].frames.append(frame)
            elif tag == "RBIT":
                name, value = args
                if value.startswith(("global:bit.", "global:bit32.")):
                    self.bits[name] = value.rsplit(".", 1)[1]
            elif tag == "RCOMPLETE":
                self.complete = int(args[0])
            elif tag == "RFAIL":
                self.failures.append(dict(prototype=int(args[0]), error=args[1]))
            elif tag == "RREADPART":
                proto_id = int(args[0])
                key = location(args[1])
                name, part, count, payload = args[2], int(args[3]), int(args[4]), args[5]
                identity = (proto_id, key, name)
                if (
                    not (1 <= part <= count <= 512)
                    or len(payload) > 32768
                    or len(payload) % 2
                    or not re.fullmatch("[0-9a-f]+", payload)
                ):
                    raise ValueError("invalid chunked decode operand")
                if identity in read_counts and read_counts[identity] != count:
                    raise ValueError("inconsistent chunked decode operand")
                read_counts[identity] = count
                if part in read_parts[identity] and read_parts[identity][part] != payload:
                    raise ValueError("conflicting chunked decode operand")
                read_parts[identity][part] = payload
            elif tag in ("RENTRY", "RSTEP", "RREAD", "REDGE", "RCONST", "RCHILD", "RCAPTURE", "RDONE"):
                proto = self.prototypes[int(args[0])]
                if tag == "RDONE":
                    proto.done = True
                    continue
                key = location(args[1])
                if tag == "RENTRY":
                    if proto.entry is not None and proto.entry != key:
                        raise ValueError("inconsistent recovered function entry")
                    proto.entry = key
                elif tag == "RSTEP":
                    loop, pc, opcode = key[:3]
                    proto.steps.setdefault(key, Step(0, loop, pc, opcode, {}, vm.handler(loop, opcode)))
                elif tag == "RREAD":
                    name, value = args[2:]
                    if proto.steps[key].reads.setdefault(name, value) != value:
                        raise ValueError(f"decode operand changed at {key}: {name}")
                elif tag == "REDGE":
                    outcome = {"true": True, "false": False, "-": None}[args[2]]
                    target = location(args[3])
                    alternatives[int(args[0]), key][outcome].add(target)
                elif tag == "RCONST":
                    outcome = args[2] == "true"
                    proto.constants[key] = outcome
                elif tag == "RCHILD":
                    child = int(args[2])
                    if proto.children.setdefault(key, child) != child:
                        raise ValueError("inconsistent child prototype")
                elif tag == "RCAPTURE":
                    index, mode, slot = args[2:]
                    capture = (mode, int(slot))
                    if proto.captures[key].setdefault(int(index), capture) != capture:
                        raise ValueError("inconsistent recovered capture layout")
        for (proto_id, key, name), parts in read_parts.items():
            count = read_counts[proto_id, key, name]
            if set(parts) != set(range(1, count + 1)):
                raise ValueError("incomplete chunked decode operand")
            data = bytes.fromhex("".join(parts[index] for index in range(1, count + 1)))
            value = "s:" + "".join(
                f"\\x{byte:02x}" if byte < 32 or byte > 126 or byte == 92 else chr(byte)
                for byte in data
            )
            if self.prototypes[proto_id].steps[key].reads.setdefault(name, value) != value:
                raise ValueError(f"decode operand changed at {key}: {name}")
        self.unknown = 0
        self.unknown_examples = []
        for proto_id, proto in self.prototypes.items():
            for key, step in proto.steps.items():
                arities = {len(trace.args[frame]) for frame in proto.frames}
                implicit = "{...}" in step.handler and len(re.findall(FIELD, step.handler)) == 1
                if implicit and (not arities or len(arities) != 1):
                    self.failures.append(dict(pc=step.pc, error="unresolved implicit parameter count"))
                step.ops = step.decode(next(iter(arities), 0))
                unknown_ops = [op for op in step.ops if op.kind == "unknown"]
                self.unknown += len(unknown_ops)
                for op in unknown_ops:
                    if len(self.unknown_examples) < 20:
                        self.unknown_examples.append(
                            dict(
                                prototype=proto_id,
                                pc=step.pc,
                                loop=step.loop,
                                opcode=step.opcode,
                                handler=op.detail,
                            )
                        )
                if not alternatives.get((proto_id, key)):
                    self.failures.append(dict(pc=step.pc, error="missing recovered successor"))
        for proto_id, proto in self.prototypes.items():
            def endpoints(start, seen):
                if start is None:
                    return {None}
                if start in seen:
                    return set()
                step = proto.steps.get(start)
                if step is None:
                    raise ValueError("missing recovered instruction")
                if any(op.kind not in ("vm", "jump") for op in step.ops):
                    return {start}
                seen = seen | {start}
                return set().union(
                    *(endpoints(target, seen) for targets in alternatives[proto_id, start].values() for target in targets)
                )

            for key in proto.steps:
                for outcome, targets in alternatives[proto_id, key].items():
                    if len(targets) > 1:
                        resolved = set().union(*(endpoints(target, set()) for target in targets))
                        canonical = {None if item is None else item[:3] for item in resolved}
                        if len(canonical) != 1:
                            raise ValueError(f"ambiguous recovered successor at {key}")
                        targets = resolved
                    proto.edges[key][outcome] = frozenset(targets)
            outcomes = defaultdict(set)
            for key, edges in proto.edges.items():
                outcomes[key[:3]].update(edges)
            proto.constants = {
                key: value for key, value in proto.constants.items()
                if outcomes[key[:3]] == {value}
            }
        self.validate(trace)

    def validate(self, trace):
        self.checked_instructions = self.checked_transitions = 0
        if self.complete != len(self.prototypes) or any(not p.done for p in self.prototypes.values()):
            self.failures.append(dict(error="prototype decoding did not finish"))
        if self.unknown:
            self.failures.append(dict(error=f"{self.unknown} unknown recovered operations"))
            self.failures.append(dict(error="unknown handler examples", examples=self.unknown_examples))
        for frame, steps in trace.frames.items():
            if frame not in self.frames:
                self.failures.append(dict(frame=frame, error="unlinked observed frame"))
                continue
            proto = self.prototypes[self.frames[frame]]
            cache = {}

            def guest_entries(start):
                if start in cache:
                    return cache[start]
                found, seen, work = set(), set(), [start]
                while work:
                    key = work.pop()
                    if key is None or key in seen:
                        continue
                    seen.add(key)
                    recovered = proto.steps.get(key)
                    if recovered is None:
                        continue
                    if all(op.kind in ("vm", "jump") for op in recovered.ops):
                        for targets in proto.edges[key].values():
                            work.extend(targets)
                    else:
                        found.add(key)
                cache[start] = found
                return found

            possible = guest_entries(proto.entry)
            previous = None
            for step in steps:
                if all(op.kind in ("vm", "jump") for op in step.ops):
                    continue
                key = (step.loop, step.pc, step.opcode)
                actual = [op for op in step.ops if op.kind not in ("vm", "jump", "next")]
                matches = {
                    raw for raw in possible
                    if raw[:3] == key and actual == [op for op in proto.steps[raw].ops if op.kind not in ("vm", "jump", "next")]
                }
                if not matches:
                    self.failures.append(
                        dict(
                            frame=frame,
                            pc=step.pc,
                            previous=previous,
                            error="observed guest instruction or transition missing from recovery",
                        )
                    )
                    break
                self.checked_instructions += 1
                if previous is not None:
                    self.checked_transitions += 1
                possible = set()
                conditional = any(op.kind in ("test", "next") for op in step.ops)
                for raw in matches:
                    for outcome, targets in proto.edges[raw].items():
                        if conditional and step.taken is not None and outcome != step.taken:
                            continue
                        for target in targets:
                            possible.update(guest_entries(target))
                previous = step.pc

    def metrics(self):
        return dict(
            method="prototype-cfg-v1",
            complete=False,
            decode_complete=not self.failures,
            prototypes=len(self.prototypes),
            instructions=sum(len(p.steps) for p in self.prototypes.values()),
            branches=sum(len(edges) == 2 for p in self.prototypes.values() for edges in p.edges.values()),
            constant_conditions=sum(len(p.constants) for p in self.prototypes.values()),
            observed_instructions_checked=self.checked_instructions,
            observed_transitions_checked=self.checked_transitions,
            failures=self.failures[:30],
        )
