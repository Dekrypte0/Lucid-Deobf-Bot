"""Runtime placement helper for the vendored Aero engines.

Aero's Python engines resolve their Luau/Lune runtimes relative to their own
directory (``bin/luau``, ``bin/luau.exe``, ``bin/luau-ast`` ...). The original
Aero bundle expected a shared ``bin/`` next to the engine tree; inside this
repo that maps to ``vendor/bin/``.

This helper only ever touches gitignored local artifact paths:

* Windows: decompresses ``vendor/aero/_rt/*.xz`` (Aero's compressed Windows
  runtimes) into ``var/_aero_rt_win/`` and copies them to the expected paths.
* POSIX: links the repo's own Luau binaries (``bin/luau``,
  ``bin/luau-ast`` or ``vendor/luau/luau-ast``) into the same slots. The
  POSIX wrapper scripts shipped with Aero then resolve ``vendor/bin/luau``.

Usage: ``python vendor/aero_runtime.py --ensure`` (prints a JSON summary).
"""
import json
import lzma
import os
import shutil
import sys
from pathlib import Path

VENDOR = Path(__file__).resolve().parent
AERO = VENDOR / "aero"
RT = AERO / "_rt"
REPO = VENDOR.parent
CACHE = REPO / "var" / "_aero_rt_win"

_ARCHIVES = {
    "luau": ("luau.xz", "luau.exe"),
    "luau-ast": ("luau-ast.xz", "luau-ast.exe"),
    "lune": ("lune.xz", "lune.exe"),
    "legacy_luau": ("legacy_luau.xz", "legacy_luau.exe"),
}


def _unpack_rt(work):
    work.mkdir(parents=True, exist_ok=True)
    out = {}
    for key, (xz_name, exe_name) in _ARCHIVES.items():
        src = RT / xz_name
        dst = work / exe_name
        if not src.is_file():
            out[key] = None
            continue
        try:
            if not (dst.is_file() and dst.stat().st_size > 0):
                tmp = dst.with_name(dst.name + ".tmp")
                tmp.write_bytes(lzma.decompress(src.read_bytes()))
                os.replace(tmp, dst)
            out[key] = dst
        except (OSError, lzma.LZMAError):
            out[key] = None
    return out


def _copy(src, dst):
    if not src:
        return False
    src = Path(src)
    dst = Path(dst)
    try:
        if not src.is_file():
            return False
        if dst.is_file() and dst.stat().st_size == src.stat().st_size:
            return True
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, dst)
        try:
            os.chmod(dst, 0o755)
        except OSError:
            pass
        return True
    except OSError:
        return False


def _link(src, dst):
    if not src:
        return False
    src = Path(src)
    dst = Path(dst)
    try:
        if not src.is_file():
            return False
        if dst.is_file() or dst.is_symlink():
            if dst.is_symlink() and dst.resolve() == src.resolve():
                return True
            if dst.is_file() and not dst.is_symlink():
                if dst.stat().st_size == src.stat().st_size:
                    return True
             # Never clobber a real, different binary.
            if not dst.is_symlink():
                return False
            dst.unlink()
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.symlink_to(src.resolve())
        return True
    except OSError:
        return _copy(src, dst)


