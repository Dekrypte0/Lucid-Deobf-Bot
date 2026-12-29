"""Pure-Python static analysis verifier for deobfuscated Luau output.

Replaces the external `orvyn-engine` verification pass used by `--verify`:
- Re-parses the emitted Luau source to guarantee syntax validity.
- Counts functions and statement/expression instruction equivalents.
- Detects remaining control-flow flattening (CFF) dispatcher loops and obfuscation indicators.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import List, Set

from .ast_nodes import (
    AssignStmt,
    BinaryExpr,
    CallExpr,
    CompoundAssignStmt,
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
    LocalAssignStmt,
    LocalFunctionDeclStmt,
    MethodCallExpr,
    NumberExpr,
    NumericForStmt,
    ParenExpr,
    RepeatStmt,
    ReturnStmt,
    Stmt,
    TableExpr,
    TypeAssertionExpr,
    UnaryExpr,
    WhileStmt,
)
from .parser import parse_luau


@dataclass
class VerificationReport:
    valid_luau: bool
    output_functions: int
    output_instructions: int
    remaining_dispatchers: int
    obfuscation_findings: int

    def to_dict(self) -> dict:
        return asdict(self)


def _count_if_branches(stmt: IfStmt) -> int:
    count = 1 + len(stmt.elseifs)
    for sub in stmt.then_body:
        if isinstance(sub, IfStmt):
            count += _count_if_branches(sub)
    for br in stmt.elseifs:
        for sub in br.body:
            if isinstance(sub, IfStmt):
                count += _count_if_branches(sub)
    if stmt.else_body:
        for sub in stmt.else_body:
            if isinstance(sub, IfStmt):
                count += _count_if_branches(sub)
    return count


def _collect_compared_idents(expr: Expr, out: Set[str]) -> None:
    if isinstance(expr, ParenExpr):
        _collect_compared_idents(expr.expr, out)
    elif isinstance(expr, BinaryExpr):
        if expr.op in ("==", "~=", "<", "<=", ">", ">="):
            if isinstance(expr.left, IdentExpr) and isinstance(expr.right, NumberExpr):
                out.add(expr.left.name)
            elif isinstance(expr.right, IdentExpr) and isinstance(expr.left, NumberExpr):
                out.add(expr.right.name)
        _collect_compared_idents(expr.left, out)
        _collect_compared_idents(expr.right, out)
    elif isinstance(expr, UnaryExpr):
        _collect_compared_idents(expr.expr, out)


def _is_dispatcher_loop(body: List[Stmt]) -> bool:
    """Heuristic for detecting a CFF dispatcher loop (while/repeat with a multi-branch state switch)."""
    if not body:
        return False
    # Look for a top-level if/elseif dispatch tree with >= 4 branches comparing a state var to numbers
    total_branches = 0
    compared: Set[str] = set()
    for s in body:
        if isinstance(s, IfStmt):
            total_branches += _count_if_branches(s)
            _collect_compared_idents(s.cond, compared)
            for br in s.elseifs:
                _collect_compared_idents(br.cond, compared)
    return total_branches >= 4 and len(compared) >= 1


def verify_luau_source(name: str, source: str) -> VerificationReport:
    """Re-parse and statically analyze Luau source, returning a VerificationReport."""
    ast = parse_luau(name, source)

    functions = 0
    instructions = 0
    dispatchers = 0
    obf_findings = 0

    def walk_expr(expr: Expr) -> None:
        nonlocal functions, instructions, obf_findings
        instructions += 1
        if isinstance(expr, FunctionExpr):
            functions += 1
            walk_stmts(expr.body)
        elif isinstance(expr, ParenExpr):
            walk_expr(expr.expr)
        elif isinstance(expr, UnaryExpr):
            walk_expr(expr.expr)
        elif isinstance(expr, BinaryExpr):
            walk_expr(expr.left)
            walk_expr(expr.right)
        elif isinstance(expr, IfExpr):
            walk_expr(expr.cond)
            walk_expr(expr.then_expr)
            for c, e in expr.elseifs:
                walk_expr(c)
                walk_expr(e)
            walk_expr(expr.else_expr)
        elif isinstance(expr, CallExpr):
            if isinstance(expr.callee, IdentExpr) and expr.callee.name in ("getfenv", "setfenv", "loadstring"):
                obf_findings += 1
            walk_expr(expr.callee)
            for a in expr.args:
                walk_expr(a)
        elif isinstance(expr, MethodCallExpr):
            walk_expr(expr.receiver)
            for a in expr.args:
                walk_expr(a)
        elif isinstance(expr, IndexExpr):
            walk_expr(expr.target)
            walk_expr(expr.index)
        elif isinstance(expr, FieldExpr):
            walk_expr(expr.target)
        elif isinstance(expr, TableExpr):
            for f in expr.fields:
                if hasattr(f, "key") and not isinstance(f.key, str):
                    walk_expr(f.key)
                walk_expr(f.value)
        elif isinstance(expr, TypeAssertionExpr):
            walk_expr(expr.expr)

    def walk_stmts(stmts: List[Stmt]) -> None:
        nonlocal functions, instructions, dispatchers
        for stmt in stmts:
            instructions += 1
            if isinstance(stmt, LocalAssignStmt):
                for v in stmt.values:
                    walk_expr(v)
            elif isinstance(stmt, AssignStmt):
                for t in stmt.targets:
                    walk_expr(t)
                for v in stmt.values:
                    walk_expr(v)
            elif isinstance(stmt, CompoundAssignStmt):
                walk_expr(stmt.target)
                walk_expr(stmt.value)
            elif isinstance(stmt, DoStmt):
                walk_stmts(stmt.body)
            elif isinstance(stmt, WhileStmt):
                walk_expr(stmt.cond)
                if _is_dispatcher_loop(stmt.body):
                    dispatchers += 1
                walk_stmts(stmt.body)
            elif isinstance(stmt, RepeatStmt):
                if _is_dispatcher_loop(stmt.body):
                    dispatchers += 1
                walk_stmts(stmt.body)
                walk_expr(stmt.cond)
            elif isinstance(stmt, IfStmt):
                walk_expr(stmt.cond)
                walk_stmts(stmt.then_body)
                for br in stmt.elseifs:
                    walk_expr(br.cond)
                    walk_stmts(br.body)
                if stmt.else_body is not None:
                    walk_stmts(stmt.else_body)
            elif isinstance(stmt, NumericForStmt):
                walk_expr(stmt.start)
                walk_expr(stmt.end)
                if stmt.step is not None:
                    walk_expr(stmt.step)
                walk_stmts(stmt.body)
            elif isinstance(stmt, GenericForStmt):
                for it in stmt.iterators:
                    walk_expr(it)
                walk_stmts(stmt.body)
            elif isinstance(stmt, (FunctionDeclStmt, LocalFunctionDeclStmt)):
                functions += 1
                walk_stmts(stmt.body)
            elif isinstance(stmt, ReturnStmt):
                for v in stmt.values:
                    walk_expr(v)
            elif isinstance(stmt, ExprStmt):
                walk_expr(stmt.expr)

    walk_stmts(ast.body)
    return VerificationReport(
        valid_luau=True,
        output_functions=functions,
        output_instructions=instructions,
        remaining_dispatchers=dispatchers,
        obfuscation_findings=obf_findings,
    )
