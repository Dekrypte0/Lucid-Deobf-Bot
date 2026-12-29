"""AST simplification, constant/opaque-predicate folding, and algebraic cleanup (port of src/simplify.rs)."""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Set, Tuple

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
    LocalAssignStmt,
    LocalFunctionDeclStmt,
    MethodCallExpr,
    NamedField,
    NilExpr,
    NumberExpr,
    NumericForStmt,
    ParenExpr,
    RepeatStmt,
    ReturnStmt,
    Stmt,
    StringExpr,
    TableExpr,
    TableField,
    TypeAssertionExpr,
    UnaryExpr,
    WhileStmt,
    dummy_span,
)
from .eval import ConstBool, ConstNil, ConstNum, ConstStr, ConstVal


def _left_assoc_prec(op: str) -> Optional[int]:
    if op == "or":
        return 1
    if op == "and":
        return 2
    if op in ("<", ">", "<=", ">=", "~=", "=="):
        return 3
    if op in ("+", "-"):
        return 9
    if op in ("*", "/", "//", "%"):
        return 10
    return None


def fix_left_assoc_stmts(stmts: List[Stmt]) -> List[Stmt]:
    return [_fix_left_assoc_stmt(s) for s in stmts]


def _fix_left_assoc_stmt(stmt: Stmt) -> Stmt:
    if isinstance(stmt, LocalAssignStmt):
        return LocalAssignStmt(
            names=stmt.names,
            values=[_fix_left_assoc_expr(e) for e in stmt.values],
            span=stmt.span,
        )
    if isinstance(stmt, AssignStmt):
        return AssignStmt(
            targets=[_fix_left_assoc_expr(e) for e in stmt.targets],
            values=[_fix_left_assoc_expr(e) for e in stmt.values],
            span=stmt.span,
        )
    if isinstance(stmt, CompoundAssignStmt):
        return CompoundAssignStmt(
            target=_fix_left_assoc_expr(stmt.target),
            op=stmt.op,
            value=_fix_left_assoc_expr(stmt.value),
            span=stmt.span,
        )
    if isinstance(stmt, DoStmt):
        return DoStmt(body=fix_left_assoc_stmts(stmt.body), span=stmt.span)
    if isinstance(stmt, WhileStmt):
        return WhileStmt(
            cond=_fix_left_assoc_expr(stmt.cond),
            body=fix_left_assoc_stmts(stmt.body),
            span=stmt.span,
        )
    if isinstance(stmt, RepeatStmt):
        return RepeatStmt(
            body=fix_left_assoc_stmts(stmt.body),
            cond=_fix_left_assoc_expr(stmt.cond),
            span=stmt.span,
        )
    if isinstance(stmt, IfStmt):
        return IfStmt(
            cond=_fix_left_assoc_expr(stmt.cond),
            then_body=fix_left_assoc_stmts(stmt.then_body),
            elseifs=[
                ElseIfBranch(
                    cond=_fix_left_assoc_expr(br.cond),
                    body=fix_left_assoc_stmts(br.body),
                    span=br.span,
                )
                for br in stmt.elseifs
            ],
            else_body=fix_left_assoc_stmts(stmt.else_body) if stmt.else_body is not None else None,
            span=stmt.span,
        )
    if isinstance(stmt, NumericForStmt):
        return NumericForStmt(
            var=stmt.var,
            start=_fix_left_assoc_expr(stmt.start),
            end=_fix_left_assoc_expr(stmt.end),
            step=_fix_left_assoc_expr(stmt.step) if stmt.step is not None else None,
            body=fix_left_assoc_stmts(stmt.body),
            span=stmt.span,
        )
    if isinstance(stmt, GenericForStmt):
        return GenericForStmt(
            vars=stmt.vars,
            iterators=[_fix_left_assoc_expr(e) for e in stmt.iterators],
            body=fix_left_assoc_stmts(stmt.body),
            span=stmt.span,
        )
    if isinstance(stmt, FunctionDeclStmt):
        return FunctionDeclStmt(
            name_parts=stmt.name_parts,
            method_name=stmt.method_name,
            params=stmt.params,
            has_vararg=stmt.has_vararg,
            return_type=stmt.return_type,
            body=fix_left_assoc_stmts(stmt.body),
            attributes=stmt.attributes,
            span=stmt.span,
        )
    if isinstance(stmt, LocalFunctionDeclStmt):
        return LocalFunctionDeclStmt(
            name=stmt.name,
            params=stmt.params,
            has_vararg=stmt.has_vararg,
            return_type=stmt.return_type,
            body=fix_left_assoc_stmts(stmt.body),
            attributes=stmt.attributes,
            span=stmt.span,
        )
    if isinstance(stmt, ReturnStmt):
        return ReturnStmt(values=[_fix_left_assoc_expr(e) for e in stmt.values], span=stmt.span)
    if isinstance(stmt, ExprStmt):
        return ExprStmt(expr=_fix_left_assoc_expr(stmt.expr), span=stmt.span)
    return stmt


