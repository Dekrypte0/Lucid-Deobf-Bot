"""Portable resolution and invocation helpers for the bundled luau-ast binary."""
from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

HERE = Path(__file__).resolve().parent


def executable() -> str:
    """Return a usable bundled/system luau-ast executable."""
    names = ("luau-ast.exe", "luau-ast") if os.name == "nt" else ("luau-ast", "luau-ast.exe")
    candidates = [HERE / "bin" / name for name in names]
    candidates.extend(Path(p) / name for p in os.environ.get("PATH", "").split(os.pathsep) if p for name in names)
    for path in candidates:
        if path.is_file():
            if os.name != "nt" and not os.access(path, os.X_OK):
                try:
                    path.chmod(path.stat().st_mode | 0o111)
                except OSError:
                    pass
            if os.name == "nt" or os.access(path, os.X_OK):
                return str(path)
    found = shutil.which("luau-ast") or shutil.which("luau-ast.exe")
    if found:
        return found
    raise FileNotFoundError(
        "luau-ast executable not found; expected one of: "
        + ", ".join(str(p) for p in candidates[:2])
    )


def parse_file(path: str) -> dict:
    """Run luau-ast and return its JSON root, preserving raw byte strings."""
    proc = subprocess.run([executable(), path], capture_output=True)
    if proc.returncode:
        err = proc.stderr.decode("utf-8", "replace").strip()
        out = proc.stdout.decode("utf-8", "replace").strip()
        raise RuntimeError("luau-ast failed (%d): %s" % (proc.returncode, err or out or "no diagnostics"))
    try:
        import json
        return json.loads(proc.stdout.decode("latin-1"))["root"]
    except (UnicodeDecodeError, KeyError, ValueError) as exc:
        diagnostic = proc.stderr.decode("utf-8", "replace").strip()
        raise RuntimeError("luau-ast returned invalid JSON%s" % (": " + diagnostic if diagnostic else "")) from exc
