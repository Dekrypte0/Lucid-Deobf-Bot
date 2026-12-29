#!/usr/bin/env python3
"""Crash-proof runner for the static Luraph v14.3 tools in this folder.

    python run_static.py <input.lua> <output.lua>

Runs the stages in order and writes whatever was reached:

  1. luraph_decoder   find the "LPH..." blob and base85-decode it
  2. proto_deserializer  constant pool -> proto headers -> instructions
     (tried on the decoded blob directly and, if that fails, on the
     lzma_decoder output: the LZMA stage is not reliable on every sample)
  3. translate_proto  disassembly of every proto that parsed

The output is a Lua file whose body is comments (constants and disassembly);
it always exists after a run, exit status 0 when anything was recovered.
"""
import os
import sys
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)


def _fmt_const(kind, val):
    if kind == "string":
        try:
            text = val.decode("utf-8")
        except UnicodeDecodeError:
            text = val.decode("latin-1")
        return repr(text)
    return repr(val)


def _deserialize(data, notes):
    from proto_deserializer import Deserializer
    ds = Deserializer(data)
    pool, wrap, count = ds.read_constant_pool()
    notes.append("constant pool: %d constants (wrap=%s), cursor %d/%d" % (count, wrap, ds.cur.pos, len(data)))
    protos = []
    try:
        r_count = ds.read_upvalue_section()
        notes.append("top-level protos: %d" % r_count)
        for i in range(r_count):
            pos = ds.cur.pos
            try:
                protos.append(ds.read_proto())
            except Exception as ex:  # noqa: BLE001
                notes.append("proto %d failed at byte %d: %s" % (i, pos, ex))
                break
        try:
            ds.apply_patches()
        except Exception as ex:  # noqa: BLE001
            notes.append("constant patching failed: %s" % ex)
    except Exception as ex:  # noqa: BLE001
        notes.append("proto section not readable: %s" % ex)
    return pool, protos


def run(src_path):
    notes, pool, protos = [], [], []
    with open(src_path, "r", encoding="latin-1") as f:
        text = f.read()
    try:
        from luraph_decoder import extract_blob, decode_payload
        blob = extract_blob(text)
        notes.append("LPH blob: %d bytes" % len(blob))
        decoded = decode_payload(blob)
        notes.append("base85 decoded: %d bytes" % len(decoded))
    except Exception as ex:  # noqa: BLE001
        notes.append("blob decode failed: %s" % ex)
        return notes, pool, protos

    candidates = [("decoded blob", decoded)]
    try:
        from lzma_decoder import run as lzma_run
        out, _ = lzma_run(decoded, max_out=len(decoded) * 8)
        if out and out.strip(b"\x00"):
            candidates.append(("lzma output", out))
        else:
            notes.append("lzma stage produced only zero bytes: skipped")
    except Exception as ex:  # noqa: BLE001
        notes.append("lzma stage failed: %s" % ex)

    best = None
    for label, data in candidates:
        local = []
        try:
            p, pr = _deserialize(data, local)
        except Exception as ex:  # noqa: BLE001
            notes.append("%s: not deserializable (%s)" % (label, ex))
            continue
        notes += ["%s: %s" % (label, n) for n in local]
        score = (len(pr), len(p))
        if best is None or score > best[0]:
            best = (score, p, pr)
    if best:
        _, pool, protos = best
    return notes, pool, protos


def render(src_path, notes, pool, protos):
    out = ["-- Luraph v14.3 static decoder (Luraph-v14.3-deobfuscator)",
           "-- source: %s" % os.path.basename(src_path),
           "-- NOTE: static recovery only: constants and VM disassembly, not runnable source.", ""]
    out += ["-- " + n for n in notes]
    out.append("")
    if pool:
        out.append("--[[ constants (%d)" % len(pool))
        for i, (kind, val) in enumerate(pool):
            out.append("  [%d] %-7s %s" % (i, kind, _fmt_const(kind, val).replace("]]", "] ]")))
        out.append("]]")
        out.append("")
    if protos:
        try:
            from translate_proto import render_proto
            for i, p in enumerate(protos):
                try:
                    body = render_proto(p, i)
                except Exception as ex:  # noqa: BLE001
                    body = "-- proto %d: render failed: %s" % (i, ex)
                out.append("--[[\n" + body.replace("]]", "] ]") + "\n]]")
        except Exception as ex:  # noqa: BLE001
            out.append("-- disassembly unavailable: %s" % ex)
    return "\n".join(out) + "\n"


def main(argv):
    if len(argv) != 3:
        print(__doc__, file=sys.stderr)
        return 2
    src, dst = argv[1], argv[2]
    try:
        notes, pool, protos = run(src)
    except Exception:  # noqa: BLE001
        notes, pool, protos = ["static decoder crashed:"] + traceback.format_exc().splitlines(), [], []
    with open(dst, "w", encoding="utf-8", newline="\n") as f:
        f.write(render(src, notes, pool, protos))
    for n in notes:
        print("[v14.3 static] " + n, file=sys.stderr)
    return 0 if (pool or protos) else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
