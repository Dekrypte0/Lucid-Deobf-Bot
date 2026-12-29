#!/usr/bin/env python3
"""Logger 1.2 headless runner (Lune + main_v12.luau).

Adapted from aero_private/deobf.py `do_logger` / `_run_logger` for the bot.
Usage:
    logger_cli.py <input> <output> [--timeout N] [--level 0|1|2] [--keep-syntax]
                  [--raw] [--<setting>=true|false|1|0|on|off]
Writes the deobfuscated script to <output>; exit code 0 on success.
"""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

AERO = Path(__file__).resolve().parent
MAIN_V12 = AERO / "main_v12.luau"
FULCRUM_DIR = AERO / "fulcrum"

LOGGER_SETTINGS = {
    "hookOp": True, "explore_funcs": True, "spy_exec_only": True, "minifier": True,
    "inf_loops": True, "varRenamer": True, "raw": False, "saveFails": False,
    "env_index": False, "beautify": True, "syntax_fix": True, "decoder": True,
    "devirt": True, "reconstruct": True, "trace": True, "comments": True,
}


def _find_lune():
    env = os.environ.get("LUNE_BIN")
    names = ("lune.exe", "lune") if os.name == "nt" else ("lune", "lune.exe")
    cands = ([Path(env)] if env else []) + [AERO / n for n in names] + [AERO.parent / "bin" / n for n in names]
    for c in cands:
        if c.is_file():
            return c
    for n in names:
        w = shutil.which(n)
        if w:
            return Path(w)
    return None


def _luau_downlevel(src):
    """Rewrite newer-Luau-only syntax into older-Luau-compatible code."""
    if not re.search(r"\bconst\b|<<|@", src):
        return src, {}
    try:
        if str(FULCRUM_DIR) not in sys.path:
            sys.path.insert(0, str(FULCRUM_DIR))
        sys.setrecursionlimit(max(sys.getrecursionlimit(), 20000))
        from fulcrum_deobf.parser import Lexer
        toks = Lexer(src).tokenize()
    except Exception as exc:  # noqa: BLE001
        print(f"[logger] downlevel skipped (lexer failed: {exc})", file=sys.stderr)
        return src, {}
    edits, st = [], {"const": 0, "type_args": 0, "attributes": 0}
    i, n = 0, len(toks)

    def is_op(t, v):
        return t.kind == "OP" and t.value == v

    while i < n:
        t = toks[i]
        nx = toks[i + 1] if i + 1 < n else None
        if t.kind == "IDENT" and t.value == "const" and nx is not None and (
                nx.kind == "IDENT" or (nx.kind == "KW" and nx.value == "function")):
            edits.append((t.start, t.end, "local"))
            st["const"] += 1
        elif is_op(t, "<") and nx is not None and is_op(nx, "<") and nx.start == t.end:
            depth, j = 0, i
            while j < n:
                if is_op(toks[j], "<"):
                    depth += 1
                elif is_op(toks[j], ">"):
                    depth -= 1
                    if depth <= 0:
                        break
                j += 1
            if j < n:
                edits.append((t.start, toks[j].end, ""))
                st["type_args"] += 1
                i = j
        elif is_op(t, "@") and nx is not None:
            j = i + 1
            if is_op(nx, "["):
                while j < n and not is_op(toks[j], "]"):
                    j += 1
            edits.append((t.start, toks[min(j, n - 1)].end, " "))
            st["attributes"] += 1
            i = j
        i += 1
    if not edits:
        return src, {}
    out, pos = [], 0
    for a, b, rep in sorted(edits):
        out.append(src[pos:a])
        out.append(rep)
        pos = b
    out.append(src[pos:])
    text = "".join(out)
    cond = r"((?:(?!\bfunction\b).)*?)"
    text, w = re.subn(r"\bwhile local (\w+)\s*=" + cond + r"\bdo\b",
                      r"while true do local \1=\2 if not \1 then break end ", text)
    text, f = re.subn(r"(?<!else)\bif local (\w+)\s*=" + cond + r"\bthen\b",
                      r"local \1=\2 if \1 then ", text)
    st["while_const"], st["if_const"] = w, f
    return text, {k: v for k, v in st.items() if v}


