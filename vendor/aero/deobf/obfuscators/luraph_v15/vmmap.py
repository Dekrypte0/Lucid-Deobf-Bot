"""
Static helper: maps every Luraph interpreter dispatch loop to its opcode
handlers (opcode -> handler source) using luau-ast's JSON output.

Usage: python obfuscators/luraph_v15/vmmap.py <protected.luau> [dispatch_index] [opcode...]
"""
import json
import os
import subprocess
import sys

# Luraph ASTs are nested far deeper than Python's default limit of 1000, so
# every traversal below is iterative (an explicit stack, see _dfs): depth is
# no longer limited by the interpreter's recursion limit.
if sys.getrecursionlimit() < 20000:
    sys.setrecursionlimit(20000)

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))     # deobf/ (bin/luau-ast)


def _ast_executable():
    """Return a usable bundled luau-ast executable and repair lost exec bits.

    Archives copied through Discord/Pella/container tooling can preserve the
    binary but strip its executable mode. Linux then raises PermissionError
    before luau-ast can even report a parse error.
    """
    name = "luau-ast.exe" if os.name == "nt" else "luau-ast"
    bundled = os.path.join(ROOT, "bin", name)

    candidates = [bundled]
    if os.name != "nt":
        import shutil
        system = shutil.which("luau-ast")
        if system:
            candidates.append(system)

    for candidate in candidates:
        if not candidate or not os.path.isfile(candidate):
            continue
        if os.name != "nt":
            try:
                mode = os.stat(candidate).st_mode
                if not (mode & 0o111):
                    os.chmod(candidate, mode | 0o755)
            except OSError:
                pass
        if os.access(candidate, os.X_OK):
            return candidate

    raise OSError(
        "luau-ast executable is missing or not executable; expected "
        + bundled
    )


def load_ast(path):
    exe = _ast_executable()
    try:
        r = subprocess.run(
            [exe, os.fspath(path)],
            capture_output=True,
            check=False,
        )
    except PermissionError as exc:
        # A second chmod attempt handles files whose mode changed between
        # os.access() and execve().
        if os.name != "nt":
            try:
                mode = os.stat(exe).st_mode
                os.chmod(exe, mode | 0o755)
                r = subprocess.run(
                    [exe, os.fspath(path)],
                    capture_output=True,
                    check=False,
                )
            except OSError:
                raise OSError(
                    "cannot execute luau-ast at %s; run chmod +x %s"
                    % (exe, exe)
                ) from exc
        else:
            raise OSError("cannot execute luau-ast at %s" % exe) from exc
    except OSError as exc:
        raise OSError(
            "failed to start luau-ast at %s: %s" % (exe, exc)
        ) from exc

    errs = r.stderr.decode("latin-1", "replace").strip().splitlines()
    if r.returncode != 0 or (errs and errs[0].startswith("Parse errors")):
        detail = errs[1].strip() if len(errs) > 1 else (
            errs[0].strip() if errs else "luau-ast exit %#x" % (r.returncode & 0xFFFFFFFF)
        )
        raise SyntaxError("not valid Luau (%s)" % detail)

    try:
        return json.loads(r.stdout.decode("latin-1"))["root"]
    except (UnicodeDecodeError, json.JSONDecodeError, KeyError, TypeError) as exc:
        raise SyntaxError(
            "luau-ast returned invalid JSON (%s)" % exc
        ) from exc


def loc(node):
    a, b = node["location"].split(" - ")
    l1, c1 = map(int, a.split(","))
    l2, c2 = map(int, b.split(","))
    return l1, c1, l2, c2


def text_of(lines, node):
    l1, c1, l2, c2 = loc(node)
    if l1 == l2:
        return lines[l1][c1:c2]
    parts = [lines[l1][c1:]] + lines[l1 + 1:l2] + [lines[l2][:c2]]
    return "\n".join(parts)


_SKIP = object()


def _dfs(root, enter, ctx=None):
    """Iterative pre-order walk over a JSON AST (same visiting order as the
    recursive version). enter(node, ctx) is called for every dict and returns
    the context for its children, or _SKIP to not descend into it. ctx should
    be immutable (tuples): children share it."""
    todo = [(root, ctx)]
    pop, push = todo.pop, todo.append
    while todo:
        n, c = pop()
        if isinstance(n, dict):
            c = enter(n, c)
            if c is _SKIP:
                continue
            for v in reversed(list(n.values())):
                if isinstance(v, (dict, list)):
                    push((v, c))
        elif isinstance(n, list):
            for v in reversed(n):
                if isinstance(v, (dict, list)):
                    push((v, c))


