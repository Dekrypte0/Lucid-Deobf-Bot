"""CFG recovery, unflattening, register un-shuffling, and string decryption (port of src/cfg_recover.rs)."""

from __future__ import annotations

import math
from collections import deque
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Sequence, Set, Tuple, Union

from .ast_nodes import (
    ArrayField,
    AssignStmt,
    BinaryExpr,
    BoolExpr,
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
)
from .eval import BootstrapInfo, FuncDef, MicroEval
from .simplify import (
    FoldCtx,
    eval_const_int,
    eval_const_num,
    exprs_syntactically_equal,
    match_env_index,
    simplify_stmts,
    unwrap_paren,
)


_SLOT_KIND_ORDER: Dict[str, int] = {
    "cell": 0,
    "scalar": 1,
    "spill": 2,
    "env": 3,
}


@dataclass(frozen=True)
class Slot:
    """A mutable storage slot used by Fulcrum's register allocator.

    Kinds:
    - "cell": 1-element table cell `bA[1]`
    - "scalar": plain local scalar register (`polsec.net`): `aT`
    - "spill": spill cell in `env_table[spill_key][idx][1]` (`polsec.net`)
    - "env": scratch slot in `env_table[key]`
    """

    kind: str
    value: Union[str, int]

    @classmethod
    def cell(cls, name: str) -> Slot:
        return cls(kind="cell", value=name)

    @classmethod
    def scalar(cls, name: str) -> Slot:
        return cls(kind="scalar", value=name)

    @classmethod
    def spill(cls, idx: int) -> Slot:
        return cls(kind="spill", value=idx)

    @classmethod
    def env(cls, key: int) -> Slot:
        return cls(kind="env", value=key)

    def to_var_name(self) -> str:
        if self.kind == "cell":
            return f"_r_{self.value}"
        if self.kind == "scalar":
            return f"_s_{self.value}"
        if self.kind == "spill":
            return f"_sp_{self.value}"
        if self.kind == "env":
            return f"_e_{self.value}"
        raise ValueError(f"Unknown Slot kind: {self.kind!r}")

    def __lt__(self, other: object) -> bool:
        if not isinstance(other, Slot):
            return NotImplemented
        r1 = _SLOT_KIND_ORDER.get(self.kind, 99)
        r2 = _SLOT_KIND_ORDER.get(other.kind, 99)
        if r1 != r2:
            return r1 < r2
        return self.value < other.value  # type: ignore[operator]

    def __le__(self, other: object) -> bool:
        if not isinstance(other, Slot):
            return NotImplemented
        return self == other or self < other

    def __gt__(self, other: object) -> bool:
        if not isinstance(other, Slot):
            return NotImplemented
        return other < self

    def __ge__(self, other: object) -> bool:
        if not isinstance(other, Slot):
            return NotImplemented
        return self == other or other < self


@dataclass
class DecryptorEnv:
    """Shared decryptor environment inherited by nested closures from outer function(s)."""

    env_table: str = ""
    char_keys: List[int] = field(default_factory=list)
    decryptors: Dict[str, FuncDef] = field(default_factory=dict)


@dataclass
class Edge:
    target: int
    moves: List[Tuple[Slot, Slot]] = field(default_factory=list)
    extra_stmts: List[Stmt] = field(default_factory=list)


@dataclass
class TermJump:
    edge: Edge


@dataclass
class TermBranch:
    cond: Expr
    then_edge: Edge
    else_edge: Edge


@dataclass
class TermReturn:
    values: List[Expr]


@dataclass
class TermHang:
    pass


Terminator = Union[TermJump, TermBranch, TermReturn, TermHang]


@dataclass
class BasicBlock:
    id: int
    stmts: List[Stmt]
    term: Terminator


@dataclass
class RecoveredFunction:
    """Recovered CFG of a single Fulcrum function, after:
    - opaque predicate folding
    - dispatcher unflattening
    - register un-shuffling
    - string decryption & env-lookup normalization
    """

    env_table: str
    getfenv_keys: Set[int]
    string_lib_keys: Set[int]
    char_keys: Set[int]
    format_keys: Set[int]
    spill_key: Optional[int]
    unpacked_params: List[str]
    declared_string_caches: Set[str]
    decrypted_strings: Dict[str, str]
    decryptor_env: DecryptorEnv
    cell_locals: Set[str]
    scalar_locals: Set[str]
    blocks: List[BasicBlock]


@dataclass(frozen=True)
class _StateTuple:
    mode: bool
    a: int
    b: int
    c: int
    d: int


@dataclass(frozen=True)
class _DispatchValBool:
    value: bool


@dataclass(frozen=True)
class _DispatchValNum:
    value: float


_DispatchVal = Union[_DispatchValBool, _DispatchValNum]


def _dval_truthy(v: _DispatchVal) -> bool:
    if isinstance(v, _DispatchValBool):
        return v.value
    return True


def _dval_as_num(v: _DispatchVal) -> Optional[float]:
    if isinstance(v, _DispatchValNum):
        return v.value
    return None


def _dval_eq(a: _DispatchVal, b: _DispatchVal) -> bool:
    if isinstance(a, _DispatchValBool) and isinstance(b, _DispatchValBool):
        return a.value == b.value
    if isinstance(a, _DispatchValNum) and isinstance(b, _DispatchValNum):
        return abs(a.value - b.value) < 1e-9
    return False


def _is_bit32_bxor(expr: Expr) -> bool:
    u = unwrap_paren(expr)
    if isinstance(u, FieldExpr) and u.field == "bxor":
        t = unwrap_paren(u.target)
        return isinstance(t, IdentExpr) and t.name == "bit32"
    return False


def _is_bxor_callee(callee: Expr, bxor_var: Optional[str]) -> bool:
    if _is_bit32_bxor(callee):
        return True
    if bxor_var is not None:
        u = unwrap_paren(callee)
        if isinstance(u, IdentExpr):
            return u.name == bxor_var
    return False


@dataclass
class _DispatcherMeta:
    key_var: str
    bxor_var: Optional[str]
    mode_var: Optional[str]
    st_a: str
    st_b: str
    st_c: Optional[str]
    st_d: Optional[str]
    st_a2: Optional[str]
    st_c2: Optional[str]
    state_vars: Set[str]
    init_state: _StateTuple

    def all_state_var(self, name: str) -> bool:
        return name in self.state_vars

    def eval_dispatch_expr(self, expr: Expr, st: _StateTuple) -> Optional[_DispatchVal]:
        return self.eval_dispatch_expr_env(expr, st, {})

    def eval_dispatch_expr_env(
        self,
        expr: Expr,
        st: _StateTuple,
        env: Dict[str, _DispatchVal],
    ) -> Optional[_DispatchVal]:
        u = unwrap_paren(expr)
        if isinstance(u, BoolExpr):
            return _DispatchValBool(u.value)
        if isinstance(u, NumberExpr):
            return _DispatchValNum(u.value)
        if isinstance(u, IdentExpr):
            name = u.name
            if name in env:
                return env[name]
            if self.mode_var == name:
                return _DispatchValBool(st.mode)
            if name == self.key_var:
                return _DispatchValNum(0.0)
            if name == self.st_a or self.st_a2 == name:
                return _DispatchValNum(float(st.a))
            if name == self.st_b:
                return _DispatchValNum(float(st.b))
            if self.st_c == name or self.st_c2 == name:
                return _DispatchValNum(float(st.c))
            if self.st_d == name:
                return _DispatchValNum(float(st.d))
            return None
        if isinstance(u, UnaryExpr):
            v = self.eval_dispatch_expr_env(u.expr, st, env)
            if v is None:
                return None
            if u.op == "not":
                return _DispatchValBool(not _dval_truthy(v))
            if u.op == "-":
                n = _dval_as_num(v)
                return _DispatchValNum(-n) if n is not None else None
            return None
        if isinstance(u, BinaryExpr):
            op = u.op
            if op == "and":
                l = self.eval_dispatch_expr_env(u.left, st, env)
                if l is None:
                    return None
                if not _dval_truthy(l):
                    return l
                return self.eval_dispatch_expr_env(u.right, st, env)
            if op == "or":
                l = self.eval_dispatch_expr_env(u.left, st, env)
                if l is None:
                    return None
                if _dval_truthy(l):
                    return l
                return self.eval_dispatch_expr_env(u.right, st, env)
            l = self.eval_dispatch_expr_env(u.left, st, env)
            r = self.eval_dispatch_expr_env(u.right, st, env)
            if l is None or r is None:
                return None
            if op == "==":
                return _DispatchValBool(_dval_eq(l, r))
            if op == "~=":
                return _DispatchValBool(not _dval_eq(l, r))
            ln = _dval_as_num(l)
            rn = _dval_as_num(r)
            if ln is None or rn is None:
                return None
            if op == "+":
                return _DispatchValNum(ln + rn)
            if op == "-":
                return _DispatchValNum(ln - rn)
            if op == "*":
                return _DispatchValNum(ln * rn)
            if op == "//":
                if rn == 0.0:
                    return None
                return _DispatchValNum(float(math.floor(ln / rn)))
            if op == "%":
                if rn == 0.0:
                    return None
                return _DispatchValNum(ln - math.floor(ln / rn) * rn)
            if op == "<":
                return _DispatchValBool(ln < rn)
            if op == "<=":
                return _DispatchValBool(ln <= rn)
            if op == ">":
                return _DispatchValBool(ln > rn)
            if op == ">=":
                return _DispatchValBool(ln >= rn)
            return None
        if isinstance(u, CallExpr) and len(u.args) == 2 and _is_bxor_callee(u.callee, self.bxor_var):
            lv = self.eval_dispatch_expr_env(u.args[0], st, env)
            rv = self.eval_dispatch_expr_env(u.args[1], st, env)
            if lv is None or rv is None:
                return None
            ln = _dval_as_num(lv)
            rn = _dval_as_num(rv)
            if ln is None or rn is None:
                return None
            x = (int(ln) & 0xFFFFFFFF) ^ (int(rn) & 0xFFFFFFFF)
            return _DispatchValNum(float(x))
        if isinstance(u, IfExpr):
            cv = self.eval_dispatch_expr_env(u.cond, st, env)
            if cv is None:
                return None
            if _dval_truthy(cv):
                return self.eval_dispatch_expr_env(u.then_expr, st, env)
            for c, e in u.elseifs:
                ecv = self.eval_dispatch_expr_env(c, st, env)
                if ecv is None:
                    return None
                if _dval_truthy(ecv):
                    return self.eval_dispatch_expr_env(e, st, env)
            return self.eval_dispatch_expr_env(u.else_expr, st, env)
        return None


