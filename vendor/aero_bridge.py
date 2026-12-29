"""Shared plumbing for the vendored Aero family adapter wrappers.

The JS adapters (src/voltdeob.js, src/luaq.js, src/ironbrew1.js) spawn
``python vendor/<family>/deobf.py - - --timeout N``: source on stdin, Lua/trace
on stdout. Each wrapper stages the input in a throwaway temp dir, invokes the
matching vendored Aero engine OFFLINE (no network, no PyPy, no downloads) and
prints an honest header describing what the engine actually produced.

Nothing here touches the network. Child processes get NO_NETWORK=1 so the
vendored harnesses never attempt the Luau runtime download fallback.
"""
import os
import re
import subprocess
import sys
import time
from pathlib import Path

VENDOR = Path(__file__).resolve().parent
AERO = VENDOR / "aero"


def read_input(arg):
    """Read the source text from stdin ('-') or a file path, UTF-8 tolerant."""
    if arg == "-":
        data = sys.stdin.buffer.read()
    else:
        data = Path(arg).read_bytes()
    return data.decode("utf-8", "replace")


def write_output(arg, text):
    """Write result text to stdout ('-') or a file path as UTF-8 bytes."""
    data = text.encode("utf-8", "replace")
    if arg == "-":
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()
    else:
        Path(arg).write_bytes(data)


def has_code(text):
    """True when text holds at least one non-comment statement."""
    for line in (text or "").splitlines():
        s = line.strip()
        if s and not s.startswith("--"):
            return True
    return False


def tail(text, max_lines=8, max_chars=1600):
    """Last non-empty lines of a log, bounded for an error message."""
    lines = [l.strip() for l in (text or "").splitlines() if l.strip()]
    out = " | ".join(lines[-max_lines:])
    return out[-max_chars:]


def offline_env(extra=None):
    """Minimal disciplined environment for the Aero child process."""
    env = dict(os.environ)
    env.update({
        "NO_NETWORK": "1",
        "BYPASSX_DEOBF_NO_NETWORK": "1",
        "PYTHONDONTWRITEBYTECODE": "1",
        "PYTHONUTF8": "1",
        "PYTHONIOENCODING": "utf-8",
        "PYTHONUNBUFFERED": "1",
    })
    for key, value in (extra or {}).items():
        env[key] = str(value)
    return env


def run_proc(cmd, cwd=None, timeout=120, env=None):
    """Run a child process; returns (returncode|None-on-timeout, stdout, stderr)."""
    try:
        proc = subprocess.run(
            cmd,
            cwd=str(cwd) if cwd is not None else None,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=max(5, int(timeout)),
        )
        return (
            proc.returncode,
            (proc.stdout or b"").decode("utf-8", "replace"),
            (proc.stderr or b"").decode("utf-8", "replace"),
        )
    except subprocess.TimeoutExpired as exc:
        out = exc.stdout or b""
        err = exc.stderr or b""
        if isinstance(out, (bytes, bytearray)):
            out = out.decode("utf-8", "replace")
        if isinstance(err, (bytes, bytearray)):
            err = err.decode("utf-8", "replace")
        return None, out, err + "\n[wrapper] engine timed out after %ss" % timeout
    except OSError as exc:
        return 1, "", "[wrapper] could not start engine: %s" % exc


def parse_timeout(argv, default=300):
    """Pull `--timeout N` out of argv; returns (positional, timeout_seconds)."""
    positional, timeout = [], default
    it = iter(argv)
    for a in it:
        if a == "--timeout":
            try:
                timeout = int(next(it))
            except (StopIteration, ValueError):
                pass
        elif a.startswith("--timeout="):
            try:
                timeout = int(a.split("=", 1)[1])
            except ValueError:
                pass
        else:
            positional.append(a)
    return positional, max(5, timeout)


def fail(message, code=1):
    """Write an error to stderr and terminate with a non-zero status."""
    sys.stderr.write(str(message).rstrip() + "\n")
    sys.stderr.flush()
    sys.exit(code)


def now():
    return time.time()
