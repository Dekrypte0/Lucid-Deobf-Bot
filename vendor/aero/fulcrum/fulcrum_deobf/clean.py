"""AST lowering, closure unwrapping, string substitution, optimization, and renaming passes (port of src/clean.rs)."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Dict, List, Optional, Sequence, Set, Tuple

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
    FunctionExpr,
    GenericForStmt,
    IdentExpr,
    IfExpr,
    IfStmt,
    IndexExpr,
    LocalAssignStmt,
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
    TypeAssertionExpr,
    UnaryExpr,
    VarArgExpr,
    WhileStmt,
    dummy_span,
    make_param,
)
from .cfg_recover import DecryptorEnv, RecoveredFunction, Slot, SlotCtx, recover_function
from .eval import BootstrapInfo, MicroEval
from .printer import is_valid_lua_ident
from .simplify import (
    eval_const_int,
    exprs_syntactically_equal,
    is_pure_expr,
    match_env_index,
    simplify_stmts,
    simplify_unary_not,
    strip_bool_double_not,
    unwrap_paren,
)
from .structurer import structure_cfg


@dataclass
class DeobfStats:
    functions_deobfuscated: int = 0
    strings_decrypted: int = 0
    blocks_recovered: int = 0
    closures_unwrapped: int = 0


@dataclass
class _StringScopeFrame:
    declared: Set[str] = field(default_factory=set)
    resolved: Dict[str, str] = field(default_factory=dict)


class _StringScopeStack:
    """Lexical scope of decrypted strings so shadowed cache locals resolve cleanly
    AND strings lazily decrypted in child closures propagate back to their declaring scope.
    """

    def __init__(self) -> None:
        self.frames: List[_StringScopeFrame] = []

    def push(self, declared: Set[str]) -> None:
        self.frames.append(_StringScopeFrame(declared=set(declared), resolved={}))

    def pop(self) -> Dict[str, str]:
        if self.frames:
            return self.frames.pop().resolved
        return {}

    def record(self, var: str, plaintext: str) -> None:
        # Store in the innermost frame that declared `var`, or top frame if undeclared
        for frame in reversed(self.frames):
            if var in frame.declared:
                frame.resolved[var] = plaintext
                return
        if self.frames:
            self.frames[-1].resolved[var] = plaintext

    def snapshot_all(self) -> Dict[str, str]:
        merged: Dict[str, str] = {}
        for frame in self.frames:
            for k, v in frame.resolved.items():
                merged[k] = v
        return merged


@dataclass
class _FnIdCounter:
    value: int = 1

    def next_id(self) -> int:
        cur = self.value
        self.value += 1
        return cur


def deobfuscate_module(body: List[Stmt]) -> Tuple[List[Stmt], DeobfStats]:
    """Entry point: deobfuscate a full Fulcrum-obfuscated `ModuleAst.body`."""
    stats = DeobfStats()
    boot = MicroEval.eval_bootstrap(body)
    if boot is None:
        # Not Fulcrum-bootstrapped; still run general cleanup
        cleaned = simplify_stmts(list(body), None)
        return cleaned, stats

    str_scopes = _StringScopeStack()
    used_outer_names: Set[str] = set()
    next_fn_id = _FnIdCounter(1)
    stmts, _params, _vararg = _deobfuscate_bootstrapped_fn(
        boot=boot,
        parent_dec=None,
        upvalue_args=[],
        str_scopes=str_scopes,
        outer_names=used_outer_names,
        next_fn_id=next_fn_id,
        stats=stats,
        is_top_level=True,
    )
    return stmts, stats


def _deobfuscate_bootstrapped_fn(
    boot: BootstrapInfo,
    parent_dec: Optional[DecryptorEnv],
    upvalue_args: Sequence[Expr],
    str_scopes: _StringScopeStack,
    outer_names: Set[str],
    next_fn_id: _FnIdCounter,
    stats: DeobfStats,
    is_top_level: bool,
) -> Tuple[List[Stmt], List[Param], bool]:
    fn_id = next_fn_id.next_id()
    virt_prefix = f"_v{fn_id}_"

    rec: RecoveredFunction = recover_function(boot, parent_dec)
    stats.functions_deobfuscated += 1
    stats.blocks_recovered += len(rec.blocks)
    stats.strings_decrypted += len(rec.decrypted_strings)

    slot_ctx = SlotCtx(
        env_table=rec.env_table,
        cell_locals=set(rec.cell_locals),
        scalar_locals=set(rec.scalar_locals),
        spill_key=rec.spill_key,
    )

    # Push string scope for this function & record its decrypted strings
    str_scopes.push(set(rec.declared_string_caches))
    for k, v in rec.decrypted_strings.items():
        str_scopes.record(k, v)

    # 1. Structure CFG into high-level control flow
    stmts = structure_cfg(rec.blocks, slot_ctx)

    # 2. Rewrite slots (`bA[1]`, `aT`, `aO[516][k][1]`, `as[435]`) into scope-unique virtual local names
    #    (`_v{fn_id}_r_bA`, etc.) so child registers NEVER collide with parent upvalues!
    lower_ctx = _LowerCtx(
        slot_ctx=slot_ctx,
        env_table=rec.env_table,
        getfenv_keys=rec.getfenv_keys,
        string_lib_keys=rec.string_lib_keys,
        char_keys=rec.char_keys,
        format_keys=rec.format_keys,
        virt_prefix=virt_prefix,
    )
    stmts = _lower_stmts(stmts, lower_ctx)

    # 3. Map unpacked parameters: first `len(upvalue_args)` are captured upvalues, rest are real params
    upval_subst: Dict[str, Expr] = {}
    real_params: List[Param] = []
    num_upvals = min(len(upvalue_args), len(rec.unpacked_params))
    for i, pname in enumerate(rec.unpacked_params):
        if i < num_upvals:
            upval_subst[pname] = _unwrap_upval_arg(upvalue_args[i])
        else:
            real_params.append(make_param(pname))
    if upval_subst:
        stmts = _subst_upvalues_stmts(stmts, upval_subst)

    # 4. Rename real params cleanly (`arg1`, `arg2`, ... avoiding collisions with outer_names)
    param_rename: Dict[str, str] = {}
    local_outer: Set[str] = set(outer_names)
    clean_params: List[Param] = []
    for idx, p in enumerate(real_params):
        n = idx + 1
        cand = f"arg{n}"
        while cand in local_outer:
            n += 1
            cand = f"arg{n}"
        local_outer.add(cand)
        param_rename[p.name] = cand
        clean_params.append(make_param(cand))
    if param_rename:
        stmts = _rename_idents_stmts(stmts, param_rename)

    # 5. Recursively unwrap and deobfuscate all nested closures BEFORE string substitution
    #    so strings lazily decrypted inside children are also populated in `str_scopes`!
    stmts = _unwrap_closures_stmts(
        stmts,
        rec.decryptor_env,
        str_scopes,
        local_outer,
        next_fn_id,
        stats,
    )

    # 6. Substitute all decrypted string cache identifiers with their string literals,
    #    EXCLUDING any identifier declared locally in this function!
    resolved_strs = str_scopes.snapshot_all()
    _own_resolved = str_scopes.pop()
    for p in clean_params:
        resolved_strs.pop(p.name, None)
    for n in rec.cell_locals:
        resolved_strs.pop(n, None)
    for n in rec.scalar_locals:
        resolved_strs.pop(n, None)
    if resolved_strs:
        stmts = _subst_strings_stmts(stmts, resolved_strs)

    # 7. Run clean-up & idiomatization fixpoint passes ONLY on THIS function's own virtual registers!
    has_vararg = (not is_top_level) and _stmts_use_vararg(stmts)
    stmts = _polish_function_body(stmts, clean_params, local_outer, virt_prefix, is_top_level)

    return stmts, clean_params, has_vararg


def _unwrap_upval_arg(arg: Expr) -> Expr:
    # Fulcrum wraps non-cell upvalues as `{ expr }` (1-element table); unwrap `{ expr }` -> `expr`!
    u = unwrap_paren(arg)
    if isinstance(u, TableExpr) and len(u.fields) == 1 and isinstance(u.fields[0], ArrayField):
        return u.fields[0].value
    return arg


@dataclass
class _LowerCtx:
    slot_ctx: SlotCtx
    env_table: str
    getfenv_keys: Set[int]
    string_lib_keys: Set[int]
    char_keys: Set[int]
    format_keys: Set[int]
    virt_prefix: str

    def slot_var(self, sl: Slot) -> str:
        return f"{self.virt_prefix}{sl.to_var_name()}"


def _lower_stmts(stmts: List[Stmt], ctx: _LowerCtx) -> List[Stmt]:
    return [_lower_stmt(s, ctx) for s in stmts]


def _lower_stmt(stmt: Stmt, ctx: _LowerCtx) -> Stmt:
    if isinstance(stmt, LocalAssignStmt):
        return LocalAssignStmt(
            names=stmt.names,
            values=[_lower_expr(v, ctx) for v in stmt.values],
            span=stmt.span,
        )
    if isinstance(stmt, AssignStmt):
        return AssignStmt(
            targets=[_lower_expr(t, ctx) for t in stmt.targets],
            values=[_lower_expr(v, ctx) for v in stmt.values],
            span=stmt.span,
        )
    if isinstance(stmt, CompoundAssignStmt):
        return CompoundAssignStmt(
            target=_lower_expr(stmt.target, ctx),
            op=stmt.op,
            value=_lower_expr(stmt.value, ctx),
            span=stmt.span,
        )
    if isinstance(stmt, DoStmt):
        return DoStmt(body=_lower_stmts(stmt.body, ctx), span=stmt.span)
    if isinstance(stmt, WhileStmt):
        return WhileStmt(
            cond=_lower_expr(stmt.cond, ctx),
            body=_lower_stmts(stmt.body, ctx),
            span=stmt.span,
        )
    if isinstance(stmt, RepeatStmt):
        return RepeatStmt(
            body=_lower_stmts(stmt.body, ctx),
            cond=_lower_expr(stmt.cond, ctx),
            span=stmt.span,
        )
    if isinstance(stmt, IfStmt):
        return IfStmt(
            cond=_lower_expr(stmt.cond, ctx),
            then_body=_lower_stmts(stmt.then_body, ctx),
            elseifs=[
                ElseIfBranch(
                    cond=_lower_expr(br.cond, ctx),
                    body=_lower_stmts(br.body, ctx),
                    span=br.span,
                )
                for br in stmt.elseifs
            ],
            else_body=_lower_stmts(stmt.else_body, ctx) if stmt.else_body is not None else None,
            span=stmt.span,
        )
    if isinstance(stmt, ReturnStmt):
        return ReturnStmt(values=[_lower_expr(v, ctx) for v in stmt.values], span=stmt.span)
    if isinstance(stmt, ExprStmt):
        return ExprStmt(expr=_lower_expr(stmt.expr, ctx), span=stmt.span)
    return stmt


def _lower_expr(expr: Expr, ctx: _LowerCtx) -> Expr:
    # Check env special keys first (`env[k_getfenv]`, `env[k_str]`, `env[k_char]`, `env[k_fmt]`)
    k = match_env_index(ctx.env_table, expr)
    if k is not None:
        if k in ctx.getfenv_keys:
            return IdentExpr(name="__FULCRUM_ENV__", span=dummy_span())
        if k in ctx.string_lib_keys:
            return IdentExpr(name="string", span=dummy_span())
        if k in ctx.char_keys:
            return FieldExpr(
                target=IdentExpr(name="string", span=dummy_span()),
                field="char",
                span=dummy_span(),
            )
        if k in ctx.format_keys:
            return FieldExpr(
                target=IdentExpr(name="string", span=dummy_span()),
                field="format",
                span=dummy_span(),
            )

    # Check Fulcrum storage slot (`bA[1]`, `aT`, `aO[516][k][1]`, `as[435]`)
    sl = ctx.slot_ctx.expr_to_slot(expr)
    if sl is not None:
        return IdentExpr(name=ctx.slot_var(sl), span=dummy_span())

    # Bare spill cell `env[spill_key][idx]` passed as upvalue argument -> `_v{id}__sp_{idx}`
    sp_idx = ctx.slot_ctx.expr_to_bare_spill(expr)
    if sp_idx is not None:
        return IdentExpr(name=ctx.slot_var(Slot.spill(sp_idx)), span=dummy_span())

    # Bare cell identifier passed as upvalue argument (`bT`) -> `_v{id}__r_bT`
    u = unwrap_paren(expr)
    if isinstance(u, IdentExpr) and u.name in ctx.slot_ctx.cell_locals:
        return IdentExpr(name=ctx.slot_var(Slot.cell(u.name)), span=dummy_span())

    if isinstance(expr, ParenExpr):
        return _lower_expr(expr.expr, ctx)
    if isinstance(expr, UnaryExpr):
        return UnaryExpr(op=expr.op, expr=_lower_expr(expr.expr, ctx), span=expr.span)
    if isinstance(expr, BinaryExpr):
        return BinaryExpr(
            op=expr.op,
            left=_lower_expr(expr.left, ctx),
            right=_lower_expr(expr.right, ctx),
            span=expr.span,
        )
    if isinstance(expr, IndexExpr):
        return IndexExpr(
            target=_lower_expr(expr.target, ctx),
            index=_lower_expr(expr.index, ctx),
            span=expr.span,
        )
    if isinstance(expr, FieldExpr):
        return FieldExpr(target=_lower_expr(expr.target, ctx), field=expr.field, span=expr.span)
    if isinstance(expr, CallExpr):
        return CallExpr(
            callee=_lower_expr(expr.callee, ctx),
            args=[_lower_expr(a, ctx) for a in expr.args],
            span=expr.span,
        )
    if isinstance(expr, MethodCallExpr):
        return MethodCallExpr(
            receiver=_lower_expr(expr.receiver, ctx),
            method=expr.method,
            args=[_lower_expr(a, ctx) for a in expr.args],
            span=expr.span,
        )
    if isinstance(expr, TableExpr):
        new_fields: List[TableField] = []
        for f in expr.fields:
            if isinstance(f, ArrayField):
                new_fields.append(ArrayField(value=_lower_expr(f.value, ctx)))
            elif isinstance(f, NamedField):
                new_fields.append(NamedField(key=f.key, value=_lower_expr(f.value, ctx)))
            elif isinstance(f, ComputedField):
                new_fields.append(
                    ComputedField(key=_lower_expr(f.key, ctx), value=_lower_expr(f.value, ctx))
                )
        return TableExpr(fields=new_fields, span=expr.span)
    if isinstance(expr, IfExpr):
        return IfExpr(
            cond=_lower_expr(expr.cond, ctx),
            then_expr=_lower_expr(expr.then_expr, ctx),
            elseifs=[(_lower_expr(c, ctx), _lower_expr(e, ctx)) for c, e in expr.elseifs],
            else_expr=_lower_expr(expr.else_expr, ctx),
            span=expr.span,
        )
    if isinstance(expr, FunctionExpr):
        # Lower ONLY the upvalue forwarding args in closure wrapper `return dB(cs, cf, ...)`
        new_body = list(expr.body)
        if new_body and isinstance(new_body[-1], ReturnStmt):
            ret = new_body[-1]
            if len(ret.values) == 1 and isinstance(ret.values[0], CallExpr):
                call = ret.values[0]
                new_args = [
                    a if isinstance(unwrap_paren(a), VarArgExpr) else _lower_expr(a, ctx)
                    for a in call.args
                ]
                new_body[-1] = ReturnStmt(
                    values=[CallExpr(callee=call.callee, args=new_args, span=call.span)],
                    span=ret.span,
                )
        return FunctionExpr(
            params=expr.params,
            has_vararg=expr.has_vararg,
            return_type=expr.return_type,
            body=new_body,
            span=expr.span,
        )
    return expr


def _subst_upvalues_stmts(stmts: List[Stmt], mp: Dict[str, Expr]) -> List[Stmt]:
    """Replace `upval_param[1]` (and bare `upval_param` in forwarding calls) with the parent's variable expr!"""
    return [_subst_upvalues_stmt(s, mp) for s in stmts]


def _subst_upvalues_stmt(stmt: Stmt, mp: Dict[str, Expr]) -> Stmt:
    if isinstance(stmt, LocalAssignStmt):
        return LocalAssignStmt(
            names=stmt.names,
            values=[_subst_upvalues_expr(v, mp) for v in stmt.values],
            span=stmt.span,
        )
    if isinstance(stmt, AssignStmt):
        return AssignStmt(
            targets=[_subst_upvalues_expr(t, mp) for t in stmt.targets],
            values=[_subst_upvalues_expr(v, mp) for v in stmt.values],
            span=stmt.span,
        )
    if isinstance(stmt, CompoundAssignStmt):
        return CompoundAssignStmt(
            target=_subst_upvalues_expr(stmt.target, mp),
            op=stmt.op,
            value=_subst_upvalues_expr(stmt.value, mp),
            span=stmt.span,
        )
    if isinstance(stmt, DoStmt):
        return DoStmt(body=_subst_upvalues_stmts(stmt.body, mp), span=stmt.span)
    if isinstance(stmt, WhileStmt):
        return WhileStmt(
            cond=_subst_upvalues_expr(stmt.cond, mp),
            body=_subst_upvalues_stmts(stmt.body, mp),
            span=stmt.span,
        )
    if isinstance(stmt, RepeatStmt):
        return RepeatStmt(
            body=_subst_upvalues_stmts(stmt.body, mp),
            cond=_subst_upvalues_expr(stmt.cond, mp),
            span=stmt.span,
        )
    if isinstance(stmt, IfStmt):
        return IfStmt(
            cond=_subst_upvalues_expr(stmt.cond, mp),
            then_body=_subst_upvalues_stmts(stmt.then_body, mp),
            elseifs=[
                ElseIfBranch(
                    cond=_subst_upvalues_expr(br.cond, mp),
                    body=_subst_upvalues_stmts(br.body, mp),
                    span=br.span,
                )
                for br in stmt.elseifs
            ],
            else_body=_subst_upvalues_stmts(stmt.else_body, mp) if stmt.else_body is not None else None,
            span=stmt.span,
        )
    if isinstance(stmt, ReturnStmt):
        return ReturnStmt(values=[_subst_upvalues_expr(v, mp) for v in stmt.values], span=stmt.span)
    if isinstance(stmt, ExprStmt):
        return ExprStmt(expr=_subst_upvalues_expr(stmt.expr, mp), span=stmt.span)
    return stmt