@dataclass
class SlotCtx:
    env_table: str
    cell_locals: Set[str]
    scalar_locals: Set[str]
    spill_key: Optional[int]

    def expr_to_slot(self, expr: Expr) -> Optional[Slot]:
        u = unwrap_paren(expr)
        if isinstance(u, IdentExpr):
            if u.name in self.scalar_locals:
                return Slot.scalar(u.name)
            return None
        if isinstance(u, IndexExpr):
            idx = eval_const_int(u.index)
            if idx is None:
                return None
            # Case 1: `cell[1]`
            if idx == 1:
                t = unwrap_paren(u.target)
                if isinstance(t, IdentExpr) and t.name in self.cell_locals:
                    return Slot.cell(t.name)
                # Case 2: `env[spill_key][k][1]`
                if self.spill_key is not None and isinstance(t, IndexExpr):
                    spill_idx = eval_const_int(t.index)
                    if spill_idx is not None:
                        t2 = unwrap_paren(t.target)
                        if isinstance(t2, IndexExpr):
                            t3 = unwrap_paren(t2.target)
                            if (
                                isinstance(t3, IdentExpr)
                                and t3.name == self.env_table
                                and eval_const_int(t2.index) == self.spill_key
                            ):
                                return Slot.spill(spill_idx)
            # Case 3: `env[k]` (not spill_key)
            t = unwrap_paren(u.target)
            if isinstance(t, IdentExpr) and t.name == self.env_table and self.spill_key != idx:
                return Slot.env(idx)
            return None
        return None

    def expr_to_bare_spill(self, expr: Expr) -> Optional[int]:
        """Recognize a bare spill cell table `env[spill_key][idx]` (without `[1]`), passed as an upvalue arg."""
        if self.spill_key is None:
            return None
        u = unwrap_paren(expr)
        if isinstance(u, IndexExpr):
            spill_idx = eval_const_int(u.index)
            if spill_idx is None:
                return None
            t2 = unwrap_paren(u.target)
            if isinstance(t2, IndexExpr):
                t3 = unwrap_paren(t2.target)
                if (
                    isinstance(t3, IdentExpr)
                    and t3.name == self.env_table
                    and eval_const_int(t2.index) == self.spill_key
                ):
                    return spill_idx
        return None

    def slot_to_expr(self, slot: Slot) -> Expr:
        if slot.kind == "cell":
            return IndexExpr(
                target=IdentExpr(name=str(slot.value), span=dummy_span()),
                index=NumberExpr(raw="1", value=1.0, span=dummy_span()),
                span=dummy_span(),
            )
        if slot.kind == "scalar":
            return IdentExpr(name=str(slot.value), span=dummy_span())
        if slot.kind == "spill":
            sk = self.spill_key if self.spill_key is not None else 0
            idx = int(slot.value)
            return IndexExpr(
                target=IndexExpr(
                    target=IndexExpr(
                        target=IdentExpr(name=self.env_table, span=dummy_span()),
                        index=NumberExpr(raw=str(sk), value=float(sk), span=dummy_span()),
                        span=dummy_span(),
                    ),
                    index=NumberExpr(raw=str(idx), value=float(idx), span=dummy_span()),
                    span=dummy_span(),
                ),
                index=NumberExpr(raw="1", value=1.0, span=dummy_span()),
                span=dummy_span(),
            )
        if slot.kind == "env":
            k = int(slot.value)
            return IndexExpr(
                target=IdentExpr(name=self.env_table, span=dummy_span()),
                index=NumberExpr(raw=str(k), value=float(k), span=dummy_span()),
                span=dummy_span(),
            )
        raise ValueError(f"Unknown Slot kind: {slot.kind!r}")


def recover_function(
    boot: BootstrapInfo,
    parent_decryptor: Optional[DecryptorEnv] = None,
) -> RecoveredFunction:
    """Recover the unflattened, un-shuffled, string-decrypted CFG of a bootstrapped Fulcrum function."""
    raw_body = boot.inner_func.body

    # 1. Find the dispatcher loop index (last While or Repeat in the function body)
    loop_idx: Optional[int] = None
    for i in range(len(raw_body) - 1, -1, -1):
        if isinstance(raw_body[i], (WhileStmt, RepeatStmt)):
            loop_idx = i
            break
    if loop_idx is None:
        raise RuntimeError("No dispatcher while/repeat loop found in Fulcrum function")

    # 2. Preliminary scan of prologue to identify `key_var` so FoldCtx can cancel `(key + A) - (key + B)`
    key_var = _find_key_var(raw_body[:loop_idx])

    # 3. Fold opaque predicates & affine expressions across the entire function body
    fold_ctx = FoldCtx.from_bootstrap(
        boot.env_table_name,
        boot.env_consts,
        raw_body,
        key_var,
    )
    simplified_body = simplify_stmts(list(raw_body), fold_ctx)

    simp_loop_idx: Optional[int] = None
    for i in range(len(simplified_body) - 1, -1, -1):
        if isinstance(simplified_body[i], (WhileStmt, RepeatStmt)):
            simp_loop_idx = i
            break
    if simp_loop_idx is None:
        raise RuntimeError("Dispatcher loop disappeared after simplification")

    # 4. Parse prologue declarations & initial state tuple
    prologue = simplified_body[:simp_loop_idx]
    (
        declared_string_caches,
        cell_locals,
        scalar_locals,
        spill_key,
        unpacked_params,
        pre_loop_stmts,
        meta,
    ) = _parse_prologue(prologue, boot.env_table_name, key_var)

    # 5. Extract dispatcher loop body
    loop_stmt = simplified_body[simp_loop_idx]
    if isinstance(loop_stmt, (WhileStmt, RepeatStmt)):
        dispatch_body = loop_stmt.body
    else:
        raise RuntimeError("Unreachable: dispatcher loop is not WhileStmt or RepeatStmt")

    # 6. Concrete state-tuple BFS over the dispatch tree!
    slot_ctx = SlotCtx(
        env_table=boot.env_table_name,
        cell_locals=set(cell_locals),
        scalar_locals=set(scalar_locals),
        spill_key=spill_key,
    )

    blocks, _leaf_to_id = _bfs_unflatten(dispatch_body, meta, slot_ctx, pre_loop_stmts)

    # 7. Un-shuffle physical slots across the CFG via bijective layout propagation!
    _unshuffle_cfg(blocks, slot_ctx)

    # 8. Identify env-table setup (`getfenv`, `string`, `string.char`, `string.format`) & 4 decryptors
    if parent_decryptor is not None:
        decryptor_env = DecryptorEnv(
            env_table=parent_decryptor.env_table,
            char_keys=list(parent_decryptor.char_keys),
            decryptors=dict(parent_decryptor.decryptors),
        )
    else:
        decryptor_env = DecryptorEnv()

    getfenv_keys: Set[int] = set()
    string_lib_keys: Set[int] = set()
    char_keys: Set[int] = set()
    format_keys: Set[int] = set()

    _extract_env_and_decryptors(
        blocks,
        boot.env_table_name,
        spill_key,
        getfenv_keys,
        string_lib_keys,
        char_keys,
        format_keys,
        decryptor_env,
    )

    # 9. Run string decryption over the un-shuffled CFG (and strip string-init blocks)
    decrypted_strings = _decrypt_strings_in_cfg(
        blocks,
        slot_ctx,
        decryptor_env,
        declared_string_caches,
    )

    # 10. Collapse empty pass-through jump blocks so CFG is lean & clean
    collapse_empty_blocks(blocks)

    return RecoveredFunction(
        env_table=boot.env_table_name,
        getfenv_keys=getfenv_keys,
        string_lib_keys=string_lib_keys,
        char_keys=char_keys,
        format_keys=format_keys,
        spill_key=spill_key,
        unpacked_params=unpacked_params,
        declared_string_caches=declared_string_caches,
        decrypted_strings=decrypted_strings,
        decryptor_env=decryptor_env,
        cell_locals=cell_locals,
        scalar_locals=scalar_locals,
        blocks=blocks,
    )


def _find_key_var(prologue: Sequence[Stmt]) -> str:
    # Look backwards from the end of prologue:
    # Last LocalAssign is state vars (`local cl, cm, cn, co, cp, cq = ...`)
    # Before it is mode_var (`local cj = true`)
    # Before that is key_var (`local ci = <number>`)
    for stmt in reversed(prologue):
        if isinstance(stmt, LocalAssignStmt):
            if len(stmt.names) == 1 and len(stmt.values) == 1 and eval_const_int(stmt.values[0]) is not None:
                return stmt.names[0].name
    raise RuntimeError("Could not locate Fulcrum key_var in function prologue")


def _parse_prologue(
    prologue: Sequence[Stmt],
    env_table: str,
    key_var: str,
) -> Tuple[
    Set[str],
    Set[str],
    Set[str],
    Optional[int],
    List[str],
    List[Stmt],
    _DispatcherMeta,
]:
    string_caches: Set[str] = set()
    cell_locals: Set[str] = set()
    scalar_locals: Set[str] = set()
    spill_key: Optional[int] = None
    bxor_var: Optional[str] = None
    unpacked_params: List[str] = []
    pre_loop_stmts: List[Stmt] = []

    # Find index of `local key_var = <num>`
    key_stmt_idx: Optional[int] = None
    for i in range(len(prologue) - 1, -1, -1):
        s = prologue[i]
        if isinstance(s, LocalAssignStmt) and len(s.names) == 1 and s.names[0].name == key_var:
            key_stmt_idx = i
            break
    if key_stmt_idx is None:
        raise RuntimeError("key_var statement not found")

    # Parse statements BEFORE `local key_var = ...`
    for stmt in prologue[:key_stmt_idx]:
        if isinstance(stmt, LocalAssignStmt):
            if len(stmt.names) == 1 and len(stmt.values) == 1 and _is_bit32_bxor(stmt.values[0]):
                bxor_var = stmt.names[0].name
            elif not stmt.values:
                # Uninitialized locals: string caches (and possibly 4 decryptor locals)
                for n in stmt.names:
                    string_caches.add(n.name)
            elif len(stmt.values) == 1 and isinstance(unwrap_paren(stmt.values[0]), VarArgExpr):
                # `local p1, p2, ... = ...`
                for n in stmt.names:
                    unpacked_params.append(n.name)
            elif all(
                (isinstance(unwrap_paren(v), TableExpr) and not unwrap_paren(v).fields)  # type: ignore[union-attr]
                or isinstance(unwrap_paren(v), NilExpr)
                for v in stmt.values
            ):
                # Register declarations: `local a, b, c = {}, nil, {}`
                for i, n in enumerate(stmt.names):
                    if i < len(stmt.values) and isinstance(unwrap_paren(stmt.values[i]), TableExpr):
                        cell_locals.add(n.name)
                    else:
                        scalar_locals.add(n.name)
            else:
                pre_loop_stmts.append(stmt)
        elif isinstance(stmt, AssignStmt):
            # Check for `env[SPILL_KEY] = {}`
            if len(stmt.targets) == 1 and len(stmt.values) == 1:
                k = match_env_index(env_table, stmt.targets[0])
                v0 = unwrap_paren(stmt.values[0])
                if k is not None and isinstance(v0, TableExpr) and not v0.fields:
                    spill_key = k
                    continue
            pre_loop_stmts.append(stmt)
        elif isinstance(stmt, NumericForStmt):
            # `for cz = 1, N do env[SPILL_KEY][cz] = {} end` -> skip!
            continue
        else:
            pre_loop_stmts.append(stmt)

    # Parse statements AFTER `local key_var = ...` (mode_var and state_vars)
    mode_var: Optional[str] = None
    init_mode: bool = True
    state_names: List[str] = []
    state_offsets: List[int] = []

    for stmt in prologue[key_stmt_idx + 1 :]:
        if isinstance(stmt, LocalAssignStmt):
            if len(stmt.names) == 1 and len(stmt.values) == 1:
                v0 = unwrap_paren(stmt.values[0])
                if isinstance(v0, BoolExpr):
                    mode_var = stmt.names[0].name
                    init_mode = v0.value
                    continue
            if len(stmt.names) >= 2 and len(stmt.names) == len(stmt.values):
                offs: List[int] = []
                all_ok = True
                for v in stmt.values:
                    off = _extract_key_offset(v, key_var, bxor_var)
                    if off is None:
                        all_ok = False
                        break
                    offs.append(off)
                if all_ok:
                    state_names = [p.name for p in stmt.names]
                    state_offsets = offs
                    continue
        pre_loop_stmts.append(stmt)

    if len(state_names) < 2:
        raise RuntimeError(
            f"Expected at least 2 state variables after key_var '{key_var}', got {state_names!r}"
        )

    st_a = state_names[0]
    st_b = state_names[1]
    st_c = state_names[2] if len(state_names) > 2 else None
    st_d = state_names[3] if len(state_names) > 3 else None
    st_a2 = state_names[4] if len(state_names) > 4 else None
    st_c2 = state_names[5] if len(state_names) > 5 else None

    state_vars: Set[str] = {key_var}
    if mode_var is not None:
        state_vars.add(mode_var)
    state_vars.update(state_names)

    init_state = _StateTuple(
        mode=init_mode,
        a=state_offsets[0],
        b=state_offsets[1],
        c=state_offsets[2] if len(state_offsets) > 2 else 0,
        d=state_offsets[3] if len(state_offsets) > 3 else 0,
    )

    meta = _DispatcherMeta(
        key_var=key_var,
        bxor_var=bxor_var,
        mode_var=mode_var,
        st_a=st_a,
        st_b=st_b,
        st_c=st_c,
        st_d=st_d,
        st_a2=st_a2,
        st_c2=st_c2,
        state_vars=state_vars,
        init_state=init_state,
    )

    return (
        string_caches,
        cell_locals,
        scalar_locals,
        spill_key,
        unpacked_params,
        pre_loop_stmts,
        meta,
    )


