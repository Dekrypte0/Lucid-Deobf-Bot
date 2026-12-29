"""CLI entry point for fulcrum-deobf (port of src/main.rs)."""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import List, Optional

from .beautifier import BeautifyConfig
from .engine import DeobfResult, deobfuscate_source_with_config


@dataclass
class FileSummary:
    file: str
    ok: bool
    error: Optional[str]
    input_bytes: int
    output_bytes: int
    output_lines: int
    functions_deobfuscated: int
    closures_unwrapped: int
    strings_decrypted: int
    blocks_recovered: int
    valid_luau: Optional[bool]
    remaining_dispatchers: Optional[int]
    elapsed_ms: int


def _summary_from_ok(file: str, r: DeobfResult, elapsed_ms: int) -> FileSummary:
    return FileSummary(
        file=file,
        ok=True,
        error=None,
        input_bytes=r.input_bytes,
        output_bytes=r.output_bytes,
        output_lines=r.output_lines,
        functions_deobfuscated=r.functions_deobfuscated,
        closures_unwrapped=r.closures_unwrapped,
        strings_decrypted=r.strings_decrypted,
        blocks_recovered=r.blocks_recovered,
        valid_luau=r.verification.valid_luau if r.verification else None,
        remaining_dispatchers=r.verification.remaining_dispatchers if r.verification else None,
        elapsed_ms=elapsed_ms,
    )


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="fulcrum-deobf",
        description="Automated Python deobfuscator & beautifier for Fulcrum-obfuscated Luau scripts.",
    )
    p.add_argument("input", type=Path, help="Input .lua/.luau file or directory of files to deobfuscate.")
    p.add_argument(
        "-o",
        "--output",
        type=Path,
        default=None,
        help="Output file (single file) or output directory (batch mode). If omitted for single file, prints to stdout.",
    )
    p.add_argument(
        "--verify",
        action="store_true",
        help="Verify every deobfuscated output by re-parsing & running static analysis.",
    )
    p.add_argument(
        "-j",
        "--threads",
        type=int,
        default=0,
        help="Number of worker threads for batch directory mode (0 = auto).",
    )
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
    p.add_argument("--json", action="store_true", help="Print summary metrics as JSON.")
    p.add_argument("--version", action="version", version="fulcrum-deobf 0.1.0 (Python)")
    return p


def main(argv: Optional[List[str]] = None) -> int:
    # Allow deep AST recursion on large obfuscated scripts
    sys.setrecursionlimit(max(sys.getrecursionlimit(), 20000))
    args = build_parser().parse_args(argv)
    t_all = time.perf_counter()

    bcfg = BeautifyConfig(
        indent_width=args.indent,
        use_tabs=args.tabs,
        max_line_width=args.max_width,
        simplify_idioms=True,
        blank_lines_around_blocks=True,
    )

    in_path: Path = args.input
    if in_path.is_file():
        name = in_path.name
        try:
            src = in_path.read_text(encoding="utf-8", errors="replace")
            t0 = time.perf_counter()
            res = deobfuscate_source_with_config(name, src, args.verify, bcfg)
            elapsed_ms = int((time.perf_counter() - t0) * 1000)
        except Exception as exc:
            print(f"Error: {exc}", file=sys.stderr)
            return 1

        if args.output is not None:
            out_path: Path = args.output
            if out_path.parent:
                out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(res.output_source, encoding="utf-8")
            if args.json:
                print(json.dumps(asdict(_summary_from_ok(name, res, elapsed_ms)), indent=2))
            else:
                print(
                    f"Deobfuscated {in_path} -> {out_path} "
                    f"({res.input_bytes} B -> {res.output_bytes} B, {res.output_lines} lines, "
                    f"{res.functions_deobfuscated} fns, {res.strings_decrypted} strings, {elapsed_ms} ms)",
                    file=sys.stderr,
                )
        else:
            sys.stdout.write(res.output_source)
        return 0

    if not in_path.is_dir():
        print(f"Error: Input path not found: {in_path}", file=sys.stderr)
        return 1

    out_dir: Path = args.output if args.output is not None else in_path.with_name("deobfuscated")
    out_dir.mkdir(parents=True, exist_ok=True)

    files = sorted(
        p
        for p in in_path.iterdir()
        if p.is_file() and p.suffix.lower() in (".lua", ".luau")
    )

    n_threads = args.threads if args.threads > 0 else (os.cpu_count() or 4)
    n_threads = min(n_threads, max(1, len(files)))

    def process_one(path: Path) -> FileSummary:
        name = path.name
        t0 = time.perf_counter()
        try:
            src = path.read_text(encoding="utf-8", errors="replace")
            r = deobfuscate_source_with_config(name, src, args.verify, bcfg)
            elapsed_ms = int((time.perf_counter() - t0) * 1000)
        except Exception as exc:
            elapsed_ms = int((time.perf_counter() - t0) * 1000)
            return FileSummary(
                file=name,
                ok=False,
                error=str(exc),
                input_bytes=0,
                output_bytes=0,
                output_lines=0,
                functions_deobfuscated=0,
                closures_unwrapped=0,
                strings_decrypted=0,
                blocks_recovered=0,
                valid_luau=False,
                remaining_dispatchers=None,
                elapsed_ms=elapsed_ms,
            )
        try:
            (out_dir / name).write_text(r.output_source, encoding="utf-8")
            return _summary_from_ok(name, r, elapsed_ms)
        except Exception as exc:
            return FileSummary(
                file=name,
                ok=False,
                error=f"write error: {exc}",
                input_bytes=r.input_bytes,
                output_bytes=0,
                output_lines=0,
                functions_deobfuscated=r.functions_deobfuscated,
                closures_unwrapped=r.closures_unwrapped,
                strings_decrypted=r.strings_decrypted,
                blocks_recovered=r.blocks_recovered,
                valid_luau=None,
                remaining_dispatchers=None,
                elapsed_ms=elapsed_ms,
            )

    if n_threads <= 1 or len(files) <= 1:
        summaries = [process_one(p) for p in files]
    else:
        with ThreadPoolExecutor(max_workers=n_threads) as pool:
            summaries = list(pool.map(process_one, files))

    summaries.sort(key=lambda s: s.file)

    if args.json:
        print(json.dumps([asdict(s) for s in summaries], indent=2))
    else:
        ok_count = 0
        fail_count = 0
        total_in = 0
        total_out = 0
        total_fns = 0
        total_strs = 0
        total_disp = 0
        for s in summaries:
            if s.ok:
                ok_count += 1
                total_in += s.input_bytes
                total_out += s.output_bytes
                total_fns += s.functions_deobfuscated
                total_strs += s.strings_decrypted
                total_disp += s.remaining_dispatchers or 0
            else:
                fail_count += 1
                print(f"FAIL {s.file}: {s.error}", file=sys.stderr)
        ratio = (100.0 * (1.0 - total_out / total_in)) if total_in > 0 else 0.0
        elapsed_all = time.perf_counter() - t_all
        print(f"Processed {len(summaries)} files in {elapsed_all:.2f}s (OK: {ok_count}, FAIL: {fail_count})")
        print(
            f"Size: {total_in / 1_048_576:.2f} MB -> {total_out / 1_048_576:.2f} MB ({ratio:.1f}% reduction) "
            f"| Functions: {total_fns} | Strings decrypted: {total_strs}"
        )
        if args.verify:
            print(
                f"Verification: {ok_count}/{len(summaries)} valid Luau "
                f"| Remaining dispatcher candidates: {total_disp}"
            )
        print(f"Output directory: {out_dir}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
