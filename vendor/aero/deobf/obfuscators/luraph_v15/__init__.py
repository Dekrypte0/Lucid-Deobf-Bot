"""Luraph v15/v15.1 plugin: devirtualizer + behaviour trace."""
import json
import os
import re
import shutil
import subprocess
import sys

from obfuscators.base import Obfuscator

HEADER = re.compile(r"This file was protected using Luraph Obfuscator v(\d+)(?:\.(\d+))?")
HEADER_LINE = re.compile(r"\s*--[ \t]*This file was protected using Luraph Obfuscator v[\d.]+[ \t]*"
                         r"\[https?://lura\.ph/?\]")

PLUGIN_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(os.path.dirname(PLUGIN_DIR))
V151_BACKEND = os.path.join(PROJECT_ROOT, "compat", "luraph_v15_1")


def uses_v151_backend(source):
    """Select the newer backend for explicit v15.1/v15.2 and headerless VM
    chunks. v15.2 shares the v15.1 VM layout (plus a truncating-write decoder
    and a 3-level curried proto maker) and is handled by the same backend."""
    m = HEADER.search(source[:500])
    if m:
        return m.group(1) == "15" and m.group(2) in ("1", "2")
    head = source[:65536]
    start = re.search(r"[\s\]]*return setmetatable\(\{", head)
    if not start:
        return False
    chunk_start = start.end() - len("return setmetatable({")
    chunk = source[chunk_start:chunk_start + 200000]
    return bool(re.search(r"\[\d+\]=(bit32|buffer|string|table|math)\.\w+", chunk) or "LPH" in chunk)


def _run_v151_backend(job):
    """Run the separately versioned v15.1 engine without mixing its core
    modules into the existing v15/v14/other plugin pipeline."""
    args = job.args
    if getattr(args, "studio", False):
        raise RuntimeError("the bundled Luraph v15.1 backend does not support --studio")
    if getattr(args, "raw", None):
        raise RuntimeError("the bundled Luraph v15.1 backend does not support --raw")

    script = os.path.join(V151_BACKEND, "deob.py")
    if not os.path.isfile(script):
        raise RuntimeError("bundled Luraph v15.1 backend is missing: " + script)

    output = job.trace_path if job.debug else job.path(".v151.luau")
    os.makedirs(os.path.dirname(os.path.abspath(output)), exist_ok=True)
    cmd = [sys.executable, script, job.source_path, "--output", output]
    for flag, attr in (("--no-devirt", "no_devirt"), ("--no-hooks", "no_hooks"),
                       ("--no-fold", "no_fold"), ("--debug", "debug"),
                       ("--strings", "strings"), ("--keep-harness", "keep_harness"),
                       ("--keep-preamble", "keep_preamble"), ("--no-tidy", "no_tidy")):
        if getattr(args, attr, False):
            cmd.append(flag)
    for flag, attr in (("--timeout", "timeout"), ("--budget", "budget"),
                       ("--max-runs", "max_runs"), ("--devirt-rounds", "devirt_rounds"),
                       ("--devirt-time", "devirt_time"),
                       ("--executor", "executor")):
        value = getattr(args, attr, None)
        if value is not None:
            cmd.extend((flag, str(value)))
    input_text = getattr(args, "input_text", None)
    if input_text is not None:
        cmd.extend(("--input-text", input_text))

    extra_cfg = {}
    for spec in getattr(args, "cfg", ()) or ():
        key, sep, raw = spec.partition("=")
        if not sep or not key:
            raise RuntimeError("invalid --cfg value; expected KEY=VALUE: " + spec)
        try:
            extra_cfg[key] = json.loads(raw)
        except json.JSONDecodeError:
            extra_cfg[key] = raw
    if extra_cfg:
        cmd.extend(("--cfg-json", json.dumps(extra_cfg, separators=(",", ":"))))

    result = subprocess.run(cmd, cwd=V151_BACKEND, check=False)
    stem, ext = os.path.splitext(output)
    devirt = stem + ".devirt" + ext
    if (result.returncode != 0 or not _has_code(output)) and _has_code(devirt):
        print("[!] the backend's main result is %s: using its devirtualized output"
              % ("missing" if not os.path.isfile(output) else "empty" if result.returncode == 0
                 else "from a failed run (exit %d)" % result.returncode), file=sys.stderr)
        shutil.copyfile(devirt, output)
    elif result.returncode != 0 or not os.path.isfile(output):
        raise RuntimeError("bundled Luraph v15.1 backend failed (exit %d)" % result.returncode)
    # the backend keeps both artifacts and its rubric beside the result
    job.artifacts = [(tag, stem + "." + tag + (".txt" if tag == "rubric" else ext))
                     for tag in ("trace", "devirt", "rubric")
                     if os.path.isfile(stem + "." + tag + (".txt" if tag == "rubric" else ext))]
    return output


def _has_code(path):
    """The file exists and holds at least one statement (not just comments)."""
    if not os.path.isfile(path):
        return False
    with open(path, encoding="utf-8", errors="replace") as f:
        return any(ln.strip() and not ln.strip().startswith("--") for ln in f)


class LuraphV15(Obfuscator):
    name = "luraph_v15"
    label = "Luraph v15"
    doc = "LURAPH.md"

    def detect(self, source):
        m = HEADER.search(source[:500])
        if m:
            minor = m.group(2)
            # v15.1 uses the existing v15 pipeline. Keep later, unverified
            # minor revisions on a lower confidence rather than overclaiming.
            return 1.0 if m.group(1) == "15" and minor in (None, "0", "1", "2") else 0.3
        # header stripped: v15's shape is `return setmetatable({...VM object...}, ...)`
        # with numeric-keyed library slots (`[75]=bit32.rrotate`) and `LPH` markers
        head = source.lstrip()[:2000]
        if head.startswith("return setmetatable({") and (
                re.search(r"\[\d+\]=(bit32|buffer|string|table|math)\.\w+", head) or "LPH" in source[:200000]):
            return 0.8
        return 0.0

    def add_arguments(self, ap):
        g = ap.add_argument_group("Luraph v15")
        g.add_argument("--no-hooks", action="store_true",
                       help="do not instrument VM functions (no anti-tamper trap attribution, no lifting)")
        g.add_argument("--max-runs", type=int, default=12, help="maximum number of trace runs (trap reruns)")
        g.add_argument("--devirt-rounds", type=int, default=200,
                       help="max lift + constant-request rounds (default 200; stops early when no new "
                            "constants turn up)")
        g.add_argument("--devirt-time", type=int, default=600,
                       help="wall-clock limit in seconds for the lift rounds (default 600); when the next "
                            "round would pass it, the last complete lift is kept (0 = no limit)")

    def deobfuscate(self, job):
        from obfuscators.luraph_v15 import driver
        fixed = restore_header_newline(job.source)
        if fixed != job.source:
            # the copy keeps the input's name (Path2D cache, messages use job.input)
            print("[*] header comment ran into the code (lost newline): split it", file=sys.stderr)
            job.source = fixed
            job.source_path = job.write(job.path(".src.lua"), fixed, encoding="latin-1")
        if uses_v151_backend(job.source):
            return _run_v151_backend(job)
        return driver.run(job)


def restore_header_newline(source):
    """Pasted copies (e.g. Discord's message.txt) can lose the newline after
    the `-- This file was protected ... [https://lura.ph/]` line, which turns
    the whole script into that comment. Put it back."""
    m = HEADER_LINE.match(source)
    if m and source[m.end():m.end() + 1] not in ("", "\n", "\r"):
        return source[:m.end()] + "\n" + source[m.end():].lstrip(" \t")
    return source
