"""Lightweight signatures for Prometheus Lua/Luau output."""
import re


_STRING_MARKERS = (
    "get_next_pseudo_random_byte",
    "realstrings",
    "charmap",
    "prev_values",
    "state_45",
    "35184372088832",
)


def score(source: str) -> tuple[float, list[str]]:
    text = source or ""
    lower = text.lower()

    if re.search(r"prometheus(?:\s+obfuscator)?|wearedevs\.net.{0,40}obfuscator", lower):
        return 1.0, ["Prometheus or a known Prometheus rebrand marker"]

    string_hits = [marker for marker in _STRING_MARKERS if marker in lower]
    if len(string_hits) >= 3 and re.search(r"\blocal\s+[\w, ]*\bD\s*,\s*S\b", text):
        return 0.98, ["Prometheus EncryptStrings keystream", *string_hits[:4]]

    # Vmify uses a loop over a program counter and a numeric comparison tree.
    # Requiring the return/environment shape keeps ordinary loops from scoring.
    has_dispatch = bool(re.search(r"\bwhile\s+[A-Za-z_]\w*\s+do", text))
    numeric_branches = len(re.findall(r"\bif\s+[A-Za-z_]\w*\s*<\s*\d+(?:\.\d+)?\s+then", text))
    has_vm_return = bool(re.search(r"\breturn\s+(?:table\.)?unpack\s*\(\s*\w+\s*\)", text))
    has_environment = bool(re.search(r"\b(?:getfenv|_ENV)\b", text))
    if has_dispatch and numeric_branches >= 2 and has_vm_return and has_environment:
        return 0.9, ["Prometheus Vmify dispatcher shape"]

    return 0.0, []
