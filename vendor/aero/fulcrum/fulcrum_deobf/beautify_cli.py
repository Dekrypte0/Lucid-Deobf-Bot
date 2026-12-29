"""CLI entry point for luau-beautify (port of src/bin/luau-beautify.rs)."""

from __future__ import annotations

import argparse
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import List, Optional, Tuple

from .beautifier import BeautifyConfig, beautify_source
from .parser import parse_luau


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="luau-beautify",
        description="Fast Luau beautifier and AST-based formatter (Python).",
    )
    p.add_argument("input", type=Path, help="Input .lua/.luau file or directory.")
    p.add_argument(
        "-o",
        "--output",
        type=Path,
        default=None,
        help="Output file or directory. If omitted (and not --in-place), prints single file to stdout.",
    )
    p.add_argument("-i", "--in-place", action="store_true", help="Format files in-place.")
    p.add_argument(
        "--indent",
        type=int,
        default=4,
        help="Spaces per indentation level (ignored when --tabs is set).",
    )
    p.add_argument("--tabs", action="store_true", help="Use tab characters for indentation.")
    p.add_argument(
        "--max-width",
        type=int,
        default=100,
        help="Target maximum line width before wrapping tables/calls.",
    )
    p.add_argument(
        "--no-simplify",
        action="store_true",
        help="Disable AST idiom simplification (format only).",
    )
    p.add_argument(
        "--verify",
        action="store_true",
        help="Re-parse every formatted output to guarantee syntax validity.",
    )
    p.add_argument("--version", action="version", version="luau-beautify 0.1.0 (Python)")
    return p


def main(argv: Optional[List[str]] = None) -> int:
    sys.setrecursionlimit(max(sys.getrecursionlimit(), 20000))
    args = build_parser().parse_args(argv)
    cfg = BeautifyConfig(
        indent_width=args.indent,
        use_tabs=args.tabs,
        max_line_width=args.max_width,
        simplify_idioms=not args.no_simplify,
        blank_lines_around_blocks=True,
    )

    t0 = time.perf_counter()
    in_path: Path = args.input
    if in_path.is_file():
        name = in_path.name
        try:
            src = in_path.read_text(encoding="utf-8", errors="replace")
            out = beautify_source(name, src, cfg)
            if args.verify:
                parse_luau(name, out)
        except Exception as exc:
            print(f"Error: {exc}", file=sys.stderr)
            return 1

        elapsed = time.perf_counter() - t0
        if args.in_place:
            in_path.write_text(out, encoding="utf-8")
            print(f"Beautified {in_path} in {elapsed:.2f}s", file=sys.stderr)
        elif args.output is not None:
            dest: Path = args.output
            if dest.parent:
                dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_text(out, encoding="utf-8")
            print(f"Beautified {in_path} -> {dest} in {elapsed:.2f}s", file=sys.stderr)
        else:
            sys.stdout.write(out)
        return 0

    if not in_path.is_dir():
        print(f"Error: Input path not found: {in_path}", file=sys.stderr)
        return 1

    out_dir: Path = in_path if args.in_place else (args.output or in_path.with_name("beautified"))
    out_dir.mkdir(parents=True, exist_ok=True)

    files = sorted(
        p
        for p in in_path.iterdir()
        if p.is_file() and p.suffix.lower() in (".lua", ".luau")
    )

    def process_one(path: Path) -> Tuple[str, Optional[str]]:
        name = path.name
        try:
            src = path.read_text(encoding="utf-8", errors="replace")
            formatted = beautify_source(name, src, cfg)
            if args.verify:
                parse_luau(name, formatted)
            (out_dir / name).write_text(formatted, encoding="utf-8")
            return name, None
        except Exception as exc:
            return name, str(exc)

    n_threads = min(os.cpu_count() or 4, max(1, len(files)))
    if n_threads <= 1 or len(files) <= 1:
        results = [process_one(p) for p in files]
    else:
        with ThreadPoolExecutor(max_workers=n_threads) as pool:
            results = list(pool.map(process_one, files))

    ok = 0
    fail = 0
    for name, err in results:
        if err is None:
            ok += 1
        else:
            fail += 1
            print(f"FAIL {name}: {err}", file=sys.stderr)

    print(f"Beautified {ok + fail} files in {time.perf_counter() - t0:.2f}s (OK: {ok}, FAIL: {fail}) -> {out_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