def _subst_upvalues_expr(expr: Expr, mp: Dict[str, Expr]) -> Expr:
    u = unwrap_paren(expr)
    # Match `upval[1]` -> `mp[upval]`!
    if isinstance(u, IndexExpr) and eval_const_int(u.index) == 1:
        ut = unwrap_paren(u.target)
        if isinstance(ut, IdentExpr) and ut.name in mp:
            return mp[ut.name]
    # Also match bare `upval` (when forwarded directly into a grandchild closure!)
    if isinstance(u, IdentExpr) and u.name in mp:
        return mp[u.name]

    if isinstance(expr, ParenExpr):
        return _subst_upvalues_expr(expr.expr, mp)
    if isinstance(expr, UnaryExpr):
        return UnaryExpr(op=expr.op, expr=_subst_upvalues_expr(expr.expr, mp), span=expr.span)
    if isinstance(expr, BinaryExpr):
        return BinaryExpr(
            op=expr.op,
            left=_subst_upvalues_expr(expr.left, mp),
            right=_subst_upvalues_expr(expr.right, mp),
            span=expr.span,
        )
    if isinstance(expr, IndexExpr):
        return IndexExpr(
            target=_subst_upvalues_expr(expr.target, mp),
            index=_subst_upvalues_expr(expr.index, mp),
            span=expr.span,
        )
    if isinstance(expr, FieldExpr):
        return FieldExpr(target=_subst_upvalues_expr(expr.target, mp), field=expr.field, span=expr.span)
    if isinstance(expr, CallExpr):
        return CallExpr(
            callee=_subst_upvalues_expr(expr.callee, mp),
            args=[_subst_upvalues_expr(a, mp) for a in expr.args],
            span=expr.span,
        )
    if isinstance(expr, MethodCallExpr):
        return MethodCallExpr(
            receiver=_subst_upvalues_expr(expr.receiver, mp),
            method=expr.method,
            args=[_subst_upvalues_expr(a, mp) for a in expr.args],
            span=expr.span,
        )
    if isinstance(expr, TableExpr):
        new_fields: List[TableField] = []
        for f in expr.fields:
            if isinstance(f, ArrayField):
                new_fields.append(ArrayField(value=_subst_upvalues_expr(f.value, mp)))
            elif isinstance(f, NamedField):
                new_fields.append(NamedField(key=f.key, value=_subst_upvalues_expr(f.value, mp)))
            elif isinstance(f, ComputedField):
                new_fields.append(
                    ComputedField(
                        key=_subst_upvalues_expr(f.key, mp),
                        value=_subst_upvalues_expr(f.value, mp),
                    )
                )
        return TableExpr(fields=new_fields, span=expr.span)
    if isinstance(expr, IfExpr):
        return IfExpr(
            cond=_subst_upvalues_expr(expr.cond, mp),
            then_expr=_subst_upvalues_expr(expr.then_expr, mp),
            elseifs=[(_subst_upvalues_expr(c, mp), _subst_upvalues_expr(e, mp)) for c, e in expr.elseifs],
            else_expr=_subst_upvalues_expr(expr.else_expr, mp),
            span=expr.span,
        )
    if isinstance(expr, FunctionExpr):
        new_body = list(expr.body)
        if new_body and isinstance(new_body[-1], ReturnStmt):
            ret = new_body[-1]
            if len(ret.values) == 1 and isinstance(ret.values[0], CallExpr):
                call = ret.values[0]
                new_args = [
                    a if isinstance(unwrap_paren(a), VarArgExpr) else _subst_upvalues_expr(a, mp)
                    for a in call.args
                ]
                new_body[-1] = ReturnStmt(
                    values=[CallExpr(callee=call.callee, args=new_args, span=call.span)],
                    span=ret.span,
                )
        return FunctionExpr(
            params=expr.params,
            has_vararg=expr.has_vararg,
            return_type=expr.return_type,
            body=new_body,
            span=expr.span,
        )
    return expr


def _unwrap_closures_stmts(
    stmts: List[Stmt],
    dec_env: DecryptorEnv,
    str_scopes: _StringScopeStack,
    outer_names: Set[str],
    next_fn_id: _FnIdCounter,
    stats: DeobfStats,
) -> List[Stmt]:
    """Detect and recursively deobfuscate all 4 Fulcrum closure wrapper forms."""
    return [
        _unwrap_closures_stmt(s, dec_env, str_scopes, outer_names, next_fn_id, stats)
        for s in stmts
    ]


def _unwrap_closures_stmt(
    stmt: Stmt,
    dec_env: DecryptorEnv,
    str_scopes: _StringScopeStack,
    outer_names: Set[str],
    next_fn_id: _FnIdCounter,
    stats: DeobfStats,
) -> Stmt:
    if isinstance(stmt, LocalAssignStmt):
        return LocalAssignStmt(
            names=stmt.names,
            values=[
                _unwrap_closures_expr(v, dec_env, str_scopes, outer_names, next_fn_id, stats)
                for v in stmt.values
            ],
            span=stmt.span,
        )
    if isinstance(stmt, AssignStmt):
        return AssignStmt(
            targets=[
                _unwrap_closures_expr(t, dec_env, str_scopes, outer_names, next_fn_id, stats)
                for t in stmt.targets
            ],
            values=[
                _unwrap_closures_expr(v, dec_env, str_scopes, outer_names, next_fn_id, stats)
                for v in stmt.values
            ],
            span=stmt.span,
        )
    if isinstance(stmt, CompoundAssignStmt):
        return CompoundAssignStmt(
            target=_unwrap_closures_expr(stmt.target, dec_env, str_scopes, outer_names, next_fn_id, stats),
            op=stmt.op,
            value=_unwrap_closures_expr(stmt.value, dec_env, str_scopes, outer_names, next_fn_id, stats),
            span=stmt.span,
        )
    if isinstance(stmt, DoStmt):
        return DoStmt(
            body=_unwrap_closures_stmts(stmt.body, dec_env, str_scopes, outer_names, next_fn_id, stats),
            span=stmt.span,
        )
    if isinstance(stmt, WhileStmt):
        return WhileStmt(
            cond=_unwrap_closures_expr(stmt.cond, dec_env, str_scopes, outer_names, next_fn_id, stats),
            body=_unwrap_closures_stmts(stmt.body, dec_env, str_scopes, outer_names, next_fn_id, stats),
            span=stmt.span,
        )
    if isinstance(stmt, RepeatStmt):
        return RepeatStmt(
            body=_unwrap_closures_stmts(stmt.body, dec_env, str_scopes, outer_names, next_fn_id, stats),
            cond=_unwrap_closures_expr(stmt.cond, dec_env, str_scopes, outer_names, next_fn_id, stats),
            span=stmt.span,
        )
    if isinstance(stmt, IfStmt):
        return IfStmt(
            cond=_unwrap_closures_expr(stmt.cond, dec_env, str_scopes, outer_names, next_fn_id, stats),
            then_body=_unwrap_closures_stmts(
                stmt.then_body, dec_env, str_scopes, outer_names, next_fn_id, stats
            ),
            elseifs=[
                ElseIfBranch(
                    cond=_unwrap_closures_expr(
                        br.cond, dec_env, str_scopes, outer_names, next_fn_id, stats
                    ),
                    body=_unwrap_closures_stmts(
                        br.body, dec_env, str_scopes, outer_names, next_fn_id, stats
                    ),
                    span=br.span,
                )
                for br in stmt.elseifs
            ],
            else_body=(
                _unwrap_closures_stmts(
                    stmt.else_body, dec_env, str_scopes, outer_names, next_fn_id, stats
                )
                if stmt.else_body is not None
                else None
            ),
            span=stmt.span,
        )
    if isinstance(stmt, ReturnStmt):
        return ReturnStmt(
            values=[
                _unwrap_closures_expr(v, dec_env, str_scopes, outer_names, next_fn_id, stats)
                for v in stmt.values
            ],
            span=stmt.span,
        )
    if isinstance(stmt, ExprStmt):
        return ExprStmt(
            expr=_unwrap_closures_expr(stmt.expr, dec_env, str_scopes, outer_names, next_fn_id, stats),
            span=stmt.span,
        )
    return stmt


def _unwrap_closures_expr(
    expr: Expr,
    dec_env: DecryptorEnv,
    str_scopes: _StringScopeStack,
    outer_names: Set[str],
    next_fn_id: _FnIdCounter,
    stats: DeobfStats,
) -> Expr:
    # Try matching any Fulcrum closure wrapper!
    matched = _try_match_closure_wrapper(expr)
    if matched is not None:
        boot, upval_args = matched
        stats.closures_unwrapped += 1
        body, params, has_vararg = _deobfuscate_bootstrapped_fn(
            boot=boot,
            parent_dec=dec_env,
            upvalue_args=upval_args,
            str_scopes=str_scopes,
            outer_names=outer_names,
            next_fn_id=next_fn_id,
            stats=stats,
            is_top_level=False,
        )
        return FunctionExpr(
            params=params,
            has_vararg=has_vararg,
            return_type=None,
            body=body,
            span=dummy_span(),
        )

    if isinstance(expr, ParenExpr):
        return _unwrap_closures_expr(expr.expr, dec_env, str_scopes, outer_names, next_fn_id, stats)
    if isinstance(expr, UnaryExpr):
        return UnaryExpr(
            op=expr.op,
            expr=_unwrap_closures_expr(expr.expr, dec_env, str_scopes, outer_names, next_fn_id, stats),
            span=expr.span,
        )
    if isinstance(expr, BinaryExpr):
        return BinaryExpr(
            op=expr.op,
            left=_unwrap_closures_expr(expr.left, dec_env, str_scopes, outer_names, next_fn_id, stats),
            right=_unwrap_closures_expr(expr.right, dec_env, str_scopes, outer_names, next_fn_id, stats),
            span=expr.span,
        )
    if isinstance(expr, IndexExpr):
        return IndexExpr(
            target=_unwrap_closures_expr(expr.target, dec_env, str_scopes, outer_names, next_fn_id, stats),
            index=_unwrap_closures_expr(expr.index, dec_env, str_scopes, outer_names, next_fn_id, stats),
            span=expr.span,
        )
    if isinstance(expr, FieldExpr):
        return FieldExpr(
            target=_unwrap_closures_expr(expr.target, dec_env, str_scopes, outer_names, next_fn_id, stats),
            field=expr.field,
            span=expr.span,
        )
    if isinstance(expr, CallExpr):
        return CallExpr(
            callee=_unwrap_closures_expr(expr.callee, dec_env, str_scopes, outer_names, next_fn_id, stats),
            args=[
                _unwrap_closures_expr(a, dec_env, str_scopes, outer_names, next_fn_id, stats)
                for a in expr.args
            ],
            span=expr.span,
        )
    if isinstance(expr, MethodCallExpr):
        return MethodCallExpr(
            receiver=_unwrap_closures_expr(
                expr.receiver, dec_env, str_scopes, outer_names, next_fn_id, stats
            ),
            method=expr.method,
            args=[
                _unwrap_closures_expr(a, dec_env, str_scopes, outer_names, next_fn_id, stats)
                for a in expr.args
            ],
            span=expr.span,
        )
    if isinstance(expr, TableExpr):
        new_fields: List[TableField] = []
        for f in expr.fields:
            if isinstance(f, ArrayField):
                new_fields.append(
                    ArrayField(
                        value=_unwrap_closures_expr(
                            f.value, dec_env, str_scopes, outer_names, next_fn_id, stats
                        )
                    )
                )
            elif isinstance(f, NamedField):
                new_fields.append(
                    NamedField(
                        key=f.key,
                        value=_unwrap_closures_expr(
                            f.value, dec_env, str_scopes, outer_names, next_fn_id, stats
                        ),
                    )
                )
            elif isinstance(f, ComputedField):
                new_fields.append(
                    ComputedField(
                        key=_unwrap_closures_expr(
                            f.key, dec_env, str_scopes, outer_names, next_fn_id, stats
                        ),
                        value=_unwrap_closures_expr(
                            f.value, dec_env, str_scopes, outer_names, next_fn_id, stats
                        ),
                    )
                )
        return TableExpr(fields=new_fields, span=expr.span)
    if isinstance(expr, IfExpr):
        return IfExpr(
            cond=_unwrap_closures_expr(expr.cond, dec_env, str_scopes, outer_names, next_fn_id, stats),
            then_expr=_unwrap_closures_expr(
                expr.then_expr, dec_env, str_scopes, outer_names, next_fn_id, stats
            ),
            elseifs=[
                (
                    _unwrap_closures_expr(c, dec_env, str_scopes, outer_names, next_fn_id, stats),
                    _unwrap_closures_expr(e, dec_env, str_scopes, outer_names, next_fn_id, stats),
                )
                for c, e in expr.elseifs
            ],
            else_expr=_unwrap_closures_expr(
                expr.else_expr, dec_env, str_scopes, outer_names, next_fn_id, stats
            ),
            span=expr.span,
        )
    if isinstance(expr, FunctionExpr):
        return FunctionExpr(
            params=expr.params,
            has_vararg=expr.has_vararg,
            return_type=expr.return_type,
            body=_unwrap_closures_stmts(
                expr.body, dec_env, str_scopes, outer_names, next_fn_id, stats
            ),
            span=expr.span,
        )
    return expr


def _try_match_closure_wrapper(expr: Expr) -> Optional[Tuple[BootstrapInfo, List[Expr]]]:
    """Match any of Fulcrum's 4 closure wrapper patterns and return `(BootstrapInfo, upvalue_args)`:
    1. `(function(u1..uK) return function(...) return (function(...) <BOOT> end)(u1..uK, ...) end end)(a1..aK)`
    2. `function(...) return (function(...) <BOOT> end)(a1..aK, ...) end`
    3. `function(...) local helper = function(...) <BOOT> end; return helper(a1..aK, ...) end`
    4. `function(...) <BOOT> end`
    """
    u = unwrap_paren(expr)
    # Pattern 1: IIFE capturing upvalues
    if isinstance(u, CallExpr):
        callee = unwrap_paren(u.callee)
        if isinstance(callee, FunctionExpr) and len(callee.body) == 1:
            first_stmt = callee.body[0]
            if isinstance(first_stmt, ReturnStmt) and len(first_stmt.values) == 1:
                inner = _try_match_closure_wrapper(first_stmt.values[0])
                if inner is not None:
                    boot, inner_upvals = inner
                    pmap: Dict[str, Expr] = {
                        p.name: a for p, a in zip(callee.params, u.args)
                    }
                    resolved: List[Expr] = []
                    for uv in inner_upvals:
                        uvu = unwrap_paren(uv)
                        if isinstance(uvu, IdentExpr) and uvu.name in pmap:
                            resolved.append(pmap[uvu.name])
                        else:
                            resolved.append(uv)
                    return boot, resolved
        return None

    if isinstance(u, FunctionExpr):
        body = u.body
        # Pattern 4: Direct bootstrap inside function
        boot = MicroEval.eval_bootstrap(body)
        if boot is not None:
            return boot, []
        # Pattern 2: `return (function(...) <BOOT> end)(a1..aK, ...)`
        if len(body) == 1 and isinstance(body[0], ReturnStmt) and len(body[0].values) == 1:
            rv = unwrap_paren(body[0].values[0])
            if isinstance(rv, CallExpr):
                ic = unwrap_paren(rv.callee)
                if isinstance(ic, FunctionExpr):
                    boot = MicroEval.eval_bootstrap(ic.body)
                    if boot is not None:
                        return boot, _strip_trailing_vararg(rv.args)
        # Pattern 3: `local helper = function(...) <BOOT> end; return helper(a1..aK, ...)`
        if len(body) == 2 and isinstance(body[0], LocalAssignStmt) and isinstance(body[1], ReturnStmt):
            la = body[0]
            rt = body[1]
            if len(la.names) == 1 and len(la.values) == 1 and len(rt.values) == 1:
                helper = la.names[0].name
                lv = unwrap_paren(la.values[0])
                rv = unwrap_paren(rt.values[0])
                if isinstance(lv, FunctionExpr) and isinstance(rv, CallExpr):
                    rc = unwrap_paren(rv.callee)
                    if isinstance(rc, IdentExpr) and rc.name == helper:
                        boot = MicroEval.eval_bootstrap(lv.body)
                        if boot is not None:
                            return boot, _strip_trailing_vararg(rv.args)
        return None

    return None


def _strip_trailing_vararg(args: List[Expr]) -> List[Expr]:
    out = list(args)
    if out and isinstance(unwrap_paren(out[-1]), VarArgExpr):
        out.pop()
    return out


def _subst_strings_stmts(stmts: List[Stmt], mp: Dict[str, str]) -> List[Stmt]:
    """Replace all resolved string-cache identifiers with string literals (respecting local shadowing
    and NEVER replacing bare assignment target identifiers!).
    """
    local_map = dict(mp)
    out: List[Stmt] = []
    for s in stmts:
        if isinstance(s, LocalAssignStmt):
            # Evaluate RHS before the new local names enter scope!
            values = [_subst_strings_expr(v, local_map) for v in s.values]
            for n in s.names:
                local_map.pop(n.name, None)
            out.append(LocalAssignStmt(names=s.names, values=values, span=s.span))
        else:
            out.append(_subst_strings_stmt(s, local_map))
    return out


def _subst_strings_stmt(stmt: Stmt, mp: Dict[str, str]) -> Stmt:
    if isinstance(stmt, LocalAssignStmt):
        return LocalAssignStmt(
            names=stmt.names,
            values=[_subst_strings_expr(v, mp) for v in stmt.values],
            span=stmt.span,
        )
    if isinstance(stmt, AssignStmt):
        return AssignStmt(
            targets=[
                # NEVER turn a bare assignment lvalue `x = ...` into `"str" = ...`!
                t if isinstance(unwrap_paren(t), IdentExpr) else _subst_strings_expr(t, mp)
                for t in stmt.targets
            ],
            values=[_subst_strings_expr(v, mp) for v in stmt.values],
            span=stmt.span,
        )
    if isinstance(stmt, CompoundAssignStmt):
        return CompoundAssignStmt(
            target=_subst_strings_expr(stmt.target, mp),
            op=stmt.op,
            value=_subst_strings_expr(stmt.value, mp),
            span=stmt.span,
        )
    if isinstance(stmt, DoStmt):
        return DoStmt(body=_subst_strings_stmts(stmt.body, mp), span=stmt.span)
    if isinstance(stmt, WhileStmt):
        return WhileStmt(
            cond=_subst_strings_expr(stmt.cond, mp),
            body=_subst_strings_stmts(stmt.body, mp),
            span=stmt.span,
        )
    if isinstance(stmt, RepeatStmt):
        return RepeatStmt(
            body=_subst_strings_stmts(stmt.body, mp),
            cond=_subst_strings_expr(stmt.cond, mp),
            span=stmt.span,
        )
    if isinstance(stmt, IfStmt):
        return IfStmt(
            cond=_subst_strings_expr(stmt.cond, mp),
            then_body=_subst_strings_stmts(stmt.then_body, mp),
            elseifs=[
                ElseIfBranch(
                    cond=_subst_strings_expr(br.cond, mp),
                    body=_subst_strings_stmts(br.body, mp),
                    span=br.span,
                )
                for br in stmt.elseifs
            ],
            else_body=_subst_strings_stmts(stmt.else_body, mp) if stmt.else_body is not None else None,
            span=stmt.span,
        )
    if isinstance(stmt, NumericForStmt):
        return NumericForStmt(
            var=stmt.var,
            start=_subst_strings_expr(stmt.start, mp),
            end=_subst_strings_expr(stmt.end, mp),
            step=_subst_strings_expr(stmt.step, mp) if stmt.step is not None else None,
            body=_subst_strings_stmts(stmt.body, mp),
            span=stmt.span,
        )
    if isinstance(stmt, GenericForStmt):
        return GenericForStmt(
            vars=stmt.vars,
            iterators=[_subst_strings_expr(e, mp) for e in stmt.iterators],
            body=_subst_strings_stmts(stmt.body, mp),
            span=stmt.span,
        )
    if isinstance(stmt, ReturnStmt):
        return ReturnStmt(values=[_subst_strings_expr(v, mp) for v in stmt.values], span=stmt.span)
    if isinstance(stmt, ExprStmt):
        return ExprStmt(expr=_subst_strings_expr(stmt.expr, mp), span=stmt.span)
    return stmt