def _luau_strip_types(src):
    """Level 2: parse -> drop every type annotation/generic/type alias -> print plain Lua."""
    if str(FULCRUM_DIR) not in sys.path:
        sys.path.insert(0, str(FULCRUM_DIR))
    sys.setrecursionlimit(max(sys.getrecursionlimit(), 50000))
    from fulcrum_deobf import parser as _P, ast_nodes as _A
    from fulcrum_deobf.simplify import fix_left_assoc_stmts
    from fulcrum_deobf import printer as _printer
    print_stmts = _printer.print_stmts

    def strip(x):
        if isinstance(x, _A.TypeAssertionExpr):
            return strip(x.expr)
        if isinstance(x, list):
            return [strip(y) for y in x if not isinstance(y, _A.TypeAliasStmt)]
        if isinstance(x, tuple):
            return tuple(strip(y) for y in x)
        if hasattr(x, "__dataclass_fields__"):
            for f in x.__dataclass_fields__:
                if f == "span":
                    continue
                if f in ("type_ann", "return_type"):
                    setattr(x, f, None)
                    continue
                setattr(x, f, strip(getattr(x, f)))
            if isinstance(x, _A.NumberExpr) and "_" in x.raw:
                v = x.value
                x.raw = str(int(v)) if float(v).is_integer() and abs(v) < 1e15 else repr(v)
            if hasattr(x, "attributes") and isinstance(getattr(x, "attributes"), list):
                x.attributes = []
            return x
        return x

    ast = _P.parse_luau("logger_in", src)
    body = strip(fix_left_assoc_stmts(ast.body))
    _printer.ESCAPE_NON_ASCII = True
    try:
        return print_stmts(body)
    finally:
        _printer.ESCAPE_NON_ASCII = False


def _logger_verdict(rc, log, text):
    """Classify one logger run. -> (kind, detail) with kind in ok|syntax|timeout|crash|error."""
    if rc is None:
        return "timeout", log
    head = text[:12000]
    m = re.search(r'error\("(syntax error: [^\n]*?)"\)', head)
    if m or "could not parse the chunk" in head:
        return "syntax", (m.group(1) if m else "the runtime could not parse the chunk").replace('\\"', '"')
    if rc != 0 or not text.strip():
        return "crash", (log.strip()[-4000:] or f"no output (exit {rc})")
    if text.startswith("--err"):
        return "error", text[5:].strip()[-4000:]
    if "--internal error" in head:
        return "error", text.strip()[-4000:]
    return "ok", ""


def _tail(text, n=1500):
    text = re.sub(r"\x1b\[[0-9;]*m", "", text or "").strip()
    return text[-n:] if text else ""


