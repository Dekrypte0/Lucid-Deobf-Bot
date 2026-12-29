"""Luau AST beautifier, idiom recovery, liveness/inlining/DCE, and pretty-printer.

Faithful pure-Python port of `src/beautifier.rs`.
"""

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
from typing import Callable, List, Optional, Set, Tuple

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
from .parser import parse_luau
from .printer import escape_lua_string, is_valid_lua_ident
from .simplify import (
    exprs_syntactically_equal,
    fix_left_assoc_stmts,
    format_num,
    is_bool_expr,
    is_pure_expr,
    simplify_stmts,
    simplify_unary_not,
    unwrap_paren,
)


@dataclass
class BeautifyConfig:
    """Configuration options for the Luau beautifier."""

    indent_width: int = 4
    use_tabs: bool = False
    max_line_width: int = 100
    simplify_idioms: bool = True
    blank_lines_around_blocks: bool = True


def _contains_break(stmts: List[Stmt]) -> bool:
    for s in stmts:
        if isinstance(s, BreakStmt):
            return True
        if isinstance(s, DoStmt):
            if _contains_break(s.body):
                return True
        elif isinstance(s, IfStmt):
            if (
                _contains_break(s.then_body)
                or any(_contains_break(b.body) for b in s.elseifs)
                or (s.else_body is not None and _contains_break(s.else_body))
            ):
                return True
    return False


def _block_always_terminates(stmts: List[Stmt]) -> bool:
    if not stmts:
        return False
    last = stmts[-1]
    if isinstance(last, (ReturnStmt, BreakStmt, ContinueStmt)):
        return True
    if isinstance(last, WhileStmt):
        c = unwrap_paren(last.cond)
        return isinstance(c, BoolExpr) and c.value and not _contains_break(last.body)
    if isinstance(last, IfStmt) and last.else_body is not None:
        return (
            _block_always_terminates(last.then_body)
            and all(_block_always_terminates(b.body) for b in last.elseifs)
            and _block_always_terminates(last.else_body)
        )
    return False


def _fallback_flatten_early_exit_else_block(stmts: List[Stmt]) -> List[Stmt]:
    out: List[Stmt] = []
    for s in stmts:
        if isinstance(s, IfStmt):
            then_body = _fallback_flatten_early_exit_else_block(s.then_body)
            elseifs = [
                ElseIfBranch(
                    cond=br.cond,
                    body=_fallback_flatten_early_exit_else_block(br.body),
                    span=br.span,
                )
                for br in s.elseifs
            ]
            else_body = (
                _fallback_flatten_early_exit_else_block(s.else_body)
                if s.else_body is not None
                else None
            )
            if not elseifs and else_body is not None:
                t_term = _block_always_terminates(then_body)
                e_term = _block_always_terminates(else_body)
                if t_term and (not e_term or len(then_body) <= len(else_body)):
                    out.append(
                        IfStmt(
                            cond=s.cond,
                            then_body=then_body,
                            elseifs=[],
                            else_body=None,
                            span=s.span,
                        )
                    )
                    out.extend(else_body)
                    continue
                if e_term:
                    out.append(
                        IfStmt(
                            cond=simplify_unary_not(s.cond),
                            then_body=else_body,
                            elseifs=[],
                            else_body=None,
                            span=s.span,
                        )
                    )
                    out.extend(then_body)
                    continue
                out.append(
                    IfStmt(
                        cond=s.cond,
                        then_body=then_body,
                        elseifs=[],
                        else_body=else_body,
                        span=s.span,
                    )
                )
                continue
            out.append(
                IfStmt(
                    cond=s.cond,
                    then_body=then_body,
                    elseifs=elseifs,
                    else_body=else_body,
                    span=s.span,
                )
            )
        elif isinstance(s, WhileStmt):
            out.append(
                WhileStmt(
                    cond=s.cond,
                    body=_fallback_flatten_early_exit_else_block(s.body),
                    span=s.span,
                )
            )
        elif isinstance(s, RepeatStmt):
            out.append(
                RepeatStmt(
                    body=_fallback_flatten_early_exit_else_block(s.body),
                    cond=s.cond,
                    span=s.span,
                )
            )
        elif isinstance(s, DoStmt):
            out.append(
                DoStmt(
                    body=_fallback_flatten_early_exit_else_block(s.body),
                    span=s.span,
                )
            )
        elif isinstance(s, NumericForStmt):
            out.append(
                NumericForStmt(
                    var=s.var,
                    start=s.start,
                    end=s.end,
                    step=s.step,
                    body=_fallback_flatten_early_exit_else_block(s.body),
                    span=s.span,
                )
            )
        elif isinstance(s, GenericForStmt):
            out.append(
                GenericForStmt(
                    vars=s.vars,
                    iterators=s.iterators,
                    body=_fallback_flatten_early_exit_else_block(s.body),
                    span=s.span,
                )
            )
        else:
            out.append(s)
    return out


def _flatten_early_exit_else_block(stmts: List[Stmt]) -> List[Stmt]:
    try:
        from .clean import flatten_early_exit_else_block  # type: ignore[import-not-found]

        return flatten_early_exit_else_block(stmts)
    except ImportError:
        return _fallback_flatten_early_exit_else_block(stmts)


def beautify_source(name: str, source: str, cfg: BeautifyConfig) -> str:
    """Parse and beautify any Luau source string."""
    ast = parse_luau(name, source)
    stmts = fix_left_assoc_stmts(ast.body)
    if cfg.simplify_idioms:
        stmts = beautify_ast_idioms(stmts)
    return beautify_stmts(stmts, cfg)


def _simplify_stmts_deep(stmts: List[Stmt]) -> List[Stmt]:
    stmts = simplify_stmts(stmts, None)
    return _map_block_children(stmts, _simplify_stmts_deep)


def beautify_ast_idioms(stmts: List[Stmt]) -> List[Stmt]:
    """Apply safe AST-level idiomatizations before pretty-printing."""
    stmts = _simplify_stmts_deep(stmts)
    stmts = _flatten_early_exit_else_block(stmts)
    stmts = _flatten_elseif_chains(stmts)
    for _ in range(4):
        stmts = _idiomatize_stmts(stmts)
        stmts = _recover_short_circuit_stmts(stmts)
        stmts = _fold_table_field_assigns(stmts)
        stmts = _inline_temp_locals(stmts)
        stmts = _inline_and_dce_assigns(stmts)
        stmts = _recover_coroutine_for_loops(stmts)
        stmts = _recover_repeat_until(stmts)
        stmts = _simplify_stmts_deep(stmts)
        stmts = _remove_unused_locals(stmts)
        stmts = _flatten_elseif_chains(stmts)
    return _simplify_stmts_deep(_idiomatize_stmts(stmts))


def beautify_stmts(stmts: List[Stmt], cfg: BeautifyConfig) -> str:
    """Pretty-print a Luau AST block using `BeautifyConfig`."""
    b = _Beautifier(cfg)
    b.emit_block(stmts)
    out = "".join(b.out)
    # Normalize trailing newline
    while out.endswith("\n\n"):
        out = out[:-1]
    return out


def _flatten_elseif_chains(stmts: List[Stmt]) -> List[Stmt]:
    out: List[Stmt] = []
    for s in stmts:
        if isinstance(s, IfStmt):
            then_body = _flatten_elseif_chains(s.then_body)
            elseifs = [
                ElseIfBranch(
                    cond=br.cond,
                    body=_flatten_elseif_chains(br.body),
                    span=br.span,
                )
                for br in s.elseifs
            ]
            cur_else = (
                _flatten_elseif_chains(s.else_body)
                if s.else_body is not None
                else None
            )
            while cur_else is not None:
                eb = cur_else
                cur_else = None
                if len(eb) == 1 and isinstance(eb[0], IfStmt):
                    inner_if = eb[0]
                    elseifs.append(
                        ElseIfBranch(
                            cond=inner_if.cond,
                            body=inner_if.then_body,
                            span=inner_if.span,
                        )
                    )
                    elseifs.extend(inner_if.elseifs)
                    cur_else = inner_if.else_body
                    continue
                cur_else = eb
                break
            out.append(
                IfStmt(
                    cond=s.cond,
                    then_body=then_body,
                    elseifs=elseifs,
                    else_body=cur_else,
                    span=s.span,
                )
            )
        elif isinstance(s, WhileStmt):
            out.append(
                WhileStmt(
                    cond=s.cond,
                    body=_flatten_elseif_chains(s.body),
                    span=s.span,
                )
            )
        elif isinstance(s, RepeatStmt):
            out.append(
                RepeatStmt(
                    body=_flatten_elseif_chains(s.body),
                    cond=s.cond,
                    span=s.span,
                )
            )
        elif isinstance(s, DoStmt):
            out.append(DoStmt(body=_flatten_elseif_chains(s.body), span=s.span))
        elif isinstance(s, NumericForStmt):
            out.append(
                NumericForStmt(
                    var=s.var,
                    start=s.start,
                    end=s.end,
                    step=s.step,
                    body=_flatten_elseif_chains(s.body),
                    span=s.span,
                )
            )
        elif isinstance(s, GenericForStmt):
            out.append(
                GenericForStmt(
                    vars=s.vars,
                    iterators=s.iterators,
                    body=_flatten_elseif_chains(s.body),
                    span=s.span,
                )
            )
        elif isinstance(s, FunctionDeclStmt):
            out.append(
                FunctionDeclStmt(
                    name_parts=s.name_parts,
                    method_name=s.method_name,
                    params=s.params,
                    has_vararg=s.has_vararg,
                    return_type=s.return_type,
                    attributes=s.attributes,
                    body=_flatten_elseif_chains(s.body),
                    span=s.span,
                )
            )
        elif isinstance(s, LocalFunctionDeclStmt):
            out.append(
                LocalFunctionDeclStmt(
                    name=s.name,
                    params=s.params,
                    has_vararg=s.has_vararg,
                    return_type=s.return_type,
                    attributes=s.attributes,
                    body=_flatten_elseif_chains(s.body),
                    span=s.span,
                )
            )
        else:
            out.append(s)
    return out


def _idiomatize_stmts(stmts: List[Stmt]) -> List[Stmt]:
    return [_idiomatize_stmt(s) for s in stmts]


def _idiomatize_stmt(stmt: Stmt) -> Stmt:
    if isinstance(stmt, LocalAssignStmt):
        return LocalAssignStmt(
            names=stmt.names,
            values=[_idiomatize_expr(v) for v in stmt.values],
            span=stmt.span,
        )
    if isinstance(stmt, AssignStmt):
        return AssignStmt(
            targets=[_idiomatize_expr(t) for t in stmt.targets],
            values=[_idiomatize_expr(v) for v in stmt.values],
            span=stmt.span,
        )
    if isinstance(stmt, CompoundAssignStmt):
        return CompoundAssignStmt(
            target=_idiomatize_expr(stmt.target),
            op=stmt.op,
            value=_idiomatize_expr(stmt.value),
            span=stmt.span,
        )
    if isinstance(stmt, DoStmt):
        return DoStmt(body=_idiomatize_stmts(stmt.body), span=stmt.span)
    if isinstance(stmt, WhileStmt):
        return WhileStmt(
            cond=_idiomatize_expr(stmt.cond),
            body=_idiomatize_stmts(stmt.body),
            span=stmt.span,
        )
    if isinstance(stmt, RepeatStmt):
        return RepeatStmt(
            body=_idiomatize_stmts(stmt.body),
            cond=_idiomatize_expr(stmt.cond),
            span=stmt.span,
        )
    if isinstance(stmt, IfStmt):
        return IfStmt(
            cond=_idiomatize_expr(stmt.cond),
            then_body=_idiomatize_stmts(stmt.then_body),
            elseifs=[
                ElseIfBranch(
                    cond=_idiomatize_expr(br.cond),
                    body=_idiomatize_stmts(br.body),
                    span=br.span,
                )
                for br in stmt.elseifs
            ],
            else_body=(
                _idiomatize_stmts(stmt.else_body)
                if stmt.else_body is not None
                else None
            ),
            span=stmt.span,
        )
    if isinstance(stmt, NumericForStmt):
        return NumericForStmt(
            var=stmt.var,
            start=_idiomatize_expr(stmt.start),
            end=_idiomatize_expr(stmt.end),
            step=_idiomatize_expr(stmt.step) if stmt.step is not None else None,
            body=_idiomatize_stmts(stmt.body),
            span=stmt.span,
        )
    if isinstance(stmt, GenericForStmt):
        return GenericForStmt(
            vars=stmt.vars,
            iterators=[_idiomatize_expr(it) for it in stmt.iterators],
            body=_idiomatize_stmts(stmt.body),
            span=stmt.span,
        )
    if isinstance(stmt, FunctionDeclStmt):
        return FunctionDeclStmt(
            name_parts=stmt.name_parts,
            method_name=stmt.method_name,
            params=stmt.params,
            has_vararg=stmt.has_vararg,
            return_type=stmt.return_type,
            attributes=stmt.attributes,
            body=_idiomatize_stmts(stmt.body),
            span=stmt.span,
        )
    if isinstance(stmt, LocalFunctionDeclStmt):
        return LocalFunctionDeclStmt(
            name=stmt.name,
            params=stmt.params,
            has_vararg=stmt.has_vararg,
            return_type=stmt.return_type,
            attributes=stmt.attributes,
            body=_idiomatize_stmts(stmt.body),
            span=stmt.span,
        )
    if isinstance(stmt, ReturnStmt):
        return ReturnStmt(
            values=[_idiomatize_expr(v) for v in stmt.values],
            span=stmt.span,
        )
    if isinstance(stmt, ExprStmt):
        return ExprStmt(expr=_idiomatize_expr(stmt.expr), span=stmt.span)
    return stmt


