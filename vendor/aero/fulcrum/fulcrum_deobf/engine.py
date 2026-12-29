"""Top-level Fulcrum deobfuscation engine API (port of src/lib.rs)."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Optional

from .beautifier import BeautifyConfig, beautify_ast_idioms, beautify_stmts
from .clean import DeobfStats, deobfuscate_module
from .parser import parse_luau
from .simplify import fix_left_assoc_stmts
from .verify import VerificationReport, verify_luau_source

WATERMARK = "-- deobfuscated by Honeypot Aero\n"


@dataclass
class DeobfResult:
    output_source: str
    input_bytes: int
    output_bytes: int
    output_lines: int
    functions_deobfuscated: int
    closures_unwrapped: int
    strings_decrypted: int
    blocks_recovered: int
    verification: Optional[VerificationReport] = None

    def to_dict(self) -> dict:
        return asdict(self)


def deobfuscate_source(name: str, source: str, verify: bool = False) -> DeobfResult:
    return deobfuscate_source_with_config(name, source, verify, BeautifyConfig())


def deobfuscate_source_with_config(
    name: str,
    source: str,
    verify: bool,
    beautify_cfg: BeautifyConfig,
) -> DeobfResult:
    ast = parse_luau(name, source)
    fixed_body = fix_left_assoc_stmts(ast.body)
    deobf_stmts, stats = deobfuscate_module(fixed_body)
    if beautify_cfg.simplify_idioms:
        deobf_stmts = beautify_ast_idioms(deobf_stmts)
    beautified = beautify_stmts(deobf_stmts, beautify_cfg)
    output_source = f"{WATERMARK}\n{beautified}"

    verification: Optional[VerificationReport] = None
    if verify:
        verification = verify_luau_source(name, output_source)

    output_lines = len(output_source.splitlines())
    output_bytes = len(output_source.encode("utf-8"))
    input_bytes = len(source.encode("utf-8"))

    return DeobfResult(
        output_source=output_source,
        input_bytes=input_bytes,
        output_bytes=output_bytes,
        output_lines=output_lines,
        functions_deobfuscated=stats.functions_deobfuscated,
        closures_unwrapped=stats.closures_unwrapped,
        strings_decrypted=stats.strings_decrypted,
        blocks_recovered=stats.blocks_recovered,
        verification=verification,
    )
