#!/usr/bin/env python3
"""Voltfuscator adapter -> vendored Aero `voltdeob` engine.

Contract (src/voltdeob.js):
    python vendor/voltdeob/deobf.py <input|-> <output|-> [--timeout N]

Reads the protected Lua from stdin (or a file) and writes the best recovered
artifact to stdout (or a file), prefixed with an honest provenance header.
The Aero engine runs offline in a throwaway directory: inner bytecode-VM
decompilation, state-machine devirtualization, and a sandboxed run that
captures stage-2 payloads. When only a partial layer is available the header
carries `(PARTIAL)` and the JS adapter reports it as partial.
"""
import json
import os
import re
import shutil
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
VENDOR = HERE.parent
sys.path.insert(0, str(VENDOR))
from aero_bridge import (  # noqa: E402
    AERO, fail, has_code, offline_env, parse_timeout, read_input, run_proc, tail,
    write_output,
)

SCRIPT = AERO / "voltdeob" / "voltdeob.py"


def _bin_dir():
    return AERO / "voltdeob" / "bin"


def _runtime_pair():
    """Resolve luau + luau-ast for this platform (Windows .exe or POSIX)."""
    names = ("luau.exe", "luau") if os.name == "nt" else ("luau", "luau.exe")
    ast_names = ("luau-ast.exe", "luau-ast") if os.name == "nt" else ("luau-ast", "luau-ast.exe")
    luau = next((_bin_dir() / n for n in names if (_bin_dir() / n).is_file()), None)
    ast = next((_bin_dir() / n for n in ast_names if (_bin_dir() / n).is_file()), None)
    if luau is None:
        alt = (VENDOR / "bin", AERO)
        for d in alt:
            luau = next((d / n for n in names if (d / n).is_file()), None)
            if luau is not None:
                break
    return luau, ast


def _read_text(path):
    try:
        return Path(path).read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def _volt_pick(out_dir: Path, rec: dict):
    """Pick the best recovered artifact (same precedence as Aero's runner)."""
    def path_of(name):
        if not name:
            return None
        p = out_dir / str(name).split(" (")[0]
        if p.is_file() and has_code(_read_text(p)):
            return p
        return None

    nested = rec.get("nested") if isinstance(rec.get("nested"), dict) else None
    inner = rec.get("inner") if isinstance(rec.get("inner"), dict) else None
    source = path_of(rec.get("source_file")) if inner is not None else None
    recovered = path_of(rec.get("recovered"))
    devirt = path_of(rec.get("devirt_file"))
    if source is not None and not inner.get("errors"):
        return source, "Decompiled source (inner bytecode VM)", False
    if nested is not None:
        found, label, partial = _volt_pick(out_dir, nested)
        if found is not None and not partial:
            return found, "Stage-2: " + label, False
    if recovered is not None:
        what = str(rec.get("recovered", "")).partition("(")[2].rstrip(")") or "recovered user code"
        return recovered, what, False
    if source is not None:
        return source, "Decompiled source (inner bytecode VM, some functions failed)", True
    if devirt is not None:
        return devirt, "Layer-1 devirtualized Lua (inner bytecode not decompiled)", True
    return None, "", True


def main(argv):
    positional, timeout = parse_timeout(argv[1:], default=600)
    if len(positional) < 2:
        return fail("usage: deobf.py <input|-> <output|-> [--timeout N]", 2)
    in_arg, out_arg = positional[0], positional[1]
    if not SCRIPT.is_file():
        return fail("voltdeob engine missing: %s" % SCRIPT)

    source = read_input(in_arg)
    work = Path(tempfile.mkdtemp(prefix="lucid_volt_"))
    out_dir = work / "out"
    out_dir.mkdir(parents=True, exist_ok=True)
    try:
        in_path = work / "input.lua"
        in_path.write_bytes(source.encode("utf-8", "replace"))
        luau, ast = _runtime_pair()
        extra = {
            "VOLTDEOB_DEADLINE": str(int(__import__("time").time() + max(30, timeout - 15))),
        }
        if luau is not None:
            extra["VOLTDEOB_LUAU"] = str(luau)
        if ast is not None:
            extra["VOLTDEOB_LUAU_AST"] = str(ast)
        rc, _out, err = run_proc(
            [sys.executable, "-B", str(SCRIPT), str(in_path), "-o", str(out_dir), "--jobs", "1"],
            cwd=SCRIPT.parent,
            timeout=timeout,
            env=offline_env(extra),
        )
        rec = {}
        summary = out_dir / "summary.json"
        if summary.is_file():
            try:
                data = json.loads(summary.read_text(encoding="utf-8"))
                if isinstance(data, list) and data and isinstance(data[0], dict):
                    rec = data[0]
            except (OSError, ValueError):
                rec = {}
        if not rec:
            stem = re.sub(r"[^A-Za-z0-9_.-]+", "_", in_path.name)
            for key, suffix in (("source_file", ".source.lua"), ("devirt_file", ".devirt.lua"),
                                ("recovered", ".recovered.lua")):
                if (out_dir / (stem + suffix)).is_file():
                    rec[key] = stem + suffix
            if "source_file" in rec:
                rec["inner"] = {"errors": ["incomplete run"]}

        picked, kind, partial = _volt_pick(out_dir, rec)
        if picked is None:
            why = [str(rec[k]) for k in ("inner_error", "devirt_error", "run_error", "error") if rec.get(k)]
            if rc is None:
                why.insert(0, "engine timed out after %ss" % timeout)
            detail = "; ".join(why) or tail(err + "\n" + _out) or "no output was recovered"
            return fail("voltdeob: " + detail[-1500:])

        text = _read_text(picked)
        if rc is None or rc != 0:
            partial = True
        net = [l for l in (rec.get("network") or [])
               if isinstance(l, str) and (l.startswith("HttpGet") or "http" in l)][:5]
        version = str(rec.get("version") or "").strip()
        hdr = "-- voltfuscator%s: %s%s\n" % (
            (" " + version) if version else "",
            kind,
            " (PARTIAL)" if partial else "",
        )
        for line in net:
            hdr += "-- net: %s\n" % line
        write_output(out_arg, hdr + text)
    finally:
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    try:
        main(sys.argv)
    except SystemExit:
        raise
    except Exception as exc:  # noqa: BLE001 - wrapper reports engine failures cleanly
        fail("voltdeob wrapper error: %s: %s" % (type(exc).__name__, str(exc)[:400]))
