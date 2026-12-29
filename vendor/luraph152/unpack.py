# ts a file that came from discord.gg/tbjBPTRnp
"""Read Luraph 15.2 containers without evaluating Lua."""
import itertools
import json
import lzma
import math
import re
import struct
from collections import Counter
from dataclasses import dataclass
from hashlib import sha256

LIMIT = 16777216
TARGETS = ("Roblox", "LuaJIT", "Garry's Mod", "FiveM")
VERSION_152 = re.compile(r"\bLuraph Obfuscator v15\.2(?=\s|$)")
BLOCK = re.compile(r"\[(={0,24})\[(LPH.)([^\r\n]*?)\]\1\]")
SUB = re.compile(r'(?:\[("(?:\\.|[^"\\])")\]|\b([a-zA-Z]))=("(?:\\.|[^"\\]){5}")')
FILTER = dict(id=lzma.FILTER_LZMA1, lc=3, lp=0, pb=0, dict_size=524288)
LOADER = b"return setmetatable("


def digest(raw):
    return sha256(raw).hexdigest()


def read_file(path):
    with path.open("rb") as file:
        raw = file.read(LIMIT + 1)
    if not (0 < len(raw) <= LIMIT):
        raise ValueError("empty file or input over 16 MiB")
    return raw


def source_bytes(raw):
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        raw = raw.decode("utf-16").encode("utf-8")
    return raw.removeprefix(b"\xef\xbb\xbf").replace(b"\r\n", b"\n").replace(b"\r", b"\n")


def header_metadata(raw):
    """Return only public, typed metadata; never copy arbitrary header text."""
    prefix = raw if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else raw[:8196]
    header = source_bytes(prefix)[:4096].decode("utf-8", "replace")
    versions = set(re.findall(r"\bLuraph Obfuscator v(\d{1,3}(?:\.\d{1,3}){1,2})(?=\s|$)", header, re.ASCII))
    info = {"version_marker": next(iter(versions)) if len(versions) == 1 else None}
    if len(versions) > 1:
        info["marker_conflict"] = True
    comment = re.match(r"\s*--\[(=*)\[(.*?)\]\1\]", header, re.S)
    if comment:
        targets = re.findall(r"^[ \t]*TARGET_VERSION[ \t]*=[ \t]*(.*?)[ \t]*$", comment.group(2), re.M)
        if len(targets) == 1 and targets[0] in TARGETS:
            info.update(target=targets[0], target_source="header")
    return info


def expand(text):
    literals = BLOCK.findall(text)
    if len(literals) not in (1, 2):
        raise ValueError("expected one or two LPH blocks")
    code = BLOCK.sub('""', text)
    subs = {
        (json.loads(key) if key else bare): json.loads(value)
        for key, bare, value in SUB.findall(code)
        if value not in ('"[ -)]"', '"[u-~]"')
    }
    if len(subs) != 10 or any(len(k) != 1 or len(v) != 5 for k, v in subs.items()):
        raise ValueError("unsupported base85 substitution table")
    table = str.maketrans(subs)
    streams = []
    for _, marker, body in literals:
        if not body or len(body) + 4 * sum(body.count(k) for k in subs) > LIMIT:
            raise ValueError("invalid expanded size")
        streams.append((marker, body.translate(table).encode("ascii")))
    base = min(min(data) for _, data in streams)
    if any(len(data) % 5 or max(data) - base > 84 for _, data in streams):
        raise ValueError("invalid base85 stream")
    shift = bytes((i - base) % 256 for i in range(256))
    return code, base, [(tag, data.translate(shift)) for tag, data in streams]


