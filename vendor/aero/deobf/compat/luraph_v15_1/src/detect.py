"""Obfuscator detection (Python port of detect.js)."""
import re

LURAPH_HEADER = re.compile(r"This file was protected using Luraph Obfuscator v(\d+)(?:\.(\d+))?")
LURAPH_VM_SHAPE = re.compile(r"\[\d+\]=(bit32|buffer|string|table|math)\.\w+")
# v15 chunks primed by loader stubs (Luarmor etc.) start with loader lines
# (script_key/_bsdata0/blob tables); the VM chunk starts later with
# `return setmetatable({` -- usually at a line start, sometimes directly
# after the stub's closing long-bracket (`]]]]return setmetatable...`).
# Scan the first 64 KB for that boundary (the VM-shape check below is the
# real validator).
VM_CHUNK_START = re.compile(r"[\s\]]*return setmetatable\(\{")
VM_START_LEN = len("return setmetatable({")


def detect_luraph(source):
    m = LURAPH_HEADER.search(source[:500])
    if m:
        return 1.0 if m.group(1) == "15" else 0.3
    vm = VM_CHUNK_START.search(source[:65536])
    if vm:
        at = vm.end() - VM_START_LEN
        chunk = source[at:at + 200000]
        if LURAPH_VM_SHAPE.search(chunk) or "LPH" in chunk:
            return 0.8
    return 0.0


# Luarmor whitelist client: auth-gated loaders around a Luraph-VM constant
# layer; not devirtualizable, so detection exists to classify and route them.
LUARMOR_SIGS = [re.compile(p, f) for p, f in (
    (r"luarmor\.net|Luarmor", re.I),
    (r"\bluraph_runtime1\s*\(", 0),
    (r'GetTutorialState\(\s*"nil\s+nil\s+', 0),
    (r"getfenv\(\)\s*\[\s*tbl\w+\s*\]\s*=", 0),
    (r'writefile\(\s*"luarmor-error-log\.txt"', 0),
    (r"[a-z]{1,3}\d-roblox-auth\.luarmor\.net", 0),
    (r"ce_like_loadstring_fn", 0),
    (r'Kick\(\s*"\[Luarmor\]', 0),
)]


def detect_luarmor(source):
    hits = sum(1 for rx in LUARMOR_SIGS if rx.search(source))
    if hits >= 4:
        return 1.0
    if hits >= 3:
        return 0.9
    if hits >= 2:
        return 0.7      # single-sig canaries live below the 0.5 gate
    return 0.0


PLUGINS = [
    ("luraph_v15", "Luraph v15", detect_luraph),
    ("luarmor_client", "Luarmor whitelist client (loader; payload not devirtualizable)", detect_luarmor),
]
GENERIC = ("generic", "unknown obfuscator (behaviour trace only)")


def detect(source):
    """-> ((name, label), confidence)"""
    best, best_c = None, 0.0
    for name, label, fn in PLUGINS:
        c = fn(source)
        if c > best_c:
            best, best_c = (name, label), c
    if best_c < 0.5:
        return GENERIC, 0.0
    return best, best_c


def by_name(name):
    for n, label, _ in PLUGINS:
        if n == name:
            return (n, label)
    raise SystemExit("Unknown obfuscator '%s' (known: %s)" % (name, ", ".join(p[0] for p in PLUGINS)))
