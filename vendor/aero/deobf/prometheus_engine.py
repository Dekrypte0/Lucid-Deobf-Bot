"""Adapter for the bundled, dependency-free Prometheus deobfuscator."""
import sys
from pathlib import Path


UNPROM_ROOT = Path(__file__).resolve().parent / "prometheus_unprom"
if str(UNPROM_ROOT) not in sys.path:
    sys.path.insert(0, str(UNPROM_ROOT))


def deobfuscate(source: str) -> tuple[str, list[str]]:
    from unprom import Pipeline

    output, context = Pipeline(options={"rename": "auto"}).run(source)
    return output, list(context.notes)