def walk(node, fn):
    def enter(n, c):
        fn(n)
        return c
    _dfs(node, enter)


def local_name(expr):
    if expr.get("type") == "AstExprLocal":
        return expr["local"]["name"]
    return None


def find_dispatchers(root):
    """while true do local op = ARR[PC]; if-tree ... end"""
    found = []

    def visit(n):
        if n.get("type") != "AstStatWhile":
            return
        cond = n["condition"]
        if cond.get("type") != "AstExprConstantBool" or not cond.get("value"):
            return
        body = n["body"]["body"]
        # `local op = ARR[PC]` or `op = ARR[PC]` (op declared by the VM function);
        # extra targets may follow and are set to nil (`local op,x=ARR[PC]`,
        # `op,x=ARR[PC]`)
        if len(body) < 2 or body[0]["type"] not in ("AstStatLocal", "AstStatAssign"):
            return
        st = body[0]
        if len(st["values"]) != 1:
            return
        if st["type"] == "AstStatLocal":
            opname = st["vars"][0]["name"]
        else:
            opname = local_name(st["vars"][0])
            if not opname:
                return
        v = st["values"][0]
        if v["type"] != "AstExprIndexExpr":
            return
        arr, pc = local_name(v["expr"]), local_name(v["index"])
        if not arr or not pc or body[1]["type"] != "AstStatIf":
            return
        found.append({"node": n, "op": opname, "arr": arr, "pc": pc, "tree": body[1],
                      "rest": body[2:]})

    walk(root, visit)
    return found


OPS = {"CompareLt": lambda a, b: a < b, "CompareLe": lambda a, b: a <= b,
       "CompareGt": lambda a, b: a > b, "CompareGe": lambda a, b: a >= b,
       "CompareEq": lambda a, b: a == b, "CompareNe": lambda a, b: a != b}
FLIP = {"CompareLt": "CompareGt", "CompareLe": "CompareGe", "CompareGt": "CompareLt",
        "CompareGe": "CompareLe", "CompareEq": "CompareEq", "CompareNe": "CompareNe"}


def eval_cond(cond, var, value):
    """Evaluate `var <op> const` for a concrete opcode value; None if not such a test."""
    if cond["type"] != "AstExprBinary" or cond["op"] not in OPS:
        return None
    l, r = cond["left"], cond["right"]
    op = cond["op"]
    if local_name(l) == var and r["type"] == "AstExprConstantNumber":
        return OPS[op](value, r["value"])
    if local_name(r) == var and l["type"] == "AstExprConstantNumber":
        return OPS[FLIP[op]](value, l["value"])
    return None


def resolve(tree, var, value):
    """Follow the if-tree for one opcode value and return the handler block."""
    node = tree
    while True:
        if node["type"] == "AstStatBlock":
            if len(node["body"]) >= 1 and node["body"][0]["type"] == "AstStatIf" \
                    and eval_cond(node["body"][0]["condition"], var, value) is not None:
                node = node["body"][0]
                continue
            return node
        if node["type"] == "AstStatIf":
            r = eval_cond(node["condition"], var, value)
            if r is None:
                return node
            if r:
                node = node["thenbody"]
            else:
                e = node.get("elsebody")
                if e is None:
                    return None
                node = e
            continue
        return node


def handler_map(disp, lines, max_op=256):
    handlers = {}
    for op in range(max_op):
        blk = resolve(disp["tree"], disp["op"], op)
        if blk is None:
            continue
        key = blk["location"]
        handlers.setdefault(key, {"ops": [], "node": blk})["ops"].append(op)
    return handlers


def main():
    path = sys.argv[1]
    root = load_ast(path)
    with open(path, encoding="latin-1") as f:
        lines = f.read().split("\n")
    disps = find_dispatchers(root)
    if len(sys.argv) == 2:
        for i, d in enumerate(disps, 1):
            h = handler_map(d, lines)
            print("dispatch %d: op=%s arr=%s pc=%s handlers=%d at %s" % (i, d["op"], d["arr"], d["pc"], len(h),
                                                                        d["node"]["location"]))
        return
    d = disps[int(sys.argv[2]) - 1]
    want = set(int(x) for x in sys.argv[3:])
    for op in sorted(want):
        blk = resolve(d["tree"], d["op"], op)
        print("---- op %d" % op)
        print(text_of(lines, blk) if blk else "<none>")


if __name__ == "__main__":
    main()