def _subst_strings_expr(expr: Expr, mp: Dict[str, str]) -> Expr:
    if isinstance(expr, IdentExpr):
        plain = mp.get(expr.name)
        if plain is not None:
            return StringExpr(value=plain, span=expr.span)
        return expr
    if isinstance(expr, ParenExpr):
        return _subst_strings_expr(expr.expr, mp)
    if isinstance(expr, UnaryExpr):
        return UnaryExpr(op=expr.op, expr=_subst_strings_expr(expr.expr, mp), span=expr.span)
    if isinstance(expr, BinaryExpr):
        return BinaryExpr(
            op=expr.op,
            left=_subst_strings_expr(expr.left, mp),
            right=_subst_strings_expr(expr.right, mp),
            span=expr.span,
        )
    if isinstance(expr, IndexExpr):
        return IndexExpr(
            target=_subst_strings_expr(expr.target, mp),
            index=_subst_strings_expr(expr.index, mp),
            span=expr.span,
        )
    if isinstance(expr, FieldExpr):
        return FieldExpr(target=_subst_strings_expr(expr.target, mp), field=expr.field, span=expr.span)
    if isinstance(expr, CallExpr):
        return CallExpr(
            callee=_subst_strings_expr(expr.callee, mp),
            args=[_subst_strings_expr(a, mp) for a in expr.args],
            span=expr.span,
        )
    if isinstance(expr, MethodCallExpr):
        return MethodCallExpr(
            receiver=_subst_strings_expr(expr.receiver, mp),
            method=expr.method,
            args=[_subst_strings_expr(a, mp) for a in expr.args],
            span=expr.span,
        )
    if isinstance(expr, TableExpr):
        new_fields: List[TableField] = []
        for f in expr.fields:
            if isinstance(f, ArrayField):
                new_fields.append(ArrayField(value=_subst_strings_expr(f.value, mp)))
            elif isinstance(f, NamedField):
                new_fields.append(NamedField(key=f.key, value=_subst_strings_expr(f.value, mp)))
            elif isinstance(f, ComputedField):
                new_fields.append(
                    ComputedField(
                        key=_subst_strings_expr(f.key, mp),
                        value=_subst_strings_expr(f.value, mp),
                    )
                )
        return TableExpr(fields=new_fields, span=expr.span)
    if isinstance(expr, IfExpr):
        return IfExpr(
            cond=_subst_strings_expr(expr.cond, mp),
            then_expr=_subst_strings_expr(expr.then_expr, mp),
            elseifs=[(_subst_strings_expr(c, mp), _subst_strings_expr(e, mp)) for c, e in expr.elseifs],
            else_expr=_subst_strings_expr(expr.else_expr, mp),
            span=expr.span,
        )
    if isinstance(expr, FunctionExpr):
        # Note: inner closures already ran their own string substitution,
        # EXCEPT if an outer string was decrypted in a sibling closure AFTER this child ran!
        # Substitute only keys not shadowed by `params`.
        pset = {p.name for p in expr.params}
        filtered = {k: v for k, v in mp.items() if k not in pset}
        return FunctionExpr(
            params=expr.params,
            has_vararg=expr.has_vararg,
            return_type=expr.return_type,
            body=_subst_strings_stmts(expr.body, filtered),
            span=expr.span,
        )
    return expr


def _polish_function_body(
    stmts: List[Stmt],
    params: List[Param],
    outer_names: Set[str],
    virt_prefix: str,
    _is_top_level: bool,
) -> List[Stmt]:
    """Polish a single deobfuscated function body:
    - Resolve `__FULCRUM_ENV__["foo"]` -> `foo` (global!)
    - Fixpoint: simplify -> inline 1-shot Fulcrum locals -> inline single-use register temps ->
      recover `and`/`or` -> recover `while cond` & numeric `for` -> recover `obj:Method(...)` ->
      coalesce table literals -> dead store elimination -> place `local` decls & rename registers!
    """
    # Which virtual register variables are referenced inside nested `FunctionExpr` (upvalues)?
    # We NEVER inline/delete writes to upvalue variables!
    captured_in_children = _collect_idents_in_nested_functions(stmts)

    for _round in range(10):
        before = len(stmts)
        stmts = _rewrite_env_and_idioms_stmts(stmts)
        stmts = simplify_stmts(stmts, None)
        stmts = flatten_early_exit_else_block(stmts)
        stmts = _inline_oneshot_locals_block(stmts)
        stmts = _copy_prop_and_inline_block(stmts, set(), set(), virt_prefix)
        stmts = _recover_short_circuit_block(stmts)
        stmts = _recover_loops_block(stmts, captured_in_children, virt_prefix)
        stmts = _coalesce_tables_block(stmts, captured_in_children)
        stmts = _eliminate_dead_stores_block(stmts, captured_in_children, virt_prefix)
        stmts = _replace_never_written_virt_regs(stmts, captured_in_children, virt_prefix)
        stmts = simplify_stmts(stmts, None)
        after = len(stmts)
        if before == after and _round >= 4:
            break

    # Fold trivial immutable `v = argN` copies right into `argN` across the whole function (including child closures!)
    stmts = _fold_immutable_param_copies(stmts, params, virt_prefix)

    # Drop trailing bare `return` at very end of function (redundant in Lua)
    if stmts and isinstance(stmts[-1], ReturnStmt) and not stmts[-1].values:
        stmts.pop()

    # Place clean `local` declarations and rename ONLY this function's own virtual registers!
    param_names = {p.name for p in params}
    stmts = _declare_and_rename_locals(stmts, param_names, outer_names, virt_prefix)
    return stmts


def _is_own_virt_reg(name: str, virt_prefix: str) -> bool:
    return name.startswith(virt_prefix)


def _is_any_virt_reg(name: str) -> bool:
    return name.startswith("_v") and "__" in name


def _rewrite_env_and_idioms_stmts(stmts: List[Stmt]) -> List[Stmt]:
    """Rewrite `__FULCRUM_ENV__["foo"]` -> `foo`, `__FULCRUM_ENV__` -> `getfenv()`,
    `tbl["ident"]` -> `tbl.ident`, `obj.Method(obj, ...)` -> `obj:Method(...)`,
    and strip `x = x` no-ops.
    """
    out: List[Stmt] = []
    for s in stmts:
        s = _rewrite_env_and_idioms_stmt(s)
        # Drop `x = x` no-op
        if isinstance(s, AssignStmt):
            if len(s.targets) == len(s.values) and all(
                exprs_syntactically_equal(t, v) for t, v in zip(s.targets, s.values)
            ):
                continue
        out.append(s)
    return out


def _rewrite_env_and_idioms_stmt(stmt: Stmt) -> Stmt:
    if isinstance(stmt, LocalAssignStmt):
        return LocalAssignStmt(
            names=stmt.names,
            values=[_rewrite_env_and_idioms_expr(v) for v in stmt.values],
            span=stmt.span,
        )
    if isinstance(stmt, AssignStmt):
        return AssignStmt(
            targets=[_rewrite_env_and_idioms_expr(t) for t in stmt.targets],
            values=[_rewrite_env_and_idioms_expr(v) for v in stmt.values],
            span=stmt.span,
        )
    if isinstance(stmt, CompoundAssignStmt):
        return CompoundAssignStmt(
            target=_rewrite_env_and_idioms_expr(stmt.target),
            op=stmt.op,
            value=_rewrite_env_and_idioms_expr(stmt.value),
            span=stmt.span,
        )
    if isinstance(stmt, DoStmt):
        return DoStmt(body=_rewrite_env_and_idioms_stmts(stmt.body), span=stmt.span)
    if isinstance(stmt, WhileStmt):
        return WhileStmt(
            cond=_rewrite_env_and_idioms_expr(stmt.cond),
            body=_rewrite_env_and_idioms_stmts(stmt.body),
            span=stmt.span,
        )
    if isinstance(stmt, RepeatStmt):
        return RepeatStmt(
            body=_rewrite_env_and_idioms_stmts(stmt.body),
            cond=_rewrite_env_and_idioms_expr(stmt.cond),
            span=stmt.span,
        )
    if isinstance(stmt, IfStmt):
        return IfStmt(
            cond=_rewrite_env_and_idioms_expr(stmt.cond),
            then_body=_rewrite_env_and_idioms_stmts(stmt.then_body),
            elseifs=[
                ElseIfBranch(
                    cond=_rewrite_env_and_idioms_expr(br.cond),
                    body=_rewrite_env_and_idioms_stmts(br.body),
                    span=br.span,
                )
                for br in stmt.elseifs
            ],
            else_body=_rewrite_env_and_idioms_stmts(stmt.else_body) if stmt.else_body is not None else None,
            span=stmt.span,
        )
    if isinstance(stmt, NumericForStmt):
        return NumericForStmt(
            var=stmt.var,
            start=_rewrite_env_and_idioms_expr(stmt.start),
            end=_rewrite_env_and_idioms_expr(stmt.end),
            step=_rewrite_env_and_idioms_expr(stmt.step) if stmt.step is not None else None,
            body=_rewrite_env_and_idioms_stmts(stmt.body),
            span=stmt.span,
        )
    if isinstance(stmt, GenericForStmt):
        return GenericForStmt(
            vars=stmt.vars,
            iterators=[_rewrite_env_and_idioms_expr(e) for e in stmt.iterators],
            body=_rewrite_env_and_idioms_stmts(stmt.body),
            span=stmt.span,
        )
    if isinstance(stmt, ReturnStmt):
        return ReturnStmt(values=[_rewrite_env_and_idioms_expr(v) for v in stmt.values], span=stmt.span)
    if isinstance(stmt, ExprStmt):
        return ExprStmt(expr=_rewrite_env_and_idioms_expr(stmt.expr), span=stmt.span)
    return stmt


def _rewrite_env_and_idioms_expr(expr: Expr) -> Expr:
    if isinstance(expr, ParenExpr):
        return _rewrite_env_and_idioms_expr(expr.expr)
    if isinstance(expr, IndexExpr):
        target = _rewrite_env_and_idioms_expr(expr.target)
        index = _rewrite_env_and_idioms_expr(expr.index)
        # `__FULCRUM_ENV__["foo"]` -> `foo` (global identifier!)
        if isinstance(target, IdentExpr) and target.name == "__FULCRUM_ENV__":
            if isinstance(index, StringExpr) and is_valid_lua_ident(index.value):
                return IdentExpr(name=index.value, span=expr.span)
            return IndexExpr(
                target=CallExpr(
                    callee=IdentExpr(name="getfenv", span=dummy_span()),
                    args=[],
                    span=dummy_span(),
                ),
                index=index,
                span=expr.span,
            )
        # `tbl["valid_ident"]` -> `tbl.valid_ident`
        if isinstance(index, StringExpr) and is_valid_lua_ident(index.value):
            return FieldExpr(target=target, field=index.value, span=expr.span)
        return IndexExpr(target=target, index=index, span=expr.span)
    if isinstance(expr, FieldExpr):
        target = _rewrite_env_and_idioms_expr(expr.target)
        if isinstance(target, IdentExpr) and target.name == "__FULCRUM_ENV__":
            if is_valid_lua_ident(expr.field):
                return IdentExpr(name=expr.field, span=expr.span)
        return FieldExpr(target=target, field=expr.field, span=expr.span)
    if isinstance(expr, CallExpr):
        callee = _rewrite_env_and_idioms_expr(expr.callee)
        args = [_rewrite_env_and_idioms_expr(a) for a in expr.args]
        # Recover `obj.Method(obj, rest...)` -> `obj:Method(rest...)` when `obj` is pure!
        if isinstance(callee, FieldExpr) and args:
            first_arg = args[0]
            if (
                is_pure_expr(callee.target)
                and exprs_syntactically_equal(callee.target, first_arg)
                and is_valid_lua_ident(callee.field)
            ):
                return MethodCallExpr(
                    receiver=callee.target,
                    method=callee.field,
                    args=args[1:],
                    span=expr.span,
                )
        return CallExpr(callee=callee, args=args, span=expr.span)
    if isinstance(expr, MethodCallExpr):
        return MethodCallExpr(
            receiver=_rewrite_env_and_idioms_expr(expr.receiver),
            method=expr.method,
            args=[_rewrite_env_and_idioms_expr(a) for a in expr.args],
            span=expr.span,
        )
    if isinstance(expr, UnaryExpr):
        return UnaryExpr(op=expr.op, expr=_rewrite_env_and_idioms_expr(expr.expr), span=expr.span)
    if isinstance(expr, BinaryExpr):
        return BinaryExpr(
            op=expr.op,
            left=_rewrite_env_and_idioms_expr(expr.left),
            right=_rewrite_env_and_idioms_expr(expr.right),
            span=expr.span,
        )
    if isinstance(expr, TableExpr):
        new_fields: List[TableField] = []
        for f in expr.fields:
            if isinstance(f, ArrayField):
                new_fields.append(ArrayField(value=_rewrite_env_and_idioms_expr(f.value)))
            elif isinstance(f, NamedField):
                new_fields.append(NamedField(key=f.key, value=_rewrite_env_and_idioms_expr(f.value)))
            elif isinstance(f, ComputedField):
                k = _rewrite_env_and_idioms_expr(f.key)
                v = _rewrite_env_and_idioms_expr(f.value)
                if isinstance(k, StringExpr) and is_valid_lua_ident(k.value):
                    new_fields.append(NamedField(key=k.value, value=v))
                else:
                    new_fields.append(ComputedField(key=k, value=v))
        return TableExpr(fields=new_fields, span=expr.span)
    if isinstance(expr, IfExpr):
        return IfExpr(
            cond=_rewrite_env_and_idioms_expr(expr.cond),
            then_expr=_rewrite_env_and_idioms_expr(expr.then_expr),
            elseifs=[
                (_rewrite_env_and_idioms_expr(c), _rewrite_env_and_idioms_expr(e))
                for c, e in expr.elseifs
            ],
            else_expr=_rewrite_env_and_idioms_expr(expr.else_expr),
            span=expr.span,
        )
    # Don't descend into already-polished nested functions here
    return expr


def _block_always_terminates(stmts: Sequence[Stmt]) -> bool:
    """Returns true if a block of statements always terminates execution (never falls through):
    ends with `return`, `break`, `continue`, or an infinite `while true do end` without `break`.
    """
    if not stmts:
        return False
    last = stmts[-1]
    if isinstance(last, (ReturnStmt, BreakStmt, ContinueStmt)):
        return True
    if isinstance(last, WhileStmt):
        u = unwrap_paren(last.cond)
        return isinstance(u, BoolExpr) and u.value is True and not _contains_break(last.body)
    if isinstance(last, IfStmt) and last.else_body is not None:
        return (
            _block_always_terminates(last.then_body)
            and all(_block_always_terminates(b.body) for b in last.elseifs)
            and _block_always_terminates(last.else_body)
        )
    return False


def _contains_break(stmts: Sequence[Stmt]) -> bool:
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


def flatten_early_exit_else_block(stmts: List[Stmt]) -> List[Stmt]:
    """Flatten early-exit `if cond then <terminates> else <rest> end` -> `if cond then <terminates> end; <rest>`!"""
    out: List[Stmt] = []
    for s in stmts:
        if isinstance(s, IfStmt):
            then_body = flatten_early_exit_else_block(s.then_body)
            elseifs = [
                ElseIfBranch(
                    cond=br.cond,
                    body=flatten_early_exit_else_block(br.body),
                    span=br.span,
                )
                for br in s.elseifs
            ]
            else_body = flatten_early_exit_else_block(s.else_body) if s.else_body is not None else None

            if not elseifs and else_body is not None:
                t_term = _block_always_terminates(then_body)
                e_term = _block_always_terminates(else_body)
                # When both branches terminate, keep the SHORTER guard inside `if` and unnest the LONGER continuation!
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
            out.append(WhileStmt(cond=s.cond, body=flatten_early_exit_else_block(s.body), span=s.span))
        elif isinstance(s, RepeatStmt):
            out.append(RepeatStmt(body=flatten_early_exit_else_block(s.body), cond=s.cond, span=s.span))
        elif isinstance(s, DoStmt):
            out.append(DoStmt(body=flatten_early_exit_else_block(s.body), span=s.span))
        elif isinstance(s, NumericForStmt):
            out.append(
                NumericForStmt(
                    var=s.var,
                    start=s.start,
                    end=s.end,
                    step=s.step,
                    body=flatten_early_exit_else_block(s.body),
                    span=s.span,
                )
            )
        elif isinstance(s, GenericForStmt):
            out.append(
                GenericForStmt(
                    vars=s.vars,
                    iterators=s.iterators,
                    body=flatten_early_exit_else_block(s.body),
                    span=s.span,
                )
            )
        else:
            out.append(s)
    return out


def _is_dead_safe_in_tail(
    var: str,
    tail: Sequence[Stmt],
    live_after_block: Set[str],
    active_captured: Set[str],
) -> bool:
    """Returns true if `var` is strictly dead in `tail` AND on block exit (`live_after_block`),
    taking into account `active_captured` (variables ALREADY captured by an earlier closure or
    enclosing loop) and closures created later in `tail`.
    """
    is_active_cap = var in active_captured
    for s in tail:
        if _count_ident_reads_in_stmt(s, var) > 0:
            return False
        if _stmt_unconditionally_overwrites(s, var):
            return (not is_active_cap) or (not _stmt_has_call_or_closure(s))
        if isinstance(s, ReturnStmt):
            return not is_active_cap
        if is_active_cap and (_stmt_has_call_or_closure(s) or _stmt_has_control_flow(s)):
            return False
    return (not is_active_cap) and (var not in live_after_block)


def _compute_live_in(sl: Sequence[Stmt], live_after: Set[str]) -> Set[str]:
    """Compute exact backward live-in variable set for `sl` given `live_after` at the end of `sl`."""
    live = set(live_after)
    for s in reversed(sl):
        if isinstance(s, ReturnStmt):
            live.clear()
            for v in s.values:
                _collect_expr_idents(v, live)
        elif isinstance(s, AssignStmt):
            # Kill unconditionally overwritten bare-ident targets BEFORE adding RHS reads
            for t in s.targets:
                ut = unwrap_paren(t)
                if isinstance(ut, IdentExpr):
                    live.discard(ut.name)
            for t in s.targets:
                if not isinstance(unwrap_paren(t), IdentExpr):
                    _collect_expr_idents(t, live)
            for v in s.values:
                _collect_expr_idents(v, live)
        elif isinstance(s, LocalAssignStmt):
            for n in s.names:
                live.discard(n.name)
            for v in s.values:
                _collect_expr_idents(v, live)
        elif isinstance(s, IfStmt):
            branch_live = _compute_live_in(s.then_body, live)
            for br in s.elseifs:
                bl = _compute_live_in(br.body, live)
                branch_live.update(bl)
                _collect_expr_idents(br.cond, branch_live)
            if s.else_body is not None:
                el = _compute_live_in(s.else_body, live)
                branch_live.update(el)
            else:
                branch_live.update(live)
            _collect_expr_idents(s.cond, branch_live)
            live = branch_live
        else:
            _collect_stmt_reads(s, live)
    return live