def _fix_left_assoc_expr(expr: Expr) -> Expr:
    if isinstance(expr, BinaryExpr):
        p = _left_assoc_prec(expr.op)
        if p is not None:
            operands = [_fix_left_assoc_expr(expr.left)]
            ops = [expr.op]
            cur: Expr = expr.right
            while isinstance(cur, BinaryExpr) and _left_assoc_prec(cur.op) == p:
                operands.append(_fix_left_assoc_expr(cur.left))
                ops.append(cur.op)
                cur = cur.right
            operands.append(_fix_left_assoc_expr(cur))
            acc = operands[0]
            for bin_op, rhs in zip(ops, operands[1:]):
                acc = BinaryExpr(op=bin_op, left=acc, right=rhs, span=expr.span)
            return acc
        return BinaryExpr(
            op=expr.op,
            left=_fix_left_assoc_expr(expr.left),
            right=_fix_left_assoc_expr(expr.right),
            span=expr.span,
        )
    if isinstance(expr, ParenExpr):
        return ParenExpr(expr=_fix_left_assoc_expr(expr.expr), span=expr.span)
    if isinstance(expr, UnaryExpr):
        return UnaryExpr(op=expr.op, expr=_fix_left_assoc_expr(expr.expr), span=expr.span)
    if isinstance(expr, IndexExpr):
        return IndexExpr(
            target=_fix_left_assoc_expr(expr.target),
            index=_fix_left_assoc_expr(expr.index),
            span=expr.span,
        )
    if isinstance(expr, FieldExpr):
        return FieldExpr(target=_fix_left_assoc_expr(expr.target), field=expr.field, span=expr.span)
    if isinstance(expr, CallExpr):
        return CallExpr(
            callee=_fix_left_assoc_expr(expr.callee),
            args=[_fix_left_assoc_expr(a) for a in expr.args],
            span=expr.span,
        )
    if isinstance(expr, MethodCallExpr):
        return MethodCallExpr(
            receiver=_fix_left_assoc_expr(expr.receiver),
            method=expr.method,
            args=[_fix_left_assoc_expr(a) for a in expr.args],
            span=expr.span,
        )
    if isinstance(expr, TableExpr):
        fields: List[TableField] = []
        for f in expr.fields:
            if isinstance(f, ArrayField):
                fields.append(ArrayField(value=_fix_left_assoc_expr(f.value)))
            elif isinstance(f, NamedField):
                fields.append(NamedField(key=f.key, value=_fix_left_assoc_expr(f.value)))
            elif isinstance(f, ComputedField):
                fields.append(
                    ComputedField(key=_fix_left_assoc_expr(f.key), value=_fix_left_assoc_expr(f.value))
                )
        return TableExpr(fields=fields, span=expr.span)
    if isinstance(expr, IfExpr):
        return IfExpr(
            cond=_fix_left_assoc_expr(expr.cond),
            then_expr=_fix_left_assoc_expr(expr.then_expr),
            elseifs=[(_fix_left_assoc_expr(c), _fix_left_assoc_expr(v)) for c, v in expr.elseifs],
            else_expr=_fix_left_assoc_expr(expr.else_expr),
            span=expr.span,
        )
    if isinstance(expr, FunctionExpr):
        return FunctionExpr(
            params=expr.params,
            has_vararg=expr.has_vararg,
            return_type=expr.return_type,
            body=fix_left_assoc_stmts(expr.body),
            span=expr.span,
        )
    if isinstance(expr, TypeAssertionExpr):
        return TypeAssertionExpr(
            expr=_fix_left_assoc_expr(expr.expr),
            type_ann=expr.type_ann,
            span=expr.span,
        )
    return expr