def instrument(src, disp_index, probes, root=None, tmp_path=None):
    """Insert Lua code at the start of chosen opcode handlers of one dispatch loop.

    probes: {opcode: "lua code"}; returns modified source. Only single-line
    sources (like Luraph output) are supported.
    """
    lines = src.split("\n")
    if root is None:
        root = load_ast(tmp_path)
    d = find_dispatchers(root)[disp_index - 1]
    inserts = []
    for op, code in probes.items():
        blk = resolve(d["tree"], d["op"], op)
        if blk is None:
            continue
        l1, c1, _, _ = loc(blk)
        # block location starts right at the handler's first statement
        inserts.append((l1, c1, code))
    for l1, c1, code in sorted(inserts, reverse=True):
        s = lines[l1]
        lines[l1] = s[:c1] + " " + code + " " + s[c1:]
    return "\n".join(lines)


def instrument_post(src, disp_index, root, make_code, reg="Z", pc="W"):
    """Append logging after simple `REG[..]=...` handlers. make_code(op, dest_expr) -> lua."""
    import re as _re
    lines = src.split("\n")
    d = find_dispatchers(root)[disp_index - 1]
    h = handler_map(d, lines)
    inserts = []
    for key, v in h.items():
        blk = v["node"]
        text = text_of(lines, blk)
        if (pc + "=") in text.replace(pc + "==", "") or "return" in text or "break" in text \
                or (pc + "+=") in text or (pc + "-=") in text:
            continue
        m = _re.match(r"\s*(" + reg + r"\[[A-Za-z_]+\[" + pc + r"\]\])=", text)
        if not m:
            continue
        l1, c1, l2, c2 = loc(blk)
        inserts.append((l2, c2, make_code(v["ops"][0], m.group(1))))
    for l2, c2, code in sorted(inserts, reverse=True):
        s = lines[l2]
        lines[l2] = s[:c2] + " " + code + " " + s[c2:]
    return "\n".join(lines)


def loop_names(disp):
    """(register array, pc variable) used by a dispatch loop's handlers."""
    return ("Z", "W") if disp["pc"] == "W" else ("l", "O")


def post_inserts(src_lines, disp, make_code):
    import re as _re
    reg, pc = loop_names(disp)
    out = []
    for v in handler_map(disp, src_lines).values():
        text = text_of(src_lines, v["node"])
        if (pc + "=") in text.replace(pc + "==", "") or "return" in text or "break" in text \
                or (pc + "+=") in text or (pc + "-=") in text:
            continue
        m = _re.match(r"\s*(" + reg + r"\[[A-Za-z_]+\[" + pc + r"\]\])=", text)
        if not m:
            continue
        l1, c1, l2, c2 = loc(v["node"])
        out.append((l2, c2, make_code(v["ops"][0], m.group(1), pc)))
    return out


def instrument_everything(src, root, make_post, make_loop):
    """Post-log simple handlers in every loop and log each dispatched instruction."""
    import re as _re
    lines = src.split("\n")
    inserts = []
    for d in find_dispatchers(root):
        inserts += post_inserts(lines, d, make_post)
    for l2, c2, code in sorted(inserts, reverse=True):
        s = lines[l2]
        lines[l2] = s[:c2] + " " + code + " " + s[c2:]
    out = "\n".join(lines)
    k = [0]

    def rep(m):
        k[0] += 1
        return m.group(0) + make_loop(k[0], m.group(1), m.group(3))
    return _re.sub(r"while true do (?:local )?([A-Za-z_]+)(?:,[A-Za-z_]+)*=([A-Za-z_]+)\[([A-Za-z_]+)\];", rep, out)


