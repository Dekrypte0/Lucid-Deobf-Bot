#!/usr/bin/env python3
"""Luraph v15.1 deobfuscator CLI (Python port of deob.js)."""
import argparse
import json
import os
import re
import shutil
import sys
import tempfile
import faulthandler

# a hard crash (segfault, abort) would otherwise kill the run without a word;
# this prints the signal and the Python stack where it happened
faulthandler.enable()

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "src"))
sys.path.insert(0, os.path.join(HERE, "core"))

import harness  # noqa: E402
import tidy  # noqa: E402
import traceout as trace  # noqa: E402
from detect import detect, by_name  # noqa: E402
from obfuscators.base import Job  # noqa: E402
from obfuscators.luraph_v15 import LuraphV15  # noqa: E402

# core/traceout.render() takes fold.strip_markers on its --no-tidy path;
# tidy.js played that role in the Node version
sys.modules.setdefault("fold", tidy)

SUPPORTED_EXTENSIONS = (".lua", ".luau")

_core_user_cfg = harness.user_cfg


def _user_cfg(args, cfg):
    """core's --cfg KEY=VALUE, plus --cfg-json (nested values such as
    readfile_map / http_map / real_json) merged into every run's cfg."""
    _core_user_cfg(args, cfg)
    cfg.update(getattr(args, "cfg_json", None) or {})
    return cfg


harness.user_cfg = _user_cfg


# ---------------------------------------------------------------- generic run


def run_generic(job):
    """Plain behaviour trace for scripts that are not Luraph v15."""
    args = job.args
    cache_path = harness.load_p2d_cache(job.input, args.studio)
    runner = harness.Runner(job)
    cfg = {"time_budget": args.budget, "executor": args.executor, "dump_strings": args.strings}
    if args.input_text is not None:
        cfg["input_text"] = args.input_text
    if args.no_fold:
        cfg["fold"] = False
    harness.user_cfg(args, cfg)

    print("[*] tracing %s..." % job.input, file=sys.stderr)
    body, err = runner.run(job.source, cfg)
    runner.finish()
    if body is None:
        raise RuntimeError(err or "Trace failed without output")
    body = harness.take_p2d(body, cache_path, False)
    body = harness.p2d_miss(body, cache_path)
    _, body = harness.take_chunks(body)
    body, strings = trace.take_strings(body)

    job.write(job.trace_path, trace.render(trace.header(job.input) + body, args, preamble=False))
    if strings is not None:
        job.write(job.path(".strings.txt"), strings)
    trace.status_line(body)
    return job.trace_path


# ---------------------------------------------------------------- CLI

HEADER_STRIP = re.compile(
    r"^(\s*--(?:[ \t]*(?:Deobfuscated by|Detected obfuscation|Local names are inferred|source:"
    r"|NOTE: reconstructed|during the trace)[^\n]*\n?|\s*\n))+")

def _has_code(path):
    """The file exists and holds at least one statement (not just comments)."""
    if not path or not os.path.exists(path):
        return False
    with open(path, encoding="utf-8", errors="replace") as f:
        for ln in f:
            t = ln.strip()
            if t and not t.startswith("--"):
                return True
    return False



def parse_args(argv):
    ap = argparse.ArgumentParser(prog="deob.py", description="Luraph v15.1 deobfuscator")
    ap.add_argument("inputs", nargs="*", help=".lua/.luau files or folders")
    ap.add_argument("-o", "--output")
    ap.add_argument("--detect", action="store_true")
    ap.add_argument("--plugin")
    ap.add_argument("--no-devirt", action="store_true")
    ap.add_argument("--no-hooks", action="store_true")
    ap.add_argument("--no-fold", action="store_true")
    ap.add_argument("--no-tidy", action="store_true")
    ap.add_argument("--debug", action="store_true")
    ap.add_argument("--strings", action="store_true")
    ap.add_argument("--keep-harness", action="store_true")
    ap.add_argument("--keep-preamble", action="store_true")
    ap.add_argument("--timeout", type=int, default=90)
    ap.add_argument("--budget", type=int, default=30)
    ap.add_argument("--max-runs", type=int, default=12)
    ap.add_argument("--devirt-rounds", type=int, default=200)
    ap.add_argument("--devirt-time", type=int, default=600)
    ap.add_argument("--executor", default="Wave")
    ap.add_argument("--input-text", default=None)
    ap.add_argument("--prelude-file")
    ap.add_argument("--cfg", action="append", default=[], metavar="KEY=VALUE",
                    help="extra harness config (repeatable; @file:PATH reads a file)")
    ap.add_argument("--cfg-json", help="extra harness config as inline JSON or @file.json "
                                       "(e.g. readfile_map, http_map, real_json)")
    a = ap.parse_args(argv)

    if a.cfg_json:
        spec = a.cfg_json
        if spec.startswith("@"):
            with open(spec[1:], encoding="utf-8") as f:
                spec = f.read()
        a.cfg_json = json.loads(spec)
    if a.prelude_file:
        a.cfg.append("prelude=@file:" + a.prelude_file)

    # attributes the core reads that this CLI never exposes
    a.studio = False
    a.port = None
    a.studio_wait = 0
    a.raw = None
    return a