def _collect_captured_in_stmt(stmt: Stmt, out: Set[str]) -> None:
    """Collect identifiers referenced inside any `FunctionExpr` nested within a single statement."""
    out.update(_collect_idents_in_nested_functions([stmt]))


def _replace_never_written_virt_regs(
    stmts: List[Stmt],
    captured: Set[str],
    virt_prefix: str,
) -> List[Stmt]:
    """Replace reads of own virtual registers that are NEVER assigned anywhere in the function with `nil`
    (eliminates Fulcrum's uninitialized decoy register reads like `v56 = v61`!).
    """
    written: Set[str] = set()
    _collect_written_idents(stmts, written)
    all_virt: List[str] = []
    virt_set: Set[str] = set()
    _collect_virt_regs_in_order(stmts, virt_prefix, all_virt, virt_set)

    nil_map: Dict[str, Expr] = {}
    for v in all_virt:
        if v not in written and v not in captured:
            nil_map[v] = NilExpr(span=dummy_span())
    if not nil_map:
        return stmts
    return [_subst_expr_in_stmt_deep(s, nil_map) for s in stmts]


def _collect_written_idents(stmts: Sequence[Stmt], out: Set[str]) -> None:
    for s in stmts:
        if isinstance(s, LocalAssignStmt):
            for n in s.names:
                out.add(n.name)
        elif isinstance(s, AssignStmt):
            for t in s.targets:
                ut = unwrap_paren(t)
                if isinstance(ut, IdentExpr):
                    out.add(ut.name)
        elif isinstance(s, CompoundAssignStmt):
            ut = unwrap_paren(s.target)
            if isinstance(ut, IdentExpr):
                out.add(ut.name)
        elif isinstance(s, NumericForStmt):
            out.add(s.var.name)
            _collect_written_idents(s.body, out)
        elif isinstance(s, GenericForStmt):
            for v in s.vars:
                out.add(v.name)
            _collect_written_idents(s.body, out)
        elif isinstance(s, (DoStmt, WhileStmt, RepeatStmt)):
            _collect_written_idents(s.body, out)
        elif isinstance(s, IfStmt):
            _collect_written_idents(s.then_body, out)
            for br in s.elseifs:
                _collect_written_idents(br.body, out)
            if s.else_body is not None:
                _collect_written_idents(s.else_body, out)


def _subst_expr_in_stmt_deep(stmt: Stmt, mp: Dict[str, Expr]) -> Stmt:
    if isinstance(stmt, LocalAssignStmt):
        return LocalAssignStmt(
            names=stmt.names,
            values=[_subst_expr_in_expr(v, mp) for v in stmt.values],
            span=stmt.span,
        )
    if isinstance(stmt, AssignStmt):
        return AssignStmt(
            targets=[
                t if isinstance(unwrap_paren(t), IdentExpr) else _subst_expr_in_expr(t, mp)
                for t in stmt.targets
            ],
            values=[_subst_expr_in_expr(v, mp) for v in stmt.values],
            span=stmt.span,
        )
    if isinstance(stmt, CompoundAssignStmt):
        return CompoundAssignStmt(
            target=stmt.target,
            op=stmt.op,
            value=_subst_expr_in_expr(stmt.value, mp),
            span=stmt.span,
        )
    if isinstance(stmt, DoStmt):
        return DoStmt(body=[_subst_expr_in_stmt_deep(s, mp) for s in stmt.body], span=stmt.span)
    if isinstance(stmt, WhileStmt):
        return WhileStmt(
            cond=_subst_expr_in_expr(stmt.cond, mp),
            body=[_subst_expr_in_stmt_deep(s, mp) for s in stmt.body],
            span=stmt.span,
        )
    if isinstance(stmt, RepeatStmt):
        return RepeatStmt(
            body=[_subst_expr_in_stmt_deep(s, mp) for s in stmt.body],
            cond=_subst_expr_in_expr(stmt.cond, mp),
            span=stmt.span,
        )
    if isinstance(stmt, IfStmt):
        return IfStmt(
            cond=_subst_expr_in_expr(stmt.cond, mp),
            then_body=[_subst_expr_in_stmt_deep(s, mp) for s in stmt.then_body],
            elseifs=[
                ElseIfBranch(
                    cond=_subst_expr_in_expr(br.cond, mp),
                    body=[_subst_expr_in_stmt_deep(s, mp) for s in br.body],
                    span=br.span,
                )
                for br in stmt.elseifs
            ],
            else_body=(
                [_subst_expr_in_stmt_deep(s, mp) for s in stmt.else_body]
                if stmt.else_body is not None
                else None
            ),
            span=stmt.span,
        )
    if isinstance(stmt, NumericForStmt):
        return NumericForStmt(
            var=stmt.var,
            start=_subst_expr_in_expr(stmt.start, mp),
            end=_subst_expr_in_expr(stmt.end, mp),
            step=_subst_expr_in_expr(stmt.step, mp) if stmt.step is not None else None,
            body=[_subst_expr_in_stmt_deep(s, mp) for s in stmt.body],
            span=stmt.span,
        )
    if isinstance(stmt, GenericForStmt):
        return GenericForStmt(
            vars=stmt.vars,
            iterators=[_subst_expr_in_expr(e, mp) for e in stmt.iterators],
            body=[_subst_expr_in_stmt_deep(s, mp) for s in stmt.body],
            span=stmt.span,
        )
    if isinstance(stmt, ReturnStmt):
        return ReturnStmt(values=[_subst_expr_in_expr(v, mp) for v in stmt.values], span=stmt.span)
    if isinstance(stmt, ExprStmt):
        return ExprStmt(expr=_subst_expr_in_expr(stmt.expr, mp), span=stmt.span)
    return stmt


def _fold_immutable_param_copies(
    stmts: List[Stmt],
    params: List[Param],
    virt_prefix: str,
) -> List[Stmt]:
    """Fold leading `v = argN` copies (Fulcrum copies every parameter into a cell register at function entry!)
    directly into `argN` whenever neither `v` nor `argN` is reassigned anywhere in the function (or its closures)!
    """
    if not params:
        return stmts
    param_set = {p.name for p in params}
    write_counts: Dict[str, int] = {}
    _count_writes_deep(stmts, write_counts)

    rename_map: Dict[str, str] = {}
    remove_indices: List[int] = []
    for idx, s in enumerate(stmts):
        if isinstance(s, AssignStmt) and len(s.targets) == 1 and len(s.values) == 1:
            dt = unwrap_paren(s.targets[0])
            dv = unwrap_paren(s.values[0])
            if isinstance(dt, IdentExpr) and isinstance(dv, IdentExpr):
                if (
                    _is_own_virt_reg(dt.name, virt_prefix)
                    and dv.name in param_set
                    and write_counts.get(dt.name, 0) == 1
                    and write_counts.get(dv.name, 0) == 0
                ):
                    rename_map[dt.name] = dv.name
                    remove_indices.append(idx)
                    continue
        # Only check leading parameter-store block at the top of the function
        if idx >= len(params) + 2:
            break

    if not rename_map:
        return stmts
    stmts = list(stmts)
    for idx in reversed(remove_indices):
        stmts.pop(idx)
    return _rename_idents_stmts(stmts, rename_map)


def _count_writes_deep(stmts: Sequence[Stmt], counts: Dict[str, int]) -> None:
    def in_expr(e: Expr) -> None:
        if isinstance(e, FunctionExpr):
            _count_writes_deep(e.body, counts)
        elif isinstance(e, (ParenExpr, UnaryExpr, TypeAssertionExpr)):
            in_expr(e.expr)
        elif isinstance(e, BinaryExpr):
            in_expr(e.left)
            in_expr(e.right)
        elif isinstance(e, IndexExpr):
            in_expr(e.target)
            in_expr(e.index)
        elif isinstance(e, FieldExpr):
            in_expr(e.target)
        elif isinstance(e, CallExpr):
            in_expr(e.callee)
            for a in e.args:
                in_expr(a)
        elif isinstance(e, MethodCallExpr):
            in_expr(e.receiver)
            for a in e.args:
                in_expr(a)
        elif isinstance(e, TableExpr):
            for f in e.fields:
                if isinstance(f, (ArrayField, NamedField)):
                    in_expr(f.value)
                elif isinstance(f, ComputedField):
                    in_expr(f.key)
                    in_expr(f.value)
        elif isinstance(e, IfExpr):
            in_expr(e.cond)
            in_expr(e.then_expr)
            for c, v in e.elseifs:
                in_expr(c)
                in_expr(v)
            in_expr(e.else_expr)

    for s in stmts:
        if isinstance(s, LocalAssignStmt):
            for n in s.names:
                counts[n.name] = counts.get(n.name, 0) + 1
            for v in s.values:
                in_expr(v)
        elif isinstance(s, AssignStmt):
            for t in s.targets:
                ut = unwrap_paren(t)
                if isinstance(ut, IdentExpr):
                    counts[ut.name] = counts.get(ut.name, 0) + 1
                else:
                    in_expr(t)
            for v in s.values:
                in_expr(v)
        elif isinstance(s, CompoundAssignStmt):
            ut = unwrap_paren(s.target)
            if isinstance(ut, IdentExpr):
                counts[ut.name] = counts.get(ut.name, 0) + 1
            in_expr(s.value)
        elif isinstance(s, DoStmt):
            _count_writes_deep(s.body, counts)
        elif isinstance(s, (WhileStmt, RepeatStmt)):
            in_expr(s.cond)
            _count_writes_deep(s.body, counts)
        elif isinstance(s, IfStmt):
            in_expr(s.cond)
            _count_writes_deep(s.then_body, counts)
            for br in s.elseifs:
                in_expr(br.cond)
                _count_writes_deep(br.body, counts)
            if s.else_body is not None:
                _count_writes_deep(s.else_body, counts)
        elif isinstance(s, NumericForStmt):
            counts[s.var.name] = counts.get(s.var.name, 0) + 1
            in_expr(s.start)
            in_expr(s.end)
            if s.step is not None:
                in_expr(s.step)
            _count_writes_deep(s.body, counts)
        elif isinstance(s, GenericForStmt):
            for v in s.vars:
                counts[v.name] = counts.get(v.name, 0) + 1
            for it in s.iterators:
                in_expr(it)
            _count_writes_deep(s.body, counts)
        elif isinstance(s, ReturnStmt):
            for v in s.values:
                in_expr(v)
        elif isinstance(s, ExprStmt):
            in_expr(s.expr)


def _stmt_has_call_or_closure(stmt: Stmt) -> bool:
    def expr_has(e: Expr) -> bool:
        if isinstance(e, (CallExpr, MethodCallExpr, FunctionExpr)):
            return True
        if isinstance(e, (ParenExpr, UnaryExpr, TypeAssertionExpr)):
            return expr_has(e.expr)
        if isinstance(e, BinaryExpr):
            return expr_has(e.left) or expr_has(e.right)
        if isinstance(e, IndexExpr):
            return expr_has(e.target) or expr_has(e.index)
        if isinstance(e, FieldExpr):
            return expr_has(e.target)
        if isinstance(e, TableExpr):
            for f in e.fields:
                if isinstance(f, (ArrayField, NamedField)):
                    if expr_has(f.value):
                        return True
                elif isinstance(f, ComputedField):
                    if expr_has(f.key) or expr_has(f.value):
                        return True
            return False
        if isinstance(e, IfExpr):
            return (
                expr_has(e.cond)
                or expr_has(e.then_expr)
                or any(expr_has(c) or expr_has(v) for c, v in e.elseifs)
                or expr_has(e.else_expr)
            )
        return False

    if isinstance(stmt, LocalAssignStmt):
        return any(expr_has(v) for v in stmt.values)
    if isinstance(stmt, AssignStmt):
        return any(expr_has(t) for t in stmt.targets) or any(expr_has(v) for v in stmt.values)
    if isinstance(stmt, CompoundAssignStmt):
        return expr_has(stmt.target) or expr_has(stmt.value)
    if isinstance(stmt, ReturnStmt):
        return any(expr_has(v) for v in stmt.values)
    if isinstance(stmt, ExprStmt):
        return expr_has(stmt.expr)
    return True


def _inline_oneshot_locals_block(stmts: List[Stmt]) -> List[Stmt]:
    """Inline Fulcrum's 1-shot `local dA = expr` / `local dB, dC, dD = t, k, v` right into the next statement!"""
    out: List[Stmt] = []
    i = 0
    while i < len(stmts):
        s = stmts[i]
        if isinstance(s, IfStmt):
            cur: Stmt = IfStmt(
                cond=s.cond,
                then_body=_inline_oneshot_locals_block(s.then_body),
                elseifs=[
                    ElseIfBranch(
                        cond=br.cond,
                        body=_inline_oneshot_locals_block(br.body),
                        span=br.span,
                    )
                    for br in s.elseifs
                ],
                else_body=_inline_oneshot_locals_block(s.else_body) if s.else_body is not None else None,
                span=s.span,
            )
        elif isinstance(s, WhileStmt):
            cur = WhileStmt(cond=s.cond, body=_inline_oneshot_locals_block(s.body), span=s.span)
        elif isinstance(s, RepeatStmt):
            cur = RepeatStmt(body=_inline_oneshot_locals_block(s.body), cond=s.cond, span=s.span)
        elif isinstance(s, DoStmt):
            cur = DoStmt(body=_inline_oneshot_locals_block(s.body), span=s.span)
        elif isinstance(s, NumericForStmt):
            cur = NumericForStmt(
                var=s.var,
                start=s.start,
                end=s.end,
                step=s.step,
                body=_inline_oneshot_locals_block(s.body),
                span=s.span,
            )
        elif isinstance(s, GenericForStmt):
            cur = GenericForStmt(
                vars=s.vars,
                iterators=s.iterators,
                body=_inline_oneshot_locals_block(s.body),
                span=s.span,
            )
        else:
            cur = s

        if (
            isinstance(cur, LocalAssignStmt)
            and cur.names
            and len(cur.names) == len(cur.values)
            and all(is_pure_expr(v) for v in cur.values)
            and i + 1 < len(stmts)
        ):
            lnames = [p.name for p in cur.names]
            used_later = any(
                any(_stmt_mentions_ident(later_s, n) for later_s in stmts[i + 2 :])
                for n in lnames
            )
            if not used_later:
                subst = dict(zip(lnames, cur.values))
                next_rewritten = _subst_expr_in_stmt(stmts[i + 1], subst)
                next_cleaned = _inline_oneshot_locals_block([next_rewritten])
                out.extend(next_cleaned)
                i += 2
                continue

        out.append(cur)
        i += 1
    return out