def closure_entries(root):
    """For each VM interpreter closure: (line, col of its first statement, proto variable name)."""
    disp_nodes = {id(d["node"]) for d in find_dispatchers(root)}
    seen = {}
    skipped = []

    def enter(n, stack):    # stack: linked list (function node, parent), innermost first
        t = n.get("type")
        if t == "AstExprFunction":
            stack = (n, stack)
        if t == "AstStatWhile" and id(n) in disp_nodes:
            fns = []
            s_ = stack
            while s_:
                fns.append(s_[0])
                s_ = s_[1]
            inner = next((f for f in fns if f.get("vararg") and not f["args"]), None)
            oi = next((i for i, f in enumerate(fns) if len(f["args"]) >= 2), None)
            if oi is None:
                # no maker function around this loop: nothing names its proto
                skipped.append(n["location"])
                return stack
            outer = fns[oi]
            if inner is None:
                # the VM closure is not a bare `function(...)`: use the
                # function made directly inside the maker (what
                # closure_makers/maker_info treat as the VM closure), else
                # the function that holds the dispatch loop
                if oi > 0:
                    inner = fns[oi - 1]
                else:
                    # the loop's own function takes >= 2 parameters: it is
                    # the VM closure, the maker is the next one out
                    inner = fns[0]
                    oi = next((i for i in range(1, len(fns)) if len(fns[i]["args"]) >= 2), None)
                    if oi is None:
                        skipped.append(n["location"])
                        return stack
                    outer = fns[oi]
            if not inner["body"]["body"]:
                skipped.append(n["location"])
                return stack
            l1, c1, _, _ = loc(inner["body"]["body"][0])
            # keyed by the proto parameter: parameter 1 is not always the
            # proto (function(g, upvals, proto, ...)), and an upvalue list
            # can be shared or false, which would merge protos
            seen[(l1, c1)] = outer["args"][_maker_params(outer)[0]]["name"]
        return stack
    _dfs(root, enter, None)
    if skipped:
        print("[!] %d dispatch loop(s) without an enclosing closure maker were not hooked (first at %s)"
              % (len(skipped), skipped[0]), file=sys.stderr)
    return [(l, c, name) for (l, c), name in seen.items()]


def _chain_list(chain):
    """Outermost-first list of a linked list built as (item, parent)."""
    out = []
    while chain:
        out.append(chain[0])
        chain = chain[1]
    out.reverse()
    return out


def _closure_stmt(stack, stmts):
    """For a dispatch loop: (index of the maker in stack, VM closure function,
    last statement of the maker body that holds it) or None."""
    oi = max((i for i, f in enumerate(stack) if len(f["args"]) >= 2), default=-1)
    if oi + 1 >= len(stack):
        return None
    st = None
    while stmts:
        if stmts[0][1] == oi + 1:
            st = stmts[0][0]
            break
        stmts = stmts[1]
    return oi, stack[oi + 1], st


def closure_makers(root):
    """For each VM closure template: (line, col just after the statement that
    stores the new closure in a local, that local's name, proto variable name).
    Luraph builds every closure of a proto with `S, h = n, function(...) ... end`
    inside a maker function whose second parameter is the proto."""
    disp_nodes = {id(d["node"]) for d in find_dispatchers(root)}
    seen = {}

    def enter(n, ctx):      # ctx: (function chain, depth, statement chain)
        fchain, depth, stmts = ctx
        t = n.get("type")
        if t == "AstExprFunction":
            fchain, depth = (n, fchain), depth + 1
        if t and t.startswith("AstStat"):
            stmts = ((n, depth), stmts)
        if t == "AstStatWhile" and id(n) in disp_nodes:
            stack = _chain_list(fchain)
            r = _closure_stmt(stack, stmts)
            if r:
                oi, clo, st = r
                if st and st["type"] == "AstStatAssign":
                    for v, e in zip(st["vars"], st["values"]):
                        if unwrap_group(e) is clo and local_name(v):
                            _, _, l2, c2 = loc(st)
                            seen[(l2, c2)] = (local_name(v), stack[oi]["args"][1]["name"])
        return fchain, depth, stmts
    _dfs(root, enter, (None, 0, None))
    return [(l, c, var, pv) for (l, c), (var, pv) in seen.items()]


def decl_key(local):
    """Identity of a local: its declaration location."""
    return local["location"]


def unwrap_group(e):
    """Unwrap parenthesized expressions before comparing AST node identity."""
    while isinstance(e, dict) and e.get("type") == "AstExprGroup":
        e = e.get("expr")
    return e


def maker_info(root, disp=None):
    """closure_makers() plus what the runtime capture needs: for each maker,
    {"at": (line, col), "var": closure local, "proto": proto param name,
     "maker": maker AstExprFunction, "vm": the VM closure AstExprFunction,
     "captures": [maker-level local names the VM closure uses]}.
    Only names that are not shadowed at the insertion point are returned."""
    disp_nodes = {id(d["node"]) for d in (disp if disp is not None else find_dispatchers(root))}
    out = {}

    def enter(n, ctx):      # ctx: (function chain, depth, statement chain)
        fchain, depth, stmts = ctx
        t = n.get("type")
        if t == "AstExprFunction":
            fchain, depth = (n, fchain), depth + 1
        if t and t.startswith("AstStat"):
            stmts = ((n, depth), stmts)
        if t == "AstStatWhile" and id(n) in disp_nodes:
            stack = _chain_list(fchain)
            r = _closure_stmt(stack, stmts)
            if r:
                oi, clo, st = r
                if st and st["type"] == "AstStatAssign":
                    for v, e in zip(st["vars"], st["values"]):
                        if unwrap_group(e) is clo and local_name(v):
                            _, _, l2, c2 = loc(st)
                            if (l2, c2) not in out:
                                pi, ui = _maker_params(stack[oi])
                                out[(l2, c2)] = {"at": (l2, c2), "var": local_name(v),
                                                 "proto": stack[oi]["args"][pi]["name"],
                                                 "proto_index": pi, "upvals_index": ui,
                                                 # key the entry hooks number protos by (__PID);
                                                 # closure -> proto attribution must use the same
                                                 "pf_key": stack[oi]["args"][pi]["name"],
                                                 "maker": stack[oi], "vm": clo, "stmt": st}
        return fchain, depth, stmts
    _dfs(root, enter, (None, 0, None))
    for info in out.values():
        info["captures"] = _captures(info)
    return list(out.values())


