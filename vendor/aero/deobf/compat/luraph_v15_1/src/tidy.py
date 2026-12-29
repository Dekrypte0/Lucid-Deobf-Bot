"""Trace-output cleanup (Python port of tidy.js).

core/traceout.render() calls tidy.tidy(text, preamble=..., fold_code=...); the
CLI also exposes strip_markers as `fold` for its --no-tidy path.
"""
import re

_ANNOT_BLOCKS = (
    "-- URLs requested:",
    "-- remotes fired/invoked:",
    "-- non-standard globals touched:",
    "-- anti-tamper trap",
)
_ANNOT_LINES = (
    "-- [envlog]",
    "-- isfolder(",
    "-- isfile(",
    "-- identifyexecutor(",
    "-- condition:",
    "-- loadstring() of",
    "-- run status:",
)
_STMTS_RE = re.compile(r"^--\s*\d+\s+statements recorded")


def strip_markers(text):
    # tidy.js used /--@\S*\n?/; the marker lines end in a space, which left
    # a lone " " line behind for every statement, so eat it too
    return re.sub(r"--@\S*[ \t]*\n?", "", text)


def strip_preamble(text):
    lines = text.split("\n")
    cut = 0
    for i, l in enumerate(lines[:120]):
        if "Path2D:GetTangentOnCurveArcLength" in l or "ScreenGui:Destroy()" in l:
            cut = i + 1
    if cut > 0:
        return "\n".join(lines[cut:]).lstrip("\n")
    return text


def strip_annotations(text):
    clean = []
    in_list = False
    for line in text.split("\n"):
        t = line.strip()
        if t.startswith(_ANNOT_BLOCKS):
            in_list = True
            continue
        if in_list:
            if t.startswith("--   ") or t == "--":
                continue
            in_list = False
        if t.startswith(_ANNOT_LINES) or _STMTS_RE.match(t):
            continue
        clean.append(line)
    return "\n".join(clean).lstrip("\n")


def tidy(text, preamble=True, fold_code=True):
    # fold_code is accepted for core/traceout.render(); tidy.js had no folding
    res = strip_annotations(strip_markers(text))
    return strip_preamble(res) if preamble else res