def main(argv):
    toks = list(argv[1:])
    if not toks or toks[0] in ("--help", "-h", "help"):
        print("usage: logger_cli.py <input> <output> [--timeout N] [--level 0|1|2] [--keep-syntax] [--raw] "
              "[--<setting>=true|false]")
        print("settings: " + ", ".join(sorted(LOGGER_SETTINGS)))
        return 0
    positionals, flags, timeout, force_level = [], {}, 600, None
    i = 0
    while i < len(toks):
        tk = toks[i]
        if tk == "--keep-syntax":
            force_level = 0
            i += 1
            continue
        if tk in ("--timeout", "--level") and i + 1 < len(toks):
            try:
                v = int(toks[i + 1])
                if tk == "--timeout":
                    timeout = v
                else:
                    force_level = max(0, min(2, v))
            except ValueError:
                print(f"[logger] {tk}: '{toks[i + 1]}' is not a number, ignored", file=sys.stderr)
            i += 2
            continue
        m = re.fullmatch(r"--([A-Za-z_]+)(?:=(true|false|1|0|on|off))?", tk)
        if m and m.group(1) in LOGGER_SETTINGS:
            flags[m.group(1)] = (m.group(2) or "true").lower() in ("true", "1", "on")
        elif tk.startswith("--"):
            print(f"[logger] unknown option {tk} ignored", file=sys.stderr)
        else:
            positionals.append(tk)
        i += 1
    if len(positionals) < 2:
        print("usage: logger_cli.py <input> <output> [options]", file=sys.stderr)
        return 2
    in_path, out_path = Path(positionals[0]).resolve(), Path(positionals[1]).resolve()
    if not in_path.is_file():
        print(f"[logger] input not found: {in_path}", file=sys.stderr)
        return 2
    if not MAIN_V12.is_file():
        print(f"[logger] {MAIN_V12} not found", file=sys.stderr)
        return 1
    lune = _find_lune()
    if lune is None:
        print("[logger] Lune not found: put lune in deobfuscators/bin or set LUNE_BIN", file=sys.stderr)
        return 1

    raw = in_path.read_bytes()
    if raw.startswith(b"\xef\xbb\xbf"):
        raw = raw[3:]                       # Lune's Luau parser rejects a UTF-8 BOM at byte 0
    src = raw.decode("latin-1")
    total = min(max(30, timeout), 800)
    deadline = time.monotonic() + total
    cfg = {**LOGGER_SETTINGS, **flags}
    env = {**os.environ, **{f"LOGGER_{k.upper()}": ("1" if v else "0") for k, v in cfg.items()}}
    env.setdefault("PYTHONDONTWRITEBYTECODE", "1")

    dl_text, dl_stats = _luau_downlevel(src)
    plan = [force_level] if force_level is not None else ([1, 2] if dl_stats else [0, 2])
    print(f"LOGGER 1.2: {in_path.name}  ({len(raw):,} bytes)", file=sys.stderr)
    work = Path(tempfile.mkdtemp(prefix="aero_logger_"))
    attempts, final, used = [], None, None
    try:
        for pos, level in enumerate(plan):
            left = deadline - time.monotonic()
            if pos > 0 and left < 30:
                print("[logger] not enough time left for another attempt", file=sys.stderr)
                break
            left = max(left, 30)
            label = {0: "original source", 1: "downleveled syntax (const/<<>>/@attrs)",
                     2: "types stripped (plain Lua)"}[level]
            try:
                if level == 0:
                    data = raw
                elif level == 1:
                    data = raw if not dl_stats else dl_text.encode("latin-1", "replace")
                else:
                    print("[logger] level 2: rewriting the script as plain Lua (strips all types)...", file=sys.stderr)
                    data = _luau_strip_types(raw.decode("latin-1")).encode("ascii")
            except Exception as exc:  # noqa: BLE001
                attempts.append(f"level {level}: could not build input: {exc!r}")
                print(f"[logger] level {level} input could not be built: {exc}", file=sys.stderr)
                continue
            if level == 1 and dl_stats:
                print("[logger] downlevel: " + ", ".join(f"{k} x{v}" for k, v in dl_stats.items()), file=sys.stderr)
            run_in = work / (in_path.name if in_path.suffix else in_path.name + ".lua")
            run_in.write_bytes(data)
            if out_path.exists():
                out_path.unlink()
            cmd = [str(lune), "run", str(MAIN_V12), str(run_in), str(out_path), "--raw"]
            cmd += [f"--{k}={'true' if v else 'false'}" for k, v in cfg.items()]
            try:
                r = subprocess.run(cmd, cwd=str(AERO), env=env, stdin=subprocess.DEVNULL,
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                   timeout=left)
                rc, log = r.returncode, (r.stdout or b"").decode("utf-8", "replace")
            except subprocess.TimeoutExpired as exc:
                rc = None
                log = "TIMEOUT after %ds" % int(left)
                if exc.stdout:
                    log += "\n" + (exc.stdout.decode("utf-8", "replace") if isinstance(exc.stdout, bytes) else exc.stdout)
            except OSError as exc:
                print(f"[logger] failed to start Lune: {exc}", file=sys.stderr)
                return 1
            text = out_path.read_text(encoding="utf-8", errors="replace") if out_path.is_file() else ""
            kind, detail = _logger_verdict(rc, log, text)
            attempts.append(f"level {level} ({label}): {kind}: {detail[:600]}")
            if kind == "ok":
                final, used = text, level
                break
            if kind == "syntax":
                print(f"[logger] level {level} ({label}): Lune could not parse it -> {detail[:200]}", file=sys.stderr)
                continue
            break
        if final is None:
            try:
                if out_path.exists():
                    out_path.unlink()
            except OSError:
                pass
            print("[logger] LOGGER 1.2 FAILED: " + " | ".join(attempts[-3:]), file=sys.stderr)
            return 1
        print(f"[logger] ok level={used} chars={len(final)}", file=sys.stderr)
        return 0
    finally:
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
