"""CFG-to-AST structurer (port of src/structurer.rs)."""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from typing import Dict, List, Optional, Set

from .ast_nodes import (
    AssignStmt,
    BoolExpr,
    BreakStmt,
    ContinueStmt,
    DoStmt,
    ElseIfBranch,
    GenericForStmt,
    IfStmt,
    NumericForStmt,
    RepeatStmt,
    ReturnStmt,
    Stmt,
    WhileStmt,
    dummy_span,
)
from .cfg_recover import (
    BasicBlock,
    Edge,
    SlotCtx,
    TermBranch,
    TermHang,
    TermJump,
    TermReturn,
)
from .simplify import simplify_unary_not


def structure_cfg(blocks: List[BasicBlock], slot_ctx: SlotCtx) -> List[Stmt]:
    """Convert an unflattened, un-shuffled CFG (`blocks`, entry = 0) into clean structured Luau AST statements."""
    if not blocks:
        return []
    dom = _compute_dominators(blocks)
    loops = _detect_natural_loops(blocks, dom)
    ipdom = _compute_post_dominators(blocks)

    ctx = _StructCtx(blocks=blocks, slot_ctx=slot_ctx, loops=loops, ipdom=ipdom)
    out: List[Stmt] = []
    ctx.emit_region(0, None, [], out, set())
    return _flatten_elseifs(out)


@dataclass
class _LoopInfo:
    header: int
    body: Set[int]
    exit: Optional[int]


@dataclass
class _LoopFrame:
    header: int
    exit: Optional[int]