def _extract_key_offset(expr: Expr, key_var: str, bxor_var: Optional[str]) -> Optional[int]:
    """Extract `C` from `key_var + C`, `C + key_var`, `key_var - C`, `bxor(key_var, C)`, or constant `C`."""
    u = unwrap_paren(expr)
    if isinstance(u, CallExpr) and len(u.args) == 2 and _is_bxor_callee(u.callee, bxor_var):
        a0 = unwrap_paren(u.args[0])
        a1 = unwrap_paren(u.args[1])
        if isinstance(a0, IdentExpr) and a0.name == key_var:
            c = eval_const_int(u.args[1])
            if c is not None:
                return c
        if isinstance(a1, IdentExpr) and a1.name == key_var:
            c = eval_const_int(u.args[0])
            if c is not None:
                return c

    def _affine(e: Expr, kv: str) -> Optional[Tuple[int, int]]:
        ue = unwrap_paren(e)
        if isinstance(ue, NumberExpr):
            return (0, int(round(ue.value)))
        if isinstance(ue, IdentExpr) and ue.name == kv:
            return (1, 0)
        if isinstance(ue, UnaryExpr) and ue.op == "-":
            res = _affine(ue.expr, kv)
            if res is not None:
                return (-res[0], -res[1])
            return None
        if isinstance(ue, BinaryExpr):
            rl = _affine(ue.left, kv)
            rr = _affine(ue.right, kv)
            if rl is None or rr is None:
                return None
            if ue.op == "+":
                return (rl[0] + rr[0], rl[1] + rr[1])
            if ue.op == "-":
                return (rl[0] - rr[0], rl[1] - rr[1])
            return None
        return None

    res = _affine(expr, key_var)
    if res is None:
        return None
    a, c = res
    if a in (0, 1):
        return c
    return None


def _expr_mentions_only_state_vars(
    expr: Expr,
    state_vars: Set[str],
    dispatch_vars: Dict[str, _DispatchVal],
    bxor_var: Optional[str],
) -> Tuple[bool, bool]:
    """Returns (all_idents_in_state_or_dispatch_vars, at_least_one_var)."""
    u = unwrap_paren(expr)
    if isinstance(u, (NilExpr, BoolExpr, NumberExpr, StringExpr)):
        return (True, False)
    if isinstance(u, IdentExpr):
        if u.name in state_vars or u.name in dispatch_vars:
            return (True, True)
        return (False, False)
    if isinstance(u, UnaryExpr):
        return _expr_mentions_only_state_vars(u.expr, state_vars, dispatch_vars, bxor_var)
    if isinstance(u, BinaryExpr):
        ok1, any1 = _expr_mentions_only_state_vars(u.left, state_vars, dispatch_vars, bxor_var)
        ok2, any2 = _expr_mentions_only_state_vars(u.right, state_vars, dispatch_vars, bxor_var)
        return (ok1 and ok2, any1 or any2)
    if isinstance(u, CallExpr) and _is_bxor_callee(u.callee, bxor_var):
        all_ok = True
        any_var = False
        for a in u.args:
            ok, any_v = _expr_mentions_only_state_vars(a, state_vars, dispatch_vars, bxor_var)
            all_ok = all_ok and ok
            any_var = any_var or any_v
        return (all_ok, any_var)
    if isinstance(u, IfExpr):
        all_ok, any_var = _expr_mentions_only_state_vars(u.cond, state_vars, dispatch_vars, bxor_var)
        ok_t, any_t = _expr_mentions_only_state_vars(u.then_expr, state_vars, dispatch_vars, bxor_var)
        all_ok = all_ok and ok_t
        any_var = any_var or any_t
        for c, e in u.elseifs:
            ok_c, any_c = _expr_mentions_only_state_vars(c, state_vars, dispatch_vars, bxor_var)
            ok_e, any_e = _expr_mentions_only_state_vars(e, state_vars, dispatch_vars, bxor_var)
            all_ok = all_ok and ok_c and ok_e
            any_var = any_var or any_c or any_e
        ok_el, any_el = _expr_mentions_only_state_vars(u.else_expr, state_vars, dispatch_vars, bxor_var)
        return (all_ok and ok_el, any_var or any_el)
    return (False, False)


def _is_dispatch_if(
    stmt: Stmt,
    state_vars: Set[str],
    dispatch_vars: Dict[str, _DispatchVal],
    bxor_var: Optional[str],
) -> bool:
    if not isinstance(stmt, IfStmt):
        return False
    ok, any_v = _expr_mentions_only_state_vars(stmt.cond, state_vars, dispatch_vars, bxor_var)
    if not (ok and any_v):
        return False
    for br in stmt.elseifs:
        ok2, any2 = _expr_mentions_only_state_vars(br.cond, state_vars, dispatch_vars, bxor_var)
        if not (ok2 and any2):
            return False
    return True


def _lookup_dispatch_block(
    stmts: Sequence[Stmt],
    meta: _DispatcherMeta,
    st: _StateTuple,
    path: List[int],
    dispatch_env: Dict[str, _DispatchVal],
) -> Optional[List[Stmt]]:
    """Walk the dispatch tree at state `st`, returning leaf statements or `None` if no state matches (hang)."""
    for idx, stmt in enumerate(stmts):
        if isinstance(stmt, ContinueStmt):
            continue
        if isinstance(stmt, LocalAssignStmt):
            if stmt.values and len(stmt.names) == len(stmt.values):
                evaled: List[_DispatchVal] = []
                all_dispatch = True
                for v in stmt.values:
                    ok, any_v = _expr_mentions_only_state_vars(
                        v, meta.state_vars, dispatch_env, meta.bxor_var
                    )
                    if ok and any_v:
                        dv = meta.eval_dispatch_expr_env(v, st, dispatch_env)
                        if dv is not None:
                            evaled.append(dv)
                            continue
                    all_dispatch = False
                    break
                if all_dispatch:
                    for p, dv in zip(stmt.names, evaled):
                        dispatch_env[p.name] = dv
                    continue
        if isinstance(stmt, AssignStmt):
            if (
                stmt.targets
                and len(stmt.targets) == len(stmt.values)
                and all(
                    isinstance(unwrap_paren(t), IdentExpr)
                    and unwrap_paren(t).name in dispatch_env  # type: ignore[union-attr]
                    for t in stmt.targets
                )
            ):
                evaled = []
                all_ok = True
                for v in stmt.values:
                    dv = meta.eval_dispatch_expr_env(v, st, dispatch_env)
                    if dv is not None:
                        evaled.append(dv)
                    else:
                        all_ok = False
                        break
                if all_ok:
                    for t, dv in zip(stmt.targets, evaled):
                        tu = unwrap_paren(t)
                        if isinstance(tu, IdentExpr):
                            dispatch_env[tu.name] = dv
                    continue
        if _is_dispatch_if(stmt, meta.state_vars, dispatch_env, meta.bxor_var):
            assert isinstance(stmt, IfStmt)
            path.append(idx)
            cv = meta.eval_dispatch_expr_env(stmt.cond, st, dispatch_env)
            if cv is not None and _dval_truthy(cv):
                path.append(0)
                child_env = dict(dispatch_env)
                return _lookup_dispatch_block(stmt.then_body, meta, st, path, child_env)
            for ei, br in enumerate(stmt.elseifs):
                bcv = meta.eval_dispatch_expr_env(br.cond, st, dispatch_env)
                if bcv is not None and _dval_truthy(bcv):
                    path.append(ei + 1)
                    child_env = dict(dispatch_env)
                    return _lookup_dispatch_block(br.body, meta, st, path, child_env)
            if stmt.else_body is not None:
                path.append(len(stmt.elseifs) + 1)
                child_env = dict(dispatch_env)
                return _lookup_dispatch_block(stmt.else_body, meta, st, path, child_env)
            path.pop()
            continue
        # Not a dispatch `if` and not `continue`: this whole slice (minus trailing `continue`) is a leaf basic block!
        end = len(stmts)
        while end > idx and isinstance(stmts[end - 1], ContinueStmt):
            end -= 1
        if idx < end:
            path.append(idx)
            return list(stmts[idx:end])
    return None


@dataclass
class _RawJump:
    moves: List[Tuple[Slot, Slot]]
    extra: List[Stmt]
    target: _StateTuple


@dataclass
class _RawBranch:
    cond: Expr
    then_moves: List[Tuple[Slot, Slot]]
    then_extra: List[Stmt]
    then_target: _StateTuple
    else_moves: List[Tuple[Slot, Slot]]
    else_extra: List[Stmt]
    else_target: _StateTuple


@dataclass
class _RawReturn:
    values: List[Expr]


@dataclass
class _RawHang:
    pass


_RawTerm = Union[_RawJump, _RawBranch, _RawReturn, _RawHang]


