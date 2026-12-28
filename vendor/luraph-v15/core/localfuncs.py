import json
import os
import subprocess
import tempfile


def _lucid_luau_ast_exe():
    """Resolve luau-ast offline: LUAU_AST_BIN, repo/runtime bins, the vendored
    platform-matched 2zvh build, or PATH. No download fallback."""
    import platform as _platform
    import shutil as _shutil
    _name = "luau-ast.exe" if os.name == "nt" else "luau-ast"
    _cands = [os.environ.get("LUAU_AST_BIN")]
    _d = os.path.dirname(os.path.abspath(__file__))
    for _ in range(12):
        _cands += [
            os.path.join(_d, "bin", _name),
            os.path.join(_d, "vendor", "bin", _name),
            os.path.join(_d, "vendor", "luraph-v15", "bin", _name),
            os.path.join(_d, "vendor", "luraph14x", "bin", _name),
            os.path.join(_d, "..", "bin", _name),
        ]
        if os.path.basename(_d) == "vendor":
            _m = _platform.machine().lower()
            _arch = "aarch64" if _m in ("arm64", "aarch64") else "x86_64" if _m in ("amd64", "x86_64") else _m
            _os = "windows" if os.name == "nt" else "macos" if sys.platform == "darwin" else "linux"
            _cands.append(os.path.join(_d, "external", "2zvh-luraph", "src", "bin", f"{_os}-{_arch}", _name))
            break
        _p = os.path.dirname(_d)
        if _p == _d:
            break
        _d = _p
    _w = _shutil.which(_name)
    if _w:
        _cands.append(_w)
    for _c in _cands:
        if _c and os.path.isfile(_c) and (os.name == "nt" or os.access(_c, os.X_OK)):
            return _c
    raise FileNotFoundError("luau-ast not found offline (checked LUAU_AST_BIN, repo bins, vendored 2zvh bin, PATH)")

HERE = os.path.dirname(os.path.abspath(__file__))
BIN_DIR = os.path.join(HERE, "..", "bin") if os.path.exists(os.path.join(HERE, "..", "bin")) else os.path.join(HERE, "bin")

def _ast(text):
    with tempfile.NamedTemporaryFile("w", suffix=".luau", delete=False, encoding="utf-8", newline="\n") as f:
        f.write(text)
        path = f.name
    try:
        out = subprocess.run([_lucid_luau_ast_exe(), path],
                             capture_output=True).stdout
    finally:
        os.remove(path)
    return json.loads(out.decode("latin-1"))["root"]

def _walk(n, fn):
    if isinstance(n, dict):
        fn(n)
        for v in n.values():
            if isinstance(v, (dict, list)):
                _walk(v, fn)
    elif isinstance(n, list):
        for v in n:
            _walk(v, fn)

def rewrite(text):
    root = _ast(text)
    hits = []

    def visit(n):
        if n.get("type") != "AstStatLocal" or len(n.get("vars", [])) != 1 or len(n.get("values", [])) != 1:
            return
        fn = n["values"][0]
        if fn.get("type") != "AstExprFunction":
            return
        var = n["vars"][0]
        refs = []
        _walk(fn, lambda x: refs.append(x) if x.get("type") == "AstExprLocal"
              and x["local"]["location"] == var["location"] else None)
        if not refs:
            l, c = map(int, n["location"].split(" - ")[0].split(","))
            hits.append((l, c, var["name"]))

    _walk(root, visit)
    lines = text.split("\n")
    for l, c, name in hits:
        s = lines[l].encode("utf-8")        
        head = ("local %s = function(" % name).encode("utf-8")
        if s[c:c + len(head)] == head:
            lines[l] = (s[:c] + ("local function %s(" % name).encode("utf-8") + s[c + len(head):]).decode("utf-8")
    return "\n".join(lines)

if __name__ == "__main__":
    import sys
    p = sys.argv[1]
    with open(p, encoding="utf-8") as f:
        t = f.read()
    with open(p, "w", encoding="utf-8", newline="\n") as f:
        f.write(rewrite(t))
