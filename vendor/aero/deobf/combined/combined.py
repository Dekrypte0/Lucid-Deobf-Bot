#!/usr/bin/env python3
"""Combined LPH engine router (Python port of combined.cjs).

Luraph v15 input goes to the updated v15.1 engine (compat/luraph_v15_1/deob.py);
if that produces no recovered code, or the input is anything else, it goes to
the legacy engine (combined/legacy/deob.py).
"""
import os
import re
import subprocess
import sys
import threading

HERE = os.path.dirname(os.path.abspath(__file__))
DEOBF = os.path.dirname(HERE)
V151 = os.path.join(DEOBF, "compat", "luraph_v15_1")
LEGACY = os.path.join(HERE, "legacy", "deob.py")
# printed by compat deob.py when devirtualization gave nothing and it wrote a trace
TRACE_FALLBACK_MARK = "devirtualization produced no output"
sys.path.insert(0, os.path.join(V151, "src"))
from detect import detect  # noqa: E402  (v15.1 detector)


def has_recovered_code(text):
    """True if the text has any Lua statement outside comments (long comments
    are skipped as whole blocks, not by stripping '--' from strings)."""
    if text.startswith("\ufeff"):
        text = text[1:]
    i, n = 0, len(text)
    while i < n:
        if text[i].isspace():
            i += 1
            continue
        if not text.startswith("--", i):
            return True
        i += 2
        m = re.match(r"\[(=*)\[", text[i:])
        if m:
            close = "]" + m.group(1) + "]"
            end = text.find(close, i + len(m.group(0)))
            if end == -1:
                return False
            i = end + len(close)
        else:
            end = text.find("\n", i)
            if end == -1:
                return False
            i = end + 1
    return False


class _Result:
    def __init__(self, returncode, stderr, timed_out=False):
        self.returncode = returncode
        self.stderr = stderr
        self.timed_out = timed_out


DEFAULT_TOTAL_TIMEOUT = 900   # seconds per engine invocation; the bot sees a clear failure instead of silence
TOTAL_TIMEOUT = [DEFAULT_TOTAL_TIMEOUT]


def _run(cmd, live=None):
    """Run an engine, forwarding its stderr line by line as it arrives (so a
    caller sees progress instead of silence) and killing it after TOTAL_TIMEOUT."""
    p = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                         text=True, encoding="utf-8", errors="replace", bufsize=1)
    lines = []
    fired = []

    def expire():
        fired.append(True)
        p.kill()

    timer = threading.Timer(TOTAL_TIMEOUT[0], expire)
    timer.start()
    try:
        for line in p.stderr:
            lines.append(line)
            if live is not None:
                live(line)
    finally:
        timer.cancel()
    rc = p.wait()
    return _Result(rc, "".join(lines), bool(fired))


def _has_output(output):
    if not os.path.exists(output):
        return False
    with open(output, encoding="utf-8", errors="replace") as f:
        return has_recovered_code(f.read())


def _rm(path):
    if os.path.exists(path):
        os.remove(path)


def run(args, log=lambda t: sys.stderr.write(t)):
    args = list(args)
    if "--total-timeout" in args:
        i = args.index("--total-timeout")
        TOTAL_TIMEOUT[0] = int(args[i + 1])
        del args[i:i + 2]
    if "--output" not in args:
        raise ValueError("Input and --output are required.")
    idx = args.index("--output")
    if idx + 1 >= len(args) or not args[0] or args[0].startswith("--"):
        raise ValueError("Input and --output are required.")
    input_path, output = args[0], args[idx + 1]

    with open(input_path, encoding="latin-1", newline="") as f:
        source = f.read()
    (name, _label), _conf = detect(source)

    updated_failure = ""
    trace_text = None
    if name == "luraph_v15":
        log("[*] combined engine: updated v15 path\n")
        r = _run([sys.executable, os.path.join(V151, "deob.py"), *args], live=log)
        if r.timed_out:
            log("[!] Updated v15 path timed out after %ds; trying the legacy engine.\n" % TOTAL_TIMEOUT[0])
        trace_only = (r.returncode == 0 and "--no-devirt" not in args
                      and TRACE_FALLBACK_MARK in (r.stderr or ""))
        if r.returncode == 0 and _has_output(output) and not trace_only:
            with open(output, encoding="utf-8", errors="replace") as f:
                body = f.read()
            note = ("-- Combined engine: v15 behavior trace only; unexecuted paths are not recovered.\n"
                    if "--no-devirt" in args else
                    "-- Combined engine: updated v15 recovery; output may be partial.\n")
            with open(output, "w", encoding="utf-8", newline="\n") as f:
                f.write(note + body)
            log("[*] combined engine result: updated-v15\n")
            return 0
        trace_text = None
        if trace_only and _has_output(output):
            with open(output, encoding="utf-8", errors="replace") as f:
                trace_text = f.read()
        _rm(output)
        if r.timed_out:
            reason = "timed out after %ds" % TOTAL_TIMEOUT[0]
        elif trace_only:
            reason = "devirtualization produced no output (behaviour trace only)"
        elif r.returncode < 0:
            reason = "signal %d" % -r.returncode
        else:
            reason = "exit %d" % r.returncode
        if r.returncode == 0 and not trace_only and not r.timed_out:
            reason += " (no recovered code)"
        updated_failure = "Updated v15 failure: " + reason
        log("[!] Updated v15 path failed; trying the existing v15 engine.\n")
        log("[!] %s\n" % updated_failure)
    else:
        log("[*] combined engine: existing recovery path\n")

    r = _run([sys.executable, LEGACY, *args, "--no-pypy"], live=log)
    if r.timed_out:
        _rm(output)
        log("[!] Legacy engine timed out after %ds. No output was written.\n" % TOTAL_TIMEOUT[0])
        return 124
    if r.returncode == 0 and not _has_output(output):
        _rm(output)
        if trace_text is not None:
            # legacy recovered nothing either: keep the v15 trace as the result
            with open(output, "w", encoding="utf-8", newline="\n") as f:
                f.write("-- Combined engine: v15 behavior trace only; unexecuted paths are not recovered.\n"
                        + trace_text)
            log("[!] Legacy engine recovered no code; keeping the v15 behaviour trace.\n")
            log("[*] combined engine result: v15-trace-fallback\n")
            return 0
        log("[!] No code was recovered. The engine returned only comments or empty output. "
            "Try trace mode.\n")
        if updated_failure:
            log("[!] %s\n" % updated_failure)
        return 1
    if r.returncode == 0:
        log("[*] combined engine result: %s\n"
            % ("legacy-v15-fallback" if updated_failure else "legacy"))
    elif updated_failure:
        log("[!] %s\n" % updated_failure)
    return r.returncode if r.returncode >= 0 else 1


def main(argv=None):
    try:
        return run(sys.argv[1:] if argv is None else argv)
    except (ValueError, OSError) as e:
        sys.stderr.write(str(e) + "\n")
        return 1


if __name__ == "__main__":
    sys.exit(main())
