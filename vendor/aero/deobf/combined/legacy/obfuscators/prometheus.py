"""Prometheus Lua/Luau deobfuscator plugin."""
import sys
from pathlib import Path

from obfuscators.base import Obfuscator

DEOBF_ROOT = Path(__file__).resolve().parents[3]
if str(DEOBF_ROOT) not in sys.path:
    sys.path.insert(0, str(DEOBF_ROOT))

from prometheus_detector import score as prometheus_score


class Prometheus(Obfuscator):
    name = "prometheus"
    label = "Prometheus"
    doc = ""

    def detect(self, source):
        confidence, _ = prometheus_score(source)
        return confidence

    def deobfuscate(self, job):
        from prometheus_engine import deobfuscate

        output, notes = deobfuscate(job.source)
        if not output.strip():
            raise RuntimeError("Prometheus engine produced empty output")
        if notes:
            for note in notes[:12]:
                print("[prometheus] " + note, file=sys.stderr)
        return job.write(job.trace_path, output.rstrip() + "\n")