def unwrap_paren(expr: Expr) -> Expr:
    while isinstance(expr, ParenExpr):
        expr = expr.expr
    return expr


def strip_bool_double_not(expr: Expr) -> Expr:
    while True:
        u = unwrap_paren(expr)
        if isinstance(u, UnaryExpr) and u.op == "not":
            u2 = unwrap_paren(u.expr)
            if isinstance(u2, UnaryExpr) and u2.op == "not":
                expr = u2.expr
                continue
        return expr


@dataclass
class FoldCtx:
    env_table: str
    readonly_env_consts: Dict[int, ConstVal]
    key_var: Optional[str] = None
    char_keys: Set[int] = field(default_factory=set)

    @classmethod
    def from_bootstrap(
        cls,
        env_table: str,
        env_consts: Dict[int, ConstVal],
        body: List[Stmt],
        key_var: Optional[str],
    ) -> FoldCtx:
        written = collect_written_env_keys(env_table, body)
        readonly = {k: v for k, v in env_consts.items() if k not in written}
        return cls(env_table=env_table, readonly_env_consts=readonly, key_var=key_var, char_keys=set())


def collect_written_env_keys(env_table: str, stmts: List[Stmt]) -> Set[int]:
    written: Set[int] = set()
    for s in stmts:
        _collect_written_stmt(env_table, s, written)
    return written


def _collect_written_stmt(env_table: str, stmt: Stmt, out: Set[int]) -> None:
    if isinstance(stmt, AssignStmt):
        for t in stmt.targets:
            k = match_env_index(env_table, t)
            if k is not None:
                out.add(k)
    elif isinstance(stmt, CompoundAssignStmt):
        k = match_env_index(env_table, stmt.target)
        if k is not None:
            out.add(k)
    elif isinstance(stmt, (DoStmt, WhileStmt, RepeatStmt, NumericForStmt, GenericForStmt)):
        for s in stmt.body:
            _collect_written_stmt(env_table, s, out)
    elif isinstance(stmt, IfStmt):
        for s in stmt.then_body:
            _collect_written_stmt(env_table, s, out)
        for br in stmt.elseifs:
            for s in br.body:
                _collect_written_stmt(env_table, s, out)
        if stmt.else_body is not None:
            for s in stmt.else_body:
                _collect_written_stmt(env_table, s, out)


def match_env_index(env_table: str, expr: Expr) -> Optional[int]:
    u = unwrap_paren(expr)
    if isinstance(u, IndexExpr):
        t = unwrap_paren(u.target)
        if isinstance(t, IdentExpr) and t.name == env_table:
            return eval_const_int(u.index)
    return None


def eval_const_num(expr: Expr) -> Optional[float]:
    u = unwrap_paren(expr)
    if isinstance(u, NumberExpr):
        return u.value
    if isinstance(u, UnaryExpr) and u.op == "-":
        inner = eval_const_num(u.expr)
        return -inner if inner is not None else None
    if isinstance(u, BinaryExpr):
        l = eval_const_num(u.left)
        r = eval_const_num(u.right)
        if l is None or r is None:
            return None
        try:
            if u.op == "+":
                return l + r
            if u.op == "-":
                return l - r
            if u.op == "*":
                return l * r
            if u.op == "/":
                return l / r if r != 0.0 else None
            if u.op == "//":
                return float(math.floor(l / r)) if r != 0.0 else None
            if u.op == "%":
                return l - math.floor(l / r) * r if r != 0.0 else None
            if u.op == "^":
                return math.pow(l, r)
        except (OverflowError, ValueError, ZeroDivisionError):
            return None
    return None


def eval_const_int(expr: Expr) -> Optional[int]:
    n = eval_const_num(expr)
    if n is not None and math.isfinite(n) and abs(n - round(n)) < 1e-9:
        return int(round(n))
    return None


def format_num(v: float) -> str:
    if math.isfinite(v) and abs(v - round(v)) < 1e-12 and abs(v) < 9_007_199_254_740_992.0:
        return str(int(round(v)))
    return repr(v)