class _StructCtx:
    def __init__(
        self,
        blocks: List[BasicBlock],
        slot_ctx: SlotCtx,
        loops: Dict[int, _LoopInfo],
        ipdom: List[Optional[int]],
    ) -> None:
        self.blocks = blocks
        self.slot_ctx = slot_ctx
        self.loops = loops
        self.ipdom = ipdom
        self.recursion_guard = 0

    def emit_edge_actions(self, edge: Edge, out: List[Stmt]) -> None:
        out.extend(edge.extra_stmts)
        if edge.moves:
            targets = [self.slot_ctx.slot_to_expr(d) for d, _ in edge.moves]
            values = [self.slot_ctx.slot_to_expr(s) for _, s in edge.moves]
            out.append(AssignStmt(targets=targets, values=values, span=dummy_span()))

    def emit_region(
        self,
        cur: int,
        stop: Optional[int],
        loop_stack: List[_LoopFrame],
        out: List[Stmt],
        active_path: Set[int],
    ) -> None:
        local_seen = set(active_path)

        while True:
            if cur == stop:
                return
            if loop_stack:
                top = loop_stack[-1]
                if cur == top.header:
                    out.append(ContinueStmt(span=dummy_span()))
                    return
                if top.exit == cur:
                    out.append(BreakStmt(span=dummy_span()))
                    return

            if cur in local_seen:
                return
            local_seen.add(cur)

            self.recursion_guard += 1
            if self.recursion_guard > 200_000:
                return

            if cur in self.loops:
                if not any(f.header == cur for f in loop_stack):
                    self.emit_loop(self.loops[cur], stop, loop_stack, out, local_seen)
                    return

            blk = self.blocks[cur]
            out.extend(blk.stmts)

            term = blk.term
            if isinstance(term, TermReturn):
                out.append(ReturnStmt(values=list(term.values), span=dummy_span()))
                return
            if isinstance(term, TermHang):
                out.append(WhileStmt(cond=BoolExpr(value=True, span=dummy_span()), body=[], span=dummy_span()))
                return
            if isinstance(term, TermJump):
                self.emit_edge_actions(term.edge, out)
                cur = term.edge.target
                continue
            if isinstance(term, TermBranch):
                cond = term.cond
                then_edge = term.then_edge
                else_edge = term.else_edge
                merge = self.pick_merge(cur, then_edge.target, else_edge.target, stop, loop_stack)
                then_is_merge = (
                    then_edge.target == merge and not then_edge.moves and not then_edge.extra_stmts
                )
                else_is_merge = (
                    else_edge.target == merge and not else_edge.moves and not else_edge.extra_stmts
                )

                # Case 1: `if cond then ... end`
                if else_is_merge and not then_is_merge:
                    tb: List[Stmt] = []
                    self.emit_edge_actions(then_edge, tb)
                    self.emit_region(then_edge.target, merge, loop_stack, tb, local_seen)
                    out.append(IfStmt(cond=cond, then_body=tb, elseifs=[], else_body=None, span=dummy_span()))
                    if merge is not None:
                        cur = merge
                        continue
                    return

                # Case 2: `if not cond then ... end`
                if then_is_merge and not else_is_merge:
                    eb: List[Stmt] = []
                    self.emit_edge_actions(else_edge, eb)
                    self.emit_region(else_edge.target, merge, loop_stack, eb, local_seen)
                    out.append(
                        IfStmt(
                            cond=simplify_unary_not(cond),
                            then_body=eb,
                            elseifs=[],
                            else_body=None,
                            span=dummy_span(),
                        )
                    )
                    if merge is not None:
                        cur = merge
                        continue
                    return

                # Case 3: No common merge (or one side exits immediately)
                if merge is None or merge == stop:
                    then_exits = self.always_exits_region(then_edge.target, stop, loop_stack)
                    else_exits = self.always_exits_region(else_edge.target, stop, loop_stack)
                    if then_exits and not else_exits:
                        tb = []
                        self.emit_edge_actions(then_edge, tb)
                        self.emit_region(then_edge.target, stop, loop_stack, tb, local_seen)
                        out.append(IfStmt(cond=cond, then_body=tb, elseifs=[], else_body=None, span=dummy_span()))
                        self.emit_edge_actions(else_edge, out)
                        cur = else_edge.target
                        continue
                    if else_exits and not then_exits:
                        eb = []
                        self.emit_edge_actions(else_edge, eb)
                        self.emit_region(else_edge.target, stop, loop_stack, eb, local_seen)
                        out.append(
                            IfStmt(
                                cond=simplify_unary_not(cond),
                                then_body=eb,
                                elseifs=[],
                                else_body=None,
                                span=dummy_span(),
                            )
                        )
                        self.emit_edge_actions(then_edge, out)
                        cur = then_edge.target
                        continue

                # Case 4: General `if cond then ... else ... end`
                tb = []
                self.emit_edge_actions(then_edge, tb)
                self.emit_region(then_edge.target, merge, loop_stack, tb, local_seen)

                eb = []
                self.emit_edge_actions(else_edge, eb)
                self.emit_region(else_edge.target, merge, loop_stack, eb, local_seen)

                if not eb:
                    out.append(IfStmt(cond=cond, then_body=tb, elseifs=[], else_body=None, span=dummy_span()))
                elif not tb:
                    out.append(
                        IfStmt(
                            cond=simplify_unary_not(cond),
                            then_body=eb,
                            elseifs=[],
                            else_body=None,
                            span=dummy_span(),
                        )
                    )
                else:
                    out.append(IfStmt(cond=cond, then_body=tb, elseifs=[], else_body=eb, span=dummy_span()))

                if merge is not None:
                    if merge == stop:
                        return
                    cur = merge
                    continue
                return

    def emit_loop(
        self,
        linfo: _LoopInfo,
        outer_stop: Optional[int],
        loop_stack: List[_LoopFrame],
        out: List[Stmt],
        active_path: Set[int],
    ) -> None:
        header = linfo.header
        exit_node = linfo.exit
        hblk = self.blocks[header]

        # Clean `while cond do ... end`
        if not hblk.stmts and isinstance(hblk.term, TermBranch):
            cond = hblk.term.cond
            then_edge = hblk.term.then_edge
            else_edge = hblk.term.else_edge
            then_in = then_edge.target in linfo.body
            else_in = else_edge.target in linfo.body
            if then_in and not else_in and not else_edge.moves and not else_edge.extra_stmts:
                body_stmts: List[Stmt] = []
                self.emit_edge_actions(then_edge, body_stmts)
                loop_stack.append(_LoopFrame(header=header, exit=exit_node))
                self.emit_region(then_edge.target, header, loop_stack, body_stmts, active_path)
                loop_stack.pop()
                _strip_trailing_continue(body_stmts)
                out.append(WhileStmt(cond=cond, body=body_stmts, span=dummy_span()))
                if exit_node is not None:
                    self.emit_region(exit_node, outer_stop, loop_stack, out, active_path)
                return
            if else_in and not then_in and not then_edge.moves and not then_edge.extra_stmts:
                body_stmts = []
                self.emit_edge_actions(else_edge, body_stmts)
                loop_stack.append(_LoopFrame(header=header, exit=exit_node))
                self.emit_region(else_edge.target, header, loop_stack, body_stmts, active_path)
                loop_stack.pop()
                _strip_trailing_continue(body_stmts)
                out.append(WhileStmt(cond=simplify_unary_not(cond), body=body_stmts, span=dummy_span()))
                if exit_node is not None:
                    self.emit_region(exit_node, outer_stop, loop_stack, out, active_path)
                return

        # General loop: `while true do <header + body> end`
        body_stmts = list(hblk.stmts)
        loop_stack.append(_LoopFrame(header=header, exit=exit_node))
        term = hblk.term
        if isinstance(term, TermJump):
            self.emit_edge_actions(term.edge, body_stmts)
            if term.edge.target != header:
                self.emit_region(term.edge.target, header, loop_stack, body_stmts, active_path)
        elif isinstance(term, TermBranch):
            cond = term.cond
            then_edge = term.then_edge
            else_edge = term.else_edge
            then_in = then_edge.target in linfo.body
            else_in = else_edge.target in linfo.body
            if then_in and not else_in:
                exit_body: List[Stmt] = []
                self.emit_edge_actions(else_edge, exit_body)
                if else_edge.target == exit_node:
                    exit_body.append(BreakStmt(span=dummy_span()))
                else:
                    self.emit_region(else_edge.target, outer_stop, loop_stack, exit_body, active_path)
                body_stmts.append(
                    IfStmt(
                        cond=simplify_unary_not(cond),
                        then_body=exit_body,
                        elseifs=[],
                        else_body=None,
                        span=dummy_span(),
                    )
                )
                self.emit_edge_actions(then_edge, body_stmts)
                if then_edge.target != header:
                    self.emit_region(then_edge.target, header, loop_stack, body_stmts, active_path)
            elif else_in and not then_in:
                exit_body = []
                self.emit_edge_actions(then_edge, exit_body)
                if then_edge.target == exit_node:
                    exit_body.append(BreakStmt(span=dummy_span()))
                else:
                    self.emit_region(then_edge.target, outer_stop, loop_stack, exit_body, active_path)
                body_stmts.append(
                    IfStmt(cond=cond, then_body=exit_body, elseifs=[], else_body=None, span=dummy_span())
                )
                self.emit_edge_actions(else_edge, body_stmts)
                if else_edge.target != header:
                    self.emit_region(else_edge.target, header, loop_stack, body_stmts, active_path)
            else:
                merge = self.pick_merge(header, then_edge.target, else_edge.target, header, loop_stack)
                tb: List[Stmt] = []
                self.emit_edge_actions(then_edge, tb)
                self.emit_region(then_edge.target, merge, loop_stack, tb, active_path)
                eb: List[Stmt] = []
                self.emit_edge_actions(else_edge, eb)
                self.emit_region(else_edge.target, merge, loop_stack, eb, active_path)
                body_stmts.append(
                    IfStmt(
                        cond=cond,
                        then_body=tb,
                        elseifs=[],
                        else_body=eb if eb else None,
                        span=dummy_span(),
                    )
                )
                if merge is not None and merge != header and merge != exit_node:
                    self.emit_region(merge, header, loop_stack, body_stmts, active_path)
        elif isinstance(term, TermReturn):
            body_stmts.append(ReturnStmt(values=list(term.values), span=dummy_span()))
        elif isinstance(term, TermHang):
            pass

        loop_stack.pop()
        _strip_trailing_continue(body_stmts)

        out.append(WhileStmt(cond=BoolExpr(value=True, span=dummy_span()), body=body_stmts, span=dummy_span()))
        if exit_node is not None:
            self.emit_region(exit_node, outer_stop, loop_stack, out, active_path)

    def pick_merge(
        self,
        branch_node: int,
        t_target: int,
        e_target: int,
        stop: Optional[int],
        loop_stack: List[_LoopFrame],
    ) -> Optional[int]:
        if t_target == e_target:
            return t_target
        ipd = self.ipdom[branch_node] if branch_node < len(self.ipdom) else None
        if ipd is not None and ipd != branch_node:
            if loop_stack:
                top = loop_stack[-1]
                linfo = self.loops.get(top.header)
                if linfo is not None and ipd not in linfo.body and top.exit != ipd:
                    return stop
            return ipd
        if self.reaches_without_crossing(t_target, e_target, stop, loop_stack):
            return e_target
        if self.reaches_without_crossing(e_target, t_target, stop, loop_stack):
            return t_target
        return stop

    def reaches_without_crossing(
        self,
        start: int,
        goal: int,
        stop: Optional[int],
        loop_stack: List[_LoopFrame],
    ) -> bool:
        seen: Set[int] = {start}
        q = deque([start])
        while q:
            u = q.popleft()
            if u == goal:
                return True
            if u == stop:
                continue
            if loop_stack:
                top = loop_stack[-1]
                if u == top.header or top.exit == u:
                    continue
            for v in _succs(self.blocks[u]):
                if v not in seen:
                    seen.add(v)
                    q.append(v)
        return False

    def always_exits_region(
        self,
        start: int,
        stop: Optional[int],
        loop_stack: List[_LoopFrame],
    ) -> bool:
        if start == stop:
            return False
        if loop_stack:
            top = loop_stack[-1]
            if start == top.header or top.exit == start:
                return True
        seen: Set[int] = {start}
        q = deque([start])
        steps = 0
        while q:
            u = q.popleft()
            steps += 1
            if steps > 64:
                return False
            if u == stop:
                return False
            if loop_stack:
                top = loop_stack[-1]
                if u == top.header or top.exit == u:
                    continue
            term = self.blocks[u].term
            if isinstance(term, (TermReturn, TermHang)):
                continue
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
        return True