def _bfs_unflatten(
    dispatch_body: Sequence[Stmt],
    meta: _DispatcherMeta,
    slot_ctx: SlotCtx,
    pre_loop_stmts: List[Stmt],
) -> Tuple[List[BasicBlock], Dict[Tuple[int, ...], int]]:
    leaf_to_id: Dict[Tuple[int, ...], int] = {}
    hang_block_id: Optional[int] = None
    raw_blocks: List[Tuple[List[Stmt], _RawTerm]] = []
    queue: deque[Tuple[int, _StateTuple]] = deque()

    # Enqueue entry state
    entry_path: List[int] = []
    entry_env: Dict[str, _DispatchVal] = {}
    entry_leaf = _lookup_dispatch_block(dispatch_body, meta, meta.init_state, entry_path, entry_env)
    if entry_leaf is None:
        raise RuntimeError(f"Initial state {meta.init_state!r} not found in dispatch tree")

    entry_stmts, entry_term = _parse_leaf_block(entry_leaf, meta, slot_ctx, meta.init_state)
    if pre_loop_stmts:
        combined = list(pre_loop_stmts)
        combined.extend(entry_stmts)
        entry_stmts = combined

    leaf_to_id[tuple(entry_path)] = 0
    raw_blocks.append((entry_stmts, entry_term))
    queue.append((0, meta.init_state))

    visited_ids: Set[int] = set()
    finalized: List[BasicBlock] = []

    def _resolve_target(target_st: _StateTuple) -> int:
        nonlocal hang_block_id
        path: List[int] = []
        dispatch_env: Dict[str, _DispatchVal] = {}
        leaf_stmts = _lookup_dispatch_block(dispatch_body, meta, target_st, path, dispatch_env)
        if leaf_stmts is not None:
            path_key = tuple(path)
            if path_key in leaf_to_id:
                return leaf_to_id[path_key]
            bid_new = len(raw_blocks)
            stmts, term = _parse_leaf_block(leaf_stmts, meta, slot_ctx, target_st)
            leaf_to_id[path_key] = bid_new
            raw_blocks.append((stmts, term))
            queue.append((bid_new, target_st))
            return bid_new
        if hang_block_id is not None:
            return hang_block_id
        hid = len(raw_blocks)
        raw_blocks.append(([], _RawHang()))
        hang_block_id = hid
        return hid

    # First expand all reachable blocks
    expanded_terms: Dict[int, Terminator] = {}
    while queue:
        bid, _st = queue.popleft()
        if bid in visited_ids:
            continue
        visited_ids.add(bid)
        raw_term = raw_blocks[bid][1]
        if isinstance(raw_term, _RawJump):
            tid = _resolve_target(raw_term.target)
            term: Terminator = TermJump(
                edge=Edge(target=tid, moves=list(raw_term.moves), extra_stmts=list(raw_term.extra))
            )
        elif isinstance(raw_term, _RawBranch):
            tid = _resolve_target(raw_term.then_target)
            eid = _resolve_target(raw_term.else_target)
            term = TermBranch(
                cond=raw_term.cond,
                then_edge=Edge(
                    target=tid,
                    moves=list(raw_term.then_moves),
                    extra_stmts=list(raw_term.then_extra),
                ),
                else_edge=Edge(
                    target=eid,
                    moves=list(raw_term.else_moves),
                    extra_stmts=list(raw_term.else_extra),
                ),
            )
        elif isinstance(raw_term, _RawReturn):
            term = TermReturn(values=list(raw_term.values))
        else:
            term = TermHang()
        expanded_terms[bid] = term

    for idx, (stmts, _raw_t) in enumerate(raw_blocks):
        term = expanded_terms.pop(idx, TermHang())
        finalized.append(BasicBlock(id=idx, stmts=stmts, term=term))

    return finalized, leaf_to_id


def _parse_leaf_block(
    leaf_stmts: Sequence[Stmt],
    meta: _DispatcherMeta,
    slot_ctx: SlotCtx,
    cur_state: _StateTuple,
) -> Tuple[List[Stmt], _RawTerm]:
    # Strip salt updates `key_var = key_var + K` everywhere at top level of the leaf
    stmts: List[Stmt] = [
        s for s in leaf_stmts if not _is_salt_update(s, meta.key_var, meta.bxor_var)
    ]

    if not stmts:
        return [], _RawHang()

    # Case 1: Ends with `return`
    if isinstance(stmts[-1], ReturnStmt):
        ret_stmt = stmts.pop()
        assert isinstance(ret_stmt, ReturnStmt)
        return stmts, _RawReturn(values=list(ret_stmt.values))

    # Case 2: Ends with conditional branch `if cond then <transition1> else <transition2> end`
    last = stmts[-1]
    if (
        isinstance(last, IfStmt)
        and not last.elseifs
        and last.else_body is not None
        and _block_ends_with_state_transition(last.then_body, meta)
        and _block_ends_with_state_transition(last.else_body, meta)
    ):
        cond = last.cond
        tb = list(last.then_body)
        eb = list(last.else_body)
        stmts.pop()

        then_extra, then_moves, then_target = _extract_straight_transition(tb, meta, slot_ctx, cur_state)
        else_extra, else_moves, else_target = _extract_straight_transition(eb, meta, slot_ctx, cur_state)

        # Check if the immediately preceding statement is a matching conditional permutation
        # on the SAME `cond` (either `if cond then <perm1> else <perm2> end` or ternary perm!)
        if stmts:
            pre_pair = _extract_cond_edge_moves(stmts[-1], cond, slot_ctx)
            if pre_pair is not None:
                pre_tm, pre_em = pre_pair
                then_moves = _compose_moves(pre_tm, then_moves)
                else_moves = _compose_moves(pre_em, else_moves)
                stmts.pop()

        # If `cond` is a temporary local `local eD = real_cond` right before, inline `real_cond`!
        cu = unwrap_paren(cond)
        if isinstance(cu, IdentExpr) and stmts and isinstance(stmts[-1], LocalAssignStmt):
            prev_la = stmts[-1]
            if len(prev_la.names) == 1 and len(prev_la.values) == 1 and prev_la.names[0].name == cu.name:
                cond = prev_la.values[0]
                stmts.pop()

        return stmts, _RawBranch(
            cond=cond,
            then_moves=then_moves,
            then_extra=then_extra,
            then_target=then_target,
            else_moves=else_moves,
            else_extra=else_extra,
            else_target=else_target,
        )

    # Case 3: Check if trailing transition uses ternary `IfExpr` (conditional jump + conditional swap!)
    ternary_cond = _find_trailing_ternary_cond(stmts, meta)
    if ternary_cond is not None:
        (
            body_stmts,
            then_moves,
            then_target,
            else_moves,
            else_target,
            real_cond,
        ) = _extract_ternary_transition(stmts, ternary_cond, meta, slot_ctx, cur_state)
        return body_stmts, _RawBranch(
            cond=real_cond,
            then_moves=then_moves,
            then_extra=[],
            then_target=then_target,
            else_moves=else_moves,
            else_extra=[],
            else_target=else_target,
        )

    # Case 4: Straight-line transition at end of block
    body_stmts, moves, target = _extract_straight_transition(stmts, meta, slot_ctx, cur_state)
    return body_stmts, _RawJump(moves=moves, extra=[], target=target)


def _is_salt_update(stmt: Stmt, key_var: str, bxor_var: Optional[str]) -> bool:
    if isinstance(stmt, AssignStmt) and len(stmt.targets) == 1 and len(stmt.values) == 1:
        t0 = unwrap_paren(stmt.targets[0])
        if isinstance(t0, IdentExpr) and t0.name == key_var:
            return _extract_key_offset(stmt.values[0], key_var, bxor_var) is not None
    return False


def _is_state_assign(stmt: Stmt, meta: _DispatcherMeta) -> bool:
    if not isinstance(stmt, AssignStmt) or not stmt.targets:
        return False
    for t in stmt.targets:
        tu = unwrap_paren(t)
        if not (isinstance(tu, IdentExpr) and meta.all_state_var(tu.name) and tu.name != meta.key_var):
            return False
    return True


def _block_ends_with_state_transition(stmts: Sequence[Stmt], meta: _DispatcherMeta) -> bool:
    return any(_is_state_assign(s, meta) for s in reversed(stmts))


def _extract_straight_transition(
    raw_stmts: Sequence[Stmt],
    meta: _DispatcherMeta,
    slot_ctx: SlotCtx,
    cur_state: _StateTuple,
) -> Tuple[List[Stmt], List[Tuple[Slot, Slot]], _StateTuple]:
    stmts: List[Stmt] = [
        s for s in raw_stmts if not _is_salt_update(s, meta.key_var, meta.bxor_var)
    ]

    state_stmts: List[Stmt] = []
    while stmts and _is_state_assign(stmts[-1], meta):
        state_stmts.append(stmts.pop())
    state_stmts.reverse()
    if not state_stmts:
        raise RuntimeError("Expected state transition statements at end of leaf block")

    next_state = _apply_state_assigns(state_stmts, meta, cur_state)

    # Check if the statement immediately preceding the state assigns is a permutation/swap
    moves: List[Tuple[Slot, Slot]] = []
    if stmts:
        m = _extract_edge_moves(stmts[-1], slot_ctx)
        if m is not None:
            moves = m
            stmts.pop()

    return stmts, moves, next_state


def _apply_state_assigns(
    state_stmts: Sequence[Stmt],
    meta: _DispatcherMeta,
    st: _StateTuple,
) -> _StateTuple:
    cur = st
    for stmt in state_stmts:
        if not isinstance(stmt, AssignStmt):
            continue
        mode = cur.mode
        a = cur.a
        b = cur.b
        c = cur.c
        d = cur.d
        for t, v in zip(stmt.targets, stmt.values):
            tu = unwrap_paren(t)
            if not isinstance(tu, IdentExpr):
                continue
            name = tu.name
            if meta.mode_var == name:
                vu = unwrap_paren(v)
                if isinstance(vu, BoolExpr):
                    mode = vu.value
            elif name == meta.st_a:
                a = _eval_state_rhs(v, meta, cur)
            elif name == meta.st_b:
                b = _eval_state_rhs(v, meta, cur)
            elif meta.st_c == name:
                c = _eval_state_rhs(v, meta, cur)
            elif meta.st_d == name:
                d = _eval_state_rhs(v, meta, cur)
            elif meta.st_a2 == name:
                # `cp = cl` alias: keep in sync
                try:
                    _eval_state_rhs(v, meta, cur)
                except RuntimeError:
                    pass
            elif meta.st_c2 == name:
                try:
                    _eval_state_rhs(v, meta, cur)
                except RuntimeError:
                    pass
        cur = _StateTuple(mode=mode, a=a, b=b, c=c, d=d)
    return cur


def _eval_state_rhs(expr: Expr, meta: _DispatcherMeta, st: _StateTuple) -> int:
    off = _extract_key_offset(expr, meta.key_var, meta.bxor_var)
    if off is not None:
        return off
    v = meta.eval_dispatch_expr(expr, st)
    if v is not None:
        n = _dval_as_num(v)
        if n is not None:
            return int(round(n))
    raise RuntimeError(f"Could not evaluate state transition RHS: {expr!r}")


def _find_trailing_ternary_cond(stmts: Sequence[Stmt], meta: _DispatcherMeta) -> Optional[Expr]:
    for s in reversed(stmts):
        if _is_state_assign(s, meta):
            if isinstance(s, AssignStmt):
                for v in s.values:
                    vu = unwrap_paren(v)
                    if isinstance(vu, IfExpr):
                        return vu.cond
        else:
            break
    return None


def _extract_ternary_transition(
    stmts: List[Stmt],
    ternary_cond: Expr,
    meta: _DispatcherMeta,
    slot_ctx: SlotCtx,
    cur_state: _StateTuple,
) -> Tuple[
    List[Stmt],
    List[Tuple[Slot, Slot]],
    _StateTuple,
    List[Tuple[Slot, Slot]],
    _StateTuple,
    Expr,
]:
    state_stmts: List[Stmt] = []
    while stmts and _is_state_assign(stmts[-1], meta):
        state_stmts.append(stmts.pop())
    state_stmts.reverse()

    then_state_stmts = [_resolve_ternary_stmt(s, ternary_cond, True) for s in state_stmts]
    else_state_stmts = [_resolve_ternary_stmt(s, ternary_cond, False) for s in state_stmts]

    then_target = _apply_state_assigns(then_state_stmts, meta, cur_state)
    else_target = _apply_state_assigns(else_state_stmts, meta, cur_state)

    # Check preceding statement for conditional permutation (either `if cond then ... else ... end` or ternary `IfExpr`)
    then_moves: List[Tuple[Slot, Slot]] = []
    else_moves: List[Tuple[Slot, Slot]] = []
    if stmts:
        pair = _extract_cond_edge_moves(stmts[-1], ternary_cond, slot_ctx)
        if pair is not None:
            then_moves, else_moves = pair
            stmts.pop()

    # If `ternary_cond` is a temporary local `ct` defined right before (`local ct = real_cond`), inline `real_cond`!
    real_cond = ternary_cond
    tcu = unwrap_paren(ternary_cond)
    if isinstance(tcu, IdentExpr) and stmts and isinstance(stmts[-1], LocalAssignStmt):
        prev_la = stmts[-1]
        if len(prev_la.names) == 1 and len(prev_la.values) == 1 and prev_la.names[0].name == tcu.name:
            real_cond = prev_la.values[0]
            stmts.pop()

    return (
        stmts,
        then_moves,
        then_target,
        else_moves,
        else_target,
        real_cond,
    )