def _copy_prop_and_inline_block(
    stmts: List[Stmt],
    initial_active_captured: Set[str],
    live_after_block: Set[str],
    virt_prefix: str,
) -> List[Stmt]:
    """Straight-line copy propagation and single-use register temp folding within each block."""
    # First recursively optimize nested blocks with accurate `active_captured` and `live_after` sets!
    n = len(stmts)
    new_stmts: List[Stmt] = []
    running_cap = set(initial_active_captured)
    for idx in range(n):
        after_here = _compute_live_in(stmts[idx + 1 :], live_after_block)
        orig = stmts[idx]
        if isinstance(orig, IfStmt):
            s: Stmt = IfStmt(
                cond=orig.cond,
                then_body=_copy_prop_and_inline_block(
                    orig.then_body, running_cap, after_here, virt_prefix
                ),
                elseifs=[
                    ElseIfBranch(
                        cond=br.cond,
                        body=_copy_prop_and_inline_block(
                            br.body, running_cap, after_here, virt_prefix
                        ),
                        span=br.span,
                    )
                    for br in orig.elseifs
                ],
                else_body=(
                    _copy_prop_and_inline_block(
                        orig.else_body, running_cap, after_here, virt_prefix
                    )
                    if orig.else_body is not None
                    else None
                ),
                span=orig.span,
            )
        elif isinstance(orig, WhileStmt):
            loop_live = set(after_here)
            _collect_expr_idents(orig.cond, loop_live)
            loop_cap = set(running_cap)
            for bs in orig.body:
                _collect_stmt_reads(bs, loop_live)
                _collect_captured_in_stmt(bs, loop_cap)
            s = WhileStmt(
                cond=orig.cond,
                body=_copy_prop_and_inline_block(orig.body, loop_cap, loop_live, virt_prefix),
                span=orig.span,
            )
        elif isinstance(orig, RepeatStmt):
            loop_live = set(after_here)
            _collect_expr_idents(orig.cond, loop_live)
            loop_cap = set(running_cap)
            for bs in orig.body:
                _collect_stmt_reads(bs, loop_live)
                _collect_captured_in_stmt(bs, loop_cap)
            s = RepeatStmt(
                body=_copy_prop_and_inline_block(orig.body, loop_cap, loop_live, virt_prefix),
                cond=orig.cond,
                span=orig.span,
            )
        elif isinstance(orig, DoStmt):
            s = DoStmt(
                body=_copy_prop_and_inline_block(orig.body, running_cap, after_here, virt_prefix),
                span=orig.span,
            )
        elif isinstance(orig, NumericForStmt):
            loop_live = set(after_here)
            loop_cap = set(running_cap)
            for bs in orig.body:
                _collect_stmt_reads(bs, loop_live)
                _collect_captured_in_stmt(bs, loop_cap)
            s = NumericForStmt(
                var=orig.var,
                start=orig.start,
                end=orig.end,
                step=orig.step,
                body=_copy_prop_and_inline_block(orig.body, loop_cap, loop_live, virt_prefix),
                span=orig.span,
            )
        elif isinstance(orig, GenericForStmt):
            loop_live = set(after_here)
            loop_cap = set(running_cap)
            for bs in orig.body:
                _collect_stmt_reads(bs, loop_live)
                _collect_captured_in_stmt(bs, loop_cap)
            s = GenericForStmt(
                vars=orig.vars,
                iterators=orig.iterators,
                body=_copy_prop_and_inline_block(orig.body, loop_cap, loop_live, virt_prefix),
                span=orig.span,
            )
        else:
            s = orig
        _collect_captured_in_stmt(s, running_cap)
        new_stmts.append(s)
    stmts = new_stmts

    # Split multi-assignments `a, b = x, y` into sequential assigns when targets and values don't alias
    expanded: List[Stmt] = []
    for s in stmts:
        if isinstance(s, AssignStmt) and len(s.targets) > 1 and len(s.targets) == len(s.values):
            target_idents: Set[str] = set()
            for t in s.targets:
                ut = unwrap_paren(t)
                if isinstance(ut, IdentExpr):
                    target_idents.add(ut.name)
            aliases = len(target_idents) != len(s.targets)
            if not aliases:
                for v in s.values:
                    reads: Set[str] = set()
                    _collect_expr_idents(v, reads)
                    if any(r in target_idents for r in reads):
                        aliases = True
                        break
            if not aliases:
                for t, v in zip(s.targets, s.values):
                    expanded.append(AssignStmt(targets=[t], values=[v], span=dummy_span()))
                continue
        expanded.append(s)
    stmts = expanded

    # Now scan straight-line assignments `v = rhs` where `v` is an own virtual register,
    # tracking `active_cap` incrementally (closures only activate capture AFTER they are created!).
    i = 0
    while i + 1 < len(stmts):
        active_cap = set(initial_active_captured)
        for prev in stmts[:i]:
            _collect_captured_in_stmt(prev, active_cap)
        captured = active_cap

        cur = stmts[i]
        maybe_def: Optional[Tuple[str, Expr]] = None
        if isinstance(cur, AssignStmt) and len(cur.targets) == 1 and len(cur.values) == 1:
            ut = unwrap_paren(cur.targets[0])
            if isinstance(ut, IdentExpr) and _is_own_virt_reg(ut.name, virt_prefix):
                maybe_def = (ut.name, cur.values[0])

        if maybe_def is None:
            i += 1
            continue

        var, rhs = maybe_def
        u_rhs = unwrap_paren(rhs)

        # Never inline functions or large tables (keep them as readable locals!)
        if isinstance(u_rhs, FunctionExpr):
            i += 1
            continue

        is_small_pure_table = False
        if isinstance(u_rhs, TableExpr) and len(u_rhs.fields) <= 3:
            is_small_pure_table = True
            for f in u_rhs.fields:
                if isinstance(f, (ArrayField, NamedField)):
                    if not is_pure_expr(f.value):
                        is_small_pure_table = False
                        break
                elif isinstance(f, ComputedField):
                    if not (is_pure_expr(f.key) and is_pure_expr(f.value)):
                        is_small_pure_table = False
                        break

        if isinstance(u_rhs, TableExpr) and not is_small_pure_table:
            i += 1
            continue

        # Avoid inlining overly large expressions (> 10 AST nodes)
        if not is_small_pure_table and _expr_complexity(rhs) > 10:
            i += 1
            continue

        is_captured = var in captured
        next_uses = _count_ident_reads_in_stmt(stmts[i + 1], var)
        is_atomic = isinstance(u_rhs, (NilExpr, BoolExpr, NumberExpr, StringExpr, IdentExpr))
        dead_after_next = (
            _is_dead_safe_in_tail(var, stmts[i + 2 :], live_after_block, captured)
            or ((not is_captured) and _stmt_unconditionally_overwrites(stmts[i + 1], var))
            or (
                is_captured
                and _stmt_unconditionally_overwrites(stmts[i + 1], var)
                and not _stmt_has_call_or_closure(stmts[i + 1])
            )
        )

        if is_pure_expr(rhs) or is_small_pure_table:
            next_s = stmts[i + 1]
            next_inlinable = (
                (not _stmt_has_control_flow(next_s))
                or (isinstance(next_s, IfStmt) and _count_ident_reads_in_expr(next_s.cond, var) == 1)
            ) and (var not in _collect_idents_in_nested_functions([next_s]))

            # Case 1a: Single use in `stmts[i+1]` and dead afterwards
            if (
                next_uses == 1
                and next_inlinable
                and dead_after_next
                and not _stmt_assigns_index_of(next_s, var)
            ):
                stmts[i + 1] = _subst_expr_in_stmt(next_s, {var: rhs})
                stmts.pop(i)
                if i > 0:
                    i -= 1
                continue

            # Case 1b: Pure single-use inlining across up to 5 intervening straight-line statements
            rhs_deps: Set[str] = set()
            _collect_expr_idents(rhs, rhs_deps)
            if var not in rhs_deps:
                use_idx: Optional[int] = None
                safe = True
                max_k = min(i + 6, len(stmts))
                for k in range(i + 1, max_k):
                    sk = stmts[k]
                    reads = _count_ident_reads_in_stmt(sk, var)
                    if reads > 0:
                        if (
                            reads == 1
                            and use_idx is None
                            and not _stmt_assigns_index_of(sk, var)
                            and var not in _collect_idents_in_nested_functions([sk])
                            and (
                                (not _stmt_has_control_flow(sk))
                                or (
                                    isinstance(sk, IfStmt)
                                    and _count_ident_reads_in_expr(sk.cond, var) == 1
                                )
                            )
                        ):
                            use_idx = k
                        else:
                            safe = False
                            break
                    if use_idx is not None:
                        break
                    if (
                        _stmt_has_control_flow(sk)
                        or _stmt_writes_ident(sk, var)
                        or any(_stmt_writes_ident(sk, d) for d in rhs_deps)
                        or ((is_captured or not is_atomic) and _stmt_has_call_or_closure(sk))
                    ):
                        safe = False
                        break
                if safe and use_idx is not None:
                    uk = use_idx
                    dead_after_uk = _is_dead_safe_in_tail(
                        var, stmts[uk + 1 :], live_after_block, captured
                    ) or (
                        _stmt_unconditionally_overwrites(stmts[uk], var)
                        and ((not is_captured) or not _stmt_has_call_or_closure(stmts[uk]))
                    )
                    if dead_after_uk:
                        stmts[uk] = _subst_expr_in_stmt(stmts[uk], {var: rhs})
                        stmts.pop(i)
                        if i > 0:
                            i -= 1
                        continue

            if is_atomic and not is_captured:
                # Atomic copy/constant propagation forward across multiple statements until `var` or `rhs` is modified!
                rhs_dep = u_rhs.name if isinstance(u_rhs, IdentExpr) else None
                if rhs_dep != var:
                    subst = {var: rhs}
                    j = i + 1
                    did_any = False
                    while j < len(stmts):
                        sj = stmts[j]
                        if _stmt_has_control_flow(sj):
                            if isinstance(sj, IfStmt) and _count_ident_reads_in_expr(sj.cond, var) > 0:
                                stmts[j] = IfStmt(
                                    cond=_subst_expr_in_expr(sj.cond, subst),
                                    then_body=sj.then_body,
                                    elseifs=sj.elseifs,
                                    else_body=sj.else_body,
                                    span=sj.span,
                                )
                                did_any = True
                            break
                        if _count_ident_reads_in_stmt(sj, var) > 0 and not _stmt_assigns_index_of(
                            sj, var
                        ):
                            if var in _collect_idents_in_nested_functions([sj]):
                                break
                            stmts[j] = _subst_expr_in_stmt(sj, subst)
                            sj = stmts[j]
                            did_any = True
                        if _stmt_writes_ident(sj, var):
                            break
                        if rhs_dep is not None:
                            if _stmt_writes_ident(sj, rhs_dep) or (
                                _stmt_has_call(sj) and rhs_dep in captured
                            ):
                                break
                        j += 1
                    if did_any and _is_dead_safe_in_tail(
                        var, stmts[i + 1 :], live_after_block, captured
                    ):
                        stmts.pop(i)
                        if i > 0:
                            i -= 1
                        continue
        elif (
            next_uses == 1
            and dead_after_next
            and not _stmt_assigns_index_of(stmts[i + 1], var)
            and _can_inline_impure_into_next(rhs, stmts[i + 1], var)
        ):
            # Impure RHS (e.g. `r1 = type(x)` followed immediately by `r2 = r1 == "table"` or `if r1 then` or `return r1`)!
            stmts[i + 1] = _subst_expr_in_stmt(stmts[i + 1], {var: rhs})
            stmts.pop(i)
            if i > 0:
                i -= 1
            continue

        i += 1

    return stmts


def _can_inline_impure_into_next(rhs: Expr, next_stmt: Stmt, var: str) -> bool:
    """Safe to inline an impure call `rhs` (`v = f(...)`) into `next_stmt`."""
    if not isinstance(unwrap_paren(rhs), (CallExpr, MethodCallExpr)):
        return False
    if isinstance(next_stmt, ReturnStmt):
        if len(next_stmt.values) == 1:
            uv = unwrap_paren(next_stmt.values[0])
            return isinstance(uv, IdentExpr) and uv.name == var
        return False
    if isinstance(next_stmt, IfStmt):
        return (
            not _expr_has_call(next_stmt.cond)
            and _count_ident_reads_in_expr(next_stmt.cond, var) == 1
            and _count_ident_reads_in_stmt(next_stmt, var) == 1
        )
    if isinstance(next_stmt, AssignStmt) and len(next_stmt.targets) == 1 and len(next_stmt.values) == 1:
        return (
            not _expr_has_call(next_stmt.targets[0])
            and not _expr_has_call(next_stmt.values[0])
            and _count_ident_reads_in_expr(next_stmt.targets[0], var) == 0
            and _count_ident_reads_in_expr(next_stmt.values[0], var) == 1
        )
    return False


def _recover_short_circuit_block(stmts: List[Stmt]) -> List[Stmt]:
    """Recover idiomatic `and`/`or`:
      `v = a; if v then v = b end` -> `v = a and b`
      `v = a; if not v then v = b end` -> `v = a or b`
    """
    out_stmts: List[Stmt] = []
    for s in stmts:
        if isinstance(s, IfStmt):
            out_stmts.append(
                IfStmt(
                    cond=s.cond,
                    then_body=_recover_short_circuit_block(s.then_body),
                    elseifs=[
                        ElseIfBranch(
                            cond=br.cond,
                            body=_recover_short_circuit_block(br.body),
                            span=br.span,
                        )
                        for br in s.elseifs
                    ],
                    else_body=_recover_short_circuit_block(s.else_body) if s.else_body is not None else None,
                    span=s.span,
                )
            )
        elif isinstance(s, WhileStmt):
            out_stmts.append(
                WhileStmt(cond=s.cond, body=_recover_short_circuit_block(s.body), span=s.span)
            )
        elif isinstance(s, RepeatStmt):
            out_stmts.append(
                RepeatStmt(body=_recover_short_circuit_block(s.body), cond=s.cond, span=s.span)
            )
        elif isinstance(s, DoStmt):
            out_stmts.append(DoStmt(body=_recover_short_circuit_block(s.body), span=s.span))
        elif isinstance(s, NumericForStmt):
            out_stmts.append(
                NumericForStmt(
                    var=s.var,
                    start=s.start,
                    end=s.end,
                    step=s.step,
                    body=_recover_short_circuit_block(s.body),
                    span=s.span,
                )
            )
        else:
            out_stmts.append(s)

    i = 0
    while i + 1 < len(out_stmts):
        s1 = out_stmts[i]
        s2 = out_stmts[i + 1]
        matched: Optional[Tuple[str, str, Expr, Expr]] = None
        if (
            isinstance(s1, AssignStmt)
            and isinstance(s2, IfStmt)
            and len(s1.targets) == 1
            and len(s1.values) == 1
            and not s2.elseifs
            and s2.else_body is None
            and len(s2.then_body) == 1
        ):
            t1u = unwrap_paren(s1.targets[0])
            inner = s2.then_body[0]
            if (
                isinstance(t1u, IdentExpr)
                and isinstance(inner, AssignStmt)
                and len(inner.targets) == 1
                and len(inner.values) == 1
            ):
                var = t1u.name
                t2u = unwrap_paren(inner.targets[0])
                if isinstance(t2u, IdentExpr) and t2u.name == var:
                    cu = unwrap_paren(s2.cond)
                    if isinstance(cu, IdentExpr) and cu.name == var:
                        matched = (var, "and", s1.values[0], inner.values[0])
                    elif isinstance(cu, UnaryExpr) and cu.op == "not":
                        iu = unwrap_paren(cu.expr)
                        if isinstance(iu, IdentExpr) and iu.name == var:
                            matched = (var, "or", s1.values[0], inner.values[0])

        if matched is not None:
            var, op, lhs, rhs = matched
            out_stmts[i] = AssignStmt(
                targets=[IdentExpr(name=var, span=dummy_span())],
                values=[BinaryExpr(op=op, left=lhs, right=rhs, span=dummy_span())],
                span=dummy_span(),
            )
            out_stmts.pop(i + 1)
            continue
        i += 1

    return out_stmts


def _recover_loops_block(
    stmts: List[Stmt],
    captured: Set[str],
    virt_prefix: str,
) -> List[Stmt]:
    """Recover clean `while cond do ... end` and Fulcrum's numeric `for i = start, limit, step do ... end`!"""
    out_stmts: List[Stmt] = []
    for s in stmts:
        if isinstance(s, IfStmt):
            out_stmts.append(
                IfStmt(
                    cond=s.cond,
                    then_body=_recover_loops_block(s.then_body, captured, virt_prefix),
                    elseifs=[
                        ElseIfBranch(
                            cond=br.cond,
                            body=_recover_loops_block(br.body, captured, virt_prefix),
                            span=br.span,
                        )
                        for br in s.elseifs
                    ],
                    else_body=(
                        _recover_loops_block(s.else_body, captured, virt_prefix)
                        if s.else_body is not None
                        else None
                    ),
                    span=s.span,
                )
            )
        elif isinstance(s, WhileStmt):
            body = _recover_loops_block(s.body, captured, virt_prefix)
            cond = s.cond
            # Only variables captured by closures inside this loop (not unrelated closures later in the function!)
            loop_cap = _collect_idents_in_nested_functions(body)
            uc = unwrap_paren(cond)
            if isinstance(uc, BoolExpr) and uc.value is True and body:
                lifted = _try_lift_while_header(body, loop_cap, virt_prefix)
                if lifted is not None:
                    cond, rest_start = lifted
                    del body[:rest_start]
            _normalize_loop_trailing_if_break(body)
            out_stmts.append(WhileStmt(cond=cond, body=body, span=s.span))
        elif isinstance(s, RepeatStmt):
            out_stmts.append(
                RepeatStmt(
                    body=_recover_loops_block(s.body, captured, virt_prefix),
                    cond=s.cond,
                    span=s.span,
                )
            )
        elif isinstance(s, DoStmt):
            out_stmts.append(DoStmt(body=_recover_loops_block(s.body, captured, virt_prefix), span=s.span))
        elif isinstance(s, NumericForStmt):
            out_stmts.append(
                NumericForStmt(
                    var=s.var,
                    start=s.start,
                    end=s.end,
                    step=s.step,
                    body=_recover_loops_block(s.body, captured, virt_prefix),
                    span=s.span,
                )
            )
        else:
            out_stmts.append(s)

    # Now detect Fulcrum's lowered numeric `for` loop
    i = 0
    while i < len(out_stmts):
        cur = out_stmts[i]
        if isinstance(cur, WhileStmt):
            m = _match_numeric_for_cond(cur.cond)
            if m is not None:
                idx_var, limit_var, step_var = m
                body_without_inc = _strip_for_increment(cur.body, idx_var, step_var)
                if body_without_inc is not None:
                    inits = _find_for_inits(out_stmts[:i], idx_var, limit_var, step_var, captured)
                    if inits is not None:
                        start_idx, start_expr, limit_expr, step_expr = inits
                        if not any(
                            _stmt_writes_ident(bs, limit_var) or _stmt_writes_ident(bs, step_var)
                            for bs in body_without_inc
                        ):
                            out_stmts[i] = NumericForStmt(
                                var=make_param(idx_var),
                                start=start_expr,
                                end=limit_expr,
                                step=step_expr,
                                body=body_without_inc,
                                span=dummy_span(),
                            )
                            tail = out_stmts[i + 1 :]
                            to_remove: List[int] = []
                            for k in range(start_idx, i):
                                sk = out_stmts[k]
                                if isinstance(sk, AssignStmt) and len(sk.targets) == 1:
                                    ut = unwrap_paren(sk.targets[0])
                                    if isinstance(ut, IdentExpr):
                                        if (
                                            ut.name in (idx_var, limit_var, step_var)
                                            and _is_dead_in_tail(ut.name, tail)
                                            and ut.name not in captured
                                        ):
                                            to_remove.append(k)
                            for k in reversed(to_remove):
                                out_stmts.pop(k)
                                i -= 1
        i += 1

    return out_stmts


def _try_lift_while_header(
    body: List[Stmt],
    captured: Set[str],
    virt_prefix: str,
) -> Optional[Tuple[Expr, int]]:
    """Lift `while true do <pure dead header assigns>; if break_cond then break end; <body> end`
    into `while not break_cond' do <body> end`.
    """
    break_idx: Optional[int] = None
    max_scan = min(len(body), 9)
    for idx in range(max_scan):
        s = body[idx]
        if (
            isinstance(s, IfStmt)
            and not s.elseifs
            and s.else_body is None
            and len(s.then_body) == 1
            and isinstance(s.then_body[0], BreakStmt)
        ):
            break_idx = idx
            break
        if (
            isinstance(s, AssignStmt)
            and len(s.targets) == 1
            and len(s.values) == 1
            and is_pure_expr(s.values[0])
        ):
            ut = unwrap_paren(s.targets[0])
            if isinstance(ut, IdentExpr) and _is_own_virt_reg(ut.name, virt_prefix):
                continue
        return None

    if break_idx is None:
        return None
    bidx = break_idx
    tail = body[bidx + 1 :]

    env: Dict[str, Expr] = {}
    for s in body[:bidx]:
        if not isinstance(s, AssignStmt):
            return None
        ut = unwrap_paren(s.targets[0])
        if not isinstance(ut, IdentExpr):
            return None
        if not _is_dead_safe_in_tail(ut.name, tail, set(), captured):
            return None
        val = _subst_expr_in_expr(s.values[0], env)
        env[ut.name] = val

    break_stmt = body[bidx]
    assert isinstance(break_stmt, IfStmt)
    inlined = _subst_expr_in_expr(break_stmt.cond, env)
    while_cond = strip_bool_double_not(simplify_unary_not(inlined))
    return while_cond, bidx + 1


def _normalize_loop_trailing_if_break(body: List[Stmt]) -> None:
    """Normalize trailing `if C then <empty> else <rest>; continue end; break` -> `if C then break end; <rest>`."""
    if len(body) < 2 or not isinstance(body[-1], BreakStmt):
        return
    idx = len(body) - 2
    s = body[idx]
    if (
        isinstance(s, IfStmt)
        and not s.elseifs
        and not s.then_body
        and s.else_body is not None
        and s.else_body
        and isinstance(s.else_body[-1], ContinueStmt)
    ):
        cond = s.cond
        rest = list(s.else_body[:-1])
        body.pop()
        body[idx] = IfStmt(
            cond=cond,
            then_body=[BreakStmt(span=dummy_span())],
            elseifs=[],
            else_body=None,
            span=dummy_span(),
        )
        body.extend(rest)


def _match_numeric_for_cond(cond: Expr) -> Optional[Tuple[str, str, str]]:
    """Match `(step >= 0 and idx <= limit) or (not (step >= 0) and idx >= limit)` (in any operand order!)."""
    u = unwrap_paren(cond)
    if not isinstance(u, BinaryExpr) or u.op != "or":
        return None
    l = unwrap_paren(u.left)
    r = unwrap_paren(u.right)
    if not (isinstance(l, BinaryExpr) and l.op == "and" and isinstance(r, BinaryExpr) and r.op == "and"):
        return None
    step_var = _match_ge_zero(l.left)
    if step_var is None:
        return None
    neg_step = _match_lt_zero(r.left)
    if neg_step is None or step_var != neg_step:
        return None
    p1 = _match_le_pair(l.right)
    p2 = _match_le_pair(r.right)
    if p1 is None or p2 is None:
        return None
    idx1, lim1 = p1
    lim2, idx2 = p2
    if idx1 == idx2 and lim1 == lim2:
        return idx1, lim1, step_var
    return None