def base85(data, order):
    buf = bytearray(len(data) // 5 * 4)
    pack = struct.Struct("<I").pack_into
    for i, (a, b, c, d, e) in enumerate(zip(*(data[j::5] for j in order), strict=True)):
        pack(buf, i * 4, a * 52200625 + b * 614125 + c * 7225 + d * 85 + e)
    return bytes(buf)


def inflate(data, target):
    if target == "Garry's Mod":
        decoder = lzma.LZMADecompressor(format=lzma.FORMAT_ALONE, memlimit=16777216)
    else:
        decoder = lzma.LZMADecompressor(format=lzma.FORMAT_RAW, filters=[FILTER])
    result = decoder.decompress(data, max_length=LIMIT + 1)
    if not decoder.eof or not result or len(result) > LIMIT or len(decoder.unused_data) > 3:
        raise ValueError("incomplete or oversized LZMA stream")
    return result


def find_order(code, base, streams):
    terms = [int(x) for x in re.findall(r"\(\w+-" + str(base) + r"\)\*(\d+)", code)[:5]]
    if sorted(terms) == [1, 85, 7225, 614125, 52200625]:
        return tuple(terms.index(85 ** i) for i in range(4, -1, -1)), "coefficients"
    candidates = []
    for perm in itertools.permutations(range(5)):
        try:
            if len(streams) == 2:
                for _, data in streams:
                    prefix = base85(data[:100], perm)
                    if not prefix.startswith(b"\x00"):
                        continue
                    decoder = lzma.LZMADecompressor(format=lzma.FORMAT_RAW, filters=[FILTER])
                    if decoder.decompress(prefix, max_length=40).startswith(LOADER):
                        return perm, "lzma-header"
            else:
                sample = base85(streams[0][1][:1000], perm)[:600]
                if len(sample) < 600:
                    raise ValueError("not enough bytes for order inference")
                freq = Counter(sample)
                entropy = -sum((n / 600) * math.log2(n / 600) for n in freq.values())
                candidates.append((entropy, perm))
        except (struct.error, lzma.LZMAError):
            continue
    candidates.sort()
    if not candidates or (len(candidates) > 1 and candidates[1][0] - candidates[0][0] < 0.15):
        raise ValueError("ambiguous base85 digit order")
    return candidates[0][1], "entropy-heuristic"


@dataclass
class Image:
    source: bytes
    target: str
    loader: bytes | None
    data: bytes
    blocks: dict
    info: dict


def unpack(raw):
    source = source_bytes(raw)
    header = source[:4096].decode("utf-8", "replace")
    if not VERSION_152.search(header):
        raise ValueError("missing Luraph Obfuscator v15.2 signature")
    fields = dict(re.findall(r"^\s*(\w+)\s*=\s*([^\n]+?)\s*$", header, re.M))
    code, base, streams = expand(source.decode("utf-8"))
    compressed = len(streams) == 2
    if fields.get("VM_COMPRESSION", str(compressed).lower()) != str(compressed).lower():
        raise ValueError("VM_COMPRESSION disagrees with block count")
    target = fields.get("TARGET_VERSION")
    if not target:
        if "buffer." in code:
            target = "Roblox"
        elif "util.Decompress" in code or "CompileString" in code:
            target = "Garry's Mod"
        elif "Citizen." in code or '"<I4"' in code or "string.pack" in code:
            target = "FiveM"
        elif "bit." in code or (
            compressed
            and re.search(r"=loadstring[,;}]", code)
            and re.search(r"=unpack[,;}]", code)
            and "select" in code
        ):
            target = "LuaJIT"
    if target not in TARGETS:
        raise ValueError("unknown target runtime")
    order, method = find_order(code, base, streams)
    info = dict(
        target=target,
        target_source="header" if fields.get("TARGET_VERSION") else "inferred",
        compressed=compressed,
        base=base,
        order=order,
        order_method=method,
        streams={},
    )
    parts, blocks = {}, {}
    for marker, digits in streams:
        try:
            packed = base85(digits, order)
            value = inflate(packed, target) if compressed else packed
        except (struct.error, lzma.LZMAError) as exc:
            raise ValueError(f"invalid container ({exc})") from exc
        kind = "loader" if value.startswith(LOADER) else "data"
        if kind in parts:
            raise ValueError("duplicate " + kind)
        parts[kind] = value
        blocks[packed] = value
        info["streams"][kind] = dict(
            marker=marker,
            packed_sha256=digest(packed),
            bytes=len(value),
            sha256=digest(value),
        )
    if "data" not in parts or ("loader" in parts) != compressed:
        raise ValueError("unexpected stream type")
    return Image(source, target, parts.get("loader"), parts["data"], blocks, info)