def _resolve_ternary_stmt(stmt: Stmt, cond_expr: Expr, take_then: bool) -> Stmt:
    if isinstance(stmt, AssignStmt):
        return AssignStmt(
            targets=list(stmt.targets),
            values=[_resolve_ternary_expr(v, cond_expr, take_then) for v in stmt.values],
            span=stmt.span,
        )
    return stmt


def _resolve_ternary_expr(expr: Expr, cond_expr: Expr, take_then: bool) -> Expr:
    u = unwrap_paren(expr)
    if isinstance(u, IfExpr) and exprs_syntactically_equal(u.cond, cond_expr):
        return u.then_expr if take_then else u.else_expr
    return u


def _extract_cond_edge_moves(
    stmt: Stmt,
    cond_expr: Expr,
    slot_ctx: SlotCtx,
) -> Optional[Tuple[List[Tuple[Slot, Slot]], List[Tuple[Slot, Slot]]]]:
    # Form A: `if cond then <perm1> else <perm2> end`
    if (
        isinstance(stmt, IfStmt)
        and not stmt.elseifs
        and stmt.else_body is not None
        and exprs_syntactically_equal(stmt.cond, cond_expr)
        and len(stmt.then_body) == 1
        and len(stmt.else_body) == 1
    ):
        tm = _extract_edge_moves(stmt.then_body[0], slot_ctx)
        em = _extract_edge_moves(stmt.else_body[0], slot_ctx)
        if tm is not None and em is not None:
            return (tm, em)

    # Form B: ternary `a, b = (if cond then x else y), ...`
    t_stmt = _resolve_ternary_stmt(stmt, cond_expr, True)
    e_stmt = _resolve_ternary_stmt(stmt, cond_expr, False)
    tm = _extract_edge_moves(t_stmt, slot_ctx)
    em = _extract_edge_moves(e_stmt, slot_ctx)
    if tm is not None and em is not None:
        return (tm, em)
    return None


def _compose_moves(
    first: Sequence[Tuple[Slot, Slot]],
    second: Sequence[Tuple[Slot, Slot]],
) -> List[Tuple[Slot, Slot]]:
    """Compose two sequential simultaneous parallel moves `first` followed by `second`."""
    if not first:
        return list(second)
    if not second:
        return list(first)
    f_map: Dict[Slot, Slot] = {d: s for d, s in first}
    s_map: Dict[Slot, Slot] = {d: s for d, s in second}
    all_dsts: Set[Slot] = {d for d, _ in first} | {d for d, _ in second}
    out: List[Tuple[Slot, Slot]] = []
    for d in all_dsts:
        # After `second`, `d` receives `s_map[d]` (or `d`), which after `first` held `f_map[mid]` (or `mid`)
        mid = s_map.get(d, d)
        orig = f_map.get(mid, mid)
        out.append((d, orig))
    out.sort()
    return out


def _extract_edge_moves(stmt: Stmt, slot_ctx: SlotCtx) -> Optional[List[Tuple[Slot, Slot]]]:
    """Extract simultaneous slot moves `(dst, src)` from either:
    - `a[1], b[1], ... = x[1], y[1], ...` (parallel assignment of >= 2 slots)
    - `do local tmp; ... end` (`polsec.net` sequential cycle-swap block)
    """
    if isinstance(stmt, AssignStmt) and len(stmt.targets) >= 2 and len(stmt.targets) == len(stmt.values):
        moves: List[Tuple[Slot, Slot]] = []
        for t, v in zip(stmt.targets, stmt.values):
            dst = slot_ctx.expr_to_slot(t)
            src = slot_ctx.expr_to_slot(v)
            if dst is None or src is None:
                return None
            # Env slots aren't shuffled as register permutations
            if dst.kind == "env" or src.kind == "env":
                return None
            moves.append((dst, src))
        return moves

    if isinstance(stmt, DoStmt) and len(stmt.body) >= 2:
        # Check `do local tmp; <slot/tmp assigns> end`
        first_stmt = stmt.body[0]
        if not isinstance(first_stmt, LocalAssignStmt):
            return None
        if len(first_stmt.names) != 1 or first_stmt.values:
            return None
        tmp_name = first_stmt.names[0].name
        cur_val: Dict[Slot, Slot] = {}
        tmp_val: Optional[Slot] = None
        touched_dsts: List[Slot] = []
        touched_set: Set[Slot] = set()

        for s in stmt.body[1:]:
            if not isinstance(s, AssignStmt):
                return None
            if len(s.targets) != 1 or len(s.values) != 1:
                return None
            v0 = unwrap_paren(s.values[0])
            if isinstance(v0, IdentExpr) and v0.name == tmp_name:
                if tmp_val is None:
                    return None
                src_origin = tmp_val
            else:
                sl = slot_ctx.expr_to_slot(s.values[0])
                if sl is None or sl.kind == "env":
                    return None
                src_origin = cur_val.get(sl, sl)

            t0 = unwrap_paren(s.targets[0])
            if isinstance(t0, IdentExpr) and t0.name == tmp_name:
                tmp_val = src_origin
            else:
                dst = slot_ctx.expr_to_slot(s.targets[0])
                if dst is None or dst.kind == "env":
                    return None
                cur_val[dst] = src_origin
                if dst not in touched_set:
                    touched_set.add(dst)
                    touched_dsts.append(dst)

        moves = [(dst, cur_val[dst]) for dst in touched_dsts if dst in cur_val]
        return moves if moves else None

    return None


def _extract_bijective_perm(moves: Sequence[Tuple[Slot, Slot]]) -> Dict[Slot, Slot]:
    """Build a bijective slot permutation from a simultaneous parallel move list `dst <- src`.

    Absorbs BOTH pure cycles (`a <- b <- a`) AND open chains (`d1 <- d2 <- ... <- s_end`)
    by closing each open chain with `s_end <- d1`.
    """
    dst_to_src: Dict[Slot, Slot] = {}
    used_srcs: Set[Slot] = set()
    for d, s in moves:
        # Keep only injective mappings (if two dsts read the same src, only absorb the first)
        if s not in used_srcs:
            used_srcs.add(s)
            dst_to_src[d] = s

    perm = dict(dst_to_src)
    heads = [d for d in dst_to_src if d not in used_srcs]

    for head in heads:
        cur = head
        while cur in dst_to_src:
            cur = dst_to_src[cur]
        # `cur` is the tail (in `used_srcs` but not a key in `dst_to_src`). Close the cycle: `tail <- head`!
        perm[cur] = head

    return perm


def _unshuffle_cfg(blocks: List[BasicBlock], slot_ctx: SlotCtx) -> None:
    """Un-shuffle physical slots across the entire CFG via bijective layout propagation."""
    n = len(blocks)
    if n == 0:
        return

    # layout[u]: map from physical slot in block u -> logical slot (identity if absent)
    layouts: List[Optional[Dict[Slot, Slot]]] = [None] * n
    layouts[0] = {}

    queue: deque[int] = deque([0])

    while queue:
        u = queue.popleft()
        cur_layout = layouts[u] if layouts[u] is not None else {}
        term = blocks[u].term
        edges: List[Tuple[int, List[Tuple[Slot, Slot]]]]
        if isinstance(term, TermJump):
            edges = [(term.edge.target, term.edge.moves)]
        elif isinstance(term, TermBranch):
            edges = [
                (term.then_edge.target, term.then_edge.moves),
                (term.else_edge.target, term.else_edge.moves),
            ]
        else:
            edges = []

        for v, moves in edges:
            if layouts[v] is not None:
                continue
            perm = _extract_bijective_perm(moves)
            # New layout for v: for each dst in perm, layout_v[dst] = layout_u[perm[dst]]
            # For any slot not in perm, layout_v[s] = layout_u[s]
            next_layout = dict(cur_layout)
            for dst, src in perm.items():
                logical = cur_layout.get(src, src)
                if logical == dst:
                    next_layout.pop(dst, None)
                else:
                    next_layout[dst] = logical
            layouts[v] = next_layout
            queue.append(v)

    def _map_slot(layout: Dict[Slot, Slot], s: Slot) -> Slot:
        return layout.get(s, s)

    # Rewrite every block's statements & terminator using its layout, and compute residual edge moves
    for u in range(n):
        lu = layouts[u] if layouts[u] is not None else {}
        blocks[u].stmts = [_rewrite_stmt_slots(s, lu, slot_ctx) for s in blocks[u].stmts]

        def _compute_residual(edge: Edge, _lu: Dict[Slot, Slot] = lu) -> Edge:
            lv = layouts[edge.target] if layouts[edge.target] is not None else {}
            phys_slots: Set[Slot] = set()
            move_map: Dict[Slot, Slot] = {}
            for d, s in edge.moves:
                phys_slots.add(d)
                phys_slots.add(s)
                move_map[d] = s
            phys_slots.update(_lu.keys())
            phys_slots.update(lv.keys())

            residual: List[Tuple[Slot, Slot]] = []
            for s in phys_slots:
                src_phys = move_map.get(s, s)
                actual_logical = _map_slot(_lu, src_phys)
                expected_logical = _map_slot(lv, s)
                if actual_logical != expected_logical:
                    residual.append((expected_logical, actual_logical))
            residual.sort()
            return Edge(
                target=edge.target,
                moves=residual,
                extra_stmts=[_rewrite_stmt_slots(st, _lu, slot_ctx) for st in edge.extra_stmts],
            )

        term = blocks[u].term
        if isinstance(term, TermJump):
            blocks[u].term = TermJump(edge=_compute_residual(term.edge))
        elif isinstance(term, TermBranch):
            blocks[u].term = TermBranch(
                cond=_rewrite_expr_slots(term.cond, lu, slot_ctx),
                then_edge=_compute_residual(term.then_edge),
                else_edge=_compute_residual(term.else_edge),
            )
        elif isinstance(term, TermReturn):
            blocks[u].term = TermReturn(
                values=[_rewrite_expr_slots(v, lu, slot_ctx) for v in term.values]
            )
        else:
            blocks[u].term = TermHang()

    # Drop DEAD residual edge moves using backward liveness analysis on logical slots!
    _prune_dead_edge_moves(blocks, slot_ctx)