def make_num_expr(val: float) -> Expr:
    if val < 0.0:
        abs_v = -val
        return UnaryExpr(
            op="-",
            expr=NumberExpr(raw=format_num(abs_v), value=abs_v, span=dummy_span()),
            span=dummy_span(),
        )
    return NumberExpr(raw=format_num(val), value=val, span=dummy_span())


def make_const_expr(cv: ConstVal) -> Expr:
    if isinstance(cv, ConstNil):
        return NilExpr(span=dummy_span())
    if isinstance(cv, ConstBool):
        return BoolExpr(value=cv.value, span=dummy_span())
    if isinstance(cv, ConstNum):
        return make_num_expr(cv.value)
    if isinstance(cv, ConstStr):
        return StringExpr(value=cv.value, span=dummy_span())
    return NilExpr(span=dummy_span())


def _as_affine_in(expr: Expr, var: str) -> Optional[Tuple[float, float]]:
    u = unwrap_paren(expr)
    if isinstance(u, NumberExpr):
        return (0.0, u.value)
    if isinstance(u, IdentExpr) and u.name == var:
        return (1.0, 0.0)
    if isinstance(u, UnaryExpr) and u.op == "-":
        res = _as_affine_in(u.expr, var)
        if res is not None:
            return (-res[0], -res[1])
        return None
    if isinstance(u, BinaryExpr):
        rl = _as_affine_in(u.left, var)
        rr = _as_affine_in(u.right, var)
        if rl is None or rr is None:
            return None
        al, cl = rl
        ar, cr = rr
        if u.op == "+":
            return (al + ar, cl + cr)
        if u.op == "-":
            return (al - ar, cl - cr)
        if u.op == "*" and al == 0.0:
            return (cl * ar, cl * cr)
        if u.op == "*" and ar == 0.0:
            return (al * cr, cl * cr)
    return None


def simplify_stmts(stmts: List[Stmt], ctx: Optional[FoldCtx]) -> List[Stmt]:
    out: List[Stmt] = []
    for stmt in stmts:
        _simplify_stmt_into(stmt, ctx, out)
    return out


def _simplify_stmt_into(stmt: Stmt, ctx: Optional[FoldCtx], out: List[Stmt]) -> None:
    if isinstance(stmt, LocalAssignStmt):
        out.append(
            LocalAssignStmt(
                names=stmt.names,
                values=[simplify_expr(e, ctx) for e in stmt.values],
                span=stmt.span,
            )
        )
    elif isinstance(stmt, AssignStmt):
        out.append(
            AssignStmt(
                targets=[_simplify_lvalue(t, ctx) for t in stmt.targets],
                values=[simplify_expr(e, ctx) for e in stmt.values],
                span=stmt.span,
            )
        )
    elif isinstance(stmt, CompoundAssignStmt):
        out.append(
            CompoundAssignStmt(
                target=_simplify_lvalue(stmt.target, ctx),
                op=stmt.op,
                value=simplify_expr(stmt.value, ctx),
                span=stmt.span,
            )
        )
    elif isinstance(stmt, DoStmt):
        body = simplify_stmts(stmt.body, ctx)
        if body:
            out.append(DoStmt(body=body, span=stmt.span))
    elif isinstance(stmt, WhileStmt):
        cond = strip_bool_double_not(simplify_expr(stmt.cond, ctx))
        if const_truthiness(cond) is False:
            return
        body = simplify_stmts(stmt.body, ctx)
        out.append(WhileStmt(cond=cond, body=body, span=stmt.span))
    elif isinstance(stmt, RepeatStmt):
        body = simplify_stmts(stmt.body, ctx)
        cond = strip_bool_double_not(simplify_expr(stmt.cond, ctx))
        if const_truthiness(cond) is True and not _contains_top_level_break_or_continue(body):
            out.extend(body)
            return
        out.append(RepeatStmt(body=body, cond=cond, span=stmt.span))
    elif isinstance(stmt, IfStmt):
        branches: List[Tuple[Expr, List[Stmt]]] = [
            (strip_bool_double_not(simplify_expr(stmt.cond, ctx)), stmt.then_body)
        ]
        for br in stmt.elseifs:
            branches.append((strip_bool_double_not(simplify_expr(br.cond, ctx)), br.body))
        final_else = stmt.else_body

        kept: List[Tuple[Expr, List[Stmt]]] = []
        for c, b in branches:
            truth = const_truthiness(c)
            if truth is True:
                sb = simplify_stmts(b, ctx)
                if not kept:
                    out.extend(sb)
                    return
                final_else = sb
                break
            if truth is False:
                continue
            kept.append((c, simplify_stmts(b, ctx)))

        if not kept:
            if final_else is not None:
                out.extend(simplify_stmts(final_else, ctx))
            return

        if final_else is not None:
            final_else = simplify_stmts(final_else, ctx)
            if not final_else:
                final_else = None

        first_cond, first_body = kept[0]
        rest = [ElseIfBranch(cond=c, body=b, span=dummy_span()) for c, b in kept[1:]]

        if not rest:
            if isinstance(first_cond, UnaryExpr) and first_cond.op == "not" and final_else is not None:
                out.append(
                    IfStmt(
                        cond=unwrap_paren(first_cond.expr),
                        then_body=list(final_else),
                        elseifs=[],
                        else_body=first_body,
                        span=stmt.span,
                    )
                )
                return
            if not first_body and final_else is None and is_pure_expr(first_cond):
                return

        out.append(
            IfStmt(
                cond=first_cond,
                then_body=first_body,
                elseifs=rest,
                else_body=final_else,
                span=stmt.span,
            )
        )
    elif isinstance(stmt, NumericForStmt):
        out.append(
            NumericForStmt(
                var=stmt.var,
                start=simplify_expr(stmt.start, ctx),
                end=simplify_expr(stmt.end, ctx),
                step=simplify_expr(stmt.step, ctx) if stmt.step is not None else None,
                body=simplify_stmts(stmt.body, ctx),
                span=stmt.span,
            )
        )
    elif isinstance(stmt, GenericForStmt):
        out.append(
            GenericForStmt(
                vars=stmt.vars,
                iterators=[simplify_expr(e, ctx) for e in stmt.iterators],
                body=simplify_stmts(stmt.body, ctx),
                span=stmt.span,
            )
        )
    elif isinstance(stmt, ReturnStmt):
        out.append(ReturnStmt(values=[simplify_expr(e, ctx) for e in stmt.values], span=stmt.span))
    elif isinstance(stmt, ExprStmt):
        out.append(ExprStmt(expr=simplify_expr(stmt.expr, ctx), span=stmt.span))
    else:
        out.append(stmt)


