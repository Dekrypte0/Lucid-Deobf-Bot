# ts a file that came from discord.gg/tbjBPTRnp
"""Locate an application interpreter and specialize its dispatch trees by opcode."""
import operator
import re
from dataclasses import dataclass

APP = re.compile(r"=\w+\(function\(\.\.\.\)(?:local [\w,]+;)?(?:if \w+==\d+ then )?while true do (?:local )?\w+=\w+\[(\w+)\];")
KEYWORD = re.compile(r"=if [^;]*?\bthen\b[^;]*?\belse\b[^;]*?;|\b(?:if|then|elseif|else|end|do|function|repeat|until)\b")
OPS = {"==": operator.eq, "~=": operator.ne, "<=": operator.le, ">=": operator.ge,
       "<": operator.lt, ">": operator.gt}


def branches(text):
    """Split one outer if at its own elseif/else boundaries, keeping nested blocks intact."""
    depth = 0
    start, cond, cases = 0, None, []
    for match in KEYWORD.finditer(text):
        word = match[0]
        if depth == 1 and word in ("end", "else", "elseif"):
            cases.append((cond, text[start:match.start()].strip()))
            cond = None
            if word == "end":
                return cases, text[match.end():].lstrip("; ")
            start = match.end()
        if word in ("if", "do", "function", "repeat"):
            depth += 1
            if depth == 1:
                start = match.end()
        elif word in ("end", "until"):
            depth -= 1
        elif depth == 1 and word == "then":
            cond = text[start:match.start()].strip()
            start = match.end()
    raise ValueError("unterminated dispatch tree")


def loop_body(text):
    depth = 0
    for match in KEYWORD.finditer(text):
        if match[0] in ("if", "do", "function", "repeat"):
            depth += 1
        elif match[0] in ("end", "until"):
            if not depth:
                return text[:match.start()]
            depth -= 1
    raise ValueError("incomplete VM loop")


def strip_wrapper(body, var):
    """Remove save/restore wrappers around an inner opcode dispatch tree."""
    pos, targets, sources = 0, [], []
    while not re.match(r"if " + var + r"\s*(?:==|~=|<=|>=|<|>)", body[pos:]):
        match = re.match(r"(?:local )?([\w,]+)=([\w,]+);", body[pos:])
        if not match or pos > 512:
            return None
        left, right = match[1].split(","), match[2].split(",")
        if len(left) != len(right):
            return None
        targets += left
        sources += right
        pos += match.end()
    if not targets:
        return None
    restore = ",".join(sources) + "=" + ",".join(targets) + ";"
    if not body.endswith(restore):
        return None
    inner = body[pos:-len(restore)]
    return inner if inner.startswith("if ") else None


def specialize(body, var, opcode):
    test = re.compile(r"(not\()?" + var + r"(==|~=|>=|<=|<|>)(\d+)\)?")
    tail = ""
    for _ in range(48):
        body = re.sub(r"^local [\w,]+;(?=if " + var + r"[=~<>])", "", body)
        saved = re.match(r"local (\w+)=(\w+);(?=if " + var + r"[=~<>])", body)
        if saved:
            restore = f"{saved[2]}={saved[1]};"
            if body.endswith(restore):
                body = body[saved.end():-len(restore)]
        if not body.startswith("if "):
            unwrapped = strip_wrapper(body, var)
            if unwrapped is None:
                break
            body = unwrapped
        if not body.startswith("if "):
            break
        cases, rest = branches(body)
        for index, (cond, code) in enumerate(cases):
            if cond is None:
                body = code
                break
            match = test.fullmatch(cond)
            if not match:
                if not index:
                    return body + tail
                rest_cases = [("elseif " + c + " then " if c else "else ") + s for c, s in cases[index:]]
                return " ".join(rest_cases)[4:] + "end;" + rest + tail
            if OPS[match[2]](opcode, int(match[3])) != bool(match[1]):
                body = code
                break
        else:
            body = ""
        tail = rest + tail
    return body + tail


