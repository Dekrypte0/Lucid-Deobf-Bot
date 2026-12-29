#!/usr/bin/env python3
"""Bot-facing adapter for the local Lua VM dumper."""
import argparse
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DUMPER = ROOT / "luraph_dumper" / "dumper.py"


def main() -> int:
    parser = argparse.ArgumentParser(description="Run the local Lua VM dumper")
    parser.add_argument("input")
    parser.add_argument("-o", "--output", required=True)
    parser.add_argument("--timeout", type=int, default=300)
    args = parser.parse_args()

    source = Path(args.input).expanduser().resolve()
    output = Path(args.output).expanduser().resolve()
    if not source.is_file():
        print(f"Input file not found: {source}", file=sys.stderr)
        return 2
    output.parent.mkdir(parents=True, exist_ok=True)

    try:
        result = subprocess.run(
            [sys.executable, str(DUMPER), str(source), "--output", str(output), "--timeout", str(args.timeout)],
            cwd=str(ROOT),
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            timeout=max(30, int(args.timeout) + 10),
            check=False,
        )
    except subprocess.TimeoutExpired:
        print("Local dumper timed out", file=sys.stderr)
        return 124
    except OSError as error:
        print(f"Failed to start local dumper: {error}", file=sys.stderr)
        return 126

    if result.stdout:
        print(result.stdout, end="")
    if result.returncode != 0 or not output.is_file() or output.stat().st_size == 0:
        return result.returncode or 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