def _match_ge_zero(expr: Expr) -> Optional[str]:
    u = unwrap_paren(expr)
    if not isinstance(u, BinaryExpr):
        return None
    lu = unwrap_paren(u.left)
    ru = unwrap_paren(u.right)
    if u.op == ">=" and isinstance(lu, IdentExpr) and eval_const_int(ru) == 0:
        return lu.name
    if u.op == "<=" and eval_const_int(lu) == 0 and isinstance(ru, IdentExpr):
        return ru.name
    return None


def _match_lt_zero(expr: Expr) -> Optional[str]:
    u = unwrap_paren(expr)
    if isinstance(u, UnaryExpr) and u.op == "not":
        return _match_ge_zero(u.expr)
    if isinstance(u, BinaryExpr):
        lu = unwrap_paren(u.left)
        ru = unwrap_paren(u.right)
        if u.op == "<" and isinstance(lu, IdentExpr) and eval_const_int(ru) == 0:
            return lu.name
        if u.op == ">" and eval_const_int(lu) == 0 and isinstance(ru, IdentExpr):
            return ru.name
    return None


def _match_le_pair(expr: Expr) -> Optional[Tuple[str, str]]:
    """Match `a <= b` or `b >= a`, returning `(a, b)`."""
    u = unwrap_paren(expr)
    if not isinstance(u, BinaryExpr):
        return None
    lu = unwrap_paren(u.left)
    ru = unwrap_paren(u.right)
    if not (isinstance(lu, IdentExpr) and isinstance(ru, IdentExpr)):
        return None
    if u.op == "<=":
        return lu.name, ru.name
    if u.op == ">=":
        return ru.name, lu.name
    return None


def _strip_for_increment(body: List[Stmt], idx_var: str, step_var: str) -> Optional[List[Stmt]]:
    if not body:
        return None
    last = body[-1]
    if not isinstance(last, AssignStmt) or len(last.targets) != 1 or len(last.values) != 1:
        return None
    ut = unwrap_paren(last.targets[0])
    if not (isinstance(ut, IdentExpr) and ut.name == idx_var):
        return None
    uv = unwrap_paren(last.values[0])
    if not (isinstance(uv, BinaryExpr) and uv.op == "+"):
        return None
    lu = unwrap_paren(uv.left)
    ru = unwrap_paren(uv.right)
    if isinstance(lu, IdentExpr) and isinstance(ru, IdentExpr):
        if (lu.name == idx_var and ru.name == step_var) or (lu.name == step_var and ru.name == idx_var):
            return list(body[:-1])
    return None


def _find_for_inits(
    prefix: Sequence[Stmt],
    idx_var: str,
    limit_var: str,
    step_var: str,
    _captured: Set[str],
) -> Optional[Tuple[int, Expr, Expr, Expr]]:
    start_e: Optional[Expr] = None
    limit_e: Optional[Expr] = None
    step_e: Optional[Expr] = None
    earliest = len(prefix)
    min_k = max(0, len(prefix) - 6)

    for k in range(len(prefix) - 1, min_k - 1, -1):
        sk = prefix[k]
        if isinstance(sk, AssignStmt) and len(sk.targets) == 1 and len(sk.values) == 1:
            ut = unwrap_paren(sk.targets[0])
            if isinstance(ut, IdentExpr):
                if ut.name == idx_var and start_e is None:
                    start_e = sk.values[0]
                    earliest = min(earliest, k)
                    continue
                if ut.name == limit_var and limit_e is None:
                    limit_e = sk.values[0]
                    earliest = min(earliest, k)
                    continue
                if ut.name == step_var and step_e is None:
                    step_e = sk.values[0]
                    earliest = min(earliest, k)
                    continue
        if start_e is not None and limit_e is not None and step_e is not None:
            break

    if start_e is None or limit_e is None or step_e is None:
        return None
    return earliest, start_e, limit_e, step_e


def _coalesce_tables_block(stmts: List[Stmt], captured: Set[str]) -> List[Stmt]:
    """Coalesce `t = {}; t.a = x; t.b = y` into `t = { a = x, b = y }`!"""
    out_stmts: List[Stmt] = []
    for s in stmts:
        if isinstance(s, IfStmt):
            out_stmts.append(
                IfStmt(
                    cond=s.cond,
                    then_body=_coalesce_tables_block(s.then_body, captured),
                    elseifs=[
                        ElseIfBranch(
                            cond=br.cond,
                            body=_coalesce_tables_block(br.body, captured),
                            span=br.span,
                        )
                        for br in s.elseifs
                    ],
                    else_body=(
                        _coalesce_tables_block(s.else_body, captured)
                        if s.else_body is not None
                        else None
                    ),
                    span=s.span,
                )
            )
        elif isinstance(s, WhileStmt):
            out_stmts.append(
                WhileStmt(cond=s.cond, body=_coalesce_tables_block(s.body, captured), span=s.span)
            )
        elif isinstance(s, RepeatStmt):
            out_stmts.append(
                RepeatStmt(body=_coalesce_tables_block(s.body, captured), cond=s.cond, span=s.span)
            )
        elif isinstance(s, NumericForStmt):
            out_stmts.append(
                NumericForStmt(
                    var=s.var,
                    start=s.start,
                    end=s.end,
                    step=s.step,
                    body=_coalesce_tables_block(s.body, captured),
                    span=s.span,
                )
            )
        else:
            out_stmts.append(s)

    i = 0
    while i + 1 < len(out_stmts):
        cur = out_stmts[i]
        tvar: Optional[str] = None
        if isinstance(cur, AssignStmt) and len(cur.targets) == 1 and len(cur.values) == 1:
            ut = unwrap_paren(cur.targets[0])
            uv = unwrap_paren(cur.values[0])
            if isinstance(ut, IdentExpr) and isinstance(uv, TableExpr):
                if not uv.fields and ut.name not in captured:
                    tvar = ut.name

        if tvar is None:
            i += 1
            continue

        fields: List[TableField] = []
        consumed = 0
        next_arr_idx = 1
        while i + 1 + consumed < len(out_stmts):
            nxt = out_stmts[i + 1 + consumed]
            if not isinstance(nxt, AssignStmt) or len(nxt.targets) != 1 or len(nxt.values) != 1:
                break
            if _expr_mentions_ident(nxt.values[0], tvar):
                break
            nt = unwrap_paren(nxt.targets[0])
            if isinstance(nt, FieldExpr):
                ft = unwrap_paren(nt.target)
                if isinstance(ft, IdentExpr) and ft.name == tvar:
                    fields.append(NamedField(key=nt.field, value=nxt.values[0]))
                    consumed += 1
                    continue
                break
            if isinstance(nt, IndexExpr):
                it = unwrap_paren(nt.target)
                if isinstance(it, IdentExpr) and it.name == tvar and not _expr_mentions_ident(nt.index, tvar):
                    if eval_const_int(nt.index) == next_arr_idx:
                        fields.append(ArrayField(value=nxt.values[0]))
                        next_arr_idx += 1
                    else:
                        ui = unwrap_paren(nt.index)
                        if isinstance(ui, StringExpr) and is_valid_lua_ident(ui.value):
                            fields.append(NamedField(key=ui.value, value=nxt.values[0]))
                        else:
                            fields.append(ComputedField(key=nt.index, value=nxt.values[0]))
                    consumed += 1
                    continue
                break
            break

        if consumed > 0:
            out_stmts[i] = AssignStmt(
                targets=[IdentExpr(name=tvar, span=dummy_span())],
                values=[TableExpr(fields=fields, span=dummy_span())],
                span=dummy_span(),
            )
            del out_stmts[i + 1 : i + 1 + consumed]
        i += 1

    return out_stmts


def _eliminate_dead_stores_block(
    stmts: List[Stmt],
    _captured: Set[str],
    virt_prefix: str,
) -> List[Stmt]:
    """Remove dead stores to virtual registers:
    - `v = pure_expr` where `v` is never read afterwards (and not captured in a nested closure) -> drop!
    - `v = call(...)` where `v` is never read afterwards (and not captured) -> turn into bare `call(...)` (`ExprStmt`)!
    """
    all_reads: Set[str] = set()
    for s in stmts:
        _collect_stmt_reads(s, all_reads)
    return _eliminate_dead_stores_rec(stmts, set(), all_reads, set(), virt_prefix)


def _eliminate_dead_stores_rec(
    stmts: List[Stmt],
    initial_active_captured: Set[str],
    outer_reads: Set[str],
    live_after_block: Set[str],
    virt_prefix: str,
) -> List[Stmt]:
    out: List[Stmt] = []
    active_cap = set(initial_active_captured)
    for i in range(len(stmts)):
        after_here = _compute_live_in(stmts[i + 1 :], live_after_block)
        orig = stmts[i]
        if isinstance(orig, IfStmt):
            s: Stmt = IfStmt(
                cond=orig.cond,
                then_body=_eliminate_dead_stores_rec(
                    orig.then_body, active_cap, outer_reads, after_here, virt_prefix
                ),
                elseifs=[
                    ElseIfBranch(
                        cond=br.cond,
                        body=_eliminate_dead_stores_rec(
                            br.body, active_cap, outer_reads, after_here, virt_prefix
                        ),
                        span=br.span,
                    )
                    for br in orig.elseifs
                ],
                else_body=(
                    _eliminate_dead_stores_rec(
                        orig.else_body, active_cap, outer_reads, after_here, virt_prefix
                    )
                    if orig.else_body is not None
                    else None
                ),
                span=orig.span,
            )
        elif isinstance(orig, WhileStmt):
            loop_live = set(after_here)
            _collect_expr_idents(orig.cond, loop_live)
            loop_cap = set(active_cap)
            for bs in orig.body:
                _collect_stmt_reads(bs, loop_live)
                _collect_captured_in_stmt(bs, loop_cap)
            s = WhileStmt(
                cond=orig.cond,
                body=_eliminate_dead_stores_rec(
                    orig.body, loop_cap, outer_reads, loop_live, virt_prefix
                ),
                span=orig.span,
            )
        elif isinstance(orig, RepeatStmt):
            loop_live = set(after_here)
            _collect_expr_idents(orig.cond, loop_live)
            loop_cap = set(active_cap)
            for bs in orig.body:
                _collect_stmt_reads(bs, loop_live)
                _collect_captured_in_stmt(bs, loop_cap)
            s = RepeatStmt(
                body=_eliminate_dead_stores_rec(
                    orig.body, loop_cap, outer_reads, loop_live, virt_prefix
                ),
                cond=orig.cond,
                span=orig.span,
            )
        elif isinstance(orig, DoStmt):
            s = DoStmt(
                body=_eliminate_dead_stores_rec(
                    orig.body, active_cap, outer_reads, after_here, virt_prefix
                ),
                span=orig.span,
            )
        elif isinstance(orig, NumericForStmt):
            loop_live = set(after_here)
            loop_cap = set(active_cap)
            for bs in orig.body:
                _collect_stmt_reads(bs, loop_live)
                _collect_captured_in_stmt(bs, loop_cap)
            s = NumericForStmt(
                var=orig.var,
                start=orig.start,
                end=orig.end,
                step=orig.step,
                body=_eliminate_dead_stores_rec(
                    orig.body, loop_cap, outer_reads, loop_live, virt_prefix
                ),
                span=orig.span,
            )
        else:
            s = orig

        if isinstance(s, AssignStmt) and len(s.targets) == 1 and len(s.values) == 1:
            ut = unwrap_paren(s.targets[0])
            if isinstance(ut, IdentExpr) and _is_own_virt_reg(ut.name, virt_prefix):
                never_read_anywhere = (ut.name not in active_cap) and (ut.name not in outer_reads)
                dead_here = never_read_anywhere or _is_dead_safe_in_tail(
                    ut.name, stmts[i + 1 :], live_after_block, active_cap
                )
                if dead_here:
                    if is_pure_expr(s.values[0]):
                        continue
                    if isinstance(unwrap_paren(s.values[0]), (CallExpr, MethodCallExpr)):
                        out.append(ExprStmt(expr=s.values[0], span=dummy_span()))
                        continue

        _collect_captured_in_stmt(s, active_cap)
        out.append(s)
    return out


def _declare_and_rename_locals(
    stmts: List[Stmt],
    param_names: Set[str],
    outer_names: Set[str],
    virt_prefix: str,
) -> List[Stmt]:
    """Place clean `local` declarations for every surviving OWN virtual register and rename them to
    readable names (`v1`, `v2`, ..., or semantic hints like `fn`, `Players`, etc.)!
    """
    stmts = list(stmts)
    # 1. Collect all OWN virtual register identifiers mentioned in `stmts` (in order of first appearance!)
    virt_order: List[str] = []
    virt_set: Set[str] = set()
    _collect_virt_regs_in_order(stmts, virt_prefix, virt_order, virt_set)

    # 2. For each virtual register, determine if its VERY FIRST use/def is a top-level `v = expr`
    #    (where `expr` doesn't reference `v` itself). If so, convert that top-level `AssignStmt` to `LocalAssignStmt`!
    #    Otherwise, declare it in a `local ...` statement at the top of the function!
    declared: Set[str] = set()
    top_level_inits: Set[int] = set()
    seen_before_top_init: Set[str] = set()

    for idx, stmt in enumerate(stmts):
        if isinstance(stmt, AssignStmt):
            # First record reads in values & non-ident targets
            for v in stmt.values:
                r: Set[str] = set()
                _collect_expr_idents(v, r)
                for ident in r:
                    if ident in virt_set and ident not in declared:
                        seen_before_top_init.add(ident)
            all_fresh_virt_idents = bool(stmt.targets) and all(
                isinstance(unwrap_paren(t), IdentExpr)
                and unwrap_paren(t).name in virt_set  # type: ignore[union-attr]
                and unwrap_paren(t).name not in declared  # type: ignore[union-attr]
                and unwrap_paren(t).name not in seen_before_top_init  # type: ignore[union-attr]
                for t in stmt.targets
            )
            if all_fresh_virt_idents:
                top_level_inits.add(idx)
                for t in stmt.targets:
                    ut = unwrap_paren(t)
                    if isinstance(ut, IdentExpr):
                        declared.add(ut.name)
            else:
                all_ids: Set[str] = set()
                _collect_stmt_all_idents(stmt, all_ids)
                for ident in all_ids:
                    if ident in virt_set and ident not in declared:
                        seen_before_top_init.add(ident)
        else:
            all_ids = set()
            _collect_stmt_all_idents(stmt, all_ids)
            for ident in all_ids:
                if ident in virt_set and ident not in declared:
                    seen_before_top_init.add(ident)

    # Also: NumericFor loop variables `for _r_x = ...` are implicitly scoped to the loop!
    for_loop_vars: Set[str] = set()
    _collect_for_vars(stmts, for_loop_vars)

    for idx in top_level_inits:
        s = stmts[idx]
        if isinstance(s, AssignStmt):
            names: List[Param] = []
            for t in s.targets:
                ut = unwrap_paren(t)
                assert isinstance(ut, IdentExpr)
                names.append(make_param(ut.name))
            stmts[idx] = LocalAssignStmt(names=names, values=s.values, span=s.span)

    need_hoist = [
        make_param(v)
        for v in virt_order
        if v not in declared
        and not (v in for_loop_vars and v not in seen_before_top_init)
    ]
    # Filter out pure `for` loop vars that are ONLY used inside their `for` loop
    need_hoist = [p for p in need_hoist if not _is_only_numeric_for_var(stmts, p.name)]

    if need_hoist:
        stmts.insert(0, LocalAssignStmt(names=need_hoist, values=[], span=dummy_span()))

    # 3. Assign clean sequential/semantic names to all virtual registers!
    used_names: Set[str] = set(outer_names)
    used_names.update(param_names)
    # Also avoid colliding with any global identifier referenced in this function!
    for s in stmts:
        ids: Set[str] = set()
        _collect_stmt_all_idents(s, ids)
        for ident in ids:
            if not _is_any_virt_reg(ident):
                used_names.add(ident)

    # Gather semantic hints from initializers (`v = game:GetService("Players")` -> `Players`, `v = function` -> `fn`, etc.)
    hints = _gather_name_hints(stmts, virt_prefix)
    rename_map: Dict[str, str] = {}
    generic_idx = 1
    for_idx = 0
    for_names = ("i", "j", "k", "m", "n")

    for old in virt_order:
        if old in for_loop_vars:
            c = for_names[for_idx] if for_idx < len(for_names) else "idx"
            for_idx += 1
            suffix = 1
            while c in used_names:
                c = f"i{suffix}"
                suffix += 1
            chosen = c
        elif old in hints:
            hint = hints[old]
            c = hint
            suffix = 2
            while c in used_names or not is_valid_lua_ident(c):
                c = f"{hint}{suffix}"
                suffix += 1
            chosen = c
        else:
            c = f"v{generic_idx}"
            generic_idx += 1
            while c in used_names:
                c = f"v{generic_idx}"
                generic_idx += 1
            chosen = c
        used_names.add(chosen)
        rename_map[old] = chosen

    if rename_map:
        stmts = _rename_idents_stmts(stmts, rename_map)
    return stmts


def _gather_name_hints(stmts: Sequence[Stmt], virt_prefix: str) -> Dict[str, str]:
    hints: Dict[str, str] = {}
    for s in stmts:
        if (
            isinstance(s, LocalAssignStmt)
            and len(s.names) == 1
            and len(s.values) == 1
            and _is_own_virt_reg(s.names[0].name, virt_prefix)
        ):
            h = _infer_expr_hint(s.values[0])
            if h is not None and s.names[0].name not in hints:
                hints[s.names[0].name] = h
    return hints


def _infer_expr_hint(expr: Expr) -> Optional[str]:
    u = unwrap_paren(expr)
    if isinstance(u, MethodCallExpr) and u.method == "GetService":
        if u.args:
            a0 = unwrap_paren(u.args[0])
            if isinstance(a0, StringExpr) and is_valid_lua_ident(a0.value):
                return a0.value
        return None
    if isinstance(u, FunctionExpr):
        return "fn"
    if isinstance(u, FieldExpr) and is_valid_lua_ident(u.field):
        if u.field and u.field[0].isascii() and u.field[0].isalpha():
            return u.field
        return None
    return None