def ensure_runtime():
    """Place the runtime binaries where the Aero engines expect them.

    Returns a dict of the resulting paths that exist. Idempotent and
    best-effort: missing sources stay missing (callers probe honestly).
    """
    placed = {}
    if os.name == "nt":
        rt = _unpack_rt(CACHE)
        luau, ast, lune, legacy = rt.get("luau"), rt.get("luau-ast"), rt.get("lune"), rt.get("legacy_luau")
        # The lord engine (vendor/luraph-lord) was built against the patched
        # Luau 0.739 runtime (writable vector metatable + C-stack exemption).
        # The Aero _rt luau also passes the feature probe, but trips Luraph
        # v15.2's anti-tamper scribble detection; prefer the vendored 2zvh
        # Windows runtime when present (tracked in git, offline).
        lord_rt = VENDOR / "external" / "2zvh-luraph" / "src" / "bin" / "windows-x86_64" / "luau.exe"
        lord_luau = lord_rt if lord_rt.is_file() else luau
        targets = {
            "bin/luau.exe": luau,
            "bin/luau-ast.exe": ast,
            "vendor/bin/luau.exe": luau,
            "vendor/bin/luau-ast.exe": ast,
            "vendor/bin/lune.exe": lune,
            "vendor/aero/luau.exe": luau,
            "vendor/aero/lune.exe": lune,
            "vendor/aero/deobf/bin/luau.exe": luau,
            "vendor/aero/deobf/bin/luau-ast.exe": ast,
            "vendor/aero/deobf/combined/legacy/bin/luau.exe": legacy,
            "vendor/aero/deobf/combined/legacy/bin/luau-ast.exe": ast,
            "vendor/aero/deobf/compat/luraph_v15_1/bin/luau.exe": luau,
            "vendor/aero/deobf/compat/luraph_v15_1/bin/luau-ast.exe": ast,
            "vendor/aero/voltdeob/bin/luau.exe": luau,
            "vendor/aero/voltdeob/bin/luau-ast.exe": ast,
            "vendor/aero/luwave_luaq/luau.exe": luau,
            "vendor/aero/luwave_luaq/luau-ast.exe": ast,
            "vendor/luraph-lord/bin/luau.exe": lord_luau,
            "vendor/luraph-lord/bin/luau-ast.exe": ast,
            "vendor/luraph-v15/bin/luau.exe": luau,
            "vendor/luraph-v15/bin/luau-ast.exe": ast,
        }
        for rel, src in targets.items():
            dst = REPO / rel
            if _copy(src, dst):
                placed[rel] = str(dst)
        return placed

    # POSIX: the repo's own binaries (built by scripts/build-native.mjs).
    luau = REPO / "bin" / "luau"
    ast_candidates = [REPO / "bin" / "luau-ast", VENDOR / "luau" / "luau-ast"]
    ast = next((p for p in ast_candidates if p.is_file()), None)
    lune_candidates = [REPO / "bin" / "lune", VENDOR / "bin" / "lune"]
    lune = next((p for p in lune_candidates if p.is_file()), None)
    envlog = REPO / "bin" / "luau-envlog"
    targets = {
        "vendor/bin/luau": luau,
        "vendor/bin/luau-ast": ast,
        "vendor/luraph-lord/bin/luau": luau,
        "vendor/luraph-lord/bin/luau-ast": ast,
        "vendor/luraph-v15/bin/luau.env": None,  # placeholder: tracked binaries used
    }
    if lune:
        targets["vendor/bin/lune"] = lune
    for rel, src in targets.items():
        if not src:
            continue
        dst = REPO / rel
        if _link(src, dst):
            placed[rel] = str(dst)
    # engine-local fallbacks when a placeholder is absent
    engine_bins = [
        (AERO / "deobf" / "bin", "luau", luau), (AERO / "deobf" / "bin", "luau-ast", ast),
        (AERO / "deobf" / "combined" / "legacy" / "bin", "luau", luau),
        (AERO / "deobf" / "combined" / "legacy" / "bin", "luau-ast", ast),
        (AERO / "deobf" / "compat" / "luraph_v15_1" / "bin", "luau", luau),
        (AERO / "deobf" / "compat" / "luraph_v15_1" / "bin", "luau-ast", ast),
        (AERO / "voltdeob" / "bin", "luau", luau), (AERO / "voltdeob" / "bin", "luau-ast", ast),
        (AERO / "luwave_luaq", "luau", luau),
    ]
    for d, name, src in engine_bins:
        dst = d / name
        if not src or not Path(src).is_file():
            continue
        if dst.exists() or dst.is_symlink():
            # Existing Aero POSIX placeholder script: make sure it can exec.
            try:
                if os.access(dst, os.X_OK):
                    placed[str(dst.relative_to(REPO))] = str(dst)
                    continue
                os.chmod(dst, dst.stat().st_mode | 0o111)
                placed[str(dst.relative_to(REPO))] = str(dst)
                continue
            except OSError:
                pass
        if _link(src, dst):
            placed[str(dst.relative_to(REPO))] = str(dst)
    return placed


def find_aero_bin(*names):
    """Return the first existing Aero binary among candidate relative paths."""
    for name in names:
        for base in (VENDOR, AERO):
            p = base / name
            if p.is_file():
                return str(p)
    return None


if __name__ == "__main__":
    if "--ensure" in sys.argv:
        result = ensure_runtime()
        print(json.dumps({"ok": True, "placed": len(result)}, ensure_ascii=True))
    else:
        print(__doc__)
