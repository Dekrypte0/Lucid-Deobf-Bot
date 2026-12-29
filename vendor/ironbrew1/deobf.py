#!/usr/bin/env python3
"""IronBrew 1 adapter -> vendored Aero `deobf` plugin (`ironbrew1`).

Contract (src/ironbrew1.js):
    python vendor/ironbrew1/deobf.py <input|-> <output|-> [--timeout N]

Runs Aero's dynamic IronBrew 1 pipeline offline: the script executes once in
the Luau VM with its closure maker instrumented, the captured prototypes are
lifted back to Luau, and the behaviour trace is the fallback when the lifter
cannot recover the VM. Devirtualized output is reported as full source only
when Aero actually produced the lifted `.devirt.luau` result; a fallback trace
is marked PARTIAL in the header.
"""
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

DEOB = AERO / "deobf" / "deob.py"


def _classify(text):
    """Return ('devirt'|'trace'|'unknown') from the Aero result header."""
    head = text[:1200]
    if "reconstructed from observed behaviour" in head or "statements recorded" in head:
        return "trace"
    if "Local names are inferred from use" in text or "DEOBFUSCATED BY HONEYPOT AERO" in head:
        return "devirt"
    return "unknown"


def main(argv):
    positional, timeout = parse_timeout(argv[1:], default=300)
    if len(positional) < 2:
        return fail("usage: deobf.py <input|-> <output|-> [--timeout N]", 2)
    in_arg, out_arg = positional[0], positional[1]
    if not DEOB.is_file():
        return fail("Aero deobf engine missing: %s" % DEOB)

    source = read_input(in_arg)
    work = Path(tempfile.mkdtemp(prefix="lucid_ib1_"))
    try:
        in_path = work / "input.lua"
        out_path = work / "output.lua"
        in_path.write_bytes(source.encode("utf-8", "replace"))
        rc, out, err = run_proc(
            [sys.executable, "-B", str(DEOB), str(in_path), "--output", str(out_path),
             "--obfuscator", "ironbrew1", "--no-pypy", "--timeout", str(timeout)],
            cwd=DEOB.parent,
            timeout=timeout + 30,
            env=offline_env(),
        )
        text = ""
        if out_path.is_file():
            text = out_path.read_text(encoding="utf-8", errors="replace")
        if rc != 0 or not text.strip() or not has_code(text):
            detail = tail(err + "\n" + out) or "no result (exit %s)" % rc
            return fail("ironbrew1: " + detail[-1500:])

        kind = _classify(text)
        partial = kind == "trace" or rc is None
        if kind == "devirt":
            hdr = "-- ironbrew1: devirtualized source (vendored Aero engine)\n"
        elif kind == "trace":
            hdr = ("-- ironbrew1: PARTIAL - behaviour trace only (vendored Aero engine; "
                   "prototype devirtualization unavailable for this build)\n")
        else:
            hdr = "-- ironbrew1: PARTIAL - engine output unclassified (vendored Aero engine)\n"
        write_output(out_arg, hdr + text)
    finally:
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    try:
        main(sys.argv)
    except SystemExit:
        raise
    except Exception as exc:  # noqa: BLE001
        fail("ironbrew1 wrapper error: %s: %s" % (type(exc).__name__, str(exc)[:400]))