def _maker_params(maker):
    """(proto parameter index, upvalue-list parameter index) of a closure maker.
    Layouts differ: function(e, proto, upvals) or, with repeated names,
    function(g, d, d, d, d, j) where the proto is the last one. The proto is
    the parameter indexed through itself (P[P[k]]: its fields are keyed by
    its own entries); the upvalue list is the first other parameter the body
    uses (only the last of repeated names is visible)."""
    args = maker["args"]
    visible = {}
    for i, a in enumerate(args):
        visible[a["name"]] = i
    counts = {}
    kcounts = {}    # P[<number>]: the proto of makers that index it directly
    used = set()

    def visit(n, c):
        if n.get("type") == "AstExprLocal":
            used.add(n["local"]["location"])
        if n.get("type") == "AstExprIndexExpr" and n["expr"].get("type") == "AstExprLocal" \
                and n["index"].get("type") == "AstExprIndexExpr" \
                and n["index"]["expr"].get("type") == "AstExprLocal" \
                and n["index"]["expr"]["local"]["location"] == n["expr"]["local"]["location"]:
            k = n["expr"]["local"]["location"]
            counts[k] = counts.get(k, 0) + 1
        if n.get("type") == "AstExprIndexExpr" and n["expr"].get("type") == "AstExprLocal" \
                and n["index"].get("type") == "AstExprConstantNumber":
            k = n["expr"]["local"]["location"]
            kcounts[k] = kcounts.get(k, 0) + 1
        return c
    _dfs(maker["body"], visit)
    cands = [i for i in visible.values() if i > 0]
    pi = max(cands, key=lambda i: (counts.get(args[i]["location"], 0), i == 1)) if cands else 1
    if not counts.get(args[pi]["location"]):
        pi = 1
        # function(v, R, R, R, g, g) with `B = R[11]`: the visible R
        kc = [i for i in cands if kcounts.get(args[i]["location"])]
        if kc:
            pi = max(kc, key=lambda i: kcounts[args[i]["location"]])
    others = sorted(i for i in visible.values() if i not in (0, pi) and args[i]["location"] in used)
    ui = others[0] if others else pi + 1
    return pi, ui


def _decls_in(fn):
    """Declaration keys of locals declared directly in fn (params and body,
    not inside nested functions)."""
    keys = {}

    def visit(n, c):
        t = n.get("type")
        if t == "AstExprFunction" and n is not fn:
            return _SKIP
        if t == "AstStatLocal":
            for v in n["vars"]:
                keys[decl_key(v)] = v["name"]
        elif t == "AstStatLocalFunction":
            keys[decl_key(n["name"])] = n["name"]["name"]
        elif t in ("AstStatFor",):
            keys[decl_key(n["var"])] = n["var"]["name"]
        elif t == "AstStatForIn":
            for v in n["vars"]:
                keys[decl_key(v)] = v["name"]
        return c
    for a in fn["args"]:
        keys[decl_key(a)] = a["name"]
    _dfs(fn["body"], visit)
    return keys


def _captures(info):
    maker_decls = _decls_in(info["maker"])
    used = {}

    def visit(n, c):
        if n.get("type") == "AstExprLocal":
            k = decl_key(n["local"])
            if k in maker_decls:
                used[k] = maker_decls[k]
        return c
    _dfs(info["vm"], visit)
    names = {}
    for k, name in used.items():
        names.setdefault(name, []).append(k)
    # a name declared twice at maker level would be ambiguous at the insertion point
    dup = {nm for nm, ks in names.items() if len(ks) > 1}
    by_name = {}
    for k, nm in maker_decls.items():
        by_name.setdefault(nm, []).append(k)
    return sorted(nm for nm in names if nm not in dup and len(by_name[nm]) == 1)
