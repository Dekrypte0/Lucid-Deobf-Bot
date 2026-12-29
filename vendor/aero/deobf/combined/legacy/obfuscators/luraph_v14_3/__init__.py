"""Luraph v14.3 devirtualizer engine (the v14.7 engine plus v143.py)."""
import re
import sys

from obfuscators.base import Obfuscator

HEADER = re.compile(r"This file was protected using Luraph Obfuscator v(\d+)(?:\.(\d+))?")
HEADER_LINE = re.compile(r"\s*--[ \t]*This file was protected using Luraph Obfuscator v[\d.]+[ \t]*"
                         r"\[https?://lura\.ph/?\]")


class LuraphV143(Obfuscator):
    name = "luraph_v14_3"
    label = "Luraph v14.3"
    doc = "LURAPH.md"

    def detect(self, source):
        m = HEADER.search(source[:500])
        if m:
            version = m.group(1) + (("." + m.group(2)) if m.group(2) else "")
            if version == "14.3":
                return 1.0
            if version in ("14.0", "14.1", "14.2", "14.4", "14.5", "14.6"):
                return 0.7      # closest supported layout
            return 0.0
        # headerless v14.3: return(function(<~45 params>) with the xp state table
        head = source.lstrip()[:3000]
        if re.match(r"return\(function\((?:\w+,){30,}\w+\)\w+=\(\{\}\);", head):
            return 0.75
        return 0.0

    def deobfuscate(self, job):
        from obfuscators.luraph_v14_3 import driver
        fixed = restore_header_newline(job.source)
        if fixed != job.source:
            print("[*] header comment ran into the code (lost newline): split it", file=sys.stderr)
            job.source = fixed
            job.source_path = job.write(job.path(".src.lua"), fixed, encoding="latin-1")
        return driver.run(job)


def restore_header_newline(source):
    m = HEADER_LINE.match(source)
    if m and source[m.end():m.end() + 1] not in ("", "\n", "\r"):
        return source[:m.end()] + "\n" + source[m.end():].lstrip(" \t")
    return source