def _prune_dead_edge_moves(blocks: List[BasicBlock], slot_ctx: SlotCtx) -> None:
    """Backward liveness analysis over logical slots to remove dead residual edge moves."""
    n = len(blocks)
    use_sets: List[Set[Slot]] = [set() for _ in range(n)]
    def_sets: List[Set[Slot]] = [set() for _ in range(n)]

    for i, b in enumerate(blocks):
        u: Set[Slot] = set()
        d: Set[Slot] = set()
        for s in b.stmts:
            _collect_stmt_slot_use_def(s, slot_ctx, u, d)
        term = b.term
        if isinstance(term, TermBranch):
            _collect_expr_slot_uses(term.cond, slot_ctx, d, u)
        elif isinstance(term, TermReturn):
            for v in term.values:
                _collect_expr_slot_uses(v, slot_ctx, d, u)
        use_sets[i] = u
        def_sets[i] = d

    live_in: List[Set[Slot]] = [set() for _ in range(n)]
    changed = True
    while changed:
        changed = False
        for i in range(n - 1, -1, -1):
            out: Set[Slot] = set()

            def _add_edge(edge: Edge, _out: Set[Slot] = out) -> None:
                target_in = live_in[edge.target]
                dst_set = {d for d, _ in edge.moves}
                for s in target_in:
                    if s not in dst_set:
                        _out.add(s)
                for d, s in edge.moves:
                    if d in target_in:
                        _out.add(s)
                for st in edge.extra_stmts:
                    eu: Set[Slot] = set()
                    ed: Set[Slot] = set()
                    _collect_stmt_slot_use_def(st, slot_ctx, eu, ed)
                    _out.update(eu)

            term = blocks[i].term
            if isinstance(term, TermJump):
                _add_edge(term.edge)
            elif isinstance(term, TermBranch):
                _add_edge(term.then_edge)
                _add_edge(term.else_edge)

            new_in = set(use_sets[i])
            for s in out:
                if s not in def_sets[i]:
                    new_in.add(s)
            if new_in != live_in[i]:
                live_in[i] = new_in
                changed = True

    # Filter edge moves: keep `(dst, src)` ONLY if `dst` is live at `edge.target`!
    for b in blocks:
        term = b.term
        if isinstance(term, TermJump):
            target_live = live_in[term.edge.target]
            term.edge.moves = [(d, s) for d, s in term.edge.moves if d in target_live]
        elif isinstance(term, TermBranch):
            tl = live_in[term.then_edge.target]
            term.then_edge.moves = [(d, s) for d, s in term.then_edge.moves if d in tl]
            el = live_in[term.else_edge.target]
            term.else_edge.moves = [(d, s) for d, s in term.else_edge.moves if d in el]


def _collect_stmt_slot_use_def(
    stmt: Stmt,
    slot_ctx: SlotCtx,
    uses: Set[Slot],
    defs: Set[Slot],
) -> None:
    if isinstance(stmt, LocalAssignStmt):
        for v in stmt.values:
            _collect_expr_slot_uses(v, slot_ctx, defs, uses)
    elif isinstance(stmt, AssignStmt):
        for v in stmt.values:
            _collect_expr_slot_uses(v, slot_ctx, defs, uses)
        for t in stmt.targets:
            sl = slot_ctx.expr_to_slot(t)
            if sl is not None:
                defs.add(sl)
            else:
                # Indexing into a table held in a slot (e.g. `t[k] = v`) READS the slot `t` and `k`!
                _collect_expr_slot_uses(t, slot_ctx, defs, uses)
    elif isinstance(stmt, CompoundAssignStmt):
        _collect_expr_slot_uses(stmt.target, slot_ctx, defs, uses)
        _collect_expr_slot_uses(stmt.value, slot_ctx, defs, uses)
    elif isinstance(stmt, DoStmt):
        for s in stmt.body:
            _collect_stmt_slot_use_def(s, slot_ctx, uses, defs)
    elif isinstance(stmt, IfStmt):
        _collect_expr_slot_uses(stmt.cond, slot_ctx, defs, uses)
        # Conservative: do not add to `defs` from conditional branches
        for s in stmt.then_body:
            tmp_d = set(defs)
            _collect_stmt_slot_use_def(s, slot_ctx, uses, tmp_d)
        for br in stmt.elseifs:
            _collect_expr_slot_uses(br.cond, slot_ctx, defs, uses)
            for s in br.body:
                tmp_d = set(defs)
                _collect_stmt_slot_use_def(s, slot_ctx, uses, tmp_d)
        if stmt.else_body is not None:
            for s in stmt.else_body:
                tmp_d = set(defs)
                _collect_stmt_slot_use_def(s, slot_ctx, uses, tmp_d)
    elif isinstance(stmt, ReturnStmt):
        for v in stmt.values:
            _collect_expr_slot_uses(v, slot_ctx, defs, uses)
    elif isinstance(stmt, ExprStmt):
        _collect_expr_slot_uses(stmt.expr, slot_ctx, defs, uses)


def _collect_expr_slot_uses(
    expr: Expr,
    slot_ctx: SlotCtx,
    defs: Set[Slot],
    uses: Set[Slot],
) -> None:
    sl = slot_ctx.expr_to_slot(expr)
    if sl is not None:
        if sl not in defs:
            uses.add(sl)
        return
    # Also: passing a bare spill cell `env[spill_key][idx]` as an upvalue argument counts as using `Slot.spill(idx)`!
    sp_idx = slot_ctx.expr_to_bare_spill(expr)
    if sp_idx is not None:
        sl_sp = Slot.spill(sp_idx)
        if sl_sp not in defs:
            uses.add(sl_sp)
        return
    # Also: passing a cell table `bU` directly as an upvalue argument counts as using `Slot.cell("bU")`!
    u = unwrap_paren(expr)
    if isinstance(u, IdentExpr) and u.name in slot_ctx.cell_locals:
        sl_c = Slot.cell(u.name)
        if sl_c not in defs:
            uses.add(sl_c)
        return

    if isinstance(expr, (ParenExpr, UnaryExpr, TypeAssertionExpr)):
        _collect_expr_slot_uses(expr.expr, slot_ctx, defs, uses)
    elif isinstance(expr, BinaryExpr):
        _collect_expr_slot_uses(expr.left, slot_ctx, defs, uses)
        _collect_expr_slot_uses(expr.right, slot_ctx, defs, uses)
    elif isinstance(expr, IndexExpr):
        _collect_expr_slot_uses(expr.target, slot_ctx, defs, uses)
        _collect_expr_slot_uses(expr.index, slot_ctx, defs, uses)
    elif isinstance(expr, FieldExpr):
        _collect_expr_slot_uses(expr.target, slot_ctx, defs, uses)
    elif isinstance(expr, CallExpr):
        _collect_expr_slot_uses(expr.callee, slot_ctx, defs, uses)
        for a in expr.args:
            _collect_expr_slot_uses(a, slot_ctx, defs, uses)
    elif isinstance(expr, MethodCallExpr):
        _collect_expr_slot_uses(expr.receiver, slot_ctx, defs, uses)
        for a in expr.args:
            _collect_expr_slot_uses(a, slot_ctx, defs, uses)
    elif isinstance(expr, TableExpr):
        for f in expr.fields:
            if isinstance(f, (ArrayField, NamedField)):
                _collect_expr_slot_uses(f.value, slot_ctx, defs, uses)
            elif isinstance(f, ComputedField):
                _collect_expr_slot_uses(f.key, slot_ctx, defs, uses)
                _collect_expr_slot_uses(f.value, slot_ctx, defs, uses)
    elif isinstance(expr, IfExpr):
        _collect_expr_slot_uses(expr.cond, slot_ctx, defs, uses)
        _collect_expr_slot_uses(expr.then_expr, slot_ctx, defs, uses)
        for c, e in expr.elseifs:
            _collect_expr_slot_uses(c, slot_ctx, defs, uses)
            _collect_expr_slot_uses(e, slot_ctx, defs, uses)
        _collect_expr_slot_uses(expr.else_expr, slot_ctx, defs, uses)
    elif isinstance(expr, FunctionExpr):
        # Check if a polsec.net wrapper closure captures parent cells via `return dB(cs, cf, ...)`!
        for s in expr.body:
            if isinstance(s, ReturnStmt):
                for v in s.values:
                    _collect_expr_slot_uses(v, slot_ctx, defs, uses)


def _rewrite_stmt_slots(stmt: Stmt, layout: Dict[Slot, Slot], slot_ctx: SlotCtx) -> Stmt:
    if isinstance(stmt, LocalAssignStmt):
        return LocalAssignStmt(
            names=list(stmt.names),
            values=[_rewrite_expr_slots(v, layout, slot_ctx) for v in stmt.values],
            span=stmt.span,
        )
    if isinstance(stmt, AssignStmt):
        return AssignStmt(
            targets=[_rewrite_expr_slots(t, layout, slot_ctx) for t in stmt.targets],
            values=[_rewrite_expr_slots(v, layout, slot_ctx) for v in stmt.values],
            span=stmt.span,
        )
    if isinstance(stmt, CompoundAssignStmt):
        return CompoundAssignStmt(
            target=_rewrite_expr_slots(stmt.target, layout, slot_ctx),
            op=stmt.op,
            value=_rewrite_expr_slots(stmt.value, layout, slot_ctx),
            span=stmt.span,
        )
    if isinstance(stmt, DoStmt):
        return DoStmt(
            body=[_rewrite_stmt_slots(s, layout, slot_ctx) for s in stmt.body],
            span=stmt.span,
        )
    if isinstance(stmt, IfStmt):
        return IfStmt(
            cond=_rewrite_expr_slots(stmt.cond, layout, slot_ctx),
            then_body=[_rewrite_stmt_slots(s, layout, slot_ctx) for s in stmt.then_body],
            elseifs=[
                ElseIfBranch(
                    cond=_rewrite_expr_slots(br.cond, layout, slot_ctx),
                    body=[_rewrite_stmt_slots(s, layout, slot_ctx) for s in br.body],
                    span=br.span,
                )
                for br in stmt.elseifs
            ],
            else_body=(
                [_rewrite_stmt_slots(s, layout, slot_ctx) for s in stmt.else_body]
                if stmt.else_body is not None
                else None
            ),
            span=stmt.span,
        )
    if isinstance(stmt, ReturnStmt):
        return ReturnStmt(
            values=[_rewrite_expr_slots(v, layout, slot_ctx) for v in stmt.values],
            span=stmt.span,
        )
    if isinstance(stmt, ExprStmt):
        return ExprStmt(
            expr=_rewrite_expr_slots(stmt.expr, layout, slot_ctx),
            span=stmt.span,
        )
    return stmt


