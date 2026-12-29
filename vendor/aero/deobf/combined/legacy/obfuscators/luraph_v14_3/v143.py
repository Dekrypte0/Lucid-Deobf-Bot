"""Luraph v14.3 specifics layered on the v14.7 devirtualizer.

v14.3 differs from v14.7+ in how a variable number of values moves through
registers:

* Multret results are copied into a register range by a numeric for loop
  (`for o=L,u do N+=1; z[o]=f[N] end`, u = L + count - 1) and the stack top is
  kept in a VM local (`Sp`).  v14.7+ instead keeps a `table.pack` in one
  register.  `sym_for` turns the copy into that same "pack in register L"
  representation, so the rest of the lifter (packs carried in walk states)
  works unchanged.
* Consumers read the range back with a helper `V(top, regs, start)`, an
  `unpack(regs, start, top)` with a large-count fallback.  It lives outside the
  VM maker, so the v14.7 engine sees an opaque runtime function and emitted
  `luraph_runtimeN(...)` stubs.  `bind_unpack_helpers` recognizes its shape and
  `call_symbolic` routes it to the lifter's own unpack.
"""
import re

UNPACK_SHAPE = re.compile(r"^\s*function\s*\(\s*(\w+)\s*,\s*(\w+)\s*,\s*(\w+)\s*\)")


def _unwrap(e):
    while isinstance(e, dict) and e.get("type") in ("AstExprGroup", "AstExprTypeAssertion"):
        e = e.get("expr") or e.get("expression")
    return e


def _is_unpack_helper(text):
    """function(K,X,_) ... K=K or #X ... _=_ or 1 ... return unpack(X,_,K)"""
    m = UNPACK_SHAPE.match(text)
    if not m:
        return None
    k, x, s = (re.escape(g) for g in m.groups())
    flat = re.sub(r"\s+", "", text)
    if not re.search(r"%s=\(?%sor#%s\)?" % (k, k, x), flat):
        return None
    if not re.search(r"return\(?\w+\(%s,%s,%s\)" % (x, s, k), flat):
        return None
    return (1, 2, 0)        # positions of (table, start, end) among the arguments


PACK_SEL = re.compile(r"\w+\((['\"])(?:#|\\x23|\\35|\\035)\1,\.\.\.\)")


def _is_pack_helper(text):
    """function(...) ... select('#', ...) ... return n, {...} end"""
    flat = re.sub(r"\s+", "", text)
    if not flat.startswith("function(...)"):
        return False
    return bool(PACK_SEL.search(flat)) and "{...}" in flat


HELPERS = {}     # decl location -> OpaqueFn tagged pack_sig / unpack_sig


