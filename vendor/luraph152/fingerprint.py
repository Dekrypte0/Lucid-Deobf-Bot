# ts a file that came from discord.gg/tbjBPTRnp
"""Static identification of public Lua wrapper syntax. Never evaluate the input."""
from collections import Counter
from hashlib import sha256
import re

from unpack import header_metadata, source_bytes


def _members(library, names):
    return {library + b"." + name for name in names.split()}


_COMMON = (
    _members(b"string", b"byte char find format gmatch gsub match rep sub")
    | _members(b"table", b"concat insert")
)
_JIT = _COMMON | _members(b"bit", b"band bnot bor bxor lshift rshift tobit")
_LUAU = (
    _COMMON
    | _members(b"string", b"pack unpack")
    | _members(b"table", b"clear create move pack")
    | _members(b"coroutine", b"close create isyieldable resume running status wrap yield")
    | _members(b"bit32", b"band bnot bor bxor countlz countrz lrotate lshift rrotate rshift")
    | _members(
        b"buffer",
        b"copy create fill fromstring len readbits readf32 readf64 readi16 readi32 readi8 readstring readu16 readu32 readu8 tostring writebits writef32 writef64 writei16 writei32 writei8 writestring writeu16 writeu32 writeu8",
    )
)

_COMPACT = (
    _members(b"buffer", b"copy create fromstring readu32 readu8 tostring writeu32 writeu8")
    | _members(b"string", b"gsub sub")
    | _members(b"table", b"create move pack")
)

_OPEN = re.compile(rb"return\s+setmetatable\s*\(\s*\{")
_SPACE = re.compile(rb"\s*")
_END = re.compile(rb"\}\s*,\s*\{\s*\}\s*\)\s*:\s*[A-Za-z_]\w{0,63}\s*(?:\(\s*\)\s*)?\(\s*\.\.\.\s*\)\s*;?\s*\Z")

_LONG = re.compile(rb"\[(={0,24})\[")
_SKIP = re.compile(rb"--|\[={0,24}\[|[\"'`]")
_QUOTED = {
    q: re.compile(q + rb"(?:[^" + q + rb"\\]++|\\.)*+" + q, re.S)
    for q in (b'"', b"'", b"`")
}
_MEMBER = re.compile(rb"\b(string|table|bit32|bit|coroutine|buffer)\s*\.\s*([A-Za-z_]\w{0,40})\b")
_KEYWORD = re.compile(rb"\b(?:function|local|if|while|repeat)\b")


def _comment_or_block(src, pos, comment):
    start = pos + 2 if comment else pos
    opening = _LONG.match(src, start)
    if not opening:
        end = src.find(b"\n", start)
        return len(src) if end < 0 else end + 1
    delimiter = b"]" + opening[1] + b"]"
    end = src.find(delimiter, opening.end())
    return -1 if end < 0 else end + len(delimiter)


def _leading_comments(src):
    pos = 0
    for _ in range(4096):
        pos = _SPACE.match(src, pos).end()
        if not src.startswith(b"--", pos):
            return pos
        pos = _comment_or_block(src, pos, True)
        if pos < 0:
            return len(src)
    return pos


def _visible(src, start):
    """Discard literals and comments, including long brackets with equal signs."""
    code = bytearray()
    pos = start
    long_literals = 0
    for _ in range(100000):
        match = _SKIP.search(src, pos)
        if not match:
            code.extend(src[pos:])
            return code, long_literals
        code.extend(src[pos : match.start()])
        kind = match[0]
        if kind in _QUOTED:
            string = _QUOTED[kind].match(src, match.start())
            if not string:
                return b"", 0
            pos = string.end()
        else:
            pos = _comment_or_block(src, match.start(), kind == b"--")
            if pos < 0:
                return b"", 0
            if kind != b"--" and pos - match.end() >= 128:
                long_literals += 1
        code.extend(b" " if kind == b"--" else b" @ ")
    return b"", 0


def wrapper_profile(src, start):
    if not _OPEN.match(src, start):
        return None
    code, blocks = _visible(src, start)
    if not _END.search(code, max(0, len(code) - 512)):
        return None
    members = set()
    for match in _MEMBER.finditer(code):
        members.add(match[1] + b"." + match[2])
        if len(members) > len(_LUAU):
            return None
    counts = Counter(m[0] for m in _KEYWORD.finditer(code))
    if (
        members == _COMPACT
        and blocks == 2
        and counts[b"function"] == 8
        and 35 <= counts[b"if"] <= 70
        and 55 <= counts[b"local"] <= 110
        and counts[b"while"] == 3
        and counts[b"repeat"] == 2
    ):
        name, target = "luau-compact", "Roblox"
    elif (
        100 <= counts[b"function"] <= 220
        and counts[b"if"] >= 600
        and counts[b"local"] >= 400
        and counts[b"while"] >= 10
        and counts[b"repeat"] >= 5
    ):
        if members == _LUAU:
            name, target = "luau", "Roblox"
        elif members == _JIT:
            name, target = "luajit", "LuaJIT"
        else:
            return None
    else:
        return None
    canonical = b"wrapper-v1\n" + name.encode("ascii") + b"\n" + b"\n".join(sorted(members))
    return dict(
        profile=name,
        target=target,
        version="15.2",
        sha256=sha256(canonical).hexdigest(),
        library_members=len(members),
        functions=counts[b"function"],
    )


def identify(raw):
    """Keep observed labels and profile estimates separate, including disagreements."""
    src = source_bytes(raw)
    start = _leading_comments(src)
    info = header_metadata(src[: min(start, 4096)])
    marker = info["version_marker"]
    profile = wrapper_profile(src, start)
    version, method = marker, ("marker" if marker else "unknown")
    if profile:
        if "target" not in info:
            info.update(target=profile["target"], target_source="fingerprint")
        if (marker and marker != profile["version"]) or info["target"] != profile["target"]:
            version, method = None, "conflict"
        else:
            version = profile["version"]
            method = "marker+fingerprint" if marker else "fingerprint"
    if info.get("marker_conflict"):
        version, method = None, "conflict"
        summary = "Conflicting Luraph version markers in header"
    elif method == "fingerprint":
        summary = f"Likely Luraph {version} (fingerprint: {profile['profile']})"
    elif method == "conflict":
        summary = f"Header conflicts with Luraph {profile['version']} fingerprint ({profile['target']})"
    elif version:
        summary = f"Luraph {version} ({method})"
    else:
        summary = "No matching Luraph marker or fingerprint"
    return dict(
        info,
        fingerprint=profile,
        version_source=method,
        detected_version=version,
        detection_summary=summary,
    )