def _rewrite_expr_slots(expr: Expr, layout: Dict[Slot, Slot], slot_ctx: SlotCtx) -> Expr:
    sl = slot_ctx.expr_to_slot(expr)
    if sl is not None:
        mapped = layout.get(sl, sl)
        return slot_ctx.slot_to_expr(mapped)

    # Rewrite bare spill cell `env[spill_key][idx]` passed as upvalue argument!
    sp_idx = slot_ctx.expr_to_bare_spill(expr)
    if sp_idx is not None:
        sl_sp = Slot.spill(sp_idx)
        mapped_sp = layout.get(sl_sp)
        if mapped_sp is not None:
            if mapped_sp.kind == "cell":
                return IdentExpr(name=str(mapped_sp.value), span=dummy_span())
            if mapped_sp.kind == "spill":
                sk = slot_ctx.spill_key if slot_ctx.spill_key is not None else 0
                new_idx = int(mapped_sp.value)
                return IndexExpr(
                    target=IndexExpr(
                        target=IdentExpr(name=slot_ctx.env_table, span=dummy_span()),
                        index=NumberExpr(raw=str(sk), value=float(sk), span=dummy_span()),
                        span=dummy_span(),
                    ),
                    index=NumberExpr(raw=str(new_idx), value=float(new_idx), span=dummy_span()),
                    span=dummy_span(),
                )
            return TableExpr(
                fields=[ArrayField(value=slot_ctx.slot_to_expr(mapped_sp))],
                span=dummy_span(),
            )
        return expr

    # Rewrite bare cell identifier passed as upvalue argument!
    u = unwrap_paren(expr)
    if isinstance(u, IdentExpr) and u.name in slot_ctx.cell_locals:
        sl_c = Slot.cell(u.name)
        mapped_c = layout.get(sl_c)
        if mapped_c is not None:
            if mapped_c.kind == "cell":
                return IdentExpr(name=str(mapped_c.value), span=dummy_span())
            # Mapped to a non-cell (e.g. scalar/spill): wrap in `{ slot_expr }` so child `p[1]` still works!
            return TableExpr(
                fields=[ArrayField(value=slot_ctx.slot_to_expr(mapped_c))],
                span=dummy_span(),
            )

    if isinstance(expr, ParenExpr):
        return _rewrite_expr_slots(expr.expr, layout, slot_ctx)
    if isinstance(expr, UnaryExpr):
        return UnaryExpr(
            op=expr.op,
            expr=_rewrite_expr_slots(expr.expr, layout, slot_ctx),
            span=expr.span,
        )
    if isinstance(expr, BinaryExpr):
        return BinaryExpr(
            op=expr.op,
            left=_rewrite_expr_slots(expr.left, layout, slot_ctx),
            right=_rewrite_expr_slots(expr.right, layout, slot_ctx),
            span=expr.span,
        )
    if isinstance(expr, IndexExpr):
        return IndexExpr(
            target=_rewrite_expr_slots(expr.target, layout, slot_ctx),
            index=_rewrite_expr_slots(expr.index, layout, slot_ctx),
            span=expr.span,
        )
    if isinstance(expr, FieldExpr):
        return FieldExpr(
            target=_rewrite_expr_slots(expr.target, layout, slot_ctx),
            field=expr.field,
            span=expr.span,
        )
    if isinstance(expr, CallExpr):
        return CallExpr(
            callee=_rewrite_expr_slots(expr.callee, layout, slot_ctx),
            args=[_rewrite_expr_slots(a, layout, slot_ctx) for a in expr.args],
            span=expr.span,
        )
    if isinstance(expr, MethodCallExpr):
        return MethodCallExpr(
            receiver=_rewrite_expr_slots(expr.receiver, layout, slot_ctx),
            method=expr.method,
            args=[_rewrite_expr_slots(a, layout, slot_ctx) for a in expr.args],
            span=expr.span,
        )
    if isinstance(expr, TableExpr):
        fields: List[TableField] = []
        for f in expr.fields:
            if isinstance(f, ArrayField):
                fields.append(ArrayField(value=_rewrite_expr_slots(f.value, layout, slot_ctx)))
            elif isinstance(f, NamedField):
                fields.append(
                    NamedField(key=f.key, value=_rewrite_expr_slots(f.value, layout, slot_ctx))
                )
            elif isinstance(f, ComputedField):
                fields.append(
                    ComputedField(
                        key=_rewrite_expr_slots(f.key, layout, slot_ctx),
                        value=_rewrite_expr_slots(f.value, layout, slot_ctx),
                    )
                )
        return TableExpr(fields=fields, span=expr.span)
    if isinstance(expr, IfExpr):
        return IfExpr(
            cond=_rewrite_expr_slots(expr.cond, layout, slot_ctx),
            then_expr=_rewrite_expr_slots(expr.then_expr, layout, slot_ctx),
            elseifs=[
                (
                    _rewrite_expr_slots(c, layout, slot_ctx),
                    _rewrite_expr_slots(e, layout, slot_ctx),
                )
                for c, e in expr.elseifs
            ],
            else_expr=_rewrite_expr_slots(expr.else_expr, layout, slot_ctx),
            span=expr.span,
        )
    if isinstance(expr, FunctionExpr):
        # Rewrite upvalue args inside polsec.net wrapper `function(...) local dB = ...; return dB(cs, cf, ...) end`
        # and polsec.sh direct wrapper `function(...) return (function(...) ... end)(cs, cf, ...) end`
        new_body = list(expr.body)
        if new_body and isinstance(new_body[-1], ReturnStmt):
            ret = new_body[-1]
            if len(ret.values) == 1 and isinstance(ret.values[0], CallExpr):
                call = ret.values[0]
                # Rewrite ONLY non-vararg leading upvalue args!
                new_args = [
                    a if isinstance(unwrap_paren(a), VarArgExpr) else _rewrite_expr_slots(a, layout, slot_ctx)
                    for a in call.args
                ]
                new_body[-1] = ReturnStmt(
                    values=[CallExpr(callee=call.callee, args=new_args, span=call.span)],
                    span=ret.span,
                )
        return FunctionExpr(
            params=list(expr.params),
            has_vararg=expr.has_vararg,
            return_type=expr.return_type,
            body=new_body,
            span=expr.span,
        )
    return expr


def _extract_env_and_decryptors(
    blocks: List[BasicBlock],
    env_table: str,
    spill_key: Optional[int],
    getfenv_keys: Set[int],
    string_lib_keys: Set[int],
    char_keys: Set[int],
    format_keys: Set[int],
    decryptor_env: DecryptorEnv,
) -> None:
    """Detect & strip Fulcrum's runtime env setup:
    `env[k] = getfenv()`, `env[k] = string`, `env[k] = string.char`,
    `env[k] = env[k_char](...)`, `env[k] = env[k_str][env[k_fmt_name]]`,
    and the 4 string decryptor functions `dec = function(g, h, i) ... end`.
    """
    folded_str_keys: Dict[int, str] = {}

    for blk in blocks:
        kept: List[Stmt] = []
        for stmt in blk.stmts:
            if isinstance(stmt, AssignStmt) and len(stmt.targets) == 1 and len(stmt.values) == 1:
                # Check `env[k] = ...`
                k = match_env_index(env_table, stmt.targets[0])
                if k is not None:
                    rhs = unwrap_paren(stmt.values[0])
                    # `env[k] = getfenv()`
                    if isinstance(rhs, CallExpr):
                        callee_u = unwrap_paren(rhs.callee)
                        if not rhs.args and isinstance(callee_u, IdentExpr) and callee_u.name == "getfenv":
                            getfenv_keys.add(k)
                            continue
                        # `env[k] = env[k_char](c1, c2, ...)`
                        ck = match_env_index(env_table, rhs.callee)
                        if ck is not None and ck in char_keys:
                            byte_vals: List[int] = []
                            all_int = True
                            for a in rhs.args:
                                n = eval_const_int(a)
                                if n is None:
                                    all_int = False
                                    break
                                byte_vals.append(n % 256)
                            if all_int:
                                try:
                                    s = bytes(byte_vals).decode("utf-8")
                                    folded_str_keys[k] = s
                                    continue
                                except UnicodeDecodeError:
                                    pass
                    # `env[k] = string`
                    if isinstance(rhs, IdentExpr) and rhs.name == "string":
                        string_lib_keys.add(k)
                        continue
                    # `env[k] = string.char`
                    if isinstance(rhs, FieldExpr) and rhs.field == "char":
                        tu = unwrap_paren(rhs.target)
                        if isinstance(tu, IdentExpr) and tu.name == "string":
                            char_keys.add(k)
                            if not decryptor_env.env_table or decryptor_env.env_table == env_table:
                                decryptor_env.env_table = env_table
                                if k not in decryptor_env.char_keys:
                                    decryptor_env.char_keys.append(k)
                            continue
                    # `env[k] = env[k_str][env[k_fmt_name]]`
                    if isinstance(rhs, IndexExpr):
                        sk = match_env_index(env_table, rhs.target)
                        nk = match_env_index(env_table, rhs.index)
                        if (
                            sk is not None
                            and nk is not None
                            and sk in string_lib_keys
                            and folded_str_keys.get(nk) == "format"
                        ):
                            format_keys.add(k)
                            continue
                    # Anti-tamper wipe: `env[k_getfenv/k_str/k_char] = nil` -> strip if it's wiping boilerplate
                    if isinstance(rhs, NilExpr) and (
                        k in getfenv_keys or k in string_lib_keys or k in char_keys
                    ):
                        continue

                # Check decryptor definition: `dec_var = function(g, h, i) ... end`
                t0 = unwrap_paren(stmt.targets[0])
                v0 = unwrap_paren(stmt.values[0])
                if (
                    isinstance(t0, IdentExpr)
                    and isinstance(v0, FunctionExpr)
                    and not v0.has_vararg
                    and len(v0.params) == 3
                    and _looks_like_decryptor_body(v0.body)
                ):
                    decryptor_env.env_table = env_table
                    decryptor_env.decryptors[t0.name] = FuncDef(
                        params=[p.name for p in v0.params],
                        has_vararg=False,
                        body=list(v0.body),
                    )
                    continue
            kept.append(stmt)

        # Strip decoy `slot = env_table` and `slot = env_table[spill_key]` writes
        filtered: List[Stmt] = []
        for s in kept:
            if isinstance(s, AssignStmt) and len(s.targets) == 1 and len(s.values) == 1:
                rhs = unwrap_paren(s.values[0])
                if isinstance(rhs, IdentExpr) and rhs.name == env_table:
                    continue
                if spill_key is not None and match_env_index(env_table, rhs) == spill_key:
                    continue
            filtered.append(s)
        blk.stmts = filtered


def _looks_like_decryptor_body(body: Sequence[Stmt]) -> bool:
    """Every Fulcrum decryptor references 16777216 (2^24) or 65536 (2^16)."""

    def _has_magic_in_expr(e: Expr) -> bool:
        if isinstance(e, NumberExpr):
            return abs(e.value - 16777216.0) < 1e-6 or abs(e.value - 65536.0) < 1e-6
        if isinstance(e, (ParenExpr, UnaryExpr)):
            return _has_magic_in_expr(e.expr)
        if isinstance(e, BinaryExpr):
            return _has_magic_in_expr(e.left) or _has_magic_in_expr(e.right)
        if isinstance(e, CallExpr):
            return _has_magic_in_expr(e.callee) or any(_has_magic_in_expr(a) for a in e.args)
        if isinstance(e, IndexExpr):
            return _has_magic_in_expr(e.target) or _has_magic_in_expr(e.index)
        return False

    def _has_magic_in_stmt(s: Stmt) -> bool:
        if isinstance(s, (LocalAssignStmt, AssignStmt)):
            return any(_has_magic_in_expr(v) for v in s.values)
        if isinstance(s, IfStmt):
            return (
                _has_magic_in_expr(s.cond)
                or any(_has_magic_in_stmt(st) for st in s.then_body)
                or any(
                    _has_magic_in_expr(b.cond) or any(_has_magic_in_stmt(st) for st in b.body)
                    for b in s.elseifs
                )
                or (s.else_body is not None and any(_has_magic_in_stmt(st) for st in s.else_body))
            )
        if isinstance(s, (WhileStmt, RepeatStmt, NumericForStmt, DoStmt)):
            return any(_has_magic_in_stmt(st) for st in s.body)
        if isinstance(s, ReturnStmt):
            return any(_has_magic_in_expr(v) for v in s.values)
        return False

    return any(_has_magic_in_stmt(s) for s in body)


@dataclass
class _DecryptArgInt:
    value: int


@dataclass
class _DecryptArgIntArray:
    values: List[int]


_DecryptArg = Union[_DecryptArgInt, _DecryptArgIntArray]