def _succs(b: BasicBlock) -> List[int]:
    t = b.term
    if isinstance(t, TermJump):
        return [t.edge.target]
    if isinstance(t, TermBranch):
        if t.then_edge.target == t.else_edge.target:
            return [t.then_edge.target]
        return [t.then_edge.target, t.else_edge.target]
    return []


def _compute_dominators(blocks: List[BasicBlock]) -> List[Set[int]]:
    n = len(blocks)
    preds: List[List[int]] = [[] for _ in range(n)]
    for u, b in enumerate(blocks):
        for v in _succs(b):
            preds[v].append(u)

    all_nodes = set(range(n))
    dom: List[Set[int]] = [set(all_nodes) for _ in range(n)]
    dom[0] = {0}

    changed = True
    while changed:
        changed = False
        for u in range(1, n):
            if not preds[u]:
                continue
            inter = set(dom[preds[u][0]])
            for p in preds[u][1:]:
                inter.intersection_update(dom[p])
            inter.add(u)
            if inter != dom[u]:
                dom[u] = inter
                changed = True
    return dom


def _detect_natural_loops(blocks: List[BasicBlock], dom: List[Set[int]]) -> Dict[int, _LoopInfo]:
    n = len(blocks)
    preds: List[List[int]] = [[] for _ in range(n)]
    for u, b in enumerate(blocks):
        for v in _succs(b):
            preds[v].append(u)

    header_bodies: Dict[int, Set[int]] = {}
    for u, b in enumerate(blocks):
        for v in _succs(b):
            if v in dom[u]:
                body = header_bodies.setdefault(v, set())
                body.add(v)
                if u not in body:
                    body.add(u)
                    stack = [u]
                    while stack:
                        curr = stack.pop()
                        for p in preds[curr]:
                            if p not in body:
                                body.add(p)
                                stack.append(p)

    out: Dict[int, _LoopInfo] = {}
    for header, body in header_bodies.items():
        header_exit: Optional[int] = None
        for v in _succs(blocks[header]):
            if v not in body:
                header_exit = v
                break
        if header_exit is None:
            counts: Dict[int, int] = {}
            for u in body:
                for v in _succs(blocks[u]):
                    if v not in body:
                        counts[v] = counts.get(v, 0) + 1
            if counts:
                header_exit = max(counts.items(), key=lambda kv: kv[1])[0]
        out[header] = _LoopInfo(header=header, body=body, exit=header_exit)
    return out