@dataclass
class Loop:
    variable: str
    column: str
    body: str


def dispatch_limit(loop):
    """Return the last explicit opcode in a comparison dispatch tree."""
    bounds = re.findall(r"\b" + loop.variable + r"(?:==|~=|<=|>=|<|>)(\d{1,3})\b", loop.body)
    return min(max(map(int, bounds), default=0), 255)


class Interpreter:
    def __init__(self, raw):
        self.code = text = raw.decode("utf-8")
        entrypoints = list(APP.finditer(text))
        if len(entrypoints) != 1:
            raise ValueError(f"expected one application dispatcher, found {len(entrypoints)}")
        main = entrypoints[0]
        self.dispatch = main.start()
        self.pc = pc = main[1]
        start = text.rindex("local function ", 0, main.start())
        self.function = text[start + len("local function "):text.index("(", start)]
        self.entry = text.index(")", start) + 1
        self.end = text.index("end,...);", main.start())
        setup = re.search(r"local (\w+)," + pc + r"(?:,\w+)*=\w+\([\w,]+\),\w+", text[self.entry:main.start()])
        if not setup:
            raise ValueError("unrecognized VM register allocation")
        self.reg = setup[1]
        self.head = text.index("function(...)", main.start()) + len("function(...)")
        self.body = body = text[self.head:self.end]
        if len(body) > 350000:
            raise ValueError("oversized VM dispatch")
        params = re.findall(r"\[\d+\]=function\(([\w,]+)\)", text[:start])
        if not params:
            raise ValueError("missing VM columns")
        self.cols = [k for k in dict.fromkeys(params[-1].split(",")) if k != pc and f"{k}[{pc}" in body]
        self.fetch = re.compile(r"while true do (?:local )?(\w+)(?:,\w+)*=(\w+)\[" + pc + r"\];")
        self.loops = [Loop(m[1], m[2], loop_body(body[m.end():])) for m in self.fetch.finditer(body)]
        if not (1 <= len(self.loops) <= 32 and 1 <= len(self.cols) <= 32):
            raise ValueError("unsupported VM layout")
        self.operand = re.compile(r"\b(" + "|".join(self.cols) + r")\[" + pc + r"(?:\+(\d+))?\]")
        from recovery import factory_parameters, visible_locals
        private = set(visible_locals(text[self.entry:self.head], factory_parameters(self)))
        self.local_reads = re.compile(r"\b" + self.reg + r"\[\w+\[" + pc + r"(?:\+\d+)?\]\]=(\w+);")
        self.private_reads = {m[1] for m in self.local_reads.finditer(body) if m[1] in private}
        self.cache = {}

    def raw_handler(self, loop, opcode):
        desc = self.loops[loop - 1]
        body = specialize(desc.body, desc.variable, opcode)
        body = re.sub(r"\b" + self.pc + r"(?:\+=1|=" + self.pc + r"\+1);$", "", body)
        depth = 0
        increments = []
        for token in re.finditer(KEYWORD.pattern + r"|\bbreak\b", body):
            if token[0] == "break" and depth == 0:
                return body[:token.end()] + ";"
            if token[0] in ("if", "do", "function", "repeat"):
                depth += 1
            elif token[0] in ("end", "until"):
                depth -= 1
            if depth == 0:
                suffix = re.match(";" + self.pc + r"(?:\+=1|=" + self.pc + r"\+1);", body[token.end():])
                if suffix:
                    increments.append((token.end(), token.end() + suffix.end()))
        if increments:
            start, end = increments[-1]
            body = body[:start] + ";" + body[end:]
        return body

    def handler(self, loop, opcode):
        key = (loop, opcode)
        if key not in self.cache:
            if len(self.cache) >= 2048 or not (1 <= loop <= len(self.loops)):
                raise ValueError("unexpected opcode or loop count")
            body = self.raw_handler(loop, opcode)
            body = re.sub(r"\](then|and|or|else)\b", r"] \1", body)
            body = self.operand.sub(lambda m: "@" + m[1] + (":" + m[2] if m[2] else ""), body)
            body = re.sub(
                r"(\b" + self.reg + r"\[@\w+(?::\d+)?\]=)(\w+);",
                lambda m: m[1] + ("@__local_" + m[2] if m[2] in self.private_reads else m[2]) + ";", body,
            )
            body = re.sub(
                r"\b(\w+)(=" + self.reg + r"\[@\w+(?::\d+)?\];)",
                lambda m: ("@__local_" + m[1] if m[1] in self.private_reads else m[1]) + m[2], body,
            )
            identifier = r"(?:(?<![.@])|(?<=\.\.))\b"
            body = re.sub(identifier + self.reg + r"\b", "REG", body)
            self.cache[key] = re.sub(identifier + self.pc + r"\b", "PC", body)
        return self.cache[key]

    def instrument(self):
        def read(m):
            after = self.body[m.end():m.end() + 4]
            if after.startswith("=") and not after.startswith("=="):
                return m[0]
            name = m[1] + (":" + m[2] if m[2] else "")
            return f'__read152({self.reg},"{name}",{m[0]})'

        buf = [self.code[:self.entry], f"local __fn152={self.function};", self.code[self.entry:self.head],
               f"__frame152({self.reg},__fn152,...);"]
        last = 0
        for i, m in enumerate(self.fetch.finditer(self.body), 1):
            buf += [self.replace_reads(read, last, m.start()), m[0],
                    f"__step152({i},{self.pc},{m[1]},{self.reg});"]
            last = m.end()
        buf += [self.replace_reads(read, last, len(self.body)), self.code[self.end:]]
        code = self.track_captures("".join(buf))
        from recovery import instrument
        return instrument(self, code).encode("utf-8")

    def track_captures(self, code):
        def annotate(match):
            block = match[0]
            item = re.search(r"(\w+)\[(\w+)\]=" + self.reg + r"\[(\w+)\];", block)
            if not item:
                return block
            target, pos, slot = item.groups()
            assign = re.compile(target + r"\[" + pos + r"\]=(\w+)(\[" + slot + r"\])?;")

            def save(m):
                how = ("value" if m[1] == self.reg else "outer") if m[2] else "ref"
                return f'__capture152({pos},"{how}",{slot});' + m[0]

            return assign.sub(save, block)

        return re.sub(r"for \w+=1,\w+,1 do local \w+=\(\w+-1\)\*3;.{1,1600}?end;end;end;end;end;", annotate, code)

    def replace_reads(self, read, start, end):
        result, edits = [], []
        for m in self.operand.finditer(self.body, start, end):
            edits.append((m.start(), m.end(), read(m)))
        for m in self.local_reads.finditer(self.body, start, end):
            if m[1] in self.private_reads:
                edits.append((m.start(1), m.end(1), f'__read152({self.reg},"__local_{m[1]}",{m[1]})'))
        for begin, finish, replacement in sorted(edits):
            result.extend([self.body[start:begin], replacement])
            start = finish
        return "".join(result) + self.body[start:end]

    def listing(self):
        out = ["# Luraph 15.2 / VM dispatch", f"# REG={self.reg}, PC={self.pc}, @field = field[PC]"]
        for idx, loop in enumerate(self.loops, 1):
            limit = dispatch_limit(loop)
            out.append(f"\n# loop {idx}, opcode @{loop.column}, candidate cases 0..{limit}")
            for opcode in range(limit + 1):
                out.append(f"{idx}.{opcode:03d}  {self.handler(idx, opcode) or '-- nop'}")
            if limit < 255:
                out.append(f"{idx}.default  {self.handler(idx, limit + 1) or '-- nop'}")
        return "\n".join(out) + "\n"