def install(D):
    """Patch the devirt module D (obfuscators.luraph_v14_3.devirt) in place."""
    S = D.S
    PL = D.ProtoLifter
    Program = D.Program

    # ---- V(top, regs, start) -> unpack(regs, start, top)
    orig_prog_init = Program.__init__

    def prog_init(self, source_path, dump_path, chunk_paths=()):
        orig_prog_init(self, source_path, dump_path, chunk_paths)
        try:
            bind_unpack_helpers(self)
        except Exception:   # noqa: BLE001 - an optional refinement must not stop the lift
            pass

    def bind_unpack_helpers(prog):
        funcs = {}          # decl location -> AstExprFunction assigned to it
        aliases = {}        # decl location -> builtin name (`j = getfenv`)
        nassign = {}

        def gname(e):
            e = _unwrap(e)
            if not isinstance(e, dict):
                return None
            if e.get("type") == "AstExprGlobal":
                return e["global"]
            if e.get("type") == "AstExprIndexName" and _unwrap(e["expr"]).get("type") == "AstExprGlobal":
                return "%s.%s" % (_unwrap(e["expr"])["global"], e["index"])
            return None

        def note(loc, val):
            nassign[loc] = nassign.get(loc, 0) + 1
            g = gname(val)
            if g is not None:
                aliases[loc] = g

        def visit(n):
            t = n.get("type")
            if t == "AstStatAssign":
                for var, val in zip(n["vars"], n["values"]):
                    var = _unwrap(var)
                    if var.get("type") == "AstExprLocal":
                        note(var["local"]["location"], val)
            elif t == "AstStatLocal":
                for var, val in zip(n["vars"], n["values"]):
                    note(var["location"], val)
            if t == "AstStatAssign" and len(n["vars"]) == 1 and len(n["values"]) == 1:
                v = _unwrap(n["vars"][0])
                f = _unwrap(n["values"][0])
                if v.get("type") == "AstExprLocal" and isinstance(f, dict) and f.get("type") == "AstExprFunction":
                    funcs.setdefault(v["local"]["location"], f)
            elif t == "AstStatLocal":
                for var, val in zip(n["vars"], n["values"]):
                    f = _unwrap(val)
                    if isinstance(f, dict) and f.get("type") == "AstExprFunction":
                        funcs.setdefault(var["location"], f)

        D.vmmap.walk(prog.root, lambda n: visit(n) if isinstance(n, dict) else None)
        sig_of = {}
        for loc, f in funcs.items():
            try:
                sig = _is_unpack_helper(D.vmmap.text_of(prog.lines, f))
            except Exception:   # noqa: BLE001
                sig = None
            if sig:
                sig_of[loc] = sig
            elif _is_pack_helper(D.vmmap.text_of(prog.lines, f)):
                sig_of[loc] = "pack"
        known = set(S.CONCRETE) | {"select", "unpack", "getfenv", "setfenv", "tonumber", "table.pack",
                                   "table.unpack", "table.move", "table.create"}
        builtins = {loc: g for loc, g in aliases.items() if g in known and nassign.get(loc) == 1}
        import os as _os, sys as _sys
        dbg = _os.environ.get("V143_DEBUG")
        if dbg:
            print("[v143] helper shapes:", sig_of, file=_sys.stderr)
            for vm in prog.vms.values():
                print("[v143] outer_env:", [(e.get("field"), e.get("decl")) for e in vm.info.get("outer_env", ())][:60], file=_sys.stderr)
        if not sig_of and not builtins:
            return
        # helpers the capture did not serialize reach the lifter as unbound
        # outer locals (see the v14 eval patch in devirt.py)
        HELPERS.clear()
        for loc, sig in sig_of.items():
            h = D.OpaqueFn(None)
            if sig == "pack":
                h.pack_sig = True
            else:
                h.unpack_sig = sig
            HELPERS[loc] = h
        for loc, g in builtins.items():
            HELPERS.setdefault(loc, S.Builtin(g))
        for vm in prog.vms.values():
            for env in vm.info.get("outer_env", ()):
                sig = sig_of.get(env.get("decl"))
                if not sig:
                    continue
                for cap in prog.dump.protos.values():
                    v = cap.get(env.get("field"))
                    if isinstance(v, D.OpaqueFn):
                        if sig == "pack":
                            v.pack_sig = True
                        else:
                            v.unpack_sig = sig

    Program.__init__ = prog_init

    prev_eval = S.Interp.eval

    def eval_(self, node, scope):
        r = prev_eval(self, node, scope)
        if HELPERS and isinstance(r, D.Missing) and isinstance(node, dict) \
                and node.get("type") == "AstExprLocal" \
                and type(self.L).__module__.startswith("obfuscators.luraph_v14_3"):
            h = HELPERS.get((node.get("local") or {}).get("location"))
            if h is not None:
                return h
        return r

    S.Interp.eval = eval_

    orig_call_symbolic = PL.call_symbolic

    def call_symbolic(self, fn, args, it, stat):
        if isinstance(fn, D.GenIterMaker) and fn.args is None:
            # v14.3 calls the wrapped iterator with (f, s, ctl) only; the
            # shared loop recovery drops a leading VM object (v15 layout)
            fn.args = S.Multi([None] + list(args.items), args.tail)
            return S.Multi([])
        if getattr(fn, "pack_sig", False):
            pack = S.SymList(args.items, args.tail, nkey=b"n")
            return S.Multi([pack.count_expr(), pack])
        sig = getattr(fn, "unpack_sig", None)
        if sig is not None:
            vals = list(args.items)
            need = max(sig) + 1
            vals += [None] * (need - len(vals))
            return self.unpack(S.Multi([vals[sig[0]], vals[sig[1]], vals[sig[2]]]))
        return orig_call_symbolic(self, fn, args, it, stat)

    PL.call_symbolic = call_symbolic

    # ---- unpack(registers, i, <symbolic top>): the register range ends in a pack
    orig_unpack = PL.unpack

    def unpack(self, a):
        t = a.items[0] if a.items else None
        i = a.items[1] if len(a.items) > 1 else 1
        j = a.items[2] if len(a.items) > 2 else None
        import os as _os, sys as _sys
        if _os.environ.get("V143_DEBUG"):
            print("[v143 unpack]", type(t).__name__, i, D.fmt_any(j) if j is not None else None, sorted(self.packs), file=_sys.stderr)
        if isinstance(t, S.RegFile) and isinstance(i, int) and (j is None or S.is_sym(j)
                                                               or (isinstance(j, int) and _pack_reg(self, i) is not None
                                                                   and j < _pack_reg(self, i))):
            # the stack top (`Sp`) is a VM local that is not carried between
            # instructions once it holds a symbolic count: an unread pack at or
            # above `i` with the top below it means the top was lost
            hit = _pack_at_or_above(self, i)
            if hit is not None:
                p, pack = hit
                return S.Multi([D.FrameArg(n) if self.jvals.get(n) is D.FRAME else D.Reg(n)
                                for n in range(i, p)] + list(pack.items), pack.tail)
            if self.walk_only or isinstance(j, D.Missing) or any(isinstance(x, D.Missing) for x in D.walk_expr(j)):
                # the count comes from code whose constants are not decoded yet
                return S.Multi([D.Missing(None)])
        return orig_unpack(self, a)

    PL.unpack = unpack

    def _pack_reg(lf, i):
        regs = sorted(r for r in lf.packs if isinstance(r, int) and r >= i and r not in lf.pack_read)
        return regs[0] if regs else None

    def _pack_at_or_above(lf, i):
        regs = sorted(r for r in lf.packs if isinstance(r, int) and r >= i)
        if not regs:
            return None
        p = regs[0]
        lf.pack_read.add(p)
        return p, lf.packs[p]

    # ---- for o = L, <symbolic> do ... end
    def sym_for(self, st, a, b, c, scope, it):
        if not isinstance(a, int) or not (c == 1 or c is None):
            return False
        var_loc = st["var"]["location"]
        body = st["body"]["body"]
        inner = S.Scope(scope)
        inner.vars[var_loc] = a
        for k, s in enumerate(body):
            if s.get("type") != "AstStatAssign" or len(s["vars"]) != 1 or len(s["values"]) != 1:
                continue
            tgt = _unwrap(s["vars"][0])
            val = _unwrap(s["values"][0])
            if tgt.get("type") != "AstExprIndexExpr" or not isinstance(val, dict) \
                    or val.get("type") != "AstExprIndexExpr":
                continue
            try:
                # statements before the copy (`N += 1`) run once, as on the first iteration
                for pre in body[:k]:
                    it.exec_stmt(pre, inner)
                dst = it.eval(tgt["expr"], inner)
                src = it.eval(val["expr"], inner)
                ti = it.eval(tgt["index"], inner)
                si = it.eval(val["index"], inner)
            except (S.Unsupported, S.BreakSig, S.ContinueSig):
                return bool(self.walk_only)
            import os as _os, sys as _sys
            if _os.environ.get("V143_DEBUG"):
                print("[v143 for]", st["location"], type(dst).__name__, type(src).__name__, repr(ti)[:60], repr(si)[:60],
                      file=_sys.stderr)
            if isinstance(dst, S.Multi):
                dst = dst.first()
            if isinstance(src, S.Multi):
                src = src.first()
            # results / varargs -> registers: CALL, VARARG
            if isinstance(dst, S.RegFile) and isinstance(ti, int) and isinstance(src, S.SymList) \
                    and isinstance(si, int) and si >= 1:
                self.emit(D.Assign(D.Reg(ti), _drop(src, si - 1)))
                return True
            # registers -> table: SETLIST with a multret tail
            if isinstance(src, S.RegFile) and isinstance(si, int) and isinstance(ti, int) \
                    and not isinstance(dst, (S.RegFile, S.SymList)):
                hit = _pack_at_or_above(self, si)
                if hit is not None:
                    p, pack = hit
                    vals = S.Multi([D.Reg(n) for n in range(si, p)] + list(pack.items), pack.tail)
                    self.emit(D.SetList(self.as_expr(dst), ti, vals))
                    return True
            if any(isinstance(x, D.Missing) for x in (dst, src)) or self.walk_only:
                return True
            return False
        return bool(self.walk_only)

    PL.sym_for = sym_for

    def _drop(pack, k):
        if k <= 0:
            return pack
        if k <= len(pack.items):
            return S.SymList(pack.items[k:], pack.tail, pack.nkey)
        tail = pack.tail.drop(k - len(pack.items)) if pack.tail is not None else None
        return S.SymList([], tail, pack.nkey)