def _simplify_lvalue(target: Expr, ctx: Optional[FoldCtx]) -> Expr:
    if isinstance(target, ParenExpr):
        return _simplify_lvalue(target.expr, ctx)
    if isinstance(target, IndexExpr):
        return IndexExpr(
            target=simplify_expr(target.target, ctx),
            index=simplify_expr(target.index, ctx),
            span=target.span,
        )
    if isinstance(target, FieldExpr):
        return FieldExpr(target=simplify_expr(target.target, ctx), field=target.field, span=target.span)
    return target


def simplify_expr(expr: Expr, ctx: Optional[FoldCtx]) -> Expr:
    expr = unwrap_paren(expr)
    if isinstance(expr, IndexExpr):
        target = simplify_expr(expr.target, ctx)
        index = simplify_expr(expr.index, ctx)
        if ctx is not None and isinstance(target, IdentExpr) and target.name == ctx.env_table:
            k = eval_const_int(index)
            if k is not None and k in ctx.readonly_env_consts:
                return make_const_expr(ctx.readonly_env_consts[k])
        return IndexExpr(target=target, index=index, span=expr.span)
    if isinstance(expr, FieldExpr):
        return FieldExpr(target=simplify_expr(expr.target, ctx), field=expr.field, span=expr.span)
    if isinstance(expr, CallExpr):
        callee = simplify_expr(expr.callee, ctx)
        args = [simplify_expr(a, ctx) for a in expr.args]
        is_char_call = False
        if isinstance(callee, FieldExpr) and callee.field == "char":
            t = unwrap_paren(callee.target)
            if isinstance(t, IdentExpr) and t.name == "string":
                is_char_call = True
        elif isinstance(callee, IndexExpr) and ctx is not None:
            t = unwrap_paren(callee.target)
            if isinstance(t, IdentExpr) and t.name == ctx.env_table:
                k = eval_const_int(callee.index)
                if k is not None and k in ctx.char_keys:
                    is_char_call = True
        if is_char_call and args:
            byte_vals = []
            all_int = True
            for a in args:
                n = eval_const_int(a)
                if n is None:
                    all_int = False
                    break
                byte_vals.append(n % 256)
            if all_int:
                try:
                    s = bytes(byte_vals).decode("utf-8")
                    return StringExpr(value=s, span=expr.span)
                except UnicodeDecodeError:
                    pass
        return CallExpr(callee=callee, args=args, span=expr.span)
    if isinstance(expr, MethodCallExpr):
        return MethodCallExpr(
            receiver=simplify_expr(expr.receiver, ctx),
            method=expr.method,
            args=[simplify_expr(a, ctx) for a in expr.args],
            span=expr.span,
        )
    if isinstance(expr, TableExpr):
        fields: List[TableField] = []
        for f in expr.fields:
            if isinstance(f, ArrayField):
                fields.append(ArrayField(value=simplify_expr(f.value, ctx)))
            elif isinstance(f, NamedField):
                fields.append(NamedField(key=f.key, value=simplify_expr(f.value, ctx)))
            elif isinstance(f, ComputedField):
                fields.append(
                    ComputedField(key=simplify_expr(f.key, ctx), value=simplify_expr(f.value, ctx))
                )
        return TableExpr(fields=fields, span=expr.span)
    if isinstance(expr, IfExpr):
        branches = [(simplify_expr(expr.cond, ctx), expr.then_expr)]
        for c, e in expr.elseifs:
            branches.append((simplify_expr(c, ctx), e))
        kept: List[Tuple[Expr, Expr]] = []
        fallback = expr.else_expr
        for c, e in branches:
            truth = const_truthiness(c)
            if truth is True:
                se = simplify_expr(e, ctx)
                if not kept:
                    return se
                fallback = se
                break
            if truth is False:
                continue
            kept.append((c, simplify_expr(e, ctx)))
        if not kept:
            return simplify_expr(fallback, ctx)
        fallback = simplify_expr(fallback, ctx)
        if len(kept) == 1:
            c, t = kept[0]
            if isinstance(t, BoolExpr) and t.value and isinstance(fallback, BoolExpr) and not fallback.value and is_bool_expr(c):
                return c
            if isinstance(t, BoolExpr) and not t.value and isinstance(fallback, BoolExpr) and fallback.value:
                return simplify_unary_not(c)
            if is_pure_expr(c) and exprs_syntactically_equal(t, fallback):
                return t
            return IfExpr(cond=c, then_expr=t, elseifs=[], else_expr=fallback, span=expr.span)
        first_c, first_t = kept[0]
        return IfExpr(cond=first_c, then_expr=first_t, elseifs=kept[1:], else_expr=fallback, span=expr.span)
    if isinstance(expr, UnaryExpr):
        inner = simplify_expr(expr.expr, ctx)
        if expr.op == "not":
            return simplify_unary_not(inner)
        if expr.op == "-":
            n = eval_const_num(inner)
            if n is not None:
                return make_num_expr(-n)
            if isinstance(inner, UnaryExpr) and inner.op == "-":
                return inner.expr
            return UnaryExpr(op="-", expr=inner, span=expr.span)
        if expr.op == "#":
            if isinstance(inner, StringExpr):
                return make_num_expr(float(len(inner.value.encode("utf-8"))))
            return UnaryExpr(op="#", expr=inner, span=expr.span)
        return UnaryExpr(op=expr.op, expr=inner, span=expr.span)
    if isinstance(expr, BinaryExpr):
        left = simplify_expr(expr.left, ctx)
        right = simplify_expr(expr.right, ctx)
        op = expr.op

        if op in ("+", "-") and ctx is not None and ctx.key_var is not None:
            kv = ctx.key_var
            combined = BinaryExpr(op=op, left=left, right=right, span=expr.span)
            aff = _as_affine_in(combined, kv)
            if aff is not None:
                a, c = aff
                if abs(a) < 1e-12:
                    return make_num_expr(c)
                if abs(a - 1.0) < 1e-12:
                    if abs(c) < 1e-12:
                        return IdentExpr(name=kv, span=expr.span)
                    if c > 0.0:
                        return BinaryExpr(
                            op="+",
                            left=IdentExpr(name=kv, span=dummy_span()),
                            right=make_num_expr(c),
                            span=expr.span,
                        )
                    return BinaryExpr(
                        op="-",
                        left=IdentExpr(name=kv, span=dummy_span()),
                        right=make_num_expr(-c),
                        span=expr.span,
                    )

        folded = _fold_const_binary(op, left, right)
        if folded is not None:
            return folded

        if op == "-":
            mod_expr = _match_modulo_pattern(left, right)
            if mod_expr is not None:
                return mod_expr

        if op == "and":
            tr = const_truthiness(left)
            if tr is False:
                return left
            if tr is True:
                return right
        if op == "or":
            tr = const_truthiness(left)
            if tr is True:
                return left
            if tr is False:
                return right

        return BinaryExpr(op=op, left=left, right=right, span=expr.span)
    return expr


