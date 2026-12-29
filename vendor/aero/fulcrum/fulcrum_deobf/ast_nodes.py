"""AST node definitions for the pure-Python Fulcrum Luau deobfuscation engine.

Mirrors the exact AST schema used by the original Rust engine (`orvyn_engine::ast`).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import List, Optional, Tuple, Union


@dataclass
class SourceSpan:
    start_byte: int = 0
    end_byte: int = 0
    start_line: int = 0
    start_column: int = 0
    end_line: int = 0
    end_column: int = 0


def dummy_span() -> SourceSpan:
    return SourceSpan()


@dataclass
class Param:
    name: str
    type_ann: Optional[str] = None
    span: SourceSpan = field(default_factory=dummy_span)


def make_param(name: str) -> Param:
    return Param(name=name, type_ann=None, span=dummy_span())


@dataclass
class ElseIfBranch:
    cond: Expr
    body: List[Stmt]
    span: SourceSpan = field(default_factory=dummy_span)


# --- Table Fields ---

@dataclass
class ArrayField:
    value: Expr


@dataclass
class NamedField:
    key: str
    value: Expr


@dataclass
class ComputedField:
    key: Expr
    value: Expr


TableField = Union[ArrayField, NamedField, ComputedField]


# --- Expressions ---

@dataclass
class NilExpr:
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class BoolExpr:
    value: bool
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class NumberExpr:
    raw: str
    value: float
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class StringExpr:
    value: str
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class InterpStringExpr:
    raw: str
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class VarArgExpr:
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class IdentExpr:
    name: str
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class ParenExpr:
    expr: Expr
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class TableExpr:
    fields: List[TableField]
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class FunctionExpr:
    params: List[Param]
    has_vararg: bool
    return_type: Optional[str]
    body: List[Stmt]
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class UnaryExpr:
    op: str
    expr: Expr
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class BinaryExpr:
    op: str
    left: Expr
    right: Expr
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class IfExpr:
    cond: Expr
    then_expr: Expr
    elseifs: List[Tuple[Expr, Expr]]
    else_expr: Expr
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class CallExpr:
    callee: Expr
    args: List[Expr]
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class MethodCallExpr:
    receiver: Expr
    method: str
    args: List[Expr]
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class IndexExpr:
    target: Expr
    index: Expr
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class FieldExpr:
    target: Expr
    field: str
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class TypeAssertionExpr:
    expr: Expr
    type_ann: str
    span: SourceSpan = field(default_factory=dummy_span)


Expr = Union[
    NilExpr,
    BoolExpr,
    NumberExpr,
    StringExpr,
    InterpStringExpr,
    VarArgExpr,
    IdentExpr,
    ParenExpr,
    TableExpr,
    FunctionExpr,
    UnaryExpr,
    BinaryExpr,
    IfExpr,
    CallExpr,
    MethodCallExpr,
    IndexExpr,
    FieldExpr,
    TypeAssertionExpr,
]


# --- Statements ---

@dataclass
class LocalAssignStmt:
    names: List[Param]
    values: List[Expr]
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class AssignStmt:
    targets: List[Expr]
    values: List[Expr]
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class CompoundAssignStmt:
    target: Expr
    op: str
    value: Expr
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class DoStmt:
    body: List[Stmt]
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class WhileStmt:
    cond: Expr
    body: List[Stmt]
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class RepeatStmt:
    body: List[Stmt]
    cond: Expr
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class IfStmt:
    cond: Expr
    then_body: List[Stmt]
    elseifs: List[ElseIfBranch]
    else_body: Optional[List[Stmt]]
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class NumericForStmt:
    var: Param
    start: Expr
    end: Expr
    step: Optional[Expr]
    body: List[Stmt]
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class GenericForStmt:
    vars: List[Param]
    iterators: List[Expr]
    body: List[Stmt]
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class FunctionDeclStmt:
    name_parts: List[str]
    method_name: Optional[str]
    params: List[Param]
    has_vararg: bool
    return_type: Optional[str]
    body: List[Stmt]
    attributes: List[str] = field(default_factory=list)
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class LocalFunctionDeclStmt:
    name: str
    params: List[Param]
    has_vararg: bool
    return_type: Optional[str]
    body: List[Stmt]
    attributes: List[str] = field(default_factory=list)
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class ReturnStmt:
    values: List[Expr]
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class BreakStmt:
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class ContinueStmt:
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class TypeAliasStmt:
    exported: bool
    name: str
    definition: str
    span: SourceSpan = field(default_factory=dummy_span)


@dataclass
class ExprStmt:
    expr: Expr
    span: SourceSpan = field(default_factory=dummy_span)


Stmt = Union[
    LocalAssignStmt,
    AssignStmt,
    CompoundAssignStmt,
    DoStmt,
    WhileStmt,
    RepeatStmt,
    IfStmt,
    NumericForStmt,
    GenericForStmt,
    FunctionDeclStmt,
    LocalFunctionDeclStmt,
    ReturnStmt,
    BreakStmt,
    ContinueStmt,
    TypeAliasStmt,
    ExprStmt,
]


@dataclass
class ModuleAst:
    name: str
    body: List[Stmt]