def _idiomatize_expr(expr: Expr) -> Expr:
    if isinstance(expr, ParenExpr):
        return _idiomatize_expr(expr.expr)
    if isinstance(expr, IndexExpr):
        target = _idiomatize_expr(expr.target)
        index = _idiomatize_expr(expr.index)
        if isinstance(index, StringExpr) and is_valid_lua_ident(index.value):
            return FieldExpr(target=target, field=index.value, span=expr.span)
        return IndexExpr(target=target, index=index, span=expr.span)
    if isinstance(expr, FieldExpr):
        return FieldExpr(
            target=_idiomatize_expr(expr.target),
            field=expr.field,
            span=expr.span,
        )
    if isinstance(expr, CallExpr):
        callee = _idiomatize_expr(expr.callee)
        args = [_idiomatize_expr(a) for a in expr.args]
        if isinstance(callee, FieldExpr) and args:
            first = args[0]
            if (
                is_pure_expr(callee.target)
                and exprs_syntactically_equal(callee.target, first)
                and is_valid_lua_ident(callee.field)
            ):
                return MethodCallExpr(
                    receiver=deepcopy(callee.target),
                    method=callee.field,
                    args=args[1:],
                    span=expr.span,
                )
        return CallExpr(callee=callee, args=args, span=expr.span)
    if isinstance(expr, MethodCallExpr):
        return MethodCallExpr(
            receiver=_idiomatize_expr(expr.receiver),
            method=expr.method,
            args=[_idiomatize_expr(a) for a in expr.args],
            span=expr.span,
        )
    if isinstance(expr, UnaryExpr):
        inner = _idiomatize_expr(expr.expr)
        if expr.op == "not":
            return simplify_unary_not(inner)
        return UnaryExpr(op=expr.op, expr=inner, span=expr.span)
    if isinstance(expr, BinaryExpr):
        left = _idiomatize_expr(expr.left)
        right = _idiomatize_expr(expr.right)
        if (
            expr.op == "or"
            and isinstance(right, BoolExpr)
            and not right.value
            and is_bool_expr(left)
        ):
            return left
        if (
            expr.op == "or"
            and isinstance(left, BoolExpr)
            and not left.value
            and is_bool_expr(right)
        ):
            return right
        if _is_simple_literal(left) and not _is_simple_literal(right):
            flipped = _flip_cmp_op(expr.op)
            if flipped is not None:
                return BinaryExpr(
                    op=flipped,
                    left=right,
                    right=left,
                    span=expr.span,
                )
        return BinaryExpr(op=expr.op, left=left, right=right, span=expr.span)
    if isinstance(expr, TableExpr):
        new_fields: List[TableField] = []
        for f in expr.fields:
            if isinstance(f, ArrayField):
                new_fields.append(ArrayField(value=_idiomatize_expr(f.value)))
            elif isinstance(f, NamedField):
                new_fields.append(
                    NamedField(key=f.key, value=_idiomatize_expr(f.value))
                )
            elif isinstance(f, ComputedField):
                key = _idiomatize_expr(f.key)
                value = _idiomatize_expr(f.value)
                if isinstance(key, StringExpr) and is_valid_lua_ident(key.value):
                    new_fields.append(NamedField(key=key.value, value=value))
                else:
                    new_fields.append(ComputedField(key=key, value=value))
        return TableExpr(fields=new_fields, span=expr.span)
    if isinstance(expr, IfExpr):
        return IfExpr(
            cond=_idiomatize_expr(expr.cond),
            then_expr=_idiomatize_expr(expr.then_expr),
            elseifs=[
                (_idiomatize_expr(c), _idiomatize_expr(v)) for c, v in expr.elseifs
            ],
            else_expr=_idiomatize_expr(expr.else_expr),
            span=expr.span,
        )
    if isinstance(expr, FunctionExpr):
        return FunctionExpr(
            params=expr.params,
            has_vararg=expr.has_vararg,
            return_type=expr.return_type,
            body=_idiomatize_stmts(expr.body),
            span=expr.span,
        )
    return expr