def simplify_unary_not(inner: Expr) -> Expr:
    inner = unwrap_paren(inner)
    tr = const_truthiness(inner)
    if tr is not None:
        return BoolExpr(value=not tr, span=dummy_span())
    if isinstance(inner, UnaryExpr) and inner.op == "not" and is_bool_expr(inner.expr):
        return unwrap_paren(inner.expr)
    if isinstance(inner, BinaryExpr):
        flip = {
            "==": "~=",
            "~=": "==",
            "<": ">=",
            "<=": ">",
            ">": "<=",
            ">=": "<",
        }.get(inner.op)
        if flip is not None:
            return BinaryExpr(op=flip, left=inner.left, right=inner.right, span=inner.span)
    return UnaryExpr(op="not", expr=inner, span=dummy_span())


def _match_modulo_pattern(left: Expr, right: Expr) -> Optional[Expr]:
    ru = unwrap_paren(right)
    if not isinstance(ru, BinaryExpr) or ru.op != "*":
        return None
    rl = unwrap_paren(ru.left)
    if isinstance(rl, BinaryExpr) and rl.op == "//":
        if (
            exprs_syntactically_equal(left, rl.left)
            and exprs_syntactically_equal(rl.right, ru.right)
            and is_pure_expr(left)
        ):
            return BinaryExpr(op="%", left=left, right=unwrap_paren(ru.right), span=dummy_span())
    rr = unwrap_paren(ru.right)
    if isinstance(rr, BinaryExpr) and rr.op == "//":
        if (
            exprs_syntactically_equal(left, rr.left)
            and exprs_syntactically_equal(rr.right, ru.left)
            and is_pure_expr(left)
        ):
            return BinaryExpr(op="%", left=left, right=unwrap_paren(ru.left), span=dummy_span())
    return None