def _decrypt_strings_in_cfg(
    blocks: List[BasicBlock],
    slot_ctx: SlotCtx,
    decryptor_env: DecryptorEnv,
    _declared_caches: Set[str],
) -> Dict[str, str]:
    """Decrypt all `if cache_var == nil then ... end` string initialization pairs in the CFG
    and strip those boilerplate blocks!
    """
    decrypted: Dict[str, str] = {}
    if not decryptor_env.decryptors:
        return decrypted

    # Track per-cache-var pending constant slot assignments (in case setup and call are in consecutive blocks!)
    cache_slots: Dict[str, Dict[Slot, _DecryptArg]] = {}

    # Traverse in BFS order from block 0 so setup block is always processed before its decrypt-call successor!
    order: List[int] = []
    seen: Set[int] = set()
    q: deque[int] = deque()
    if blocks:
        q.append(0)
        seen.add(0)
    while q:
        u = q.popleft()
        order.append(u)
        term = blocks[u].term
        if isinstance(term, TermJump):
            if term.edge.target not in seen:
                seen.add(term.edge.target)
                q.append(term.edge.target)
        elif isinstance(term, TermBranch):
            if term.then_edge.target not in seen:
                seen.add(term.then_edge.target)
                q.append(term.then_edge.target)
            if term.else_edge.target not in seen:
                seen.add(term.else_edge.target)
                q.append(term.else_edge.target)

    for bid in order:
        kept: List[Stmt] = []
        for stmt in blocks[bid].stmts:
            cache_var = _match_nil_guard_if(stmt)
            if cache_var is not None:
                assert isinstance(stmt, IfStmt)
                then_body = stmt.then_body
                # Case A: Decryptor call `tmp = dec(a, b, c); cache_var = tmp` (or `cache_var = dec(a, b, c)`)
                matched_call = _match_decryptor_call_block(then_body, cache_var, decryptor_env.decryptors)
                if matched_call is not None:
                    dec_name, a1, a2, a3 = matched_call
                    slot_map = cache_slots.get(cache_var)
                    if slot_map is not None:
                        r1 = _resolve_decrypt_arg(a1, slot_ctx, slot_map)
                        r2 = _resolve_decrypt_arg(a2, slot_ctx, slot_map)
                        r3 = _resolve_decrypt_arg(a3, slot_ctx, slot_map)
                        if (
                            isinstance(r1, _DecryptArgIntArray)
                            and isinstance(r2, _DecryptArgIntArray)
                            and isinstance(r3, _DecryptArgInt)
                        ):
                            fdef = decryptor_env.decryptors.get(dec_name)
                            if fdef is not None:
                                try:
                                    plain = MicroEval.eval_decryptor(
                                        fdef,
                                        decryptor_env.env_table,
                                        decryptor_env.char_keys,
                                        r1.values,
                                        r2.values,
                                        r3.value,
                                    )
                                    decrypted[cache_var] = plain
                                    # Drop this string-decryption guard completely!
                                    continue
                                except Exception:
                                    pass

                # Case B: Setup block assigning byte array, param array, seed int, `''`, `1` to slots
                if _is_string_setup_block(then_body, slot_ctx):
                    entry = cache_slots.setdefault(cache_var, {})
                    for s in then_body:
                        if isinstance(s, AssignStmt) and len(s.targets) == 1 and len(s.values) == 1:
                            sl = slot_ctx.expr_to_slot(s.targets[0])
                            if sl is not None:
                                arg = _expr_to_decrypt_arg(s.values[0])
                                if arg is not None:
                                    entry[sl] = arg
                    # Drop this string-setup guard completely!
                    continue
            kept.append(stmt)
        blocks[bid].stmts = kept

    return decrypted


def _match_nil_guard_if(stmt: Stmt) -> Optional[str]:
    if not isinstance(stmt, IfStmt):
        return None
    if stmt.elseifs or stmt.else_body is not None:
        return None
    cu = unwrap_paren(stmt.cond)
    if not isinstance(cu, BinaryExpr) or cu.op != "==":
        return None
    lu = unwrap_paren(cu.left)
    ru = unwrap_paren(cu.right)
    if isinstance(lu, IdentExpr) and isinstance(ru, NilExpr):
        return lu.name
    if isinstance(lu, NilExpr) and isinstance(ru, IdentExpr):
        return ru.name
    return None


def _match_decryptor_call_block(
    body: Sequence[Stmt],
    cache_var: str,
    decryptors: Dict[str, FuncDef],
) -> Optional[Tuple[str, Expr, Expr, Expr]]:
    """Pattern: `[tmp = dec(a1, a2, a3); cache_var = tmp]` (2 stmts) or `[cache_var = dec(a1, a2, a3)]` (1 stmt)."""
    if len(body) == 2:
        s1, s2 = body[0], body[1]
        if not (isinstance(s1, AssignStmt) and isinstance(s2, AssignStmt)):
            return None
        if (
            len(s1.targets) == 1
            and len(s1.values) == 1
            and len(s2.targets) == 1
            and len(s2.values) == 1
        ):
            t2u = unwrap_paren(s2.targets[0])
            if (
                isinstance(t2u, IdentExpr)
                and t2u.name == cache_var
                and exprs_syntactically_equal(s1.targets[0], s2.values[0])
            ):
                v1u = unwrap_paren(s1.values[0])
                if isinstance(v1u, CallExpr) and len(v1u.args) == 3:
                    cal = unwrap_paren(v1u.callee)
                    if isinstance(cal, IdentExpr) and cal.name in decryptors:
                        return (cal.name, v1u.args[0], v1u.args[1], v1u.args[2])
    elif len(body) == 1:
        s0 = body[0]
        if isinstance(s0, AssignStmt) and len(s0.targets) == 1 and len(s0.values) == 1:
            t0u = unwrap_paren(s0.targets[0])
            if isinstance(t0u, IdentExpr) and t0u.name == cache_var:
                v0u = unwrap_paren(s0.values[0])
                if isinstance(v0u, CallExpr) and len(v0u.args) == 3:
                    cal = unwrap_paren(v0u.callee)
                    if isinstance(cal, IdentExpr) and cal.name in decryptors:
                        return (cal.name, v0u.args[0], v0u.args[1], v0u.args[2])
    return None


def _is_string_setup_block(body: Sequence[Stmt], slot_ctx: SlotCtx) -> bool:
    if len(body) < 3:
        return False
    saw_array = 0
    saw_empty_str = False
    saw_int = 0
    for s in body:
        if not isinstance(s, AssignStmt):
            return False
        if len(s.targets) != 1 or len(s.values) != 1:
            return False
        if slot_ctx.expr_to_slot(s.targets[0]) is None:
            return False
        v0 = unwrap_paren(s.values[0])
        if isinstance(v0, StringExpr) and v0.value == "":
            saw_empty_str = True
        elif isinstance(v0, TableExpr):
            if all(isinstance(f, ArrayField) and eval_const_int(f.value) is not None for f in v0.fields):
                saw_array += 1
            else:
                return False
        elif eval_const_int(v0) is not None:
            saw_int += 1
        else:
            return False
    return saw_array >= 2 and saw_int >= 1 and saw_empty_str


def _expr_to_decrypt_arg(expr: Expr) -> Optional[_DecryptArg]:
    n = eval_const_int(expr)
    if n is not None:
        return _DecryptArgInt(n)
    u = unwrap_paren(expr)
    if isinstance(u, TableExpr):
        arr: List[int] = []
        for f in u.fields:
            if not isinstance(f, ArrayField):
                return None
            val = eval_const_int(f.value)
            if val is None:
                return None
            arr.append(val)
        return _DecryptArgIntArray(arr)
    return None


def _resolve_decrypt_arg(
    expr: Expr,
    slot_ctx: SlotCtx,
    slot_map: Dict[Slot, _DecryptArg],
) -> Optional[_DecryptArg]:
    direct = _expr_to_decrypt_arg(expr)
    if direct is not None:
        return direct
    sl = slot_ctx.expr_to_slot(expr)
    if sl is None:
        return None
    return slot_map.get(sl)


def collapse_empty_blocks(blocks: List[BasicBlock]) -> None:
    """Collapse empty pass-through jump blocks (`stmts` empty and `TermJump` with empty moves/extra)
    and fuse linear chains `A -> B` where `B` has in-degree 1 (and isn't entry `0`).
    """
    if not blocks:
        return

    # Step 1: Forward-jump bypass over empty jump blocks (without creating self-loop cycles)
    while True:
        changed = False
        snapshot: List[Optional[int]] = []
        for b in blocks:
            if (
                isinstance(b.term, TermJump)
                and b.id != 0
                and not b.stmts
                and not b.term.edge.moves
                and not b.term.edge.extra_stmts
                and b.term.edge.target != b.id
            ):
                snapshot.append(b.term.edge.target)
            else:
                snapshot.append(None)

        for b in blocks:
            term = b.term
            if isinstance(term, TermJump):
                nxt = snapshot[term.edge.target]
                if nxt is not None and nxt != term.edge.target:
                    term.edge.target = nxt
                    changed = True
            elif isinstance(term, TermBranch):
                nxt_t = snapshot[term.then_edge.target]
                if nxt_t is not None and nxt_t != term.then_edge.target:
                    term.then_edge.target = nxt_t
                    changed = True
                nxt_e = snapshot[term.else_edge.target]
                if nxt_e is not None and nxt_e != term.else_edge.target:
                    term.else_edge.target = nxt_e
                    changed = True

        if not changed:
            break

    # Step 2: Merge linear chains `u -> v` when `u` jumps unconditionally to `v` (with no moves/extra),
    # `v != 0`, `v != u`, and `v` has in-degree == 1!
    while True:
        n = len(blocks)
        in_deg = [0] * n
        for b in blocks:
            term = b.term
            if isinstance(term, TermJump):
                in_deg[term.edge.target] += 1
            elif isinstance(term, TermBranch):
                in_deg[term.then_edge.target] += 1
                in_deg[term.else_edge.target] += 1

        merged_any = False
        for u in range(n):
            term = blocks[u].term
            if (
                isinstance(term, TermJump)
                and not term.edge.moves
                and not term.edge.extra_stmts
                and term.edge.target != 0
                and term.edge.target != u
                and in_deg[term.edge.target] == 1
            ):
                v = term.edge.target
                v_stmts = blocks[v].stmts
                blocks[v].stmts = []
                v_term = blocks[v].term
                blocks[v].term = TermHang()
                blocks[u].stmts.extend(v_stmts)
                blocks[u].term = v_term
                merged_any = True
                break
        if not merged_any:
            break

    # Step 3: Compact to reachable blocks from 0 and renumber IDs densely 0..k
    reachable: List[int] = []
    seen: Set[int] = {0}
    q: deque[int] = deque([0])
    while q:
        u = q.popleft()
        reachable.append(u)
        term = blocks[u].term
        if isinstance(term, TermJump):
            if term.edge.target not in seen:
                seen.add(term.edge.target)
                q.append(term.edge.target)
        elif isinstance(term, TermBranch):
            if term.then_edge.target not in seen:
                seen.add(term.then_edge.target)
                q.append(term.then_edge.target)
            if term.else_edge.target not in seen:
                seen.add(term.else_edge.target)
                q.append(term.else_edge.target)

    old_to_new: Dict[int, int] = {old_id: new_id for new_id, old_id in enumerate(reachable)}

    old_blocks = list(blocks)
    new_blocks: List[BasicBlock] = []
    for new_id, old_id in enumerate(reachable):
        ob = old_blocks[old_id]
        oterm = ob.term
        if isinstance(oterm, TermJump):
            nterm: Terminator = TermJump(
                edge=Edge(
                    target=old_to_new[oterm.edge.target],
                    moves=list(oterm.edge.moves),
                    extra_stmts=list(oterm.edge.extra_stmts),
                )
            )
        elif isinstance(oterm, TermBranch):
            nterm = TermBranch(
                cond=oterm.cond,
                then_edge=Edge(
                    target=old_to_new[oterm.then_edge.target],
                    moves=list(oterm.then_edge.moves),
                    extra_stmts=list(oterm.then_edge.extra_stmts),
                ),
                else_edge=Edge(
                    target=old_to_new[oterm.else_edge.target],
                    moves=list(oterm.else_edge.moves),
                    extra_stmts=list(oterm.else_edge.extra_stmts),
                ),
            )
        elif isinstance(oterm, TermReturn):
            nterm = TermReturn(values=list(oterm.values))
        else:
            nterm = TermHang()
        new_blocks.append(BasicBlock(id=new_id, stmts=list(ob.stmts), term=nterm))

    blocks[:] = new_blocks


def _keep_imports() -> None:
    _ = eval_const_num
