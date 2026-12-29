#!/usr/bin/env python3
"""LuaQ/Luwave adapter -> vendored Aero `luwave_luaq` runner.

Contract (src/luaq.js):
    python vendor/luaq/deobf.py <input|-> <output|-> [--timeout N]

Runs the protected input under Aero's offline Roblox-emulating Luau harness and
returns the instrumented runtime trace. This is a BEHAVIOUR TRACE product, not
decompiled source, so every result carries an explicit PARTIAL header.

Only local, offline execution is used: `--live` (key-server network replay) is
never passed.
"""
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

RUNNER = AERO / "luwave_luaq" / "runner.py"
LUAQ_RE = re.compile(r"Luaq Obfuscator|obfuscator\.cfd|\[=*\[LUAQ[!~]?", re.I)
LUWAVE_RE = re.compile(r"Luwave|luwave", re.I)


def _pick_mode(source):
    """Choose the right Aero runner mode from the loader fingerprint."""
    if LUAQ_RE.search(source[:20000]) or LUAQ_RE.search(source[:2000]):
        return "luaq"
    if LUWAVE_RE.search(source[:20000]):
        return "luwave"
    return "luaq"


def _looks_salvaged(text):
    head = text[:2000]
    return (
        "everything above was observed before that point" in head
        or "(nothing reached the payload trace" in head
        or "(nothing reached the trace before it stopped)" in head
    )


def main(argv):
    positional, timeout = parse_timeout(argv[1:], default=240)
    if len(positional) < 2:
        return fail("usage: deobf.py <input|-> <output|-> [--timeout N]", 2)
    in_arg, out_arg = positional[0], positional[1]
    if not RUNNER.is_file():
        return fail("luwave_luaq runner missing: %s" % RUNNER)

    source = read_input(in_arg)
    work = Path(tempfile.mkdtemp(prefix="lucid_luaq_"))
    try:
        in_path = work / "input.lua"
        out_path = work / "output.lua"
        in_path.write_bytes(source.encode("utf-8", "replace"))
        mode = _pick_mode(source)
        rc, out, err = run_proc(
            [sys.executable, "-B", str(RUNNER), mode, str(in_path), str(out_path),
             "--timeout", str(timeout)],
            cwd=RUNNER.parent,
            timeout=timeout + 20,
            env=offline_env(),
        )
        text = ""
        if out_path.is_file():
            text = out_path.read_text(encoding="utf-8", errors="replace")
        if rc != 0 or not text.strip():
            detail = tail(err + "\n" + out) or "no output (exit %s)" % rc
            return fail("luaq: " + detail[-1500:])
        if has_code(text) is False and rc != 0:
            return fail("luaq: trace contained no code (exit %s)" % rc)

        salvaged = rc is None or _looks_salvaged(text)
        hdr = ("-- luaq: PARTIAL - runtime behaviour trace (%s mode, vendored Aero engine)%s\n"
               % (mode, "; engine stopped early, salvaged output" if salvaged else ""))

        # Aero's bridged runner flushes per-run channels next to the output:
        # <out_base>.<chan>.log where out_base strips the output extension.
        base = out_path.with_suffix("") if out_path.suffix else out_path
        for chan in ("net", "guard", "trace"):
            lp = Path(str(base) + "." + chan + ".log")
            if lp.is_file():
                try:
                    content = lp.read_text(encoding="utf-8", errors="replace").strip()
                except OSError:
                    content = ""
                if content:
                    hdr += "-- [%s] %d bytes logged by engine\n" % (chan, len(content))
        write_output(out_arg, hdr + text)
    finally:
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    try:
        main(sys.argv)
    except SystemExit:
        raise
    except Exception as exc:  # noqa: BLE001
        fail("luaq wrapper error: %s: %s" % (type(exc).__name__, str(exc)[:400]))