def _is_only_numeric_for_var(stmts: Sequence[Stmt], var: str) -> bool:
    def check_stmts(sl: Sequence[Stmt]) -> bool:
        for s in sl:
            if isinstance(s, NumericForStmt):
                if (
                    _expr_mentions_ident(s.start, var)
                    or _expr_mentions_ident(s.end, var)
                    or (s.step is not None and _expr_mentions_ident(s.step, var))
                ):
                    return False
                if s.var.name == var:
                    # Inside this loop, `var` is bound by the `for` header!
                    continue
                if not check_stmts(s.body):
                    return False
            elif isinstance(s, IfStmt):
                if (
                    _expr_mentions_ident(s.cond, var)
                    or not check_stmts(s.then_body)
                    or any(
                        _expr_mentions_ident(b.cond, var) or not check_stmts(b.body)
                        for b in s.elseifs
                    )
                    or (s.else_body is not None and not check_stmts(s.else_body))
                ):
                    return False
            elif isinstance(s, (WhileStmt, RepeatStmt)):
                if _expr_mentions_ident(s.cond, var) or not check_stmts(s.body):
                    return False
            elif isinstance(s, DoStmt):
                if not check_stmts(s.body):
                    return False
            else:
                if _stmt_mentions_ident(s, var):
                    return False
        return True

    return check_stmts(stmts)


def _collect_for_vars(stmts: Sequence[Stmt], out: Set[str]) -> None:
    for s in stmts:
        if isinstance(s, NumericForStmt):
            out.add(s.var.name)
            _collect_for_vars(s.body, out)
        elif isinstance(s, IfStmt):
            _collect_for_vars(s.then_body, out)
            for br in s.elseifs:
                _collect_for_vars(br.body, out)
            if s.else_body is not None:
                _collect_for_vars(s.else_body, out)
        elif isinstance(s, (WhileStmt, RepeatStmt, DoStmt, GenericForStmt)):
            _collect_for_vars(s.body, out)


def _collect_virt_regs_in_order(
    stmts: Sequence[Stmt],
    virt_prefix: str,
    order: List[str],
    seen: Set[str],
) -> None:
    def visit_expr(e: Expr) -> None:
        if isinstance(e, IdentExpr):
            if _is_own_virt_reg(e.name, virt_prefix) and e.name not in seen:
                seen.add(e.name)
                order.append(e.name)
        elif isinstance(e, (ParenExpr, UnaryExpr, TypeAssertionExpr)):
            visit_expr(e.expr)
        elif isinstance(e, BinaryExpr):
            visit_expr(e.left)
            visit_expr(e.right)
        elif isinstance(e, IndexExpr):
            visit_expr(e.target)
            visit_expr(e.index)
        elif isinstance(e, FieldExpr):
            visit_expr(e.target)
        elif isinstance(e, CallExpr):
            visit_expr(e.callee)
            for a in e.args:
                visit_expr(a)
        elif isinstance(e, MethodCallExpr):
            visit_expr(e.receiver)
            for a in e.args:
                visit_expr(a)
        elif isinstance(e, TableExpr):
            for f in e.fields:
                if isinstance(f, (ArrayField, NamedField)):
                    visit_expr(f.value)
                elif isinstance(f, ComputedField):
                    visit_expr(f.key)
                    visit_expr(f.value)
        elif isinstance(e, IfExpr):
            visit_expr(e.cond)
            visit_expr(e.then_expr)
            for c, v in e.elseifs:
                visit_expr(c)
                visit_expr(v)
            visit_expr(e.else_expr)
        elif isinstance(e, FunctionExpr):
            # Upvalues belonging to THIS function referenced inside child closures!
            _collect_virt_regs_in_order(e.body, virt_prefix, order, seen)

    for s in stmts:
        if isinstance(s, LocalAssignStmt):
            for n in s.names:
                if _is_own_virt_reg(n.name, virt_prefix) and n.name not in seen:
                    seen.add(n.name)
                    order.append(n.name)
            for v in s.values:
                visit_expr(v)
        elif isinstance(s, AssignStmt):
            for t in s.targets:
                visit_expr(t)
            for v in s.values:
                visit_expr(v)
        elif isinstance(s, CompoundAssignStmt):
            visit_expr(s.target)
            visit_expr(s.value)
        elif isinstance(s, DoStmt):
            _collect_virt_regs_in_order(s.body, virt_prefix, order, seen)
        elif isinstance(s, (WhileStmt, RepeatStmt)):
            visit_expr(s.cond)
            _collect_virt_regs_in_order(s.body, virt_prefix, order, seen)
        elif isinstance(s, IfStmt):
            visit_expr(s.cond)
            _collect_virt_regs_in_order(s.then_body, virt_prefix, order, seen)
            for br in s.elseifs:
                visit_expr(br.cond)
                _collect_virt_regs_in_order(br.body, virt_prefix, order, seen)
            if s.else_body is not None:
                _collect_virt_regs_in_order(s.else_body, virt_prefix, order, seen)
        elif isinstance(s, NumericForStmt):
            if _is_own_virt_reg(s.var.name, virt_prefix) and s.var.name not in seen:
                seen.add(s.var.name)
                order.append(s.var.name)
            visit_expr(s.start)
            visit_expr(s.end)
            if s.step is not None:
                visit_expr(s.step)
            _collect_virt_regs_in_order(s.body, virt_prefix, order, seen)
        elif isinstance(s, GenericForStmt):
            for it in s.iterators:
                visit_expr(it)
            _collect_virt_regs_in_order(s.body, virt_prefix, order, seen)
        elif isinstance(s, ReturnStmt):
            for v in s.values:
                visit_expr(v)
        elif isinstance(s, ExprStmt):
            visit_expr(s.expr)


# =========================================================================
# AST query & substitution utilities
# =========================================================================


def _collect_idents_in_nested_functions(stmts: Sequence[Stmt]) -> Set[str]:
    out: Set[str] = set()

    def visit_e(e: Expr, in_fn: bool) -> None:
        if isinstance(e, IdentExpr):
            if in_fn:
                out.add(e.name)
        elif isinstance(e, FunctionExpr):
            for st in e.body:
                visit_s(st, True)
        elif isinstance(e, (ParenExpr, UnaryExpr, TypeAssertionExpr)):
            visit_e(e.expr, in_fn)
        elif isinstance(e, BinaryExpr):
            visit_e(e.left, in_fn)
            visit_e(e.right, in_fn)
        elif isinstance(e, IndexExpr):
            visit_e(e.target, in_fn)
            visit_e(e.index, in_fn)
        elif isinstance(e, FieldExpr):
            visit_e(e.target, in_fn)
        elif isinstance(e, CallExpr):
            visit_e(e.callee, in_fn)
            for a in e.args:
                visit_e(a, in_fn)
        elif isinstance(e, MethodCallExpr):
            visit_e(e.receiver, in_fn)
            for a in e.args:
                visit_e(a, in_fn)
        elif isinstance(e, TableExpr):
            for f in e.fields:
                if isinstance(f, (ArrayField, NamedField)):
                    visit_e(f.value, in_fn)
                elif isinstance(f, ComputedField):
                    visit_e(f.key, in_fn)
                    visit_e(f.value, in_fn)
        elif isinstance(e, IfExpr):
            visit_e(e.cond, in_fn)
            visit_e(e.then_expr, in_fn)
            for c, v in e.elseifs:
                visit_e(c, in_fn)
                visit_e(v, in_fn)
            visit_e(e.else_expr, in_fn)

    def visit_s(s: Stmt, in_fn: bool) -> None:
        if isinstance(s, LocalAssignStmt):
            for v in s.values:
                visit_e(v, in_fn)
        elif isinstance(s, AssignStmt):
            for t in s.targets:
                visit_e(t, in_fn)
            for v in s.values:
                visit_e(v, in_fn)
        elif isinstance(s, CompoundAssignStmt):
            visit_e(s.target, in_fn)
            visit_e(s.value, in_fn)
        elif isinstance(s, DoStmt):
            for st in s.body:
                visit_s(st, in_fn)
        elif isinstance(s, (WhileStmt, RepeatStmt)):
            visit_e(s.cond, in_fn)
            for st in s.body:
                visit_s(st, in_fn)
        elif isinstance(s, IfStmt):
            visit_e(s.cond, in_fn)
            for st in s.then_body:
                visit_s(st, in_fn)
            for br in s.elseifs:
                visit_e(br.cond, in_fn)
                for st in br.body:
                    visit_s(st, in_fn)
            if s.else_body is not None:
                for st in s.else_body:
                    visit_s(st, in_fn)
        elif isinstance(s, NumericForStmt):
            visit_e(s.start, in_fn)
            visit_e(s.end, in_fn)
            if s.step is not None:
                visit_e(s.step, in_fn)
            for st in s.body:
                visit_s(st, in_fn)
        elif isinstance(s, GenericForStmt):
            for it in s.iterators:
                visit_e(it, in_fn)
            for st in s.body:
                visit_s(st, in_fn)
        elif isinstance(s, ReturnStmt):
            for v in s.values:
                visit_e(v, in_fn)
        elif isinstance(s, ExprStmt):
            visit_e(s.expr, in_fn)

    for s in stmts:
        visit_s(s, False)
    return out


def _stmts_use_vararg(stmts: Sequence[Stmt]) -> bool:
    def in_expr(e: Expr) -> bool:
        if isinstance(e, VarArgExpr):
            return True
        if isinstance(e, FunctionExpr):
            return False  # inner function has its own vararg
        if isinstance(e, (ParenExpr, UnaryExpr, TypeAssertionExpr)):
            return in_expr(e.expr)
        if isinstance(e, BinaryExpr):
            return in_expr(e.left) or in_expr(e.right)
        if isinstance(e, IndexExpr):
            return in_expr(e.target) or in_expr(e.index)
        if isinstance(e, FieldExpr):
            return in_expr(e.target)
        if isinstance(e, CallExpr):
            return in_expr(e.callee) or any(in_expr(a) for a in e.args)
        if isinstance(e, MethodCallExpr):
            return in_expr(e.receiver) or any(in_expr(a) for a in e.args)
        if isinstance(e, TableExpr):
            for f in e.fields:
                if isinstance(f, (ArrayField, NamedField)):
                    if in_expr(f.value):
                        return True
                elif isinstance(f, ComputedField):
                    if in_expr(f.key) or in_expr(f.value):
                        return True
            return False
        if isinstance(e, IfExpr):
            return (
                in_expr(e.cond)
                or in_expr(e.then_expr)
                or any(in_expr(c) or in_expr(v) for c, v in e.elseifs)
                or in_expr(e.else_expr)
            )
        return False

    for s in stmts:
        if isinstance(s, LocalAssignStmt):
            if any(in_expr(v) for v in s.values):
                return True
        elif isinstance(s, AssignStmt):
            if any(in_expr(t) for t in s.targets) or any(in_expr(v) for v in s.values):
                return True
        elif isinstance(s, CompoundAssignStmt):
            if in_expr(s.target) or in_expr(s.value):
                return True
        elif isinstance(s, DoStmt):
            if _stmts_use_vararg(s.body):
                return True
        elif isinstance(s, (WhileStmt, RepeatStmt)):
            if in_expr(s.cond) or _stmts_use_vararg(s.body):
                return True
        elif isinstance(s, IfStmt):
            if (
                in_expr(s.cond)
                or _stmts_use_vararg(s.then_body)
                or any(in_expr(b.cond) or _stmts_use_vararg(b.body) for b in s.elseifs)
                or (s.else_body is not None and _stmts_use_vararg(s.else_body))
            ):
                return True
        elif isinstance(s, NumericForStmt):
            if (
                in_expr(s.start)
                or in_expr(s.end)
                or (s.step is not None and in_expr(s.step))
                or _stmts_use_vararg(s.body)
            ):
                return True
        elif isinstance(s, GenericForStmt):
            if any(in_expr(it) for it in s.iterators) or _stmts_use_vararg(s.body):
                return True
        elif isinstance(s, ReturnStmt):
            if any(in_expr(v) for v in s.values):
                return True
        elif isinstance(s, ExprStmt):
            if in_expr(s.expr):
                return True
    return False


def _collect_expr_idents(expr: Expr, out: Set[str]) -> None:
    if isinstance(expr, IdentExpr):
        out.add(expr.name)
    elif isinstance(expr, (ParenExpr, UnaryExpr, TypeAssertionExpr)):
        _collect_expr_idents(expr.expr, out)
    elif isinstance(expr, BinaryExpr):
        _collect_expr_idents(expr.left, out)
        _collect_expr_idents(expr.right, out)
    elif isinstance(expr, IndexExpr):
        _collect_expr_idents(expr.target, out)
        _collect_expr_idents(expr.index, out)
    elif isinstance(expr, FieldExpr):
        _collect_expr_idents(expr.target, out)
    elif isinstance(expr, CallExpr):
        _collect_expr_idents(expr.callee, out)
        for a in expr.args:
            _collect_expr_idents(a, out)
    elif isinstance(expr, MethodCallExpr):
        _collect_expr_idents(expr.receiver, out)
        for a in expr.args:
            _collect_expr_idents(a, out)
    elif isinstance(expr, TableExpr):
        for f in expr.fields:
            if isinstance(f, (ArrayField, NamedField)):
                _collect_expr_idents(f.value, out)
            elif isinstance(f, ComputedField):
                _collect_expr_idents(f.key, out)
                _collect_expr_idents(f.value, out)
    elif isinstance(expr, IfExpr):
        _collect_expr_idents(expr.cond, out)
        _collect_expr_idents(expr.then_expr, out)
        for c, v in expr.elseifs:
            _collect_expr_idents(c, out)
            _collect_expr_idents(v, out)
        _collect_expr_idents(expr.else_expr, out)
    elif isinstance(expr, FunctionExpr):
        for s in expr.body:
            _collect_stmt_all_idents(s, out)


def _collect_stmt_all_idents(stmt: Stmt, out: Set[str]) -> None:
    if isinstance(stmt, LocalAssignStmt):
        for n in stmt.names:
            out.add(n.name)
        for v in stmt.values:
            _collect_expr_idents(v, out)
    elif isinstance(stmt, AssignStmt):
        for t in stmt.targets:
            _collect_expr_idents(t, out)
        for v in stmt.values:
            _collect_expr_idents(v, out)
    elif isinstance(stmt, CompoundAssignStmt):
        _collect_expr_idents(stmt.target, out)
        _collect_expr_idents(stmt.value, out)
    elif isinstance(stmt, DoStmt):
        for s in stmt.body:
            _collect_stmt_all_idents(s, out)
    elif isinstance(stmt, (WhileStmt, RepeatStmt)):
        _collect_expr_idents(stmt.cond, out)
        for s in stmt.body:
            _collect_stmt_all_idents(s, out)
    elif isinstance(stmt, IfStmt):
        _collect_expr_idents(stmt.cond, out)
        for s in stmt.then_body:
            _collect_stmt_all_idents(s, out)
        for br in stmt.elseifs:
            _collect_expr_idents(br.cond, out)
            for s in br.body:
                _collect_stmt_all_idents(s, out)
        if stmt.else_body is not None:
            for s in stmt.else_body:
                _collect_stmt_all_idents(s, out)
    elif isinstance(stmt, NumericForStmt):
        out.add(stmt.var.name)
        _collect_expr_idents(stmt.start, out)
        _collect_expr_idents(stmt.end, out)
        if stmt.step is not None:
            _collect_expr_idents(stmt.step, out)
        for s in stmt.body:
            _collect_stmt_all_idents(s, out)
    elif isinstance(stmt, GenericForStmt):
        for v in stmt.vars:
            out.add(v.name)
        for it in stmt.iterators:
            _collect_expr_idents(it, out)
        for s in stmt.body:
            _collect_stmt_all_idents(s, out)
    elif isinstance(stmt, ReturnStmt):
        for v in stmt.values:
            _collect_expr_idents(v, out)
    elif isinstance(stmt, ExprStmt):
        _collect_expr_idents(stmt.expr, out)


def _collect_stmt_reads(stmt: Stmt, out: Set[str]) -> None:
    if isinstance(stmt, LocalAssignStmt):
        for v in stmt.values:
            _collect_expr_idents(v, out)
    elif isinstance(stmt, AssignStmt):
        for v in stmt.values:
            _collect_expr_idents(v, out)
        for t in stmt.targets:
            # Only non-bare-ident targets (like `t[k] = v` or `t.f = v`) READ `t`!
            if not isinstance(unwrap_paren(t), IdentExpr):
                _collect_expr_idents(t, out)
    elif isinstance(stmt, CompoundAssignStmt):
        _collect_expr_idents(stmt.target, out)
        _collect_expr_idents(stmt.value, out)
    elif isinstance(stmt, DoStmt):
        for s in stmt.body:
            _collect_stmt_reads(s, out)
    elif isinstance(stmt, (WhileStmt, RepeatStmt)):
        _collect_expr_idents(stmt.cond, out)
        for s in stmt.body:
            _collect_stmt_reads(s, out)
    elif isinstance(stmt, IfStmt):
        _collect_expr_idents(stmt.cond, out)
        for s in stmt.then_body:
            _collect_stmt_reads(s, out)
        for br in stmt.elseifs:
            _collect_expr_idents(br.cond, out)
            for s in br.body:
                _collect_stmt_reads(s, out)
        if stmt.else_body is not None:
            for s in stmt.else_body:
                _collect_stmt_reads(s, out)
    elif isinstance(stmt, NumericForStmt):
        _collect_expr_idents(stmt.start, out)
        _collect_expr_idents(stmt.end, out)
        if stmt.step is not None:
            _collect_expr_idents(stmt.step, out)
        for s in stmt.body:
            _collect_stmt_reads(s, out)
    elif isinstance(stmt, GenericForStmt):
        for it in stmt.iterators:
            _collect_expr_idents(it, out)
        for s in stmt.body:
            _collect_stmt_reads(s, out)
    elif isinstance(stmt, ReturnStmt):
        for v in stmt.values:
            _collect_expr_idents(v, out)
    elif isinstance(stmt, ExprStmt):
        _collect_expr_idents(stmt.expr, out)


def _expr_mentions_ident(expr: Expr, name: str) -> bool:
    return _count_ident_reads_in_expr(expr, name) > 0


def _stmt_mentions_ident(stmt: Stmt, name: str) -> bool:
    ids: Set[str] = set()
    _collect_stmt_all_idents(stmt, ids)
    return name in ids


def _count_ident_reads_in_expr(expr: Expr, target: str) -> int:
    if isinstance(expr, IdentExpr):
        return 1 if expr.name == target else 0
    if isinstance(expr, (ParenExpr, UnaryExpr, TypeAssertionExpr)):
        return _count_ident_reads_in_expr(expr.expr, target)
    if isinstance(expr, BinaryExpr):
        return _count_ident_reads_in_expr(expr.left, target) + _count_ident_reads_in_expr(
            expr.right, target
        )
    if isinstance(expr, IndexExpr):
        return _count_ident_reads_in_expr(expr.target, target) + _count_ident_reads_in_expr(
            expr.index, target
        )
    if isinstance(expr, FieldExpr):
        return _count_ident_reads_in_expr(expr.target, target)
    if isinstance(expr, CallExpr):
        return _count_ident_reads_in_expr(expr.callee, target) + sum(
            _count_ident_reads_in_expr(a, target) for a in expr.args
        )
    if isinstance(expr, MethodCallExpr):
        return _count_ident_reads_in_expr(expr.receiver, target) + sum(
            _count_ident_reads_in_expr(a, target) for a in expr.args
        )
    if isinstance(expr, TableExpr):
        total = 0
        for f in expr.fields:
            if isinstance(f, (ArrayField, NamedField)):
                total += _count_ident_reads_in_expr(f.value, target)
            elif isinstance(f, ComputedField):
                total += _count_ident_reads_in_expr(f.key, target) + _count_ident_reads_in_expr(
                    f.value, target
                )
        return total
    if isinstance(expr, IfExpr):
        return (
            _count_ident_reads_in_expr(expr.cond, target)
            + _count_ident_reads_in_expr(expr.then_expr, target)
            + sum(
                _count_ident_reads_in_expr(c, target) + _count_ident_reads_in_expr(v, target)
                for c, v in expr.elseifs
            )
            + _count_ident_reads_in_expr(expr.else_expr, target)
        )
    if isinstance(expr, FunctionExpr):
        return sum(_count_ident_reads_in_stmt(s, target) for s in expr.body)
    return 0