def collect_input_files(raw_paths):
    files, seen = [], set()

    def add(p):
        if p not in seen:
            seen.add(p)
            files.append(p)

    for raw in raw_paths:
        ab = os.path.abspath(raw)
        if not os.path.exists(ab):
            print("[!] path not found, skipping: " + raw, file=sys.stderr)
        elif os.path.isdir(ab):
            for name in sorted(os.listdir(ab)):
                p = os.path.join(ab, name)
                if os.path.isfile(p) and name.lower().endswith(SUPPORTED_EXTENSIONS):
                    add(p)
        elif ab.lower().endswith(SUPPORTED_EXTENSIONS):
            add(ab)
        else:
            print("[!] unsupported extension for %s (expected %s)" % (raw, ", ".join(SUPPORTED_EXTENSIONS)),
                  file=sys.stderr)
    return files


def read_latin1(path):
    with open(path, encoding="latin-1", newline="") as f:
        return f.read()


def process_file(ab_input, args):
    source = read_latin1(ab_input)
    (name, label), confidence = ((by_name(args.plugin), 1.0) if args.plugin else detect(source))

    print("[*] obfuscator: %s (detected, %.2f)" % (label, confidence), file=sys.stderr)

    outdir = os.path.join(os.path.dirname(ab_input), "output")
    os.makedirs(outdir, exist_ok=True)

    tracename = re.sub(r"(\.luau?|\.txt)?$", ".deobf.luau", os.path.basename(ab_input), count=1)
    workdir = None if args.debug else tempfile.mkdtemp(prefix="deobf_py_")
    trace_path = (args.output or os.path.join(outdir, tracename)) if args.debug \
        else os.path.join(workdir, tracename)
    final = args.output if (args.output and len(args.inputs) == 1) \
        else os.path.join(outdir, os.path.basename(ab_input))
    os.makedirs(os.path.dirname(os.path.abspath(final)), exist_ok=True)

    try:
        job = Job(ab_input, source, args, trace_path, args.debug, label)
        # the driver writes the trace here as soon as it is recorded, so a run
        # killed later (devirtualization crash, out of memory) still leaves it
        job.provisional = final
        if name == "luarmor_client":
            raise RuntimeError(
                "Luarmor whitelist client detected - devirtualization/tracing not applicable. "
                "Use tools/luarmor_probe.py to classify and split loader vs payload.")
        if name == "luraph_v15":
            result = LuraphV15().deobfuscate(job)
        else:
            result = run_generic(job)

        # last safety net: a missing or empty main result is replaced by the
        # devirtualized output when there is one
        devirt = dict(getattr(job, "artifacts", None) or []).get("devirt")
        if devirt and os.path.exists(devirt) and not _has_code(result):
            if _has_code(devirt):
                print("[!] the main result is %s: sending the devirtualized output instead"
                      % ("empty" if result and os.path.exists(result) else "missing"), file=sys.stderr)
                result = devirt
        if result and os.path.exists(result):
            with open(result, encoding="utf-8", errors="replace") as f:
                # deob.js stopped at the header comments; the blank line they leave
                # behind is dropped too so the result starts at the first statement
                content = HEADER_STRIP.sub("", f.read()).lstrip("\r\n")
            with open(final, "w", encoding="utf-8", newline="\n") as f:
                f.write(content)
            print("[+] result: " + final, file=sys.stderr)
            # both artifacts (behaviour trace, devirtualized output) and the
            # rubric that picked between them stay beside the main result
            stem, ext = os.path.splitext(final)
            for tag, path in getattr(job, "artifacts", None) or []:
                if not path or not os.path.exists(path):
                    continue
                dest = stem + "." + tag + (".txt" if tag == "rubric" else (ext or ".lua"))
                with open(path, encoding="utf-8", errors="replace") as f:
                    data = f.read()
                if tag != "rubric":
                    data = HEADER_STRIP.sub("", data).lstrip("\r\n")
                with open(dest, "w", encoding="utf-8", newline="\n") as f:
                    f.write(data)
                print("[+] %s: %s" % (tag, dest), file=sys.stderr)
            return final
        print("[!] no result for " + os.path.basename(ab_input), file=sys.stderr)
        return None
    finally:
        if workdir:
            shutil.rmtree(workdir, ignore_errors=True)


def main(argv=None):
    args = parse_args(sys.argv[1:] if argv is None else argv)
    if not args.inputs:
        print("Usage: python deob.py <input.lua | folder> [more_files_or_folders...] [-o <output.lua>] "
              "[--plugin <name>] [--no-devirt] [--debug] [--detect]", file=sys.stderr)
        return 2

    files = collect_input_files(args.inputs)
    if not files:
        print("[!] no valid .lua / .luau input files found", file=sys.stderr)
        return 1

    if args.detect:
        for f in files:
            src = read_latin1(f)
            (name, label), c = ((by_name(args.plugin), 1.0) if args.plugin else detect(src))
            print("%s\t%s\t%.2f\t%s" % (os.path.basename(f), name, c, label))
        return 0

    if len(files) > 1 and args.output:
        print("[!] --output is ignored for multiple inputs (each file goes into its own output/ folder)",
              file=sys.stderr)

    ok = failed = 0
    for f in files:
        print("\n[*] processing " + f, file=sys.stderr)
        try:
            if process_file(f, args):
                ok += 1
            else:
                failed += 1
        except (Exception, SystemExit) as e:
            print("[!] failed on %s: %s" % (os.path.basename(f), e), file=sys.stderr)
            failed += 1

    print("\n[*] done: %d succeeded, %d failed out of %d" % (ok, failed, len(files)), file=sys.stderr)
    return 1 if failed and not ok else 0


if __name__ == "__main__":
    sys.exit(main())