class _Beautifier:
    def __init__(self, cfg: BeautifyConfig) -> None:
        self.out: List[str] = []
        self.indent: int = 0
        self.cfg: BeautifyConfig = BeautifyConfig(
            indent_width=cfg.indent_width,
            use_tabs=cfg.use_tabs,
            max_line_width=cfg.max_line_width,
            simplify_idioms=cfg.simplify_idioms,
            blank_lines_around_blocks=cfg.blank_lines_around_blocks,
        )

    def indent_unit(self) -> str:
        if self.cfg.use_tabs:
            return "\t"
        return " " * self.cfg.indent_width

    def current_indent_cols(self) -> int:
        return self.indent * (4 if self.cfg.use_tabs else self.cfg.indent_width)

    def write_indent(self) -> None:
        if self.indent > 0:
            self.out.append(self.indent_unit() * self.indent)

    def _ends_with_double_newline(self) -> bool:
        tail = ""
        for chunk in reversed(self.out):
            if not chunk:
                continue
            tail = chunk + tail
            if len(tail) >= 2:
                return tail.endswith("\n\n")
        return False

    @staticmethod
    def is_major_block(stmt: Stmt) -> bool:
        if isinstance(stmt, (FunctionDeclStmt, LocalFunctionDeclStmt)):
            return True
        if isinstance(stmt, (LocalAssignStmt, AssignStmt)):
            for v in stmt.values:
                u = unwrap_paren(v)
                if isinstance(u, FunctionExpr) and len(u.body) > 0:
                    return True
            return False
        if isinstance(stmt, (WhileStmt, RepeatStmt, NumericForStmt, GenericForStmt)):
            return len(stmt.body) >= 3
        if isinstance(stmt, IfStmt):
            return (
                len(stmt.then_body) >= 4
                or len(stmt.elseifs) > 0
                or (stmt.else_body is not None and len(stmt.else_body) >= 4)
            )
        return False

    def emit_block(self, stmts: List[Stmt]) -> None:
        for idx, stmt in enumerate(stmts):
            if self.cfg.blank_lines_around_blocks and idx > 0:
                prev_major = self.is_major_block(stmts[idx - 1])
                cur_major = self.is_major_block(stmt)
                if (prev_major or cur_major) and not self._ends_with_double_newline():
                    self.out.append("\n")
            self.emit_stmt(stmt)

    def emit_stmt(self, stmt: Stmt) -> None:
        if isinstance(stmt, LocalAssignStmt):
            # `local f = function(...)` -> `local function f(...)`
            if len(stmt.names) == 1 and len(stmt.values) == 1:
                unwrapped = unwrap_paren(stmt.values[0])
                if isinstance(unwrapped, FunctionExpr):
                    self.write_indent()
                    self.out.append("local function ")
                    self.out.append(stmt.names[0].name)
                    self.emit_func_sig_and_body(
                        unwrapped.params,
                        unwrapped.has_vararg,
                        unwrapped.return_type,
                        unwrapped.body,
                    )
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
            self.out.append(" ")
            self.out.append(stmt.op)
            self.out.append(" ")
            self.emit_expr(stmt.value, 0)
            self.out.append("\n")
        elif isinstance(stmt, DoStmt):
            self.write_indent()
            if not stmt.body:
                self.out.append("do end\n")
                return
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
            if not stmt.body:
                self.out.append(" do end\n")
                return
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
            self.out.append("for ")
            self.out.append(stmt.var.name)
            self.out.append(" = ")
            self.emit_expr(stmt.start, 0)
            self.out.append(", ")
            self.emit_expr(stmt.end, 0)
            if stmt.step is not None:
                u_st = unwrap_paren(stmt.step)
                is_one = isinstance(u_st, NumberExpr) and abs(u_st.value - 1.0) < 1e-12
                if not is_one:
                    self.out.append(", ")
                    self.emit_expr(stmt.step, 0)
            if not stmt.body:
                self.out.append(" do end\n")
                return
            self.out.append(" do\n")
            self.indent += 1
            self.emit_block(stmt.body)
            self.indent -= 1
            self.write_indent()
            self.out.append("end\n")
        elif isinstance(stmt, GenericForStmt):
            self.write_indent()
            self.out.append("for ")
            for i, v in enumerate(stmt.vars):
                if i > 0:
                    self.out.append(", ")
                self.out.append(v.name)
            self.out.append(" in ")
            self.emit_expr_list(stmt.iterators)
            if not stmt.body:
                self.out.append(" do end\n")
                return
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
                self.out.append(":")
                self.out.append(stmt.method_name)
            self.emit_func_sig_and_body(
                stmt.params, stmt.has_vararg, stmt.return_type, stmt.body
            )
            self.out.append("\n")
        elif isinstance(stmt, LocalFunctionDeclStmt):
            self.write_indent()
            self.out.append("local function ")
            self.out.append(stmt.name)
            self.emit_func_sig_and_body(
                stmt.params, stmt.has_vararg, stmt.return_type, stmt.body
            )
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
            self.out.append("type ")
            self.out.append(stmt.name)
            self.out.append(" = ")
            self.out.append(stmt.definition)
            self.out.append("\n")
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

    def estimate_inline_len(self, expr: Expr) -> int:
        if isinstance(expr, NilExpr):
            return 3
        if isinstance(expr, BoolExpr):
            return 4 if expr.value else 5
        if isinstance(expr, NumberExpr):
            return max(len(expr.raw), 1)
        if isinstance(expr, StringExpr):
            return len(expr.value) + 2
        if isinstance(expr, InterpStringExpr):
            return len(expr.raw) + 2
        if isinstance(expr, VarArgExpr):
            return 3
        if isinstance(expr, IdentExpr):
            return len(expr.name)
        if isinstance(expr, ParenExpr):
            return self.estimate_inline_len(expr.expr)
        if isinstance(expr, UnaryExpr):
            return len(expr.op) + 1 + self.estimate_inline_len(expr.expr)
        if isinstance(expr, BinaryExpr):
            return (
                len(expr.op)
                + 2
                + self.estimate_inline_len(expr.left)
                + self.estimate_inline_len(expr.right)
            )
        if isinstance(expr, FieldExpr):
            return self.estimate_inline_len(expr.target) + 1 + len(expr.field)
        if isinstance(expr, IndexExpr):
            return (
                self.estimate_inline_len(expr.target)
                + 2
                + self.estimate_inline_len(expr.index)
            )
        if isinstance(expr, CallExpr):
            return (
                self.estimate_inline_len(expr.callee)
                + 2
                + sum(self.estimate_inline_len(a) + 2 for a in expr.args)
            )
        if isinstance(expr, MethodCallExpr):
            return (
                self.estimate_inline_len(expr.receiver)
                + 1
                + len(expr.method)
                + 2
                + sum(self.estimate_inline_len(a) + 2 for a in expr.args)
            )
        if isinstance(expr, TableExpr):
            if not expr.fields:
                return 2
            total = 4
            for f in expr.fields:
                if isinstance(f, ArrayField):
                    total += self.estimate_inline_len(f.value) + 2
                elif isinstance(f, NamedField):
                    total += len(f.key) + 3 + self.estimate_inline_len(f.value) + 2
                elif isinstance(f, ComputedField):
                    total += (
                        self.estimate_inline_len(f.key)
                        + 5
                        + self.estimate_inline_len(f.value)
                        + 2
                    )
            return total
        if isinstance(expr, FunctionExpr):
            return 14 if not expr.body else 999
        if isinstance(expr, IfExpr):
            return 60
        if isinstance(expr, TypeAssertionExpr):
            return self.estimate_inline_len(expr.expr) + 4 + len(expr.type_ann)
        return 0

    def emit_expr(self, expr: Expr, parent_prec: int) -> None:
        if isinstance(expr, NilExpr):
            self.out.append("nil")
        elif isinstance(expr, BoolExpr):
            self.out.append("true" if expr.value else "false")
        elif isinstance(expr, NumberExpr):
            if expr.raw:
                self.out.append(expr.raw)
            else:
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
            est = self.estimate_inline_len(expr)
            has_complex_child = False
            for f in expr.fields:
                v = unwrap_paren(f.value)
                if (isinstance(v, FunctionExpr) and len(v.body) > 0) or (
                    isinstance(v, TableExpr) and len(v.fields) > 0
                ):
                    has_complex_child = True
                    break
            multiline = (
                has_complex_child
                or len(expr.fields) > 4
                or self.current_indent_cols() + est > self.cfg.max_line_width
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
            self.emit_func_sig_and_body(
                expr.params, expr.has_vararg, expr.return_type, expr.body
            )
        elif isinstance(expr, UnaryExpr):
            my_prec = 11
            need_paren = parent_prec > my_prec
            if need_paren:
                self.out.append("(")
            self.out.append(expr.op)
            if expr.op == "not":
                self.out.append(" ")
            elif expr.op == "-":
                u_inner = unwrap_paren(expr.expr)
                if isinstance(u_inner, UnaryExpr) and u_inner.op == "-":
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
            self.out.append(" ")
            self.out.append(expr.op)
            self.out.append(" ")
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
            self.emit_call_args(expr.args)
        elif isinstance(expr, MethodCallExpr):
            self.emit_prefix_expr(expr.receiver)
            self.out.append(":")
            self.out.append(expr.method)
            self.emit_call_args(expr.args)
        elif isinstance(expr, IndexExpr):
            self.emit_prefix_expr(expr.target)
            u_idx = unwrap_paren(expr.index)
            if isinstance(u_idx, StringExpr) and is_valid_lua_ident(u_idx.value):
                self.out.append(".")
                self.out.append(u_idx.value)
                return
            self.out.append("[")
            self.emit_expr(expr.index, 0)
            self.out.append("]")
        elif isinstance(expr, FieldExpr):
            self.emit_prefix_expr(expr.target)
            if is_valid_lua_ident(expr.field):
                self.out.append(".")
                self.out.append(expr.field)
            else:
                self.out.append("[")
                self.out.append(escape_lua_string(expr.field))
                self.out.append("]")
        elif isinstance(expr, TypeAssertionExpr):
            self.emit_expr(expr.expr, 13)
            self.out.append(" :: ")
            self.out.append(expr.type_ann)

    def emit_call_args(self, args: List[Expr]) -> None:
        if not args:
            self.out.append("()")
            return
        est = sum(self.estimate_inline_len(a) + 2 for a in args)
        multiline = (
            len(args) > 2
            and self.current_indent_cols() + est > self.cfg.max_line_width
        )
        if not multiline:
            self.out.append("(")
            self.emit_expr_list(args)
            self.out.append(")")
        else:
            self.out.append("(\n")
            self.indent += 1
            for i, a in enumerate(args):
                self.write_indent()
                self.emit_expr(a, 0)
                if i + 1 < len(args):
                    self.out.append(",")
                self.out.append("\n")
            self.indent -= 1
            self.write_indent()
            self.out.append(")")

    def emit_prefix_expr(self, expr: Expr) -> None:
        inner = unwrap_paren(expr)
        needs_parens = not isinstance(
            inner, (IdentExpr, FieldExpr, IndexExpr, CallExpr, MethodCallExpr)
        )
        if needs_parens:
            self.out.append("(")
            self.emit_expr(inner, 0)
            self.out.append(")")
        else:
            self.emit_expr(inner, 0)

    def emit_table_field(self, f: TableField) -> None:
        if isinstance(f, ArrayField):
            self.emit_expr(f.value, 0)
        elif isinstance(f, NamedField):
            if is_valid_lua_ident(f.key):
                self.out.append(f.key)
            else:
                self.out.append("[")
                self.out.append(escape_lua_string(f.key))
                self.out.append("]")
            self.out.append(" = ")
            self.emit_expr(f.value, 0)
        elif isinstance(f, ComputedField):
            u_key = unwrap_paren(f.key)
            if isinstance(u_key, StringExpr) and is_valid_lua_ident(u_key.value):
                self.out.append(u_key.value)
                self.out.append(" = ")
                self.emit_expr(f.value, 0)
                return
            self.out.append("[")
            self.emit_expr(f.key, 0)
            self.out.append("] = ")
            self.emit_expr(f.value, 0)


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


def _is_simple_literal(expr: Expr) -> bool:
    return isinstance(unwrap_paren(expr), (NilExpr, BoolExpr, NumberExpr, StringExpr))


def _flip_cmp_op(op: str) -> Optional[str]:
    if op == "==":
        return "=="
    if op == "~=":
        return "~="
    if op == "<":
        return ">"
    if op == "<=":
        return ">="
    if op == ">":
        return "<"
    if op == ">=":
        return "<="
    return None


def _map_block_children(
    stmts: List[Stmt], f: Callable[[List[Stmt]], List[Stmt]]
) -> List[Stmt]:
    out: List[Stmt] = []
    for s in stmts:
        if isinstance(s, DoStmt):
            out.append(DoStmt(body=f(s.body), span=s.span))
        elif isinstance(s, WhileStmt):
            out.append(
                WhileStmt(
                    cond=_map_expr_fn_bodies(s.cond, f),
                    body=f(s.body),
                    span=s.span,
                )
            )
        elif isinstance(s, RepeatStmt):
            out.append(
                RepeatStmt(
                    body=f(s.body),
                    cond=_map_expr_fn_bodies(s.cond, f),
                    span=s.span,
                )
            )
        elif isinstance(s, IfStmt):
            out.append(
                IfStmt(
                    cond=_map_expr_fn_bodies(s.cond, f),
                    then_body=f(s.then_body),
                    elseifs=[
                        ElseIfBranch(
                            cond=_map_expr_fn_bodies(br.cond, f),
                            body=f(br.body),
                            span=br.span,
                        )
                        for br in s.elseifs
                    ],
                    else_body=f(s.else_body) if s.else_body is not None else None,
                    span=s.span,
                )
            )
        elif isinstance(s, NumericForStmt):
            out.append(
                NumericForStmt(
                    var=s.var,
                    start=_map_expr_fn_bodies(s.start, f),
                    end=_map_expr_fn_bodies(s.end, f),
                    step=(
                        _map_expr_fn_bodies(s.step, f)
                        if s.step is not None
                        else None
                    ),
                    body=f(s.body),
                    span=s.span,
                )
            )
        elif isinstance(s, GenericForStmt):
            out.append(
                GenericForStmt(
                    vars=s.vars,
                    iterators=[_map_expr_fn_bodies(e, f) for e in s.iterators],
                    body=f(s.body),
                    span=s.span,
                )
            )
        elif isinstance(s, FunctionDeclStmt):
            out.append(
                FunctionDeclStmt(
                    name_parts=s.name_parts,
                    method_name=s.method_name,
                    params=s.params,
                    has_vararg=s.has_vararg,
                    return_type=s.return_type,
                    attributes=s.attributes,
                    body=f(s.body),
                    span=s.span,
                )
            )
        elif isinstance(s, LocalFunctionDeclStmt):
            out.append(
                LocalFunctionDeclStmt(
                    name=s.name,
                    params=s.params,
                    has_vararg=s.has_vararg,
                    return_type=s.return_type,
                    attributes=s.attributes,
                    body=f(s.body),
                    span=s.span,
                )
            )
        elif isinstance(s, LocalAssignStmt):
            out.append(
                LocalAssignStmt(
                    names=s.names,
                    values=[_map_expr_fn_bodies(e, f) for e in s.values],
                    span=s.span,
                )
            )
        elif isinstance(s, AssignStmt):
            out.append(
                AssignStmt(
                    targets=[_map_expr_fn_bodies(e, f) for e in s.targets],
                    values=[_map_expr_fn_bodies(e, f) for e in s.values],
                    span=s.span,
                )
            )
        elif isinstance(s, ReturnStmt):
            out.append(
                ReturnStmt(
                    values=[_map_expr_fn_bodies(e, f) for e in s.values],
                    span=s.span,
                )
            )
        elif isinstance(s, ExprStmt):
            out.append(ExprStmt(expr=_map_expr_fn_bodies(s.expr, f), span=s.span))
        else:
            out.append(s)
    return out


def _map_expr_fn_bodies(
    expr: Expr, f: Callable[[List[Stmt]], List[Stmt]]
) -> Expr:
    if isinstance(expr, FunctionExpr):
        return FunctionExpr(
            params=expr.params,
            has_vararg=expr.has_vararg,
            return_type=expr.return_type,
            body=f(expr.body),
            span=expr.span,
        )
    if isinstance(expr, ParenExpr):
        return ParenExpr(expr=_map_expr_fn_bodies(expr.expr, f), span=expr.span)
    if isinstance(expr, UnaryExpr):
        return UnaryExpr(
            op=expr.op, expr=_map_expr_fn_bodies(expr.expr, f), span=expr.span
        )
    if isinstance(expr, BinaryExpr):
        return BinaryExpr(
            op=expr.op,
            left=_map_expr_fn_bodies(expr.left, f),
            right=_map_expr_fn_bodies(expr.right, f),
            span=expr.span,
        )
    if isinstance(expr, CallExpr):
        return CallExpr(
            callee=_map_expr_fn_bodies(expr.callee, f),
            args=[_map_expr_fn_bodies(a, f) for a in expr.args],
            span=expr.span,
        )
    if isinstance(expr, MethodCallExpr):
        return MethodCallExpr(
            receiver=_map_expr_fn_bodies(expr.receiver, f),
            method=expr.method,
            args=[_map_expr_fn_bodies(a, f) for a in expr.args],
            span=expr.span,
        )
    if isinstance(expr, IndexExpr):
        return IndexExpr(
            target=_map_expr_fn_bodies(expr.target, f),
            index=_map_expr_fn_bodies(expr.index, f),
            span=expr.span,
        )
    if isinstance(expr, FieldExpr):
        return FieldExpr(
            target=_map_expr_fn_bodies(expr.target, f),
            field=expr.field,
            span=expr.span,
        )
    if isinstance(expr, TableExpr):
        new_fields: List[TableField] = []
        for tf in expr.fields:
            if isinstance(tf, ArrayField):
                new_fields.append(ArrayField(value=_map_expr_fn_bodies(tf.value, f)))
            elif isinstance(tf, NamedField):
                new_fields.append(
                    NamedField(key=tf.key, value=_map_expr_fn_bodies(tf.value, f))
                )
            elif isinstance(tf, ComputedField):
                new_fields.append(
                    ComputedField(
                        key=_map_expr_fn_bodies(tf.key, f),
                        value=_map_expr_fn_bodies(tf.value, f),
                    )
                )
        return TableExpr(fields=new_fields, span=expr.span)
    return expr


def _match_short_circuit_if(
    if_stmt: Stmt, var_name: str, init_expr: Expr
) -> Optional[Tuple[str, Expr]]:
    if not isinstance(if_stmt, IfStmt):
        return None
    if if_stmt.elseifs or if_stmt.else_body is not None or len(if_stmt.then_body) != 1:
        return None
    inner = if_stmt.then_body[0]
    if not isinstance(inner, AssignStmt):
        return None
    if len(inner.targets) != 1 or len(inner.values) != 1:
        return None
    t = unwrap_paren(inner.targets[0])
    if not isinstance(t, IdentExpr) or t.name != var_name:
        return None

    c = unwrap_paren(if_stmt.cond)
    is_var_cond = isinstance(c, IdentExpr) and c.name == var_name
    is_not_var_cond = (
        isinstance(c, UnaryExpr)
        and c.op == "not"
        and isinstance(unwrap_paren(c.expr), IdentExpr)
        and unwrap_paren(c.expr).name == var_name  # type: ignore[union-attr]
    )
    is_init_cond = is_pure_expr(init_expr) and exprs_syntactically_equal(c, init_expr)
    is_not_init_cond = (
        isinstance(c, UnaryExpr)
        and c.op == "not"
        and is_pure_expr(init_expr)
        and exprs_syntactically_equal(unwrap_paren(c.expr), init_expr)
    )

    if is_not_var_cond or is_not_init_cond:
        return ("or", deepcopy(inner.values[0]))
    if is_var_cond or is_init_cond:
        return ("and", deepcopy(inner.values[0]))
    return None


def _recover_short_circuit_stmts(stmts: List[Stmt]) -> List[Stmt]:
    stmts = _map_block_children(stmts, _recover_short_circuit_stmts)
    out: List[Stmt] = []
    i = 0
    while i < len(stmts):
        if i + 1 < len(stmts):
            cur = stmts[i]
            if isinstance(cur, LocalAssignStmt) and len(cur.names) == 1 and len(cur.values) == 1:
                matched = _match_short_circuit_if(
                    stmts[i + 1], cur.names[0].name, cur.values[0]
                )
                if matched is not None:
                    op, rhs = matched
                    out.append(
                        LocalAssignStmt(
                            names=deepcopy(cur.names),
                            values=[
                                BinaryExpr(
                                    op=op,
                                    left=deepcopy(cur.values[0]),
                                    right=rhs,
                                    span=cur.span,
                                )
                            ],
                            span=cur.span,
                        )
                    )
                    i += 2
                    continue
            elif isinstance(cur, AssignStmt) and len(cur.targets) == 1 and len(cur.values) == 1:
                t = unwrap_paren(cur.targets[0])
                if isinstance(t, IdentExpr):
                    matched = _match_short_circuit_if(
                        stmts[i + 1], t.name, cur.values[0]
                    )
                    if matched is not None:
                        op, rhs = matched
                        out.append(
                            AssignStmt(
                                targets=deepcopy(cur.targets),
                                values=[
                                    BinaryExpr(
                                        op=op,
                                        left=deepcopy(cur.values[0]),
                                        right=rhs,
                                        span=cur.span,
                                    )
                                ],
                                span=cur.span,
                            )
                        )
                        i += 2
                        continue
        out.append(stmts[i])
        i += 1
    return out


def _extract_table_field_assign(
    stmt: Stmt, table_var: str
) -> Optional[Tuple[TableField, str]]:
    if not isinstance(stmt, AssignStmt):
        return None
    if len(stmt.targets) != 1 or len(stmt.values) != 1:
        return None
    val = stmt.values[0]
    if _expr_mentions_var(val, table_var):
        return None
    t = unwrap_paren(stmt.targets[0])
    if isinstance(t, FieldExpr):
        ut = unwrap_paren(t.target)
        if isinstance(ut, IdentExpr) and ut.name == table_var:
            return (NamedField(key=t.field, value=deepcopy(val)), t.field)
    elif isinstance(t, IndexExpr):
        ut = unwrap_paren(t.target)
        if isinstance(ut, IdentExpr) and ut.name == table_var:
            ui = unwrap_paren(t.index)
            if isinstance(ui, StringExpr):
                if is_valid_lua_ident(ui.value):
                    tf: TableField = NamedField(key=ui.value, value=deepcopy(val))
                else:
                    tf = ComputedField(key=deepcopy(t.index), value=deepcopy(val))
                return (tf, ui.value)
    return None


def _table_has_key(fields: List[TableField], key: str) -> bool:
    for f in fields:
        if isinstance(f, NamedField) and f.key == key:
            return True
        if isinstance(f, ComputedField):
            uk = unwrap_paren(f.key)
            if isinstance(uk, StringExpr) and uk.value == key:
                return True
    return False


def _fold_table_field_assigns(stmts: List[Stmt]) -> List[Stmt]:
    stmts = _map_block_children(stmts, _fold_table_field_assigns)
    out: List[Stmt] = []
    i = 0
    while i < len(stmts):
        cur = deepcopy(stmts[i])
        table_info: Optional[str] = None
        if (
            isinstance(cur, LocalAssignStmt)
            and len(cur.names) == 1
            and len(cur.values) == 1
            and isinstance(unwrap_paren(cur.values[0]), TableExpr)
        ):
            table_info = cur.names[0].name
        elif (
            isinstance(cur, AssignStmt)
            and len(cur.targets) == 1
            and len(cur.values) == 1
            and isinstance(unwrap_paren(cur.values[0]), TableExpr)
        ):
            ut = unwrap_paren(cur.targets[0])
            if isinstance(ut, IdentExpr):
                table_info = ut.name

        if table_info is not None:
            j = i + 1
            added_fields: List[TableField] = []
            existing_fields: List[TableField] = []
            if isinstance(cur, (LocalAssignStmt, AssignStmt)):
                uval = unwrap_paren(cur.values[0])
                if isinstance(uval, TableExpr):
                    existing_fields = list(uval.fields)
            combined = list(existing_fields)
            while j < len(stmts):
                ext = _extract_table_field_assign(stmts[j], table_info)
                if ext is not None:
                    tf, key_name = ext
                    if not _table_has_key(combined, key_name):
                        combined.append(deepcopy(tf))
                        added_fields.append(tf)
                        j += 1
                        continue
                break
            if added_fields:
                if isinstance(cur, (LocalAssignStmt, AssignStmt)):
                    if isinstance(cur.values[0], TableExpr):
                        cur.values[0].fields = combined
                out.append(cur)
                i = j
                continue
        out.append(cur)
        i += 1
    return out


def _expr_mentions_var(expr: Expr, target: str) -> bool:
    counts = [0, 0]
    _count_var_in_expr(expr, target, counts)
    return counts[0] > 0 or counts[1] > 0


def _count_var_in_expr(expr: Expr, target: str, counts: List[int]) -> None:
    if isinstance(expr, IdentExpr):
        if expr.name == target:
            counts[0] += 1
    elif isinstance(expr, (ParenExpr, UnaryExpr)):
        _count_var_in_expr(expr.expr, target, counts)
    elif isinstance(expr, BinaryExpr):
        _count_var_in_expr(expr.left, target, counts)
        _count_var_in_expr(expr.right, target, counts)
    elif isinstance(expr, IndexExpr):
        _count_var_in_expr(expr.target, target, counts)
        _count_var_in_expr(expr.index, target, counts)
    elif isinstance(expr, FieldExpr):
        _count_var_in_expr(expr.target, target, counts)
    elif isinstance(expr, CallExpr):
        _count_var_in_expr(expr.callee, target, counts)
        for a in expr.args:
            _count_var_in_expr(a, target, counts)
    elif isinstance(expr, MethodCallExpr):
        _count_var_in_expr(expr.receiver, target, counts)
        for a in expr.args:
            _count_var_in_expr(a, target, counts)
    elif isinstance(expr, TableExpr):
        for f in expr.fields:
            if isinstance(f, (ArrayField, NamedField)):
                _count_var_in_expr(f.value, target, counts)
            elif isinstance(f, ComputedField):
                _count_var_in_expr(f.key, target, counts)
                _count_var_in_expr(f.value, target, counts)
    elif isinstance(expr, IfExpr):
        _count_var_in_expr(expr.cond, target, counts)
        _count_var_in_expr(expr.then_expr, target, counts)
        for c, v in expr.elseifs:
            _count_var_in_expr(c, target, counts)
            _count_var_in_expr(v, target, counts)
        _count_var_in_expr(expr.else_expr, target, counts)
    elif isinstance(expr, FunctionExpr):
        if not any(p.name == target for p in expr.params):
            _count_var_in_stmts(expr.body, target, counts)


def _count_var_in_assign_target(expr: Expr, target: str, counts: List[int]) -> None:
    if isinstance(expr, IdentExpr):
        if expr.name == target:
            counts[1] += 1
    elif isinstance(expr, ParenExpr):
        _count_var_in_assign_target(expr.expr, target, counts)
    elif isinstance(expr, FieldExpr):
        _count_var_in_expr(expr.target, target, counts)
    elif isinstance(expr, IndexExpr):
        _count_var_in_expr(expr.target, target, counts)
        _count_var_in_expr(expr.index, target, counts)
    else:
        _count_var_in_expr(expr, target, counts)


def _count_var_in_stmt(stmt: Stmt, target: str, counts: List[int]) -> None:
    if isinstance(stmt, LocalAssignStmt):
        for v in stmt.values:
            _count_var_in_expr(v, target, counts)
    elif isinstance(stmt, AssignStmt):
        for t in stmt.targets:
            _count_var_in_assign_target(t, target, counts)
        for v in stmt.values:
            _count_var_in_expr(v, target, counts)
    elif isinstance(stmt, CompoundAssignStmt):
        _count_var_in_assign_target(stmt.target, target, counts)
        _count_var_in_expr(stmt.value, target, counts)
    elif isinstance(stmt, DoStmt):
        _count_var_in_stmts(stmt.body, target, counts)
    elif isinstance(stmt, WhileStmt):
        _count_var_in_expr(stmt.cond, target, counts)
        _count_var_in_stmts(stmt.body, target, counts)
    elif isinstance(stmt, RepeatStmt):
        _count_var_in_stmts(stmt.body, target, counts)
        _count_var_in_expr(stmt.cond, target, counts)
    elif isinstance(stmt, IfStmt):
        _count_var_in_expr(stmt.cond, target, counts)
        _count_var_in_stmts(stmt.then_body, target, counts)
        for br in stmt.elseifs:
            _count_var_in_expr(br.cond, target, counts)
            _count_var_in_stmts(br.body, target, counts)
        if stmt.else_body is not None:
            _count_var_in_stmts(stmt.else_body, target, counts)
    elif isinstance(stmt, NumericForStmt):
        _count_var_in_expr(stmt.start, target, counts)
        _count_var_in_expr(stmt.end, target, counts)
        if stmt.step is not None:
            _count_var_in_expr(stmt.step, target, counts)
        if stmt.var.name != target:
            _count_var_in_stmts(stmt.body, target, counts)
    elif isinstance(stmt, GenericForStmt):
        for it in stmt.iterators:
            _count_var_in_expr(it, target, counts)
        if not any(v.name == target for v in stmt.vars):
            _count_var_in_stmts(stmt.body, target, counts)
    elif isinstance(stmt, FunctionDeclStmt):
        if stmt.name_parts and stmt.name_parts[0] == target:
            counts[1] += 1
        if not any(p.name == target for p in stmt.params):
            _count_var_in_stmts(stmt.body, target, counts)
    elif isinstance(stmt, LocalFunctionDeclStmt):
        if stmt.name != target and not any(p.name == target for p in stmt.params):
            _count_var_in_stmts(stmt.body, target, counts)
    elif isinstance(stmt, ReturnStmt):
        for v in stmt.values:
            _count_var_in_expr(v, target, counts)
    elif isinstance(stmt, ExprStmt):
        _count_var_in_expr(stmt.expr, target, counts)


def _count_var_in_stmts(stmts: List[Stmt], target: str, counts: List[int]) -> None:
    for s in stmts:
        if isinstance(s, LocalAssignStmt):
            for v in s.values:
                _count_var_in_expr(v, target, counts)
            if any(n.name == target for n in s.names):
                # Shadowed by a later local in the same block
                break
            continue
        if isinstance(s, LocalFunctionDeclStmt):
            if s.name == target:
                break
        _count_var_in_stmt(s, target, counts)


def _subst_var_in_expr(expr: Expr, target: str, repl: Expr) -> Expr:
    if isinstance(expr, IdentExpr) and expr.name == target:
        return deepcopy(repl)
    if isinstance(expr, ParenExpr):
        return ParenExpr(
            expr=_subst_var_in_expr(expr.expr, target, repl), span=expr.span
        )
    if isinstance(expr, UnaryExpr):
        return UnaryExpr(
            op=expr.op,
            expr=_subst_var_in_expr(expr.expr, target, repl),
            span=expr.span,
        )
    if isinstance(expr, BinaryExpr):
        return BinaryExpr(
            op=expr.op,
            left=_subst_var_in_expr(expr.left, target, repl),
            right=_subst_var_in_expr(expr.right, target, repl),
            span=expr.span,
        )
    if isinstance(expr, IndexExpr):
        return IndexExpr(
            target=_subst_var_in_expr(expr.target, target, repl),
            index=_subst_var_in_expr(expr.index, target, repl),
            span=expr.span,
        )
    if isinstance(expr, FieldExpr):
        return FieldExpr(
            target=_subst_var_in_expr(expr.target, target, repl),
            field=expr.field,
            span=expr.span,
        )
    if isinstance(expr, CallExpr):
        return CallExpr(
            callee=_subst_var_in_expr(expr.callee, target, repl),
            args=[_subst_var_in_expr(a, target, repl) for a in expr.args],
            span=expr.span,
        )
    if isinstance(expr, MethodCallExpr):
        return MethodCallExpr(
            receiver=_subst_var_in_expr(expr.receiver, target, repl),
            method=expr.method,
            args=[_subst_var_in_expr(a, target, repl) for a in expr.args],
            span=expr.span,
        )
    if isinstance(expr, TableExpr):
        new_fields: List[TableField] = []
        for tf in expr.fields:
            if isinstance(tf, ArrayField):
                new_fields.append(
                    ArrayField(value=_subst_var_in_expr(tf.value, target, repl))
                )
            elif isinstance(tf, NamedField):
                new_fields.append(
                    NamedField(
                        key=tf.key,
                        value=_subst_var_in_expr(tf.value, target, repl),
                    )
                )
            elif isinstance(tf, ComputedField):
                new_fields.append(
                    ComputedField(
                        key=_subst_var_in_expr(tf.key, target, repl),
                        value=_subst_var_in_expr(tf.value, target, repl),
                    )
                )
        return TableExpr(fields=new_fields, span=expr.span)
    if isinstance(expr, FunctionExpr):
        if any(p.name == target for p in expr.params):
            return expr
        return FunctionExpr(
            params=expr.params,
            has_vararg=expr.has_vararg,
            return_type=expr.return_type,
            body=_subst_var_in_stmts(expr.body, target, repl),
            span=expr.span,
        )
    return expr


def _subst_var_in_assign_target(expr: Expr, target: str, repl: Expr) -> Expr:
    if isinstance(expr, FieldExpr):
        return FieldExpr(
            target=_subst_var_in_expr(expr.target, target, repl),
            field=expr.field,
            span=expr.span,
        )
    if isinstance(expr, IndexExpr):
        return IndexExpr(
            target=_subst_var_in_expr(expr.target, target, repl),
            index=_subst_var_in_expr(expr.index, target, repl),
            span=expr.span,
        )
    return expr


def _subst_var_in_stmt(stmt: Stmt, target: str, repl: Expr) -> Stmt:
    if isinstance(stmt, LocalAssignStmt):
        return LocalAssignStmt(
            names=stmt.names,
            values=[_subst_var_in_expr(v, target, repl) for v in stmt.values],
            span=stmt.span,
        )
    if isinstance(stmt, AssignStmt):
        return AssignStmt(
            targets=[
                _subst_var_in_assign_target(t, target, repl) for t in stmt.targets
            ],
            values=[_subst_var_in_expr(v, target, repl) for v in stmt.values],
            span=stmt.span,
        )
    if isinstance(stmt, CompoundAssignStmt):
        return CompoundAssignStmt(
            target=_subst_var_in_assign_target(stmt.target, target, repl),
            op=stmt.op,
            value=_subst_var_in_expr(stmt.value, target, repl),
            span=stmt.span,
        )
    if isinstance(stmt, DoStmt):
        return DoStmt(
            body=_subst_var_in_stmts(stmt.body, target, repl), span=stmt.span
        )
    if isinstance(stmt, WhileStmt):
        return WhileStmt(
            cond=_subst_var_in_expr(stmt.cond, target, repl),
            body=_subst_var_in_stmts(stmt.body, target, repl),
            span=stmt.span,
        )
    if isinstance(stmt, RepeatStmt):
        return RepeatStmt(
            body=_subst_var_in_stmts(stmt.body, target, repl),
            cond=_subst_var_in_expr(stmt.cond, target, repl),
            span=stmt.span,
        )
    if isinstance(stmt, IfStmt):
        return IfStmt(
            cond=_subst_var_in_expr(stmt.cond, target, repl),
            then_body=_subst_var_in_stmts(stmt.then_body, target, repl),
            elseifs=[
                ElseIfBranch(
                    cond=_subst_var_in_expr(br.cond, target, repl),
                    body=_subst_var_in_stmts(br.body, target, repl),
                    span=br.span,
                )
                for br in stmt.elseifs
            ],
            else_body=(
                _subst_var_in_stmts(stmt.else_body, target, repl)
                if stmt.else_body is not None
                else None
            ),
            span=stmt.span,
        )
    if isinstance(stmt, ReturnStmt):
        return ReturnStmt(
            values=[_subst_var_in_expr(v, target, repl) for v in stmt.values],
            span=stmt.span,
        )
    if isinstance(stmt, ExprStmt):
        return ExprStmt(
            expr=_subst_var_in_expr(stmt.expr, target, repl), span=stmt.span
        )
    return stmt


def _subst_var_in_stmts(stmts: List[Stmt], target: str, repl: Expr) -> List[Stmt]:
    out: List[Stmt] = []
    shadowed = False
    for s in stmts:
        if shadowed:
            out.append(s)
            continue
        if isinstance(s, LocalAssignStmt):
            new_vals = [_subst_var_in_expr(v, target, repl) for v in s.values]
            if any(n.name == target for n in s.names):
                shadowed = True
            out.append(LocalAssignStmt(names=s.names, values=new_vals, span=s.span))
            continue
        if isinstance(s, LocalFunctionDeclStmt):
            if s.name == target:
                shadowed = True
                out.append(s)
                continue
        out.append(_subst_var_in_stmt(s, target, repl))
    return out


def _collect_expr_vars(expr: Expr, vars_out: List[str]) -> None:
    if isinstance(expr, IdentExpr):
        vars_out.append(expr.name)
    elif isinstance(expr, (ParenExpr, UnaryExpr, TypeAssertionExpr)):
        _collect_expr_vars(expr.expr, vars_out)
    elif isinstance(expr, BinaryExpr):
        _collect_expr_vars(expr.left, vars_out)
        _collect_expr_vars(expr.right, vars_out)
    elif isinstance(expr, IndexExpr):
        _collect_expr_vars(expr.target, vars_out)
        _collect_expr_vars(expr.index, vars_out)
    elif isinstance(expr, FieldExpr):
        _collect_expr_vars(expr.target, vars_out)
    elif isinstance(expr, CallExpr):
        _collect_expr_vars(expr.callee, vars_out)
        for a in expr.args:
            _collect_expr_vars(a, vars_out)
    elif isinstance(expr, MethodCallExpr):
        _collect_expr_vars(expr.receiver, vars_out)
        for a in expr.args:
            _collect_expr_vars(a, vars_out)
    elif isinstance(expr, TableExpr):
        for f in expr.fields:
            if isinstance(f, (ArrayField, NamedField)):
                _collect_expr_vars(f.value, vars_out)
            elif isinstance(f, ComputedField):
                _collect_expr_vars(f.key, vars_out)
                _collect_expr_vars(f.value, vars_out)
    elif isinstance(expr, IfExpr):
        _collect_expr_vars(expr.cond, vars_out)
        _collect_expr_vars(expr.then_expr, vars_out)
        for c, e in expr.elseifs:
            _collect_expr_vars(c, vars_out)
            _collect_expr_vars(e, vars_out)
        _collect_expr_vars(expr.else_expr, vars_out)


def _is_short_literal(expr: Expr) -> bool:
    u = unwrap_paren(expr)
    if isinstance(u, (NilExpr, BoolExpr, NumberExpr)):
        return True
    if isinstance(u, StringExpr):
        return len(u.value) <= 40
    return False


def _is_single_eval_stmt(stmt: Stmt, var_name: str) -> bool:
    if isinstance(
        stmt,
        (LocalAssignStmt, AssignStmt, CompoundAssignStmt, ReturnStmt, ExprStmt),
    ):
        return True
    if isinstance(stmt, IfStmt):
        c_counts = [0, 0]
        _count_var_in_expr(stmt.cond, var_name, c_counts)
        b_counts = [0, 0]
        _count_var_in_stmts(stmt.then_body, var_name, b_counts)
        for ebr in stmt.elseifs:
            _count_var_in_expr(ebr.cond, var_name, b_counts)
            _count_var_in_stmts(ebr.body, var_name, b_counts)
        if stmt.else_body is not None:
            _count_var_in_stmts(stmt.else_body, var_name, b_counts)
        return c_counts[0] == 1 and b_counts[0] == 0 and b_counts[1] == 0
    return False


def _inline_temp_locals(stmts: List[Stmt]) -> List[Stmt]:
    stmts = _map_block_children(stmts, _inline_temp_locals)
    i = 0
    while i < len(stmts):
        cur = stmts[i]
        candidate: Optional[Tuple[str, Expr]] = None
        if (
            isinstance(cur, LocalAssignStmt)
            and len(cur.names) == 1
            and len(cur.values) == 1
        ):
            candidate = (cur.names[0].name, deepcopy(cur.values[0]))

        if candidate is not None:
            var_name, init_expr = candidate
            counts = [0, 0]
            _count_var_in_stmts(stmts[i + 1 :], var_name, counts)
            reads, writes = counts[0], counts[1]

            # 1. Short literal used 1..=3 times and never written
            if writes == 0 and 1 <= reads <= 3 and _is_short_literal(init_expr):
                tail = _subst_var_in_stmts(stmts[i + 1 :], var_name, init_expr)
                stmts = stmts[:i] + tail
                continue

            # 2. Pure expr used once in the immediately following single-eval statement
            if (
                writes == 0
                and reads == 1
                and i + 1 < len(stmts)
                and is_pure_expr(init_expr)
                and not isinstance(unwrap_paren(init_expr), (TableExpr, FunctionExpr))
                and _is_single_eval_stmt(stmts[i + 1], var_name)
            ):
                next_counts = [0, 0]
                _count_var_in_stmt(stmts[i + 1], var_name, next_counts)
                if next_counts[0] == 1 and next_counts[1] == 0:
                    # Make sure none of the vars in init_expr are written in stmts[i + 1]
                    dep_vars: List[str] = []
                    _collect_expr_vars(init_expr, dep_vars)
                    dep_written = False
                    for dv in dep_vars:
                        d_counts = [0, 0]
                        _count_var_in_stmt(stmts[i + 1], dv, d_counts)
                        if d_counts[1] > 0:
                            dep_written = True
                            break
                    if not dep_written:
                        next_stmt = _subst_var_in_stmt(
                            deepcopy(stmts[i + 1]), var_name, init_expr
                        )
                        stmts[i + 1] = next_stmt
                        stmts.pop(i)
                        continue
        i += 1
    return stmts


def _remove_unused_locals(stmts: List[Stmt]) -> List[Stmt]:
    stmts = _map_block_children(stmts, _remove_unused_locals)
    out: List[Stmt] = []
    for i, s in enumerate(stmts):
        if isinstance(s, LocalAssignStmt):
            keep_names: List[Param] = []
            keep_vals: List[Expr] = []
            changed = False
            for idx, name in enumerate(s.names):
                val = s.values[idx] if idx < len(s.values) else None
                counts = [0, 0]
                _count_var_in_stmts(stmts[i + 1 :], name.name, counts)
                is_pure_val = val is None or is_pure_expr(val)
                if counts[0] == 0 and counts[1] == 0 and is_pure_val:
                    changed = True
                    continue
                keep_names.append(deepcopy(name))
                if val is not None:
                    keep_vals.append(deepcopy(val))
            if changed:
                if keep_names:
                    out.append(
                        LocalAssignStmt(
                            names=keep_names, values=keep_vals, span=s.span
                        )
                    )
                continue
        out.append(deepcopy(s))
    return out


def _collect_fn_noncaptured_locals(stmts: List[Stmt]) -> Set[str]:
    declared: Set[str] = set()
    captured: Set[str] = set()

    def walk_stmts(body: List[Stmt], in_nested_fn: bool) -> None:
        for s in body:
            if isinstance(s, LocalAssignStmt):
                if not in_nested_fn:
                    for n in s.names:
                        declared.add(n.name)
                for v in s.values:
                    walk_expr(v, in_nested_fn)
            elif isinstance(s, AssignStmt):
                for t in s.targets:
                    walk_expr(t, in_nested_fn)
                for v in s.values:
                    walk_expr(v, in_nested_fn)
            elif isinstance(s, CompoundAssignStmt):
                walk_expr(s.target, in_nested_fn)
                walk_expr(s.value, in_nested_fn)
            elif isinstance(s, ExprStmt):
                walk_expr(s.expr, in_nested_fn)
            elif isinstance(s, ReturnStmt):
                for v in s.values:
                    walk_expr(v, in_nested_fn)
            elif isinstance(s, DoStmt):
                walk_stmts(s.body, in_nested_fn)
            elif isinstance(s, (WhileStmt, RepeatStmt)):
                walk_expr(s.cond, in_nested_fn)
                walk_stmts(s.body, in_nested_fn)
            elif isinstance(s, IfStmt):
                walk_expr(s.cond, in_nested_fn)
                walk_stmts(s.then_body, in_nested_fn)
                for br in s.elseifs:
                    walk_expr(br.cond, in_nested_fn)
                    walk_stmts(br.body, in_nested_fn)
                if s.else_body is not None:
                    walk_stmts(s.else_body, in_nested_fn)
            elif isinstance(s, NumericForStmt):
                if not in_nested_fn:
                    declared.add(s.var.name)
                walk_expr(s.start, in_nested_fn)
                walk_expr(s.end, in_nested_fn)
                if s.step is not None:
                    walk_expr(s.step, in_nested_fn)
                walk_stmts(s.body, in_nested_fn)
            elif isinstance(s, GenericForStmt):
                if not in_nested_fn:
                    for v in s.vars:
                        declared.add(v.name)
                for it in s.iterators:
                    walk_expr(it, in_nested_fn)
                walk_stmts(s.body, in_nested_fn)
            elif isinstance(s, LocalFunctionDeclStmt):
                if not in_nested_fn:
                    declared.add(s.name)
                walk_stmts(s.body, True)
            elif isinstance(s, FunctionDeclStmt):
                walk_stmts(s.body, True)

    def walk_expr(expr: Expr, in_nested_fn: bool) -> None:
        if isinstance(expr, IdentExpr):
            if in_nested_fn:
                captured.add(expr.name)
        elif isinstance(expr, (ParenExpr, UnaryExpr, TypeAssertionExpr)):
            walk_expr(expr.expr, in_nested_fn)
        elif isinstance(expr, BinaryExpr):
            walk_expr(expr.left, in_nested_fn)
            walk_expr(expr.right, in_nested_fn)
        elif isinstance(expr, FieldExpr):
            walk_expr(expr.target, in_nested_fn)
        elif isinstance(expr, IndexExpr):
            walk_expr(expr.target, in_nested_fn)
            walk_expr(expr.index, in_nested_fn)
        elif isinstance(expr, CallExpr):
            walk_expr(expr.callee, in_nested_fn)
            for a in expr.args:
                walk_expr(a, in_nested_fn)
        elif isinstance(expr, MethodCallExpr):
            walk_expr(expr.receiver, in_nested_fn)
            for a in expr.args:
                walk_expr(a, in_nested_fn)
        elif isinstance(expr, TableExpr):
            for f in expr.fields:
                if isinstance(f, (ArrayField, NamedField)):
                    walk_expr(f.value, in_nested_fn)
                elif isinstance(f, ComputedField):
                    walk_expr(f.key, in_nested_fn)
                    walk_expr(f.value, in_nested_fn)
        elif isinstance(expr, IfExpr):
            walk_expr(expr.cond, in_nested_fn)
            walk_expr(expr.then_expr, in_nested_fn)
            for c, e in expr.elseifs:
                walk_expr(c, in_nested_fn)
                walk_expr(e, in_nested_fn)
            walk_expr(expr.else_expr, in_nested_fn)
        elif isinstance(expr, FunctionExpr):
            walk_stmts(expr.body, True)

    walk_stmts(stmts, False)
    return declared.difference(captured)


def _unconditionally_overwritten_before_read(stmts: List[Stmt], var_name: str) -> bool:
    for s in stmts:
        if isinstance(s, AssignStmt):
            if any(_expr_mentions_var(v, var_name) for v in s.values):
                return False
            for t in s.targets:
                ut = unwrap_paren(t)
                if isinstance(ut, IdentExpr):
                    if ut.name == var_name:
                        return True
                elif _expr_mentions_var(t, var_name):
                    return False
        elif isinstance(s, LocalAssignStmt):
            if any(_expr_mentions_var(v, var_name) for v in s.values):
                return False
        elif isinstance(s, ExprStmt):
            if _expr_mentions_var(s.expr, var_name):
                return False
        elif isinstance(s, IfStmt):
            if _expr_mentions_var(s.cond, var_name) or any(
                _expr_mentions_var(b.cond, var_name) for b in s.elseifs
            ):
                return False
            in_then = _unconditionally_overwritten_before_read(s.then_body, var_name)
            in_elseifs = all(
                _unconditionally_overwritten_before_read(b.body, var_name)
                for b in s.elseifs
            )
            in_else = s.else_body is not None and _unconditionally_overwritten_before_read(
                s.else_body, var_name
            )
            if in_then and in_elseifs and in_else:
                return True
            counts = [0, 0]
            _count_var_in_stmt(s, var_name, counts)
            if counts[0] > 0:
                return False
        else:
            return False
    return False


def _stmt_has_call_in_eval(stmt: Stmt) -> bool:
    def expr_has_call(e: Expr) -> bool:
        if isinstance(e, (CallExpr, MethodCallExpr)):
            return True
        if isinstance(e, (ParenExpr, UnaryExpr)):
            return expr_has_call(e.expr)
        if isinstance(e, BinaryExpr):
            return expr_has_call(e.left) or expr_has_call(e.right)
        if isinstance(e, IndexExpr):
            return expr_has_call(e.target) or expr_has_call(e.index)
        if isinstance(e, FieldExpr):
            return expr_has_call(e.target)
        if isinstance(e, TableExpr):
            for f in e.fields:
                if isinstance(f, (ArrayField, NamedField)):
                    if expr_has_call(f.value):
                        return True
                elif isinstance(f, ComputedField):
                    if expr_has_call(f.key) or expr_has_call(f.value):
                        return True
            return False
        return False

    if isinstance(stmt, LocalAssignStmt):
        return any(expr_has_call(v) for v in stmt.values)
    if isinstance(stmt, AssignStmt):
        return any(expr_has_call(t) for t in stmt.targets) or any(
            expr_has_call(v) for v in stmt.values
        )
    if isinstance(stmt, CompoundAssignStmt):
        return expr_has_call(stmt.target) or expr_has_call(stmt.value)
    if isinstance(stmt, ReturnStmt):
        return any(expr_has_call(v) for v in stmt.values)
    if isinstance(stmt, ExprStmt):
        return expr_has_call(stmt.expr)
    if isinstance(stmt, IfStmt):
        return expr_has_call(stmt.cond)
    return True


def _inline_and_dce_assigns(stmts: List[Stmt]) -> List[Stmt]:
    def map_expr_bodies_in_stmts(
        block: List[Stmt], f: Callable[[List[Stmt]], List[Stmt]]
    ) -> List[Stmt]:
        out: List[Stmt] = []
        for s in block:
            if isinstance(s, LocalAssignStmt):
                out.append(
                    LocalAssignStmt(
                        names=s.names,
                        values=[_map_expr_fn_bodies(e, f) for e in s.values],
                        span=s.span,
                    )
                )
            elif isinstance(s, AssignStmt):
                out.append(
                    AssignStmt(
                        targets=s.targets,
                        values=[_map_expr_fn_bodies(e, f) for e in s.values],
                        span=s.span,
                    )
                )
            elif isinstance(s, ExprStmt):
                out.append(
                    ExprStmt(expr=_map_expr_fn_bodies(s.expr, f), span=s.span)
                )
            elif isinstance(s, ReturnStmt):
                out.append(
                    ReturnStmt(
                        values=[_map_expr_fn_bodies(e, f) for e in s.values],
                        span=s.span,
                    )
                )
            elif isinstance(s, DoStmt):
                out.append(
                    DoStmt(body=map_expr_bodies_in_stmts(s.body, f), span=s.span)
                )
            elif isinstance(s, WhileStmt):
                out.append(
                    WhileStmt(
                        cond=_map_expr_fn_bodies(s.cond, f),
                        body=map_expr_bodies_in_stmts(s.body, f),
                        span=s.span,
                    )
                )
            elif isinstance(s, RepeatStmt):
                out.append(
                    RepeatStmt(
                        body=map_expr_bodies_in_stmts(s.body, f),
                        cond=_map_expr_fn_bodies(s.cond, f),
                        span=s.span,
                    )
                )
            elif isinstance(s, IfStmt):
                out.append(
                    IfStmt(
                        cond=_map_expr_fn_bodies(s.cond, f),
                        then_body=map_expr_bodies_in_stmts(s.then_body, f),
                        elseifs=[
                            ElseIfBranch(
                                cond=_map_expr_fn_bodies(br.cond, f),
                                body=map_expr_bodies_in_stmts(br.body, f),
                                span=br.span,
                            )
                            for br in s.elseifs
                        ],
                        else_body=(
                            map_expr_bodies_in_stmts(s.else_body, f)
                            if s.else_body is not None
                            else None
                        ),
                        span=s.span,
                    )
                )
            elif isinstance(s, NumericForStmt):
                out.append(
                    NumericForStmt(
                        var=s.var,
                        start=_map_expr_fn_bodies(s.start, f),
                        end=_map_expr_fn_bodies(s.end, f),
                        step=(
                            _map_expr_fn_bodies(s.step, f)
                            if s.step is not None
                            else None
                        ),
                        body=map_expr_bodies_in_stmts(s.body, f),
                        span=s.span,
                    )
                )
            elif isinstance(s, GenericForStmt):
                out.append(
                    GenericForStmt(
                        vars=s.vars,
                        iterators=[_map_expr_fn_bodies(e, f) for e in s.iterators],
                        body=map_expr_bodies_in_stmts(s.body, f),
                        span=s.span,
                    )
                )
            elif isinstance(s, LocalFunctionDeclStmt):
                out.append(
                    LocalFunctionDeclStmt(
                        name=s.name,
                        params=s.params,
                        has_vararg=s.has_vararg,
                        return_type=s.return_type,
                        body=f(s.body),
                        attributes=s.attributes,
                        span=s.span,
                    )
                )
            elif isinstance(s, FunctionDeclStmt):
                out.append(
                    FunctionDeclStmt(
                        name_parts=s.name_parts,
                        method_name=s.method_name,
                        params=s.params,
                        has_vararg=s.has_vararg,
                        return_type=s.return_type,
                        body=f(s.body),
                        attributes=s.attributes,
                        span=s.span,
                    )
                )
            else:
                out.append(s)
        return out

    def count_var_in_fn_scope(
        block: List[Stmt], target: str, counts: List[int]
    ) -> None:
        for idx, s in enumerate(block):
            if isinstance(s, LocalAssignStmt):
                if any(n.name == target for n in s.names):
                    _count_var_in_stmts(block[idx + 1 :], target, counts)
                    return
            if isinstance(s, LocalFunctionDeclStmt):
                if s.name == target:
                    _count_var_in_stmts(block[idx + 1 :], target, counts)
                    return
            if isinstance(s, DoStmt):
                count_var_in_fn_scope(s.body, target, counts)
            elif isinstance(s, (WhileStmt, RepeatStmt)):
                count_var_in_fn_scope(s.body, target, counts)
            elif isinstance(s, IfStmt):
                count_var_in_fn_scope(s.then_body, target, counts)
                for br in s.elseifs:
                    count_var_in_fn_scope(br.body, target, counts)
                if s.else_body is not None:
                    count_var_in_fn_scope(s.else_body, target, counts)
            elif isinstance(s, NumericForStmt):
                if s.var.name == target:
                    _count_var_in_stmts(s.body, target, counts)
                else:
                    count_var_in_fn_scope(s.body, target, counts)
            elif isinstance(s, GenericForStmt):
                if any(v.name == target for v in s.vars):
                    _count_var_in_stmts(s.body, target, counts)
                else:
                    count_var_in_fn_scope(s.body, target, counts)

    def compute_live_in_ast(
        block: List[Stmt],
        live_after: Set[str],
        loop_head: Set[str],
        loop_exit: Set[str],
    ) -> Set[str]:
        live: Set[str] = set(live_after)
        for s in reversed(block):
            if isinstance(s, ReturnStmt):
                live.clear()
                for v in s.values:
                    vs: List[str] = []
                    _collect_expr_vars(v, vs)
                    live.update(vs)
            elif isinstance(s, BreakStmt):
                live = set(loop_exit)
            elif isinstance(s, ContinueStmt):
                live = set(loop_head)
            elif isinstance(s, AssignStmt):
                for t in s.targets:
                    ut = unwrap_paren(t)
                    if isinstance(ut, IdentExpr):
                        live.discard(ut.name)
                    else:
                        vs = []
                        _collect_expr_vars(t, vs)
                        live.update(vs)
                for v in s.values:
                    vs = []
                    _collect_expr_vars(v, vs)
                    live.update(vs)
            elif isinstance(s, LocalAssignStmt):
                for n in s.names:
                    live.discard(n.name)
                for v in s.values:
                    vs = []
                    _collect_expr_vars(v, vs)
                    live.update(vs)
            elif isinstance(s, DoStmt):
                live = compute_live_in_ast(s.body, live, loop_head, loop_exit)
            elif isinstance(s, IfStmt):
                out_live = compute_live_in_ast(s.then_body, live, loop_head, loop_exit)
                for br in s.elseifs:
                    out_live.update(
                        compute_live_in_ast(br.body, live, loop_head, loop_exit)
                    )
                    cv: List[str] = []
                    _collect_expr_vars(br.cond, cv)
                    out_live.update(cv)
                if s.else_body is not None:
                    out_live.update(
                        compute_live_in_ast(s.else_body, live, loop_head, loop_exit)
                    )
                else:
                    out_live.update(live)
                cv = []
                _collect_expr_vars(s.cond, cv)
                out_live.update(cv)
                live = out_live
            elif isinstance(s, WhileStmt):
                exit_set = live
                cv = []
                _collect_expr_vars(s.cond, cv)
                head: Set[str] = set(exit_set)
                head.update(cv)
                while True:
                    body_in = compute_live_in_ast(s.body, head, head, exit_set)
                    next_head = set(exit_set)
                    next_head.update(cv)
                    next_head.update(body_in)
                    if next_head == head:
                        break
                    head = next_head
                live = head
            elif isinstance(s, RepeatStmt):
                exit_set = live
                cv = []
                _collect_expr_vars(s.cond, cv)
                cond_in: Set[str] = set(exit_set)
                cond_in.update(cv)
                head = set(cond_in)
                while True:
                    body_in = compute_live_in_ast(s.body, cond_in, cond_in, exit_set)
                    next_head = set(cond_in)
                    next_head.update(body_in)
                    if next_head == head:
                        break
                    head = next_head
                live = head
            elif isinstance(s, NumericForStmt):
                exit_set = live
                head = set(exit_set)
                while True:
                    body_in = compute_live_in_ast(s.body, head, head, exit_set)
                    body_in.discard(s.var.name)
                    next_head = set(exit_set)
                    next_head.update(body_in)
                    if next_head == head:
                        break
                    head = next_head
                for e in (s.start, s.end):
                    vs = []
                    _collect_expr_vars(e, vs)
                    head.update(vs)
                if s.step is not None:
                    vs = []
                    _collect_expr_vars(s.step, vs)
                    head.update(vs)
                live = head
            elif isinstance(s, GenericForStmt):
                exit_set = live
                head = set(exit_set)
                while True:
                    body_in = compute_live_in_ast(s.body, head, head, exit_set)
                    for v in s.vars:
                        body_in.discard(v.name)
                    next_head = set(exit_set)
                    next_head.update(body_in)
                    if next_head == head:
                        break
                    head = next_head
                for it in s.iterators:
                    vs = []
                    _collect_expr_vars(it, vs)
                    head.update(vs)
                live = head
            else:
                if isinstance(s, ExprStmt):
                    vs = []
                    _collect_expr_vars(s.expr, vs)
                    live.update(vs)
                elif isinstance(s, CompoundAssignStmt):
                    vs = []
                    _collect_expr_vars(s.target, vs)
                    _collect_expr_vars(s.value, vs)
                    live.update(vs)
                elif isinstance(s, LocalFunctionDeclStmt):
                    live.discard(s.name)
        return live

    def process_block(
        block: List[Stmt],
        fn_locals: Set[str],
        fn_root: List[Stmt],
        live_after_block: Set[str],
        loop_head: Set[str],
        loop_exit: Set[str],
        changed: List[bool],
    ) -> List[Stmt]:
        i = 0
        while i < len(block):
            live_after_i = compute_live_in_ast(
                block[i + 1 :], live_after_block, loop_head, loop_exit
            )
            cur = block[i]
            if isinstance(cur, DoStmt):
                block[i] = DoStmt(
                    body=process_block(
                        cur.body,
                        fn_locals,
                        fn_root,
                        live_after_i,
                        loop_head,
                        loop_exit,
                        changed,
                    ),
                    span=cur.span,
                )
                i += 1
                continue
            if isinstance(cur, IfStmt):
                block[i] = IfStmt(
                    cond=cur.cond,
                    then_body=process_block(
                        cur.then_body,
                        fn_locals,
                        fn_root,
                        live_after_i,
                        loop_head,
                        loop_exit,
                        changed,
                    ),
                    elseifs=[
                        ElseIfBranch(
                            cond=br.cond,
                            body=process_block(
                                br.body,
                                fn_locals,
                                fn_root,
                                live_after_i,
                                loop_head,
                                loop_exit,
                                changed,
                            ),
                            span=br.span,
                        )
                        for br in cur.elseifs
                    ],
                    else_body=(
                        process_block(
                            cur.else_body,
                            fn_locals,
                            fn_root,
                            live_after_i,
                            loop_head,
                            loop_exit,
                            changed,
                        )
                        if cur.else_body is not None
                        else None
                    ),
                    span=cur.span,
                )
                i += 1
                continue
            if isinstance(cur, WhileStmt):
                wh: Set[str] = set(live_after_i)
                cv: List[str] = []
                _collect_expr_vars(cur.cond, cv)
                wh.update(cv)
                while True:
                    bi = compute_live_in_ast(cur.body, wh, wh, live_after_i)
                    nh = set(live_after_i)
                    nh.update(cv)
                    nh.update(bi)
                    if nh == wh:
                        break
                    wh = nh
                block[i] = WhileStmt(
                    cond=cur.cond,
                    body=process_block(
                        cur.body,
                        fn_locals,
                        fn_root,
                        wh,
                        wh,
                        live_after_i,
                        changed,
                    ),
                    span=cur.span,
                )
                i += 1
                continue
            if isinstance(cur, RepeatStmt):
                rc: Set[str] = set(live_after_i)
                cv = []
                _collect_expr_vars(cur.cond, cv)
                rc.update(cv)
                block[i] = RepeatStmt(
                    body=process_block(
                        cur.body,
                        fn_locals,
                        fn_root,
                        rc,
                        rc,
                        live_after_i,
                        changed,
                    ),
                    cond=cur.cond,
                    span=cur.span,
                )
                i += 1
                continue
            if isinstance(cur, NumericForStmt):
                fh: Set[str] = set(live_after_i)
                while True:
                    bi = compute_live_in_ast(cur.body, fh, fh, live_after_i)
                    bi.discard(cur.var.name)
                    nh = set(live_after_i)
                    nh.update(bi)
                    if nh == fh:
                        break
                    fh = nh
                block[i] = NumericForStmt(
                    var=cur.var,
                    start=cur.start,
                    end=cur.end,
                    step=cur.step,
                    body=process_block(
                        cur.body,
                        fn_locals,
                        fn_root,
                        fh,
                        fh,
                        live_after_i,
                        changed,
                    ),
                    span=cur.span,
                )
                i += 1
                continue
            if isinstance(cur, GenericForStmt):
                fh = set(live_after_i)
                while True:
                    bi = compute_live_in_ast(cur.body, fh, fh, live_after_i)
                    for v in cur.vars:
                        bi.discard(v.name)
                    nh = set(live_after_i)
                    nh.update(bi)
                    if nh == fh:
                        break
                    fh = nh
                block[i] = GenericForStmt(
                    vars=cur.vars,
                    iterators=cur.iterators,
                    body=process_block(
                        cur.body,
                        fn_locals,
                        fn_root,
                        fh,
                        fh,
                        live_after_i,
                        changed,
                    ),
                    span=cur.span,
                )
                i += 1
                continue

            # Candidate: single Assign or LocalAssign to a non-captured local
            cand_kind: Optional[str] = None  # "assign" or "local"
            var_name = ""
            init_expr: Optional[Expr] = None
            span = cur.span
            if (
                isinstance(cur, AssignStmt)
                and len(cur.targets) == 1
                and len(cur.values) == 1
            ):
                ut = unwrap_paren(cur.targets[0])
                if isinstance(ut, IdentExpr) and ut.name in fn_locals:
                    cand_kind = "assign"
                    var_name = ut.name
                    init_expr = deepcopy(cur.values[0])
            elif (
                isinstance(cur, LocalAssignStmt)
                and len(cur.names) == 1
                and len(cur.values) == 1
            ):
                if cur.names[0].name in fn_locals:
                    cand_kind = "local"
                    var_name = cur.names[0].name
                    init_expr = deepcopy(cur.values[0])

            if cand_kind is not None and init_expr is not None:
                total_counts = [0, 0]
                count_var_in_fn_scope(fn_root, var_name, total_counts)
                total_r, total_w = total_counts[0], total_counts[1]
                dead_after = var_name not in live_after_i

                if dead_after:
                    if is_pure_expr(init_expr):
                        if cand_kind == "assign":
                            block.pop(i)
                            changed[0] = True
                            continue
                        else:
                            if total_r == 0 and total_w == 0:
                                block.pop(i)
                            else:
                                block[i] = LocalAssignStmt(
                                    names=[Param(name=var_name, type_ann=None, span=span)],
                                    values=[],
                                    span=span,
                                )
                            changed[0] = True
                            continue
                    if isinstance(unwrap_paren(init_expr), (CallExpr, MethodCallExpr)):
                        if cand_kind == "assign":
                            block[i] = ExprStmt(expr=init_expr, span=span)
                            changed[0] = True
                            i += 1
                            continue
                        elif cand_kind == "local" and total_r == 0 and total_w == 0:
                            block[i] = ExprStmt(expr=init_expr, span=span)
                            changed[0] = True
                            i += 1
                            continue

                is_pure = is_pure_expr(init_expr)
                is_call = isinstance(unwrap_paren(init_expr), (CallExpr, MethodCallExpr))
                if (is_pure or is_call) and not isinstance(
                    unwrap_paren(init_expr), (TableExpr, FunctionExpr)
                ):
                    dep_vars: List[str] = []
                    _collect_expr_vars(init_expr, dep_vars)
                    max_k = min(i + 7, len(block))
                    use_idx: Optional[int] = None
                    safe = True
                    for k in range(i + 1, max_k):
                        k_counts = [0, 0]
                        _count_var_in_stmt(block[k], var_name, k_counts)
                        kr, kw = k_counts[0], k_counts[1]
                        if kr > 0:
                            if (
                                kr == 1
                                and kw == 0
                                and use_idx is None
                                and _is_single_eval_stmt(block[k], var_name)
                                and (not is_call or not _stmt_has_call_in_eval(block[k]))
                            ):
                                dep_written = False
                                for dv in dep_vars:
                                    d_counts = [0, 0]
                                    _count_var_in_stmt(block[k], dv, d_counts)
                                    if d_counts[1] > 0:
                                        dep_written = True
                                        break
                                if not dep_written:
                                    use_idx = k
                                else:
                                    safe = False
                            else:
                                safe = False
                            break
                        if (
                            kw > 0
                            or not isinstance(block[k], (AssignStmt, LocalAssignStmt))
                            or (is_call and _stmt_has_call_in_eval(block[k]))
                        ):
                            safe = False
                            break
                        dep_written = False
                        for dv in dep_vars:
                            d_counts = [0, 0]
                            _count_var_in_stmt(block[k], dv, d_counts)
                            if d_counts[1] > 0:
                                dep_written = True
                                break
                        if dep_written:
                            safe = False
                            break

                    if safe and use_idx is not None:
                        uk = use_idx
                        live_after_uk = compute_live_in_ast(
                            block[uk + 1 :], live_after_block, loop_head, loop_exit
                        )
                        dead_after_uk = var_name not in live_after_uk
                        if dead_after_uk:
                            next_stmt = _subst_var_in_stmt(
                                deepcopy(block[uk]), var_name, init_expr
                            )
                            block[uk] = next_stmt
                            if cand_kind == "assign":
                                block.pop(i)
                            else:
                                if total_r == 1 and total_w == 0:
                                    block.pop(i)
                                else:
                                    block[i] = LocalAssignStmt(
                                        names=[
                                            Param(name=var_name, type_ann=None, span=span)
                                        ],
                                        values=[],
                                        span=span,
                                    )
                            changed[0] = True
                            continue
            i += 1
        return block

    def process_fn_scope(fn_stmts: List[Stmt]) -> List[Stmt]:
        # First recurse into nested functions
        fn_stmts = map_expr_bodies_in_stmts(fn_stmts, process_fn_scope)
        fn_locals = _collect_fn_noncaptured_locals(fn_stmts)
        changed = [True]
        while changed[0]:
            changed[0] = False
            snapshot = deepcopy(fn_stmts)
            empty: Set[str] = set()
            fn_stmts = process_block(
                fn_stmts, fn_locals, snapshot, empty, empty, empty, changed
            )
        return fn_stmts

    return process_fn_scope(stmts)


def _match_coroutine_wrap_iife(expr: Expr) -> Optional[List[str]]:
    u = unwrap_paren(expr)
    if not isinstance(u, CallExpr):
        return None
    if len(u.args) < 2:
        return None
    last_arg = unwrap_paren(u.args[-1])
    if not isinstance(last_arg, IdentExpr) or last_arg.name != "coroutine":
        return None
    callee = unwrap_paren(u.callee)
    if not isinstance(callee, FunctionExpr) or len(callee.body) != 1:
        return None
    ret = callee.body[0]
    if not isinstance(ret, ReturnStmt) or len(ret.values) != 1:
        return None
    wrap_call = unwrap_paren(ret.values[0])
    if not isinstance(wrap_call, CallExpr) or len(wrap_call.args) != 1:
        return None
    wrap_callee = unwrap_paren(wrap_call.callee)
    if not isinstance(wrap_callee, FieldExpr) or wrap_callee.field != "wrap":
        return None
    inner_fn = unwrap_paren(wrap_call.args[0])
    if not isinstance(inner_fn, FunctionExpr):
        return None
    if len(inner_fn.body) != 1 or not isinstance(inner_fn.body[0], GenericForStmt):
        return None
    iter_var_names: List[str] = []
    for a in u.args[:-1]:
        ua = unwrap_paren(a)
        if isinstance(ua, IdentExpr):
            iter_var_names.append(ua.name)
        else:
            return None
    return iter_var_names


def _recover_coroutine_for_loops(stmts: List[Stmt]) -> List[Stmt]:
    stmts = _map_block_children(stmts, _recover_coroutine_for_loops)
    i = 0
    while i + 2 < len(stmts):
        iter_init: Optional[Tuple[List[str], Expr]] = None
        s0 = stmts[i]
        if isinstance(s0, LocalAssignStmt) and len(s0.values) == 1 and s0.names:
            iter_init = ([n.name for n in s0.names], deepcopy(s0.values[0]))
        elif (
            isinstance(s0, AssignStmt)
            and len(s0.values) == 1
            and s0.targets
            and all(isinstance(unwrap_paren(t), IdentExpr) for t in s0.targets)
        ):
            iter_init = (
                [unwrap_paren(t).name for t in s0.targets],  # type: ignore[union-attr]
                deepcopy(s0.values[0]),
            )

        wrap_def: Optional[Tuple[str, List[str]]] = None
        s1 = stmts[i + 1]
        if isinstance(s1, LocalAssignStmt) and len(s1.names) == 1 and len(s1.values) == 1:
            ivars = _match_coroutine_wrap_iife(s1.values[0])
            if ivars is not None:
                wrap_def = (s1.names[0].name, ivars)

        if iter_init is not None and wrap_def is not None:
            init_names, iter_expr = iter_init
            wrap_var, passed_ivars = wrap_def
            if init_names == passed_ivars:
                s2 = stmts[i + 2]
                if isinstance(s2, WhileStmt):
                    c2 = unwrap_paren(s2.cond)
                    if isinstance(c2, BoolExpr) and c2.value and len(s2.body) >= 2:
                        loop_vars: Optional[List[Param]] = None
                        b0 = s2.body[0]

                        def _is_wrap_call(e: Expr) -> bool:
                            ue = unwrap_paren(e)
                            if not isinstance(ue, CallExpr) or ue.args:
                                return False
                            uc = unwrap_paren(ue.callee)
                            return isinstance(uc, IdentExpr) and uc.name == wrap_var

                        if (
                            isinstance(b0, AssignStmt)
                            and len(b0.values) == 1
                            and b0.targets
                            and _is_wrap_call(b0.values[0])
                        ):
                            tmp_vars: List[Param] = []
                            all_ident = True
                            for t in b0.targets:
                                ut = unwrap_paren(t)
                                if isinstance(ut, IdentExpr):
                                    tmp_vars.append(
                                        Param(name=ut.name, type_ann=None, span=ut.span)
                                    )
                                else:
                                    all_ident = False
                                    break
                            if all_ident:
                                loop_vars = tmp_vars
                        elif (
                            isinstance(b0, LocalAssignStmt)
                            and len(b0.values) == 1
                            and b0.names
                            and _is_wrap_call(b0.values[0])
                        ):
                            loop_vars = deepcopy(b0.names)

                        if loop_vars is not None and loop_vars:
                            first_var = loop_vars[0].name
                            b1 = s2.body[1]
                            is_nil_break = False
                            if (
                                isinstance(b1, IfStmt)
                                and not b1.elseifs
                                and b1.else_body is None
                                and len(b1.then_body) == 1
                                and isinstance(b1.then_body[0], BreakStmt)
                            ):
                                uc = unwrap_paren(b1.cond)
                                if isinstance(uc, BinaryExpr) and uc.op == "==":
                                    ul = unwrap_paren(uc.left)
                                    ur = unwrap_paren(uc.right)
                                    if (
                                        isinstance(ul, IdentExpr)
                                        and ul.name == first_var
                                        and isinstance(ur, NilExpr)
                                    ) or (
                                        isinstance(ur, IdentExpr)
                                        and ur.name == first_var
                                        and isinstance(ul, NilExpr)
                                    ):
                                        is_nil_break = True

                            if is_nil_break:
                                w_counts = [0, 0]
                                _count_var_in_stmts(stmts[i + 3 :], wrap_var, w_counts)
                                if w_counts[0] == 0:
                                    gfor = GenericForStmt(
                                        vars=loop_vars,
                                        iterators=[iter_expr],
                                        body=list(s2.body[2:]),
                                        span=s2.span,
                                    )
                                    stmts[i : i + 3] = [gfor]
                                    i += 1
                                    continue
        i += 1
    return stmts


def _has_top_level_break(stmts: List[Stmt]) -> bool:
    for s in stmts:
        if isinstance(s, BreakStmt):
            return True
        if isinstance(s, DoStmt):
            if _has_top_level_break(s.body):
                return True
        elif isinstance(s, IfStmt):
            if (
                _has_top_level_break(s.then_body)
                or any(_has_top_level_break(b.body) for b in s.elseifs)
                or (s.else_body is not None and _has_top_level_break(s.else_body))
            ):
                return True
    return False


def _recover_repeat_until(stmts: List[Stmt]) -> List[Stmt]:
    stmts = _map_block_children(stmts, _recover_repeat_until)
    out: List[Stmt] = []
    for s in stmts:
        if isinstance(s, WhileStmt):
            body = list(s.body)
            cond = s.cond
            span = s.span
            uc = unwrap_paren(cond)
            if isinstance(uc, BoolExpr) and uc.value and len(body) >= 2:
                n = len(body)
                if isinstance(body[n - 1], BreakStmt):
                    prev = body[n - 2]
                    if (
                        isinstance(prev, IfStmt)
                        and not prev.elseifs
                        and prev.else_body is None
                    ):
                        if len(prev.then_body) == 1 and isinstance(
                            prev.then_body[0], ContinueStmt
                        ):
                            u_ifc = unwrap_paren(prev.cond)
                            if (
                                isinstance(u_ifc, UnaryExpr)
                                and u_ifc.op == "not"
                                and not _has_top_level_break(body[: n - 2])
                            ):
                                until_cond = deepcopy(u_ifc.expr)
                                out.append(
                                    RepeatStmt(
                                        body=body[: n - 2],
                                        cond=until_cond,
                                        span=span,
                                    )
                                )
                                continue
                        elif (
                            prev.then_body
                            and isinstance(prev.then_body[-1], ContinueStmt)
                            and not _has_top_level_break(prev.then_body)
                        ):
                            inner = deepcopy(prev.then_body[:-1])
                            u_ifc = unwrap_paren(prev.cond)
                            if isinstance(u_ifc, UnaryExpr) and u_ifc.op == "not":
                                break_cond: Expr = deepcopy(u_ifc.expr)
                            else:
                                break_cond = UnaryExpr(
                                    op="not",
                                    expr=deepcopy(u_ifc),
                                    span=span,
                                )
                            guard = IfStmt(
                                cond=break_cond,
                                then_body=[BreakStmt(span=span)],
                                elseifs=[],
                                else_body=None,
                                span=span,
                            )
                            body = body[: n - 2]
                            body.append(guard)
                            body.extend(inner)
            if body:
                b0 = body[0]
                if (
                    isinstance(b0, IfStmt)
                    and not b0.elseifs
                    and b0.else_body is None
                    and len(b0.then_body) == 1
                    and isinstance(b0.then_body[0], BreakStmt)
                ):
                    u_ifc = unwrap_paren(b0.cond)
                    if isinstance(u_ifc, UnaryExpr) and u_ifc.op == "not":
                        while_cond: Expr = deepcopy(u_ifc.expr)
                    else:
                        while_cond = UnaryExpr(
                            op="not",
                            expr=deepcopy(u_ifc),
                            span=span,
                        )
                    body.pop(0)
                    out.append(WhileStmt(cond=while_cond, body=body, span=span))
                    continue
            out.append(WhileStmt(cond=cond, body=body, span=span))
        else:
            out.append(s)
    return out