def _fold_const_binary(op: str, left: Expr, right: Expr) -> Optional[Expr]:
    l = eval_const_num(left)
    r = eval_const_num(right)
    if l is not None and r is not None:
        try:
            if op == "+":
                return make_num_expr(l + r)
            if op == "-":
                return make_num_expr(l - r)
            if op == "*":
                return make_num_expr(l * r)
            if op == "/" and r != 0.0:
                return make_num_expr(l / r)
            if op == "//" and r != 0.0:
                return make_num_expr(float(math.floor(l / r)))
            if op == "%" and r != 0.0:
                return make_num_expr(l - math.floor(l / r) * r)
            if op == "^":
                return make_num_expr(math.pow(l, r))
            if op == "==":
                return BoolExpr(value=(l == r), span=dummy_span())
            if op == "~=":
                return BoolExpr(value=(l != r), span=dummy_span())
            if op == "<":
                return BoolExpr(value=(l < r), span=dummy_span())
            if op == "<=":
                return BoolExpr(value=(l <= r), span=dummy_span())
            if op == ">":
                return BoolExpr(value=(l > r), span=dummy_span())
            if op == ">=":
                return BoolExpr(value=(l >= r), span=dummy_span())
        except (OverflowError, ValueError, ZeroDivisionError):
            pass

    lu = unwrap_paren(left)
    ru = unwrap_paren(right)
    if isinstance(lu, StringExpr) and isinstance(ru, StringExpr):
        if op == "..":
            return StringExpr(value=lu.value + ru.value, span=dummy_span())
        if op == "==":
            return BoolExpr(value=(lu.value == ru.value), span=dummy_span())
        if op == "~=":
            return BoolExpr(value=(lu.value != ru.value), span=dummy_span())

    if isinstance(lu, BoolExpr) and isinstance(ru, BoolExpr):
        if op == "==":
            return BoolExpr(value=(lu.value == ru.value), span=dummy_span())
        if op == "~=":
            return BoolExpr(value=(lu.value != ru.value), span=dummy_span())

    if isinstance(lu, NilExpr) and isinstance(ru, NilExpr):
        if op == "==":
            return BoolExpr(value=True, span=dummy_span())
        if op == "~=":
            return BoolExpr(value=False, span=dummy_span())

    return None


