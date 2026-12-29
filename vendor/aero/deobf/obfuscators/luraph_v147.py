"""Luraph v14.7 adapter for the existing root luauvmp backend."""
from __future__ import annotations

import os
import re
import shutil
import sys
import tempfile
from pathlib import Path

from obfuscators.base import Obfuscator

_HEADER = re.compile(
    r"This file was protected using Luraph Obfuscator v(?P<major>\d+)"
    r"(?:\.(?P<minor>\d+))?"
)
_PROJECT_ROOT = Path(__file__).resolve().parents[2]


def _backend():
    """Load the backend already bundled at the project root."""
    root = str(_PROJECT_ROOT)
    if root not in sys.path:
        sys.path.insert(0, root)
    import luauvmp.luraph_loader as loader
    import luauvmp.luraph_pipeline_v3 as pipeline
    return loader, pipeline


def _version(source: str) -> str | None:
    match = _HEADER.search(source[:500])
    if not match:
        return None
    minor = match.group("minor")
    return "%s.%s" % (match.group("major"), minor) if minor else match.group("major")


class LuraphV147(Obfuscator):
    name = "luraph_v147"
    label = "Luraph v14.7"
    doc = ""

    def detect(self, source: str) -> float:
        if _version(source) == "14.7":
            return 1.0
        try:
            loader, _ = _backend()
            report = loader.diagnose(source)
            if report.get("layout") in {"single-stream-zstd", "two-stream-zstd"}:
                return 0.9
        except Exception:
            pass
        return 0.0

    def add_arguments(self, parser):
        group = parser.add_argument_group("Luraph v14.7")
        group.add_argument(
            "--v147-runtime",
            default=os.environ.get("LUAUVMP_RUNTIME", str(_PROJECT_ROOT / "lune")),
            metavar="COMMAND",
            help="Lune-compatible runtime for v14.7 capture and compile checks",
        )
        group.add_argument(
            "--v147-keep-failed",
            action="store_true",
            help="keep failed v14.7 pipeline artifacts for diagnosis",
        )

    def deobfuscate(self, job):
        loader, pipeline = _backend()
        report = loader.diagnose(job.source)
        print("[*] v14.7 loader: %s" % report.get("layout", "unknown"), file=sys.stderr)

        source_path = Path(job.source_path)
        if source_path.read_bytes().decode("latin-1") != job.source:
            source_path = Path(job.path(".src.lua"))
            source_path.write_bytes(job.source.encode("latin-1"))

        temp_root = None
        if job.debug:
            output_dir = Path(job.path(".v147"))
        else:
            temp_root = Path(tempfile.mkdtemp(prefix="deobf_v147_"))
            output_dir = temp_root / "pipeline"

        try:
            result = pipeline.run_full_loader(
                source_path,
                output_dir,
                runtime=job.args.v147_runtime,
                timeout=job.args.timeout,
                force=True,
                keep_failed=job.debug or job.args.v147_keep_failed,
                progress=lambda message: print(message, file=sys.stderr),
            )
            relative = result.get("decompiler", {}).get("file")
            if not relative:
                raise RuntimeError("backend returned no decompiled source artifact")
            recovered = output_dir / relative
            if not recovered.is_file():
                raise RuntimeError("backend artifact is missing: %s" % relative)
            text = recovered.read_text(encoding="utf-8", errors="replace")
            job.write(job.trace_path, job.credit_header() + text.rstrip() + "\n")
            print(
                "[+] v14.7 recovered %d prototypes / %d instructions"
                % (result.get("prototypes", 0), result.get("instructions", 0)),
                file=sys.stderr,
            )
            return job.trace_path
        except Exception as exc:
            raise RuntimeError("Luraph v14.7 pipeline failed: %s" % exc) from exc
        finally:
            if temp_root is not None:
                shutil.rmtree(temp_root, ignore_errors=True)
