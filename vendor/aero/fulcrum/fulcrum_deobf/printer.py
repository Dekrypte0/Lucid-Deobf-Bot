"""AST-to-Luau printer (port of src/printer.rs)."""

from __future__ import annotations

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
    NamedField,
    NilExpr,
    NumberExpr,
    NumericForStmt,
    Param,
    ParenExpr,
    RepeatStmt,
    ReturnStmt,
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


LUA_KEYWORDS = frozenset(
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


def is_valid_lua_ident(s: str) -> bool:
    if not s:
        return False
    first = s[0]
    if not (first.isascii() and (first.isalpha() or first == "_")):
        return False
    for ch in s[1:]:
        if not (ch.isascii() and (ch.isalnum() or ch == "_")):
            return False
    return s not in LUA_KEYWORDS


def escape_lua_string(s: str) -> str:
    out = ['"']
    for ch in s:
        if ch == "\\":
            out.append("\\\\")
        elif ch == '"':
            out.append('\\"')
        elif ch == "\n":
            out.append("\\n")
        elif ch == "\r":
            out.append("\\r")
        elif ch == "\t":
            out.append("\\t")
        elif ch == "\0":
            out.append("\\0")
        elif ord(ch) < 0x20 or ord(ch) == 0x7F:
            out.append(f"\\x{ord(ch):02x}")
        else:
            out.append(ch)
    out.append('"')
    return "".join(out)


def _bin_prec(op: str) -> Tuple[int, int]:
    if op == "or":
        return (1, 2)
    if op == "and":
        return (3, 4)
    if op in ("==", "~=", "<", "<=", ">", ">="):
        return (5, 6)
    if op == "..":
        return (8, 7)
    if op in ("+", "-"):
        return (9, 10)
    if op in ("*", "/", "//", "%"):
        return (11, 12)
    if op == "^":
        return (14, 13)
    return (1, 2)


class _Printer:
    def __init__(self) -> None:
        self.out: List[str] = []
        self.indent: int = 0

    def write_indent(self) -> None:
        if self.indent > 0:
            self.out.append("    " * self.indent)

    def emit_block(self, stmts: List[Stmt]) -> None:
        for stmt in stmts:
            self.emit_stmt(stmt)

    def emit_stmt(self, stmt: Stmt) -> None:
        if isinstance(stmt, LocalAssignStmt):
            if len(stmt.names) == 1 and len(stmt.values) == 1 and isinstance(stmt.values[0], FunctionExpr):
                fn = stmt.values[0]
                self.write_indent()
                self.out.append("local function ")
                self.out.append(stmt.names[0].name)
                self.emit_func_sig_and_body(fn.params, fn.has_vararg, fn.return_type, fn.body)
                self.out.append("\n")
                return
            self.write_indent()
            self.out.append("local ")
            for i, n in enumerate(stmt.names):
                if i > 0:
                    self.out.append(", ")
                self.out.append(n.name)
                if n.type_ann is not None:
                    self.out.append(": ")
                    self.out.append(n.type_ann)
            if stmt.values:
                self.out.append(" = ")
                self.emit_expr_list(stmt.values)
            self.out.append("\n")
        elif isinstance(stmt, AssignStmt):
            self.write_indent()
            for i, t in enumerate(stmt.targets):
                if i > 0:
                    self.out.append(", ")
                self.emit_expr(t, 0)
            self.out.append(" = ")
            self.emit_expr_list(stmt.values)
            self.out.append("\n")
        elif isinstance(stmt, CompoundAssignStmt):
            self.write_indent()
            self.emit_expr(stmt.target, 0)
            self.out.append(f" {stmt.op} ")
            self.emit_expr(stmt.value, 0)
            self.out.append("\n")
        elif isinstance(stmt, DoStmt):
            self.write_indent()
            self.out.append("do\n")
            self.indent += 1
            self.emit_block(stmt.body)
            self.indent -= 1
            self.write_indent()
            self.out.append("end\n")
        elif isinstance(stmt, WhileStmt):
            self.write_indent()
            self.out.append("while ")
            self.emit_expr(stmt.cond, 0)
            self.out.append(" do\n")
            self.indent += 1
            self.emit_block(stmt.body)
            self.indent -= 1
            self.write_indent()
            self.out.append("end\n")
        elif isinstance(stmt, RepeatStmt):
            self.write_indent()
            self.out.append("repeat\n")
            self.indent += 1
            self.emit_block(stmt.body)
            self.indent -= 1
            self.write_indent()
            self.out.append("until ")
            self.emit_expr(stmt.cond, 0)
            self.out.append("\n")
        elif isinstance(stmt, IfStmt):
            self.write_indent()
            self.out.append("if ")
            self.emit_expr(stmt.cond, 0)
            self.out.append(" then\n")
            self.indent += 1
            self.emit_block(stmt.then_body)
            self.indent -= 1
            for br in stmt.elseifs:
                self.write_indent()
                self.out.append("elseif ")
                self.emit_expr(br.cond, 0)
                self.out.append(" then\n")
                self.indent += 1
                self.emit_block(br.body)
                self.indent -= 1
            if stmt.else_body is not None:
                self.write_indent()
                self.out.append("else\n")
                self.indent += 1
                self.emit_block(stmt.else_body)
                self.indent -= 1
            self.write_indent()
            self.out.append("end\n")
        elif isinstance(stmt, NumericForStmt):
            self.write_indent()
            self.out.append(f"for {stmt.var.name} = ")
            self.emit_expr(stmt.start, 0)
            self.out.append(", ")
            self.emit_expr(stmt.end, 0)
            if stmt.step is not None:
                is_one = isinstance(stmt.step, NumberExpr) and abs(stmt.step.value - 1.0) < 1e-12
                if not is_one:
                    self.out.append(", ")
                    self.emit_expr(stmt.step, 0)
            self.out.append(" do\n")
            self.indent += 1
            self.emit_block(stmt.body)
            self.indent -= 1
            self.write_indent()
            self.out.append("end\n")
        elif isinstance(stmt, GenericForStmt):
            self.write_indent()
            self.out.append("for ")
            self.out.append(", ".join(v.name for v in stmt.vars))
            self.out.append(" in ")
            self.emit_expr_list(stmt.iterators)
            self.out.append(" do\n")
            self.indent += 1
            self.emit_block(stmt.body)
            self.indent -= 1
            self.write_indent()
            self.out.append("end\n")
        elif isinstance(stmt, FunctionDeclStmt):
            self.write_indent()
            self.out.append("function ")
            self.out.append(".".join(stmt.name_parts))
            if stmt.method_name is not None:
                self.out.append(f":{stmt.method_name}")
            self.emit_func_sig_and_body(stmt.params, stmt.has_vararg, stmt.return_type, stmt.body)
            self.out.append("\n")
        elif isinstance(stmt, LocalFunctionDeclStmt):
            self.write_indent()
            self.out.append(f"local function {stmt.name}")
            self.emit_func_sig_and_body(stmt.params, stmt.has_vararg, stmt.return_type, stmt.body)
            self.out.append("\n")
        elif isinstance(stmt, ReturnStmt):
            self.write_indent()
            self.out.append("return")
            if stmt.values:
                self.out.append(" ")
                self.emit_expr_list(stmt.values)
            self.out.append("\n")
        elif isinstance(stmt, BreakStmt):
            self.write_indent()
            self.out.append("break\n")
        elif isinstance(stmt, ContinueStmt):
            self.write_indent()
            self.out.append("continue\n")
        elif isinstance(stmt, TypeAliasStmt):
            self.write_indent()
            if stmt.exported:
                self.out.append("export ")
            self.out.append(f"type {stmt.name} = {stmt.definition}\n")
        elif isinstance(stmt, ExprStmt):
            self.write_indent()
            self.emit_expr(stmt.expr, 0)
            self.out.append("\n")

    def emit_func_sig_and_body(
        self,
        params: List[Param],
        has_vararg: bool,
        return_type: Optional[str],
        body: List[Stmt],
    ) -> None:
        self.out.append("(")
        for i, p in enumerate(params):
            if i > 0:
                self.out.append(", ")
            self.out.append(p.name)
            if p.type_ann is not None:
                self.out.append(": ")
                self.out.append(p.type_ann)
        if has_vararg:
            if params:
                self.out.append(", ")
            self.out.append("...")
        self.out.append(")")
        if return_type is not None:
            self.out.append(": ")
            self.out.append(return_type)
        if not body:
            self.out.append(" end")
            return
        self.out.append("\n")
        self.indent += 1
        self.emit_block(body)
        self.indent -= 1
        self.write_indent()
        self.out.append("end")

    def emit_expr_list(self, exprs: List[Expr]) -> None:
        for i, e in enumerate(exprs):
            if i > 0:
                self.out.append(", ")
            self.emit_expr(e, 0)

    def emit_expr(self, expr: Expr, parent_prec: int) -> None:
        if isinstance(expr, NilExpr):
            self.out.append("nil")
        elif isinstance(expr, BoolExpr):
            self.out.append("true" if expr.value else "false")
        elif isinstance(expr, NumberExpr):
            if expr.raw:
                self.out.append(expr.raw)
            else:
                from .simplify import format_num

                self.out.append(format_num(expr.value))
        elif isinstance(expr, StringExpr):
            self.out.append(escape_lua_string(expr.value))
        elif isinstance(expr, InterpStringExpr):
            self.out.append("`")
            self.out.append(expr.raw)
            self.out.append("`")
        elif isinstance(expr, VarArgExpr):
            self.out.append("...")
        elif isinstance(expr, IdentExpr):
            self.out.append(expr.name)
        elif isinstance(expr, ParenExpr):
            self.emit_expr(expr.expr, parent_prec)
        elif isinstance(expr, TableExpr):
            if not expr.fields:
                self.out.append("{}")
                return
            multiline = len(expr.fields) > 4 or any(
                isinstance(f.value, FunctionExpr)
                or (isinstance(f.value, TableExpr) and len(f.value.fields) > 0)
                for f in expr.fields
            )
            if not multiline:
                self.out.append("{ ")
                for i, f in enumerate(expr.fields):
                    if i > 0:
                        self.out.append(", ")
                    self.emit_table_field(f)
                self.out.append(" }")
            else:
                self.out.append("{\n")
                self.indent += 1
                for f in expr.fields:
                    self.write_indent()
                    self.emit_table_field(f)
                    self.out.append(",\n")
                self.indent -= 1
                self.write_indent()
                self.out.append("}")
        elif isinstance(expr, FunctionExpr):
            self.out.append("function")
            self.emit_func_sig_and_body(expr.params, expr.has_vararg, expr.return_type, expr.body)
        elif isinstance(expr, UnaryExpr):
            my_prec = 11
            need_paren = parent_prec > my_prec
            if need_paren:
                self.out.append("(")
            self.out.append(expr.op)
            if expr.op == "not":
                self.out.append(" ")
            elif expr.op == "-" and isinstance(expr.expr, UnaryExpr) and expr.expr.op == "-":
                self.out.append(" ")
            self.emit_expr(expr.expr, my_prec)
            if need_paren:
                self.out.append(")")
        elif isinstance(expr, BinaryExpr):
            l_prec, r_prec = _bin_prec(expr.op)
            need_paren = parent_prec > l_prec
            if need_paren:
                self.out.append("(")
            self.emit_expr(expr.left, l_prec)
            self.out.append(f" {expr.op} ")
            self.emit_expr(expr.right, r_prec)
            if need_paren:
                self.out.append(")")
        elif isinstance(expr, IfExpr):
            need_paren = parent_prec > 0
            if need_paren:
                self.out.append("(")
            self.out.append("if ")
            self.emit_expr(expr.cond, 0)
            self.out.append(" then ")
            self.emit_expr(expr.then_expr, 0)
            for c, e in expr.elseifs:
                self.out.append(" elseif ")
                self.emit_expr(c, 0)
                self.out.append(" then ")
                self.emit_expr(e, 0)
            self.out.append(" else ")
            self.emit_expr(expr.else_expr, 0)
            if need_paren:
                self.out.append(")")
        elif isinstance(expr, CallExpr):
            self.emit_prefix_expr(expr.callee)
            self.out.append("(")
            self.emit_expr_list(expr.args)
            self.out.append(")")
        elif isinstance(expr, MethodCallExpr):
            self.emit_prefix_expr(expr.receiver)
            self.out.append(f":{expr.method}(")
            self.emit_expr_list(expr.args)
            self.out.append(")")
        elif isinstance(expr, IndexExpr):
            self.emit_prefix_expr(expr.target)
            if isinstance(expr.index, StringExpr) and is_valid_lua_ident(expr.index.value):
                self.out.append(f".{expr.index.value}")
                return
            self.out.append("[")
            self.emit_expr(expr.index, 0)
            self.out.append("]")
        elif isinstance(expr, FieldExpr):
            self.emit_prefix_expr(expr.target)
            if is_valid_lua_ident(expr.field):
                self.out.append(f".{expr.field}")
            else:
                self.out.append(f"[{escape_lua_string(expr.field)}]")
        elif isinstance(expr, TypeAssertionExpr):
            self.emit_expr(expr.expr, 13)
            self.out.append(f" :: {expr.type_ann}")

    def emit_prefix_expr(self, expr: Expr) -> None:
        needs_parens = not isinstance(
            expr, (IdentExpr, FieldExpr, IndexExpr, CallExpr, MethodCallExpr)
        )
        if needs_parens:
            self.out.append("(")
            self.emit_expr(expr, 0)
            self.out.append(")")
        else:
            self.emit_expr(expr, 0)

    def emit_table_field(self, f: TableField) -> None:
        if isinstance(f, ArrayField):
            self.emit_expr(f.value, 0)
        elif isinstance(f, NamedField):
            if is_valid_lua_ident(f.key):
                self.out.append(f.key)
            else:
                self.out.append(f"[{escape_lua_string(f.key)}]")
            self.out.append(" = ")
            self.emit_expr(f.value, 0)
        elif isinstance(f, ComputedField):
            if isinstance(f.key, StringExpr) and is_valid_lua_ident(f.key.value):
                self.out.append(f"{f.key.value} = ")
                self.emit_expr(f.value, 0)
                return
            self.out.append("[")
            self.emit_expr(f.key, 0)
            self.out.append("] = ")
            self.emit_expr(f.value, 0)


def print_stmts(stmts: List[Stmt]) -> str:
    p = _Printer()
    p.emit_block(stmts)
    return "".join(p.out)


def print_expr(expr: Expr) -> str:
    p = _Printer()
    p.emit_expr(expr, 0)
    return "".join(p.out)