def _compute_post_dominators(blocks: List[BasicBlock]) -> List[Optional[int]]:
    n = len(blocks)
    vexit = n
    total = n + 1

    fwd: List[List[int]] = [[] for _ in range(total)]
    for u, b in enumerate(blocks):
        ss = _succs(b)
        fwd[u] = [vexit] if not ss else ss

    all_nodes = set(range(total))
    pdom: List[Set[int]] = [set(all_nodes) for _ in range(total)]
    pdom[vexit] = {vexit}

    changed = True
    while changed:
        changed = False
        for u in range(n - 1, -1, -1):
            if not fwd[u]:
                continue
            inter = set(pdom[fwd[u][0]])
            for s in fwd[u][1:]:
                inter.intersection_update(pdom[s])
            inter.add(u)
            if inter != pdom[u]:
                pdom[u] = inter
                changed = True

    ipdom: List[Optional[int]] = [None] * n
    for u in range(n):
        target_len = max(0, len(pdom[u]) - 1)
        for cand in pdom[u]:
            if cand != u and len(pdom[cand]) == target_len:
                ipdom[u] = None if cand == vexit else cand
                break
    return ipdom


def _strip_trailing_continue(stmts: List[Stmt]) -> None:
    while stmts and isinstance(stmts[-1], ContinueStmt):
        stmts.pop()


