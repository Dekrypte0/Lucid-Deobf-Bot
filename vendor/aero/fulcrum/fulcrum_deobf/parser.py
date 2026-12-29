"""Pure-Python Luau lexer and recursive-descent / Pratt parser.

Supports full Lua 5.1 + Luau syntax:
- Numbers (decimal, hex 0x..., binary 0b..., underscores 1_000, floats, scientific notation)
- Strings (single, double, long brackets [[...]] / [=[...]=], escape sequences, interpolated `...`)
- Comments (-- line and --[[...]] / --[=[...]=] block)
- Compound assignments (+=, -=, *=, /=, //=, %=, ^=, ..=)
- If-expressions (if c then a elseif c2 then b else d)
- Continue statement, generic/numeric for, repeat/until, while, do, local/global functions
- Luau type annotations, return types, type/export type aliases, :: type assertions, @attributes
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import List, Optional, Tuple

from .ast_nodes import (
    ArrayField,
    AssignStmt,
    BinaryExpr,
    BoolExpr,
    BreakStmt,
    CallExpr,
    CompoundAssignStmt,
    ComputedField,
    ContinueStmt,
    DoStmt,
    ElseIfBranch,
    Expr,
    ExprStmt,
    FieldExpr,
    FunctionDeclStmt,
    FunctionExpr,
    GenericForStmt,
    IdentExpr,
    IfExpr,
    IfStmt,
    IndexExpr,
    InterpStringExpr,
    LocalAssignStmt,
    LocalFunctionDeclStmt,
    MethodCallExpr,
    ModuleAst,
    NamedField,
    NilExpr,
    NumberExpr,
    NumericForStmt,
    Param,
    ParenExpr,
    RepeatStmt,
    ReturnStmt,
    SourceSpan,
    Stmt,
    StringExpr,
    TableExpr,
    TableField,
    TypeAliasStmt,
    TypeAssertionExpr,
    UnaryExpr,
    VarArgExpr,
    WhileStmt,
)


class ParseError(SyntaxError):
    def __init__(self, message: str, line: int = 0, col: int = 0) -> None:
        super().__init__(f"Parse error at {line}:{col}: {message}")
        self.line = line
        self.col = col


KEYWORDS = frozenset(
    {
        "and",
        "break",
        "do",
        "else",
        "elseif",
        "end",
        "false",
        "for",
        "function",
        "if",
        "in",
        "local",
        "nil",
        "not",
        "or",
        "repeat",
        "return",
        "then",
        "true",
        "until",
        "while",
    }
)

COMPOUND_OPS = frozenset({"+=", "-=", "*=", "/=", "//=", "%=", "^=", "..="})

BIN_PREC = {
    "or": (1, 2),
    "and": (3, 4),
    "==": (5, 6),
    "~=": (5, 6),
    "<": (5, 6),
    "<=": (5, 6),
    ">": (5, 6),
    ">=": (5, 6),
    "..": (8, 7),  # right-associative
    "+": (9, 10),
    "-": (9, 10),
    "*": (11, 12),
    "/": (11, 12),
    "//": (11, 12),
    "%": (11, 12),
    "^": (15, 14),  # right-associative, higher than unary (13)
}
UNARY_PREC = 13


@dataclass
class Token:
    kind: str  # 'IDENT', 'KW', 'NUMBER', 'STRING', 'INTERP', 'OP', 'EOF'
    value: str
    raw: str
    line: int
    col: int
    start: int
    end: int


class Lexer:
    def __init__(self, src: str) -> None:
        self.src = src
        self.n = len(src)
        self.pos = 0
        self.line = 1
        self.col = 1

    def _peek(self, offset: int = 0) -> str:
        i = self.pos + offset
        return self.src[i] if i < self.n else ""

    def _advance(self, count: int = 1) -> str:
        out = self.src[self.pos : self.pos + count]
        for ch in out:
            if ch == "\n":
                self.line += 1
                self.col = 1
            else:
                self.col += 1
        self.pos += len(out)
        return out

    def _match_long_bracket_open(self) -> Optional[int]:
        if self._peek() != "[":
            return None
        i = self.pos + 1
        eq = 0
        while i < self.n and self.src[i] == "=":
            eq += 1
            i += 1
        if i < self.n and self.src[i] == "[":
            return eq
        return None

    def _read_long_bracket(self, eq: int) -> str:
        # Consume opening [=*[
        self._advance(eq + 2)
        if self._peek() == "\r" and self._peek(1) == "\n":
            self._advance(2)
        elif self._peek() == "\n":
            self._advance(1)
        closing = "]" + ("=" * eq) + "]"
        start = self.pos
        idx = self.src.find(closing, self.pos)
        if idx == -1:
            raise ParseError("Unterminated long bracket string/comment", self.line, self.col)
        content = self.src[start:idx]
        self._advance(idx - self.pos + len(closing))
        return content

    def _skip_ws_and_comments(self) -> None:
        while self.pos < self.n:
            ch = self.src[self.pos]
            if ch in " \t\r\n\f\v":
                self._advance(1)
                continue
            if ch == "-" and self._peek(1) == "-":
                self._advance(2)
                eq = self._match_long_bracket_open()
                if eq is not None:
                    self._read_long_bracket(eq)
                else:
                    while self.pos < self.n and self.src[self.pos] != "\n":
                        self._advance(1)
                continue
            break

    def _read_string(self, quote: str) -> Tuple[str, str]:
        start_pos = self.pos
        self._advance(1)  # opening quote
        chars: List[str] = []
        while self.pos < self.n:
            ch = self._peek()
            if ch == quote:
                self._advance(1)
                return "".join(chars), self.src[start_pos : self.pos]
            if ch == "\n" or ch == "\r":
                raise ParseError("Unterminated string literal", self.line, self.col)
            if ch == "\\":
                self._advance(1)
                esc = self._peek()
                if not esc:
                    raise ParseError("Unterminated escape sequence", self.line, self.col)
                if esc == "a":
                    self._advance(1)
                    chars.append("\a")
                elif esc == "b":
                    self._advance(1)
                    chars.append("\b")
                elif esc == "f":
                    self._advance(1)
                    chars.append("\f")
                elif esc == "n":
                    self._advance(1)
                    chars.append("\n")
                elif esc == "r":
                    self._advance(1)
                    chars.append("\r")
                elif esc == "t":
                    self._advance(1)
                    chars.append("\t")
                elif esc == "v":
                    self._advance(1)
                    chars.append("\v")
                elif esc in ("\\", '"', "'"):
                    self._advance(1)
                    chars.append(esc)
                elif esc == "\n":
                    self._advance(1)
                    chars.append("\n")
                elif esc == "\r":
                    self._advance(1)
                    if self._peek() == "\n":
                        self._advance(1)
                    chars.append("\n")
                elif esc == "z":
                    self._advance(1)
                    while self.pos < self.n and self._peek() in " \t\r\n\f\v":
                        self._advance(1)
                elif esc == "x":
                    self._advance(1)
                    h = self._advance(2)
                    if len(h) == 2:
                        try:
                            chars.append(chr(int(h, 16)))
                        except ValueError:
                            chars.append("\\x" + h)
                elif esc == "u":
                    self._advance(1)
                    if self._peek() == "{":
                        self._advance(1)
                        hex_digits = []
                        while self.pos < self.n and self._peek() != "}":
                            hex_digits.append(self._advance(1))
                        if self._peek() == "}":
                            self._advance(1)
                        try:
                            chars.append(chr(int("".join(hex_digits), 16)))
                        except ValueError:
                            pass
                elif esc.isdigit():
                    digits = []
                    for _ in range(3):
                        if self._peek().isdigit():
                            digits.append(self._advance(1))
                        else:
                            break
                    val = int("".join(digits)) & 0xFF
                    chars.append(chr(val))
                else:
                    self._advance(1)
                    chars.append(esc)
            else:
                chars.append(self._advance(1))
        raise ParseError("Unterminated string literal", self.line, self.col)

    def _read_interp_string(self) -> Tuple[str, str]:
        start_pos = self.pos
        self._advance(1)  # opening `
        depth = 0
        raw_chars: List[str] = []
        while self.pos < self.n:
            ch = self._peek()
            if ch == "\\" and depth == 0:
                raw_chars.append(self._advance(1))
                if self.pos < self.n:
                    raw_chars.append(self._advance(1))
                continue
            if ch == "`" and depth == 0:
                self._advance(1)
                return "".join(raw_chars), self.src[start_pos : self.pos]
            if ch == "{":
                depth += 1
            elif ch == "}" and depth > 0:
                depth -= 1
            raw_chars.append(self._advance(1))
        raise ParseError("Unterminated interpolated string", self.line, self.col)

    def _read_number(self) -> str:
        start = self.pos
        if self._peek() == "0" and self._peek(1) in ("x", "X"):
            self._advance(2)
            while self.pos < self.n and (self._peek() in "0123456789abcdefABCDEF_"):
                self._advance(1)
            if self._peek() == ".":
                self._advance(1)
                while self.pos < self.n and (self._peek() in "0123456789abcdefABCDEF_"):
                    self._advance(1)
            if self._peek() in ("p", "P"):
                self._advance(1)
                if self._peek() in ("+", "-"):
                    self._advance(1)
                while self.pos < self.n and (self._peek().isdigit() or self._peek() == "_"):
                    self._advance(1)
            return self.src[start : self.pos]
        if self._peek() == "0" and self._peek(1) in ("b", "B"):
            self._advance(2)
            while self.pos < self.n and self._peek() in "01_":
                self._advance(1)
            return self.src[start : self.pos]
        while self.pos < self.n and (self._peek().isdigit() or self._peek() == "_"):
            self._advance(1)
        if self._peek() == "." and self._peek(1) != ".":
            self._advance(1)
            while self.pos < self.n and (self._peek().isdigit() or self._peek() == "_"):
                self._advance(1)
        if self._peek() in ("e", "E"):
            self._advance(1)
            if self._peek() in ("+", "-"):
                self._advance(1)
            while self.pos < self.n and (self._peek().isdigit() or self._peek() == "_"):
                self._advance(1)
        return self.src[start : self.pos]

    def tokenize(self) -> List[Token]:
        tokens: List[Token] = []
        # Skip UTF-8 BOM or shebang
        if self.src.startswith("\ufeff"):
            self._advance(1)
        if self.src.startswith("#!"):
            while self.pos < self.n and self.src[self.pos] != "\n":
                self._advance(1)

        while True:
            self._skip_ws_and_comments()
            if self.pos >= self.n:
                tokens.append(Token("EOF", "", "", self.line, self.col, self.pos, self.pos))
                break

            start_line, start_col, start_pos = self.line, self.col, self.pos
            ch = self._peek()

            # Identifiers / keywords
            if ch.isalpha() or ch == "_":
                while self.pos < self.n and (self._peek().isalnum() or self._peek() == "_"):
                    self._advance(1)
                word = self.src[start_pos : self.pos]
                kind = "KW" if word in KEYWORDS else "IDENT"
                tokens.append(Token(kind, word, word, start_line, start_col, start_pos, self.pos))
                continue

            # Numbers
            if ch.isdigit() or (ch == "." and self._peek(1).isdigit()):
                raw = self._read_number()
                tokens.append(Token("NUMBER", raw, raw, start_line, start_col, start_pos, self.pos))
                continue

            # Strings
            if ch in ('"', "'"):
                val, raw = self._read_string(ch)
                tokens.append(Token("STRING", val, raw, start_line, start_col, start_pos, self.pos))
                continue

            if ch == "`":
                val, raw = self._read_interp_string()
                tokens.append(Token("INTERP", val, raw, start_line, start_col, start_pos, self.pos))
                continue

            # Long bracket string
            if ch == "[":
                eq = self._match_long_bracket_open()
                if eq is not None:
                    val = self._read_long_bracket(eq)
                    tokens.append(
                        Token("STRING", val, self.src[start_pos : self.pos], start_line, start_col, start_pos, self.pos)
                    )
                    continue

            # Multi-char operators
            three = self.src[self.pos : self.pos + 3]
            if three in ("...", "..=", "//="):
                self._advance(3)
                tokens.append(Token("OP", three, three, start_line, start_col, start_pos, self.pos))
                continue

            two = self.src[self.pos : self.pos + 2]
            if two in (
                "==",
                "~=",
                "<=",
                ">=",
                "..",
                "//",
                "::",
                "->",
                "+=",
                "-=",
                "*=",
                "/=",
                "%=",
                "^=",
            ):
                self._advance(2)
                tokens.append(Token("OP", two, two, start_line, start_col, start_pos, self.pos))
                continue

            # Single-char punctuation/operators
            self._advance(1)
            tokens.append(Token("OP", ch, ch, start_line, start_col, start_pos, self.pos))

        return tokens


def _parse_number_value(raw: str) -> float:
    clean = raw.replace("_", "")
    low = clean.lower()
    if low.startswith("0b"):
        return float(int(low[2:], 2))
    if low.startswith("0x"):
        if "." in low or "p" in low:
            return float.fromhex(clean)
        return float(int(low[2:], 16))
    return float(clean)


class Parser:
    def __init__(self, tokens: List[Token]) -> None:
        self.tokens = tokens
        self.pos = 0

    def _cur(self) -> Token:
        return self.tokens[self.pos]

    def _peek(self, offset: int = 1) -> Token:
        idx = self.pos + offset
        if idx < len(self.tokens):
            return self.tokens[idx]
        return self.tokens[-1]

    def _advance(self) -> Token:
        tok = self.tokens[self.pos]
        if self.pos + 1 < len(self.tokens):
            self.pos += 1
        return tok

    def _is(self, kind: str, value: Optional[str] = None) -> bool:
        t = self._cur()
        return t.kind == kind and (value is None or t.value == value)

    def _eat(self, kind: str, value: Optional[str] = None) -> Optional[Token]:
        if self._is(kind, value):
            return self._advance()
        return None

    def _expect(self, kind: str, value: Optional[str] = None) -> Token:
        t = self._cur()
        if t.kind == kind and (value is None or t.value == value):
            return self._advance()
        expected = f"{kind}({value!r})" if value is not None else kind
        raise ParseError(f"Expected {expected}, got {t.kind}({t.value!r})", t.line, t.col)

    def _span(self, start_tok: Token, end_tok: Optional[Token] = None) -> SourceSpan:
        if end_tok is None:
            end_tok = self.tokens[max(0, self.pos - 1)]
        return SourceSpan(
            start_byte=start_tok.start,
            end_byte=end_tok.end,
            start_line=start_tok.line,
            start_column=start_tok.col,
            end_line=end_tok.line,
            end_column=end_tok.col,
        )

    def parse_chunk(self) -> List[Stmt]:
        stmts = self._parse_block({"EOF"})
        self._expect("EOF")
        return stmts

    def _parse_block(self, stop_kws: set) -> List[Stmt]:
        stmts: List[Stmt] = []
        while True:
            while self._eat("OP", ";"):
                pass
            t = self._cur()
            if t.kind == "EOF" or (t.kind == "KW" and t.value in stop_kws):
                break
            stmts.append(self._parse_stmt())
            while self._eat("OP", ";"):
                pass
            if isinstance(stmts[-1], ReturnStmt):
                break
        return stmts

    def _parse_attributes(self) -> List[str]:
        attrs: List[str] = []
        while self._eat("OP", "@"):
            if self._eat("OP", "["):
                parts = []
                while not self._is("OP", "]") and not self._is("EOF"):
                    parts.append(self._advance().raw)
                self._expect("OP", "]")
                attrs.append("@[" + "".join(parts) + "]")
            else:
                name = self._expect("IDENT").value
                attrs.append("@" + name)
        return attrs

    def _skip_type_annotation(self) -> str:
        """Consume a Luau type annotation and return its raw text."""
        parts: List[str] = []
        paren_depth = 0
        brace_depth = 0
        angle_depth = 0
        while not self._is("EOF"):
            t = self._cur()
            if paren_depth == 0 and brace_depth == 0 and angle_depth == 0:
                if t.kind == "OP" and t.value in (",", ")", "=", ";"):
                    break
                if t.kind == "KW" and t.value in (
                    "do",
                    "then",
                    "end",
                    "else",
                    "elseif",
                    "in",
                    "until",
                    "local",
                    "return",
                    "if",
                    "while",
                    "for",
                    "repeat",
                    "function",
                    "break",
                ):
                    break
                # Stop before a new statement on a new line if we already have a complete type
                if parts and t.line > self.tokens[self.pos - 1].line:
                    prev = parts[-1]
                    if prev not in ("|", "&", "->", "?", "<", "(", "{", ","):
                        break
            if t.kind == "OP":
                if t.value == "(":
                    paren_depth += 1
                elif t.value == ")":
                    if paren_depth == 0:
                        break
                    paren_depth -= 1
                elif t.value == "{":
                    brace_depth += 1
                elif t.value == "}":
                    if brace_depth == 0:
                        break
                    brace_depth -= 1
                elif t.value == "<":
                    angle_depth += 1
                elif t.value == ">":
                    if angle_depth > 0:
                        angle_depth -= 1
                    else:
                        break
            parts.append(self._advance().raw)
        return " ".join(parts).strip()

    def _parse_stmt(self) -> Stmt:
        start_tok = self._cur()

        # Luau attributes (@native, @checked, etc.)
        if self._is("OP", "@"):
            attrs = self._parse_attributes()
            if self._is("KW", "local"):
                self._advance()
                self._expect("KW", "function")
                return self._parse_local_function(start_tok, attrs)
            if self._is("KW", "function"):
                self._advance()
                return self._parse_function_decl(start_tok, attrs)
            raise ParseError("Expected function declaration after attribute", start_tok.line, start_tok.col)

        # Luau `export type Name = ...` or `type Name = ...`
        if (
            self._is("IDENT", "export")
            and self._peek(1).kind == "IDENT"
            and self._peek(1).value == "type"
            and self._peek(2).kind == "IDENT"
        ):
            self._advance()  # export
            self._advance()  # type
            return self._parse_type_alias(start_tok, exported=True)

        if (
            self._is("IDENT", "type")
            and self._peek(1).kind == "IDENT"
            and self._peek(2).kind == "OP"
            and self._peek(2).value in ("=", "<")
        ):
            self._advance()  # type
            return self._parse_type_alias(start_tok, exported=False)

        # Luau `continue` (contextual keyword)
        if self._is("IDENT", "continue"):
            nxt = self._peek(1)
            # Only a continue statement if NOT followed by call/index/assign punctuation on the same line
            is_expr_start = (
                nxt.kind == "OP"
                and nxt.value in ("(", ".", ":", "[", "=", "+=", "-=", "*=", "/=", "//=", "%=", "^=", "..=", "{")
            ) or (nxt.kind == "STRING" and nxt.line == start_tok.line)
            if not is_expr_start:
                self._advance()
                return ContinueStmt(span=self._span(start_tok))

        # Fulcrum / newer Luau `const NAME[: type] = expr` (also `const function f`): same as `local`.
        # `const` stays a normal identifier unless it is directly followed by a name / `function`.
        _nx = self._peek(1)
        is_const_decl = self._is("IDENT", "const") and (
            _nx.kind == "IDENT" or (_nx.kind == "KW" and _nx.value == "function"))
        if is_const_decl:
            self._advance()
        if is_const_decl or self._eat("KW", "local"):
            if self._eat("KW", "function"):
                return self._parse_local_function(start_tok, [])
            names: List[Param] = []
            while True:
                nt = self._expect("IDENT")
                ty = None
                if self._eat("OP", ":"):
                    ty = self._skip_type_annotation()
                names.append(Param(name=nt.value, type_ann=ty, span=self._span(nt)))
                if not self._eat("OP", ","):
                    break
            values: List[Expr] = []
            if self._eat("OP", "="):
                values = self._parse_expr_list()
            return LocalAssignStmt(names=names, values=values, span=self._span(start_tok))

        if self._eat("KW", "do"):
            body = self._parse_block({"end"})
            self._expect("KW", "end")
            return DoStmt(body=body, span=self._span(start_tok))

        if self._eat("KW", "while"):
            cond = self._parse_expr()
            self._expect("KW", "do")
            body = self._parse_block({"end"})
            self._expect("KW", "end")
            return WhileStmt(cond=cond, body=body, span=self._span(start_tok))

        if self._eat("KW", "repeat"):
            body = self._parse_block({"until"})
            self._expect("KW", "until")
            cond = self._parse_expr()
            return RepeatStmt(body=body, cond=cond, span=self._span(start_tok))

        if self._eat("KW", "if"):
            cond = self._parse_expr()
            self._expect("KW", "then")
            then_body = self._parse_block({"elseif", "else", "end"})
            elseifs: List[ElseIfBranch] = []
            while self._eat("KW", "elseif"):
                eb_tok = self.tokens[self.pos - 1]
                econd = self._parse_expr()
                self._expect("KW", "then")
                ebody = self._parse_block({"elseif", "else", "end"})
                elseifs.append(ElseIfBranch(cond=econd, body=ebody, span=self._span(eb_tok)))
            else_body: Optional[List[Stmt]] = None
            if self._eat("KW", "else"):
                else_body = self._parse_block({"end"})
            self._expect("KW", "end")
            return IfStmt(
                cond=cond,
                then_body=then_body,
                elseifs=elseifs,
                else_body=else_body,
                span=self._span(start_tok),
            )

        if self._eat("KW", "for"):
            first_tok = self._expect("IDENT")
            first_ty = None
            if self._eat("OP", ":"):
                first_ty = self._skip_type_annotation()
            first_param = Param(name=first_tok.value, type_ann=first_ty, span=self._span(first_tok))
            if self._eat("OP", "="):
                start_expr = self._parse_expr()
                self._expect("OP", ",")
                end_expr = self._parse_expr()
                step_expr: Optional[Expr] = None
                if self._eat("OP", ","):
                    step_expr = self._parse_expr()
                self._expect("KW", "do")
                body = self._parse_block({"end"})
                self._expect("KW", "end")
                return NumericForStmt(
                    var=first_param,
                    start=start_expr,
                    end=end_expr,
                    step=step_expr,
                    body=body,
                    span=self._span(start_tok),
                )
            vars_list = [first_param]
            while self._eat("OP", ","):
                vt = self._expect("IDENT")
                vty = None
                if self._eat("OP", ":"):
                    vty = self._skip_type_annotation()
                vars_list.append(Param(name=vt.value, type_ann=vty, span=self._span(vt)))
            self._expect("KW", "in")
            iterators = self._parse_expr_list()
            self._expect("KW", "do")
            body = self._parse_block({"end"})
            self._expect("KW", "end")
            return GenericForStmt(vars=vars_list, iterators=iterators, body=body, span=self._span(start_tok))

        if self._eat("KW", "function"):
            return self._parse_function_decl(start_tok, [])

        if self._eat("KW", "return"):
            t = self._cur()
            if (
                t.kind == "EOF"
                or (t.kind == "OP" and t.value == ";")
                or (t.kind == "KW" and t.value in ("end", "else", "elseif", "until"))
            ):
                values: List[Expr] = []
            else:
                values = self._parse_expr_list()
            self._eat("OP", ";")
            return ReturnStmt(values=values, span=self._span(start_tok))

        if self._eat("KW", "break"):
            return BreakStmt(span=self._span(start_tok))

        # Expression statement, assignment, or compound assignment
        expr = self._parse_suffixed_expr()

        if self._cur().kind == "OP" and self._cur().value in COMPOUND_OPS:
            op = self._advance().value
            val = self._parse_expr()
            return CompoundAssignStmt(target=expr, op=op, value=val, span=self._span(start_tok))

        if self._is("OP", ",") or self._is("OP", "="):
            targets = [expr]
            while self._eat("OP", ","):
                targets.append(self._parse_suffixed_expr())
            self._expect("OP", "=")
            values = self._parse_expr_list()
            return AssignStmt(targets=targets, values=values, span=self._span(start_tok))

        return ExprStmt(expr=expr, span=self._span(start_tok))

    def _parse_type_alias(self, start_tok: Token, exported: bool) -> TypeAliasStmt:
        name = self._expect("IDENT").value
        if self._eat("OP", "<"):
            depth = 1
            gen = ["<"]
            while depth > 0 and not self._is("EOF"):
                tk = self._advance()
                if tk.kind == "OP" and tk.value == "<":
                    depth += 1
                elif tk.kind == "OP" and tk.value == ">":
                    depth -= 1
                gen.append(tk.raw)
            name += "".join(gen)
        self._expect("OP", "=")
        defn = self._skip_type_annotation()
        return TypeAliasStmt(exported=exported, name=name, definition=defn, span=self._span(start_tok))

    def _parse_func_params_and_body(
        self,
    ) -> Tuple[List[Param], bool, Optional[str], List[Stmt]]:
        # Optional Luau generics <T, U>
        if self._eat("OP", "<"):
            depth = 1
            while depth > 0 and not self._is("EOF"):
                tk = self._advance()
                if tk.kind == "OP" and tk.value == "<":
                    depth += 1
                elif tk.kind == "OP" and tk.value == ">":
                    depth -= 1

        self._expect("OP", "(")
        params: List[Param] = []
        has_vararg = False
        if not self._is("OP", ")"):
            while True:
                if self._eat("OP", "..."):
                    has_vararg = True
                    if self._eat("OP", ":"):
                        self._skip_type_annotation()
                    break
                pt = self._expect("IDENT")
                pty = None
                if self._eat("OP", ":"):
                    pty = self._skip_type_annotation()
                params.append(Param(name=pt.value, type_ann=pty, span=self._span(pt)))
                if not self._eat("OP", ","):
                    break
        self._expect("OP", ")")
        ret_type = None
        if self._eat("OP", ":"):
            ret_type = self._skip_type_annotation()
        body = self._parse_block({"end"})
        self._expect("KW", "end")
        return params, has_vararg, ret_type, body

    def _parse_local_function(self, start_tok: Token, attrs: List[str]) -> LocalFunctionDeclStmt:
        name = self._expect("IDENT").value
        params, has_vararg, ret_type, body = self._parse_func_params_and_body()
        return LocalFunctionDeclStmt(
            name=name,
            params=params,
            has_vararg=has_vararg,
            return_type=ret_type,
            body=body,
            attributes=attrs,
            span=self._span(start_tok),
        )

    def _parse_function_decl(self, start_tok: Token, attrs: List[str]) -> FunctionDeclStmt:
        name_parts = [self._expect("IDENT").value]
        while self._eat("OP", "."):
            name_parts.append(self._expect("IDENT").value)
        method_name: Optional[str] = None
        if self._eat("OP", ":"):
            method_name = self._expect("IDENT").value
        params, has_vararg, ret_type, body = self._parse_func_params_and_body()
        return FunctionDeclStmt(
            name_parts=name_parts,
            method_name=method_name,
            params=params,
            has_vararg=has_vararg,
            return_type=ret_type,
            body=body,
            attributes=attrs,
            span=self._span(start_tok),
        )

    def _parse_expr_list(self) -> List[Expr]:
        exprs = [self._parse_expr()]
        while self._eat("OP", ","):
            exprs.append(self._parse_expr())
        return exprs

    def _parse_expr(self, min_prec: int = 1) -> Expr:
        left = self._parse_unary()
        while True:
            t = self._cur()
            if t.kind == "OP" and t.value == "::":
                if 16 < min_prec:
                    break
                self._advance()
                ty = self._skip_type_annotation()
                left = TypeAssertionExpr(expr=left, type_ann=ty, span=self._span(t))
                continue
            op = None
            if t.kind in ("OP", "KW") and t.value in BIN_PREC:
                op = t.value
            if op is None:
                break
            l_prec, r_prec = BIN_PREC[op]
            if l_prec < min_prec:
                break
            op_tok = self._advance()
            right = self._parse_expr(r_prec)
            left = BinaryExpr(op=op, left=left, right=right, span=self._span(op_tok))
        return left

    def _parse_unary(self) -> Expr:
        t = self._cur()
        if (t.kind == "KW" and t.value == "not") or (t.kind == "OP" and t.value in ("-", "#")):
            self._advance()
            operand = self._parse_expr(UNARY_PREC)
            return UnaryExpr(op=t.value, expr=operand, span=self._span(t))
        return self._parse_simple_expr()

    def _parse_simple_expr(self) -> Expr:
        t = self._cur()
        if t.kind == "KW" and t.value == "nil":
            self._advance()
            return NilExpr(span=self._span(t))
        if t.kind == "KW" and t.value in ("true", "false"):
            self._advance()
            return BoolExpr(value=(t.value == "true"), span=self._span(t))
        if t.kind == "NUMBER":
            self._advance()
            return NumberExpr(raw=t.raw, value=_parse_number_value(t.raw), span=self._span(t))
        if t.kind == "STRING":
            self._advance()
            return StringExpr(value=t.value, span=self._span(t))
        if t.kind == "INTERP":
            self._advance()
            return InterpStringExpr(raw=t.value, span=self._span(t))
        if t.kind == "OP" and t.value == "...":
            self._advance()
            return VarArgExpr(span=self._span(t))
        if t.kind == "OP" and t.value == "@":
            # attributes on an anonymous function expression: `return @native function() ... end`
            # (@native/@checked only change codegen, nothing to preserve for deobfuscation)
            self._parse_attributes()
            t = self._cur()
            if not (t.kind == "KW" and t.value == "function"):
                raise ParseError("Expected function expression after attribute", t.line, t.col)
        if t.kind == "KW" and t.value == "function":
            self._advance()
            params, has_vararg, ret_type, body = self._parse_func_params_and_body()
            return FunctionExpr(
                params=params,
                has_vararg=has_vararg,
                return_type=ret_type,
                body=body,
                span=self._span(t),
            )
        if t.kind == "KW" and t.value == "if":
            return self._parse_if_expr()
        if t.kind == "OP" and t.value == "{":
            return self._parse_table()
        return self._parse_suffixed_expr()

    def _parse_if_expr(self) -> IfExpr:
        start_tok = self._expect("KW", "if")
        cond = self._parse_expr()
        self._expect("KW", "then")
        then_expr = self._parse_expr()
        elseifs: List[Tuple[Expr, Expr]] = []
        while self._eat("KW", "elseif"):
            ec = self._parse_expr()
            self._expect("KW", "then")
            ev = self._parse_expr()
            elseifs.append((ec, ev))
        self._expect("KW", "else")
        else_expr = self._parse_expr()
        return IfExpr(
            cond=cond,
            then_expr=then_expr,
            elseifs=elseifs,
            else_expr=else_expr,
            span=self._span(start_tok),
        )

    def _parse_suffixed_expr(self) -> Expr:
        start_tok = self._cur()
        if self._eat("OP", "("):
            inner = self._parse_expr()
            self._expect("OP", ")")
            expr: Expr = ParenExpr(expr=inner, span=self._span(start_tok))
        elif self._is("IDENT"):
            tok = self._advance()
            expr = IdentExpr(name=tok.value, span=self._span(tok))
        else:
            raise ParseError(f"Unexpected token {start_tok.kind}({start_tok.value!r})", start_tok.line, start_tok.col)

        while True:
            t = self._cur()
            if self._eat("OP", "."):
                field_tok = self._expect("IDENT")
                expr = FieldExpr(target=expr, field=field_tok.value, span=self._span(start_tok))
            elif self._eat("OP", "["):
                idx = self._parse_expr()
                self._expect("OP", "]")
                expr = IndexExpr(target=expr, index=idx, span=self._span(start_tok))
            elif self._eat("OP", ":"):
                method_tok = self._expect("IDENT")
                if self._at_explicit_type_args():
                    self._skip_explicit_type_args()
                args = self._parse_call_args()
                expr = MethodCallExpr(receiver=expr, method=method_tok.value, args=args, span=self._span(start_tok))
            elif self._at_explicit_type_args():
                # f<<T>>(...): the type arguments carry no runtime meaning, drop them
                self._skip_explicit_type_args()
                args = self._parse_call_args()
                expr = CallExpr(callee=expr, args=args, span=self._span(start_tok))
            elif t.kind == "OP" and t.value == "(":
                args = self._parse_call_args()
                expr = CallExpr(callee=expr, args=args, span=self._span(start_tok))
            elif t.kind == "STRING" or (t.kind == "OP" and t.value == "{"):
                args = self._parse_call_args()
                expr = CallExpr(callee=expr, args=args, span=self._span(start_tok))
            else:
                break
        return expr

    def _at_explicit_type_args(self) -> bool:
        """True at Luau's explicit type-argument list `<<` (two adjacent '<' tokens: never valid as an operator)."""
        t = self._cur()
        n = self._peek(1)
        return (t.kind == "OP" and t.value == "<" and n.kind == "OP" and n.value == "<" and n.start == t.end)

    def _skip_explicit_type_args(self) -> None:
        """Consume `<<...>>` (nesting-aware; `->` is a single token so function types are safe)."""
        first = self._cur()
        depth = 0
        while not self._is("EOF"):
            t = self._advance()
            if t.kind == "OP" and t.value == "<":
                depth += 1
            elif t.kind == "OP" and t.value == ">":
                depth -= 1
                if depth <= 0:
                    return
            elif t.kind == "OP" and t.value == ">=":      # `>>=` style glue cannot occur, but never run away
                break
        raise ParseError("Unterminated explicit type arguments <<...>>", first.line, first.col)

    def _parse_call_args(self) -> List[Expr]:
        t = self._cur()
        if self._eat("OP", "("):
            args: List[Expr] = []
            if not self._is("OP", ")"):
                args = self._parse_expr_list()
            self._expect("OP", ")")
            return args
        if t.kind == "STRING":
            self._advance()
            return [StringExpr(value=t.value, span=self._span(t))]
        if t.kind == "OP" and t.value == "{":
            return [self._parse_table()]
        raise ParseError(f"Expected call arguments, got {t.kind}({t.value!r})", t.line, t.col)

    def _parse_table(self) -> TableExpr:
        start_tok = self._expect("OP", "{")
        fields: List[TableField] = []
        while not self._is("OP", "}") and not self._is("EOF"):
            if self._eat("OP", "["):
                k = self._parse_expr()
                self._expect("OP", "]")
                self._expect("OP", "=")
                v = self._parse_expr()
                fields.append(ComputedField(key=k, value=v))
            elif self._is("IDENT") and self._peek(1).kind == "OP" and self._peek(1).value == "=":
                k_tok = self._advance()
                self._advance()  # =
                v = self._parse_expr()
                fields.append(NamedField(key=k_tok.value, value=v))
            else:
                v = self._parse_expr()
                fields.append(ArrayField(value=v))
            if not (self._eat("OP", ",") or self._eat("OP", ";")):
                break
        self._expect("OP", "}")
        return TableExpr(fields=fields, span=self._span(start_tok))


def parse_luau(name: str, source: str) -> ModuleAst:
    """Parse Luau source code into a ModuleAst."""
    lexer = Lexer(source)
    tokens = lexer.tokenize()
    parser = Parser(tokens)
    body = parser.parse_chunk()
    return ModuleAst(name=name, body=body)