def _count_ident_reads_in_stmt(stmt: Stmt, target: str) -> int:
    if isinstance(stmt, LocalAssignStmt):
        return sum(_count_ident_reads_in_expr(v, target) for v in stmt.values)
    if isinstance(stmt, AssignStmt):
        vr = sum(_count_ident_reads_in_expr(v, target) for v in stmt.values)
        tr = sum(
            0 if isinstance(unwrap_paren(t), IdentExpr) else _count_ident_reads_in_expr(t, target)
            for t in stmt.targets
        )
        return vr + tr
    if isinstance(stmt, CompoundAssignStmt):
        return _count_ident_reads_in_expr(stmt.target, target) + _count_ident_reads_in_expr(
            stmt.value, target
        )
    if isinstance(stmt, DoStmt):
        return sum(_count_ident_reads_in_stmt(s, target) for s in stmt.body)
    if isinstance(stmt, (WhileStmt, RepeatStmt)):
        return _count_ident_reads_in_expr(stmt.cond, target) + sum(
            _count_ident_reads_in_stmt(s, target) for s in stmt.body
        )
    if isinstance(stmt, IfStmt):
        total = _count_ident_reads_in_expr(stmt.cond, target)
        total += sum(_count_ident_reads_in_stmt(s, target) for s in stmt.then_body)
        for br in stmt.elseifs:
            total += _count_ident_reads_in_expr(br.cond, target)
            total += sum(_count_ident_reads_in_stmt(s, target) for s in br.body)
        if stmt.else_body is not None:
            total += sum(_count_ident_reads_in_stmt(s, target) for s in stmt.else_body)
        return total
    if isinstance(stmt, NumericForStmt):
        total = _count_ident_reads_in_expr(stmt.start, target) + _count_ident_reads_in_expr(
            stmt.end, target
        )
        if stmt.step is not None:
            total += _count_ident_reads_in_expr(stmt.step, target)
        total += sum(_count_ident_reads_in_stmt(s, target) for s in stmt.body)
        return total
    if isinstance(stmt, GenericForStmt):
        return sum(_count_ident_reads_in_expr(e, target) for e in stmt.iterators) + sum(
            _count_ident_reads_in_stmt(s, target) for s in stmt.body
        )
    if isinstance(stmt, ReturnStmt):
        return sum(_count_ident_reads_in_expr(v, target) for v in stmt.values)
    if isinstance(stmt, ExprStmt):
        return _count_ident_reads_in_expr(stmt.expr, target)
    return 0


def _stmt_unconditionally_overwrites(stmt: Stmt, var: str) -> bool:
    if isinstance(stmt, AssignStmt):
        return any(
            isinstance(unwrap_paren(t), IdentExpr) and unwrap_paren(t).name == var  # type: ignore[union-attr]
            for t in stmt.targets
        )
    return False


def _stmt_writes_ident(stmt: Stmt, var: str) -> bool:
    if isinstance(stmt, AssignStmt):
        return any(
            isinstance(unwrap_paren(t), IdentExpr) and unwrap_paren(t).name == var  # type: ignore[union-attr]
            for t in stmt.targets
        )
    if isinstance(stmt, CompoundAssignStmt):
        ut = unwrap_paren(stmt.target)
        return isinstance(ut, IdentExpr) and ut.name == var
    if isinstance(stmt, (DoStmt, WhileStmt, RepeatStmt, NumericForStmt, GenericForStmt)):
        return any(_stmt_writes_ident(s, var) for s in stmt.body)
    if isinstance(stmt, IfStmt):
        return (
            any(_stmt_writes_ident(s, var) for s in stmt.then_body)
            or any(any(_stmt_writes_ident(s, var) for s in b.body) for b in stmt.elseifs)
            or (stmt.else_body is not None and any(_stmt_writes_ident(s, var) for s in stmt.else_body))
        )
    return False


def _stmt_assigns_index_of(stmt: Stmt, var: str) -> bool:
    if isinstance(stmt, AssignStmt):
        for t in stmt.targets:
            ut = unwrap_paren(t)
            if isinstance(ut, (IndexExpr, FieldExpr)):
                if _expr_mentions_ident(ut.target, var):
                    return True
    return False


def _is_dead_in_tail(var: str, tail: Sequence[Stmt]) -> bool:
    for s in tail:
        if _count_ident_reads_in_stmt(s, var) > 0:
            return False
        if _stmt_unconditionally_overwrites(s, var):
            return True
        if isinstance(s, (ReturnStmt, BreakStmt, ContinueStmt)):
            return True
        if _stmt_has_control_flow(s):
            # Conservative: we already checked `_count_ident_reads_in_stmt(s, var) == 0` above!
            continue
    return True


def _stmt_has_control_flow(stmt: Stmt) -> bool:
    return isinstance(
        stmt,
        (IfStmt, WhileStmt, RepeatStmt, NumericForStmt, GenericForStmt, DoStmt),
    )


def _expr_has_call(expr: Expr) -> bool:
    if isinstance(expr, (CallExpr, MethodCallExpr)):
        return True
    if isinstance(expr, (ParenExpr, UnaryExpr, TypeAssertionExpr)):
        return _expr_has_call(expr.expr)
    if isinstance(expr, BinaryExpr):
        return _expr_has_call(expr.left) or _expr_has_call(expr.right)
    if isinstance(expr, IndexExpr):
        return _expr_has_call(expr.target) or _expr_has_call(expr.index)
    if isinstance(expr, FieldExpr):
        return _expr_has_call(expr.target)
    if isinstance(expr, TableExpr):
        for f in expr.fields:
            if isinstance(f, (ArrayField, NamedField)):
                if _expr_has_call(f.value):
                    return True
            elif isinstance(f, ComputedField):
                if _expr_has_call(f.key) or _expr_has_call(f.value):
                    return True
        return False
    if isinstance(expr, IfExpr):
        return (
            _expr_has_call(expr.cond)
            or _expr_has_call(expr.then_expr)
            or any(_expr_has_call(c) or _expr_has_call(v) for c, v in expr.elseifs)
            or _expr_has_call(expr.else_expr)
        )
    return False


def _stmt_has_call(stmt: Stmt) -> bool:
    if isinstance(stmt, LocalAssignStmt):
        return any(_expr_has_call(v) for v in stmt.values)
    if isinstance(stmt, AssignStmt):
        return any(_expr_has_call(t) for t in stmt.targets) or any(
            _expr_has_call(v) for v in stmt.values
        )
    if isinstance(stmt, CompoundAssignStmt):
        return _expr_has_call(stmt.target) or _expr_has_call(stmt.value)
    if isinstance(stmt, ReturnStmt):
        return any(_expr_has_call(v) for v in stmt.values)
    if isinstance(stmt, ExprStmt):
        return _expr_has_call(stmt.expr)
    return True


def _expr_complexity(expr: Expr) -> int:
    if isinstance(expr, (NilExpr, BoolExpr, NumberExpr, StringExpr, IdentExpr, VarArgExpr)):
        return 1
    if isinstance(expr, (ParenExpr, UnaryExpr)):
        return 1 + _expr_complexity(expr.expr)
    if isinstance(expr, BinaryExpr):
        return 1 + _expr_complexity(expr.left) + _expr_complexity(expr.right)
    if isinstance(expr, FieldExpr):
        return 1 + _expr_complexity(expr.target)
    if isinstance(expr, IndexExpr):
        return 1 + _expr_complexity(expr.target) + _expr_complexity(expr.index)
    if isinstance(expr, CallExpr):
        return 1 + _expr_complexity(expr.callee) + sum(_expr_complexity(a) for a in expr.args)
    if isinstance(expr, MethodCallExpr):
        return 1 + _expr_complexity(expr.receiver) + sum(_expr_complexity(a) for a in expr.args)
    return 100


def _subst_expr_in_stmt(stmt: Stmt, mp: Dict[str, Expr]) -> Stmt:
    if isinstance(stmt, LocalAssignStmt):
        return LocalAssignStmt(
            names=stmt.names,
            values=[_subst_expr_in_expr(v, mp) for v in stmt.values],
            span=stmt.span,
        )
    if isinstance(stmt, AssignStmt):
        return AssignStmt(
            targets=[
                # Never replace a bare target identifier!
                t if isinstance(unwrap_paren(t), IdentExpr) else _subst_expr_in_expr(t, mp)
                for t in stmt.targets
            ],
            values=[_subst_expr_in_expr(v, mp) for v in stmt.values],
            span=stmt.span,
        )
    if isinstance(stmt, CompoundAssignStmt):
        return CompoundAssignStmt(
            target=stmt.target,
            op=stmt.op,
            value=_subst_expr_in_expr(stmt.value, mp),
            span=stmt.span,
        )
    if isinstance(stmt, IfStmt):
        return IfStmt(
            cond=_subst_expr_in_expr(stmt.cond, mp),
            then_body=stmt.then_body,
            elseifs=stmt.elseifs,
            else_body=stmt.else_body,
            span=stmt.span,
        )
    if isinstance(stmt, ReturnStmt):
        return ReturnStmt(values=[_subst_expr_in_expr(v, mp) for v in stmt.values], span=stmt.span)
    if isinstance(stmt, ExprStmt):
        return ExprStmt(expr=_subst_expr_in_expr(stmt.expr, mp), span=stmt.span)
    return stmt


def _subst_expr_in_expr(expr: Expr, mp: Dict[str, Expr]) -> Expr:
    if isinstance(expr, IdentExpr):
        repl = mp.get(expr.name)
        if repl is not None:
            return repl
        return expr
    if isinstance(expr, ParenExpr):
        return _subst_expr_in_expr(expr.expr, mp)
    if isinstance(expr, UnaryExpr):
        return UnaryExpr(op=expr.op, expr=_subst_expr_in_expr(expr.expr, mp), span=expr.span)
    if isinstance(expr, BinaryExpr):
        return BinaryExpr(
            op=expr.op,
            left=_subst_expr_in_expr(expr.left, mp),
            right=_subst_expr_in_expr(expr.right, mp),
            span=expr.span,
        )
    if isinstance(expr, IndexExpr):
        return IndexExpr(
            target=_subst_expr_in_expr(expr.target, mp),
            index=_subst_expr_in_expr(expr.index, mp),
            span=expr.span,
        )
    if isinstance(expr, FieldExpr):
        return FieldExpr(target=_subst_expr_in_expr(expr.target, mp), field=expr.field, span=expr.span)
    if isinstance(expr, CallExpr):
        return CallExpr(
            callee=_subst_expr_in_expr(expr.callee, mp),
            args=[_subst_expr_in_expr(a, mp) for a in expr.args],
            span=expr.span,
        )
    if isinstance(expr, MethodCallExpr):
        return MethodCallExpr(
            receiver=_subst_expr_in_expr(expr.receiver, mp),
            method=expr.method,
            args=[_subst_expr_in_expr(a, mp) for a in expr.args],
            span=expr.span,
        )
    if isinstance(expr, TableExpr):
        new_fields: List[TableField] = []
        for f in expr.fields:
            if isinstance(f, ArrayField):
                new_fields.append(ArrayField(value=_subst_expr_in_expr(f.value, mp)))
            elif isinstance(f, NamedField):
                new_fields.append(NamedField(key=f.key, value=_subst_expr_in_expr(f.value, mp)))
            elif isinstance(f, ComputedField):
                new_fields.append(
                    ComputedField(
                        key=_subst_expr_in_expr(f.key, mp),
                        value=_subst_expr_in_expr(f.value, mp),
                    )
                )
        return TableExpr(fields=new_fields, span=expr.span)
    if isinstance(expr, IfExpr):
        return IfExpr(
            cond=_subst_expr_in_expr(expr.cond, mp),
            then_expr=_subst_expr_in_expr(expr.then_expr, mp),
            elseifs=[(_subst_expr_in_expr(c, mp), _subst_expr_in_expr(v, mp)) for c, v in expr.elseifs],
            else_expr=_subst_expr_in_expr(expr.else_expr, mp),
            span=expr.span,
        )
    return expr


def _rename_idents_stmts(stmts: List[Stmt], mp: Dict[str, str]) -> List[Stmt]:
    return [_rename_idents_stmt(s, mp) for s in stmts]


def _rename_idents_stmt(stmt: Stmt, mp: Dict[str, str]) -> Stmt:
    if isinstance(stmt, LocalAssignStmt):
        return LocalAssignStmt(
            names=[
                Param(name=mp.get(p.name, p.name), type_ann=p.type_ann, span=p.span)
                for p in stmt.names
            ],
            values=[_rename_idents_expr(v, mp) for v in stmt.values],
            span=stmt.span,
        )
    if isinstance(stmt, AssignStmt):
        return AssignStmt(
            targets=[_rename_idents_expr(t, mp) for t in stmt.targets],
            values=[_rename_idents_expr(v, mp) for v in stmt.values],
            span=stmt.span,
        )
    if isinstance(stmt, CompoundAssignStmt):
        return CompoundAssignStmt(
            target=_rename_idents_expr(stmt.target, mp),
            op=stmt.op,
            value=_rename_idents_expr(stmt.value, mp),
            span=stmt.span,
        )
    if isinstance(stmt, DoStmt):
        return DoStmt(body=_rename_idents_stmts(stmt.body, mp), span=stmt.span)
    if isinstance(stmt, WhileStmt):
        return WhileStmt(
            cond=_rename_idents_expr(stmt.cond, mp),
            body=_rename_idents_stmts(stmt.body, mp),
            span=stmt.span,
        )
    if isinstance(stmt, RepeatStmt):
        return RepeatStmt(
            body=_rename_idents_stmts(stmt.body, mp),
            cond=_rename_idents_expr(stmt.cond, mp),
            span=stmt.span,
        )
    if isinstance(stmt, IfStmt):
        return IfStmt(
            cond=_rename_idents_expr(stmt.cond, mp),
            then_body=_rename_idents_stmts(stmt.then_body, mp),
            elseifs=[
                ElseIfBranch(
                    cond=_rename_idents_expr(br.cond, mp),
                    body=_rename_idents_stmts(br.body, mp),
                    span=br.span,
                )
                for br in stmt.elseifs
            ],
            else_body=_rename_idents_stmts(stmt.else_body, mp) if stmt.else_body is not None else None,
            span=stmt.span,
        )
    if isinstance(stmt, NumericForStmt):
        new_var = Param(
            name=mp.get(stmt.var.name, stmt.var.name),
            type_ann=stmt.var.type_ann,
            span=stmt.var.span,
        )
        return NumericForStmt(
            var=new_var,
            start=_rename_idents_expr(stmt.start, mp),
            end=_rename_idents_expr(stmt.end, mp),
            step=_rename_idents_expr(stmt.step, mp) if stmt.step is not None else None,
            body=_rename_idents_stmts(stmt.body, mp),
            span=stmt.span,
        )
    if isinstance(stmt, GenericForStmt):
        return GenericForStmt(
            vars=stmt.vars,
            iterators=[_rename_idents_expr(e, mp) for e in stmt.iterators],
            body=_rename_idents_stmts(stmt.body, mp),
            span=stmt.span,
        )
    if isinstance(stmt, ReturnStmt):
        return ReturnStmt(values=[_rename_idents_expr(v, mp) for v in stmt.values], span=stmt.span)
    if isinstance(stmt, ExprStmt):
        return ExprStmt(expr=_rename_idents_expr(stmt.expr, mp), span=stmt.span)
    return stmt


def _rename_idents_expr(expr: Expr, mp: Dict[str, str]) -> Expr:
    if isinstance(expr, IdentExpr):
        return IdentExpr(name=mp.get(expr.name, expr.name), span=expr.span)
    if isinstance(expr, ParenExpr):
        return _rename_idents_expr(expr.expr, mp)
    if isinstance(expr, UnaryExpr):
        return UnaryExpr(op=expr.op, expr=_rename_idents_expr(expr.expr, mp), span=expr.span)
    if isinstance(expr, BinaryExpr):
        return BinaryExpr(
            op=expr.op,
            left=_rename_idents_expr(expr.left, mp),
            right=_rename_idents_expr(expr.right, mp),
            span=expr.span,
        )
    if isinstance(expr, IndexExpr):
        return IndexExpr(
            target=_rename_idents_expr(expr.target, mp),
            index=_rename_idents_expr(expr.index, mp),
            span=expr.span,
        )
    if isinstance(expr, FieldExpr):
        return FieldExpr(target=_rename_idents_expr(expr.target, mp), field=expr.field, span=expr.span)
    if isinstance(expr, CallExpr):
        return CallExpr(
            callee=_rename_idents_expr(expr.callee, mp),
            args=[_rename_idents_expr(a, mp) for a in expr.args],
            span=expr.span,
        )
    if isinstance(expr, MethodCallExpr):
        return MethodCallExpr(
            receiver=_rename_idents_expr(expr.receiver, mp),
            method=expr.method,
            args=[_rename_idents_expr(a, mp) for a in expr.args],
            span=expr.span,
        )
    if isinstance(expr, TableExpr):
        new_fields: List[TableField] = []
        for f in expr.fields:
            if isinstance(f, ArrayField):
                new_fields.append(ArrayField(value=_rename_idents_expr(f.value, mp)))
            elif isinstance(f, NamedField):
                new_fields.append(NamedField(key=f.key, value=_rename_idents_expr(f.value, mp)))
            elif isinstance(f, ComputedField):
                new_fields.append(
                    ComputedField(
                        key=_rename_idents_expr(f.key, mp),
                        value=_rename_idents_expr(f.value, mp),
                    )
                )
        return TableExpr(fields=new_fields, span=expr.span)
    if isinstance(expr, IfExpr):
        return IfExpr(
            cond=_rename_idents_expr(expr.cond, mp),
            then_expr=_rename_idents_expr(expr.then_expr, mp),
            elseifs=[(_rename_idents_expr(c, mp), _rename_idents_expr(v, mp)) for c, v in expr.elseifs],
            else_expr=_rename_idents_expr(expr.else_expr, mp),
            span=expr.span,
        )
    if isinstance(expr, FunctionExpr):
        # Rename upvalue references inside child closures (respecting param shadowing!)
        pset = {p.name for p in expr.params}
        filtered = {k: v for k, v in mp.items() if k not in pset}
        return FunctionExpr(
            params=expr.params,
            has_vararg=expr.has_vararg,
            return_type=expr.return_type,
            body=_rename_idents_stmts(expr.body, filtered),
            span=expr.span,
        )
    return expr
