"""Pure-Python Fulcrum Luau Deobfuscation Engine & Beautifier."""

from .beautifier import BeautifyConfig, beautify_ast_idioms, beautify_source, beautify_stmts
from .clean import DeobfStats, deobfuscate_module, flatten_early_exit_else_block
from .engine import (
    WATERMARK,
    DeobfResult,
    deobfuscate_source,
    deobfuscate_source_with_config,
)
from .parser import ParseError, parse_luau
from .printer import print_expr, print_stmts
from .verify import VerificationReport, verify_luau_source

__all__ = [
    "WATERMARK",
    "BeautifyConfig",
    "DeobfResult",
    "DeobfStats",
    "ParseError",
    "VerificationReport",
    "beautify_ast_idioms",
    "beautify_source",
    "beautify_stmts",
    "deobfuscate_module",
    "deobfuscate_source",
    "deobfuscate_source_with_config",
    "flatten_early_exit_else_block",
    "parse_luau",
    "print_expr",
    "print_stmts",
    "verify_luau_source",
]

__version__ = "0.1.0"