def const_truthiness(expr: Expr) -> Optional[bool]:
    u = unwrap_paren(expr)
    if isinstance(u, BoolExpr):
        return u.value
    if isinstance(u, NilExpr):
        return False
    if isinstance(u, (NumberExpr, StringExpr, TableExpr, FunctionExpr)):
        return True
    return None


def is_bool_expr(expr: Expr) -> bool:
    u = unwrap_paren(expr)
    if isinstance(u, BoolExpr):
        return True
    if isinstance(u, UnaryExpr) and u.op == "not":
        return True
    if isinstance(u, BinaryExpr) and u.op in ("==", "~=", "<", "<=", ">", ">="):
        return True
    return False


def is_pure_expr(expr: Expr) -> bool:
    if isinstance(expr, (NilExpr, BoolExpr, NumberExpr, StringExpr, IdentExpr)):
        return True
    if isinstance(expr, (ParenExpr, UnaryExpr)):
        return is_pure_expr(expr.expr)
    if isinstance(expr, BinaryExpr):
        return is_pure_expr(expr.left) and is_pure_expr(expr.right)
    if isinstance(expr, FieldExpr):
        return is_pure_expr(expr.target)
    if isinstance(expr, IndexExpr):
        return is_pure_expr(expr.target) and is_pure_expr(expr.index)
    if isinstance(expr, IfExpr):
        return (
            is_pure_expr(expr.cond)
            and is_pure_expr(expr.then_expr)
            and all(is_pure_expr(c) and is_pure_expr(e) for c, e in expr.elseifs)
            and is_pure_expr(expr.else_expr)
        )
    return False


def exprs_syntactically_equal(a: Expr, b: Expr) -> bool:
    au = unwrap_paren(a)
    bu = unwrap_paren(b)
    if isinstance(au, NilExpr) and isinstance(bu, NilExpr):
        return True
    if isinstance(au, BoolExpr) and isinstance(bu, BoolExpr):
        return au.value == bu.value
    if isinstance(au, NumberExpr) and isinstance(bu, NumberExpr):
        return abs(au.value - bu.value) < 1e-12
    if isinstance(au, StringExpr) and isinstance(bu, StringExpr):
        return au.value == bu.value
    if isinstance(au, IdentExpr) and isinstance(bu, IdentExpr):
        return au.name == bu.name
    if isinstance(au, UnaryExpr) and isinstance(bu, UnaryExpr):
        return au.op == bu.op and exprs_syntactically_equal(au.expr, bu.expr)
    if isinstance(au, BinaryExpr) and isinstance(bu, BinaryExpr):
        return (
            au.op == bu.op
            and exprs_syntactically_equal(au.left, bu.left)
            and exprs_syntactically_equal(au.right, bu.right)
        )
    if isinstance(au, IndexExpr) and isinstance(bu, IndexExpr):
        return exprs_syntactically_equal(au.target, bu.target) and exprs_syntactically_equal(
            au.index, bu.index
        )
    if isinstance(au, FieldExpr) and isinstance(bu, FieldExpr):
        return au.field == bu.field and exprs_syntactically_equal(au.target, bu.target)
    return False


def _contains_top_level_break_or_continue(stmts: List[Stmt]) -> bool:
    for s in stmts:
        if isinstance(s, (BreakStmt, ContinueStmt)):
            return True
        if isinstance(s, DoStmt):
            if _contains_top_level_break_or_continue(s.body):
                return True
        elif isinstance(s, IfStmt):
            if _contains_top_level_break_or_continue(s.then_body):
                return True
            for br in s.elseifs:
                if _contains_top_level_break_or_continue(br.body):
                    return True
            if s.else_body is not None and _contains_top_level_break_or_continue(s.else_body):
                return True
    return False
