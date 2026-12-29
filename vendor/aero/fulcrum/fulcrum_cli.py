#!/usr/bin/env python3
"""
fulcrum_cli.py — connector between bot.py and the pure-Python Fulcrum engine
(`fulcrum_deobf`, run via `fulcrum-deobf.py`).

bot.py invokes this as:
    python fulcrum_cli.py <input> --output <out> --timeout <seconds>

The engine itself does the deobfuscation; this wrapper just absorbs the bot's
`--timeout`, enforces it as a hard subprocess budget, guarantees the branding
header, and prints a one-line summary for the bot's embed. No external deps.
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ENGINE = HERE / "fulcrum-deobf.py"

BRAND_HEADER = (
    "-- deobfuscated by Honeypot Aero\n"
    "\n"
)
# Known header/watermark lines that may already be at the top of engine output;
# stripped so the branding is applied exactly once.
_STRIP_PREFIXES = (
    "-- deobfuscated by Honeypot Aero",
    "-- This file was deobfuscated by @vibecoder978",
)


def _brand(text: str) -> str:
    """Drop any leading watermark/brand/blank lines, then prepend branding once."""
    lines = text.split("\n")
    i = 0
    while i < len(lines):
        ln = lines[i]
        if ln.strip() == "" or any(ln.startswith(p) for p in _STRIP_PREFIXES):
            i += 1
            continue
        break
    body = "\n".join(lines[i:])
    return BRAND_HEADER + body


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="fulcrum_cli")
    p.add_argument("input", type=Path)
    p.add_argument("-o", "--output", type=Path, default=None)
    p.add_argument("--timeout", type=int, default=300)
    p.add_argument("--verify", action="store_true")
    p.add_argument("--indent", type=int, default=4)
    p.add_argument("--max-width", type=int, default=100)
    p.add_argument("--tabs", action="store_true")
    args, _unknown = p.parse_known_args(argv)

    if not args.input.is_file():
        sys.stderr.write(f"fulcrum: input not found: {args.input}\n")
        return 2
    if not ENGINE.is_file():
        sys.stderr.write(f"fulcrum: engine entry not found: {ENGINE}\n")
        return 3

    with tempfile.NamedTemporaryFile(suffix=".lua", delete=False) as tf:
        raw_out = Path(tf.name)
    try:
        cmd = [
            sys.executable, str(ENGINE), str(args.input),
            "-o", str(raw_out),
            "--indent", str(args.indent),
            "--max-width", str(args.max_width),
            "--json",
        ]
        if args.tabs:
            cmd.append("--tabs")
        if args.verify:
            cmd.append("--verify")

        try:
            proc = subprocess.run(
                cmd,
                cwd=str(HERE),                       # so `import fulcrum_deobf` resolves
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=max(30, min(int(args.timeout) + 60, 1800)),
            )
        except subprocess.TimeoutExpired:
            sys.stderr.write("fulcrum: engine timed out\n")
            return 4
        except OSError as exc:
            sys.stderr.write(f"fulcrum: failed to start engine: {exc}\n")
            return 4

        if proc.returncode != 0 or not raw_out.is_file() or raw_out.stat().st_size == 0:
            sys.stderr.write((proc.stdout or "engine produced no output")[-1800:] + "\n")
            return proc.returncode or 5

        output = _brand(raw_out.read_text(encoding="utf-8", errors="replace").rstrip() + "\n")

        if args.output is not None:
            args.output.parent.mkdir(parents=True, exist_ok=True)
            args.output.write_text(output, encoding="utf-8")
        else:
            sys.stdout.write(output)

        summary = "Fulcrum (Python): done"
        try:
            rec = json.loads(proc.stdout)
            if isinstance(rec, list) and rec:
                rec = rec[0]
            if isinstance(rec, dict):
                verify_bits = ""
                if rec.get("valid_luau") is not None:
                    verify_bits = (f", valid_luau={rec.get('valid_luau')}, "
                                   f"dispatchers_left={rec.get('remaining_dispatchers')}")
                summary = (
                    f"Fulcrum (Python): {rec.get('functions_deobfuscated', 0)} fns, "
                    f"{rec.get('strings_decrypted', 0)} strings, "
                    f"{rec.get('blocks_recovered', 0)} blocks, "
                    f"{rec.get('output_lines', 0)} lines, "
                    f"{rec.get('elapsed_ms', 0)} ms{verify_bits}"
                )
        except (json.JSONDecodeError, ValueError, TypeError):
            pass
        print(summary)
        return 0
    finally:
        raw_out.unlink(missing_ok=True)


if __name__ == "__main__":
    raise SystemExit(main())
