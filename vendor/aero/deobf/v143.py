#!/usr/bin/env python3
"""Luraph v14.3 entry point: always writes a result file.

    python v143.py <input.lua> --output <result.lua> [--timeout SECONDS]

Order:
  1. legacy engine, plugin luraph_v14_3 (runtime capture + devirtualizer;
     falls back to the full behaviour trace inside the engine)
  2. luraph_v14_3_static/run_static.py (the static v14.3 decoder: constants
     and VM disassembly)
  3. a diagnostic file explaining what failed

Exit status 0 whenever a result file was written (stage 1 or 2 recovered
something), 1 when only the diagnostic could be written, 2 on bad usage.
"""
import argparse
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
LEGACY = os.path.join(HERE, "combined", "legacy", "deob.py")
STATIC = os.path.join(HERE, "luraph_v14_3_static", "run_static.py")


def has_code(path):
    if not os.path.exists(path):
        return False
    sys.path.insert(0, os.path.join(HERE, "combined"))
    try:
        from combined import has_recovered_code
        with open(path, encoding="utf-8", errors="replace") as f:
            return has_recovered_code(f.read())
    except Exception:  # noqa: BLE001
        return os.path.getsize(path) > 0


def has_text(path):
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            return bool(f.read().strip())
    except OSError:
        return False


def run(cmd, timeout):
    try:
        r = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                           encoding="utf-8", errors="replace", timeout=timeout)
        sys.stderr.write(r.stdout or "")
        return r.returncode, r.stdout or ""
    except subprocess.TimeoutExpired as ex:
        out = ex.stdout.decode("utf-8", "replace") if isinstance(ex.stdout, bytes) else (ex.stdout or "")
        sys.stderr.write(out)
        return 124, out + "\n[!] timed out after %ds" % timeout


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("input")
    ap.add_argument("-o", "--output", required=True)
    ap.add_argument("--timeout", type=int, default=800)
    a = ap.parse_args()
    out = os.path.abspath(a.output)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    log = []

    tmp = tempfile.mkdtemp(prefix="v143_")
    try:
        # 1. dynamic engine
        dyn = os.path.join(tmp, "dynamic.lua")
        budget = max(60, a.timeout - 30)
        rc, text = run([sys.executable, LEGACY, a.input, "--output", dyn, "--obfuscator", "luraph_v14_3",
                        "--no-pypy", "--timeout", str(budget)], budget + 20)
        if has_code(dyn):
            with open(dyn, encoding="utf-8", errors="replace") as f:
                body = f.read()
            with open(out, "w", encoding="utf-8", newline="\n") as f:
                f.write(body)
            print("[+] v14.3 result: dynamic engine", file=sys.stderr)
            return 0
        log.append("dynamic engine: exit %d, no recovered code" % rc)
        log += ["  " + ln for ln in text.strip().splitlines()[-15:]]

        # 2. static decoder
        st = os.path.join(tmp, "static.lua")
        rc2, text2 = run([sys.executable, "-I", STATIC, a.input, st], 300)
        if rc2 == 0 and has_text(st):
            with open(st, encoding="utf-8", errors="replace") as f:
                body = f.read()
            with open(out, "w", encoding="utf-8", newline="\n") as f:
                f.write("-- dynamic v14.3 engine recovered nothing; static decoder output follows\n")
                f.write("".join("-- " + ln + "\n" for ln in log))
                f.write("\n" + body)
            print("[+] v14.3 result: static decoder (partial)", file=sys.stderr)
            return 0
        log.append("static decoder: exit %d" % rc2)
        log += ["  " + ln for ln in text2.strip().splitlines()[-10:]]
    finally:
        import shutil
        shutil.rmtree(tmp, ignore_errors=True)

    # 3. diagnostic only
    with open(out, "w", encoding="utf-8", newline="\n") as f:
        f.write("-- Luraph v14.3: nothing could be recovered from this file.\n")
        f.write("".join("-- " + ln + "\n" for ln in log))
    print("[!] v14.3: only a diagnostic was written", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