def _flatten_elseifs(stmts: List[Stmt]) -> List[Stmt]:
    return [_flatten_elseif_stmt(s) for s in stmts]


def _flatten_elseif_stmt(stmt: Stmt) -> Stmt:
    if isinstance(stmt, IfStmt):
        then_body = _flatten_elseifs(stmt.then_body)
        elseifs = [ElseIfBranch(cond=br.cond, body=_flatten_elseifs(br.body), span=br.span) for br in stmt.elseifs]
        cur_else = _flatten_elseifs(stmt.else_body) if stmt.else_body is not None else None
        while cur_else is not None and len(cur_else) == 1 and isinstance(cur_else[0], IfStmt):
            nested = cur_else[0]
            elseifs.append(ElseIfBranch(cond=nested.cond, body=nested.then_body, span=nested.span))
            elseifs.extend(nested.elseifs)
            cur_else = nested.else_body
        return IfStmt(
            cond=stmt.cond,
            then_body=then_body,
            elseifs=elseifs,
            else_body=cur_else,
            span=stmt.span,
        )
    if isinstance(stmt, WhileStmt):
        return WhileStmt(cond=stmt.cond, body=_flatten_elseifs(stmt.body), span=stmt.span)
    if isinstance(stmt, RepeatStmt):
        return RepeatStmt(body=_flatten_elseifs(stmt.body), cond=stmt.cond, span=stmt.span)
    if isinstance(stmt, DoStmt):
        return DoStmt(body=_flatten_elseifs(stmt.body), span=stmt.span)
    if isinstance(stmt, NumericForStmt):
        return NumericForStmt(
            var=stmt.var,
            start=stmt.start,
            end=stmt.end,
            step=stmt.step,
            body=_flatten_elseifs(stmt.body),
            span=stmt.span,
        )
    if isinstance(stmt, GenericForStmt):
        return GenericForStmt(
            vars=stmt.vars,
            iterators=stmt.iterators,
            body=_flatten_elseifs(stmt.body),
            span=stmt.span,
        )
    return stmt
