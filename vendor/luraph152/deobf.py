# ts a file that came from discord.gg/tbjBPTRnp
"""Command line for local LuaJIT / Roblox Luau reconstruction."""
import argparse
import json
import sys
from pathlib import Path

from emit import Emitter
from fingerprint import identify
from flow import Program
from ir import Trace
from recovery import Recovery
from runtime import ExecutionError, SUPPORTED, observations, redact_error, run, worker
from unpack import digest, read_file, unpack
from vm import Interpreter

EXTENSIONS = {".lua", ".luau", ".txt"}


def make_directory(path):
    for i in range(10000):
        dest = path if not i else path.with_name(path.name + "-" + str(i))
        try:
            dest.mkdir(parents=True)
            return dest
        except FileExistsError:
            continue
    raise ValueError("too many existing results")


def input_issues(report):
    """Check version and runtime separately so one error cannot hide the other."""
    issues = {}
    version = report["version_marker"]
    target = report.get("target")
    if report.get("version_source") == "conflict":
        issues["conflicting-profile"] = report["detection_summary"] + "."
    elif report.get("version_source") == "fingerprint":
        issues["unverified-version"] = (
            report["detection_summary"] + ". Recovery requires a version marker."
        )
    elif version is None:
        issues["missing-version"] = 'The header has no "Luraph Obfuscator v15.2" marker. Version unconfirmed.'
    elif version != "15.2":
        issues["unsupported-version"] = f"The header declares Luraph v{version}. This build expects v15.2."
    if target and target not in SUPPORTED:
        issues["unsupported-target"] = (
            f"Unsupported target: {target}. Supported runtimes: {', '.join(SUPPORTED)}."
        )
    return issues


def save_report(folder, report):
    (folder / "report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    return report, folder


def reject_input(folder, report, issues, stage):
    status = "skipped" if set(issues) == {"unsupported-target"} else "incomplete"
    report.update(
        status=status, failed_stage=stage, input_issues=issues, error=" ".join(issues.values())
    )
    return save_report(folder, report)


def diagnostics(folder, image, vm, trace, lines):
    if image:
        (folder / "data.bin").write_bytes(image.data)
        if image.loader:
            (folder / "loader.lua.txt").write_bytes(image.loader)
    if vm:
        try:
            (folder / "dispatch.txt").write_text(vm.listing(), encoding="utf-8")
        except ValueError as exc:
            (folder / "dispatch.txt").write_text(str(exc), encoding="utf-8")
    if lines:
        (folder / "trace.log").write_bytes(lines.data)
    if trace:
        with (folder / "operations.tsv").open("w", encoding="utf-8") as stream:
            stream.writelines(trace.listing())


def process(path, destination, static=False, details=False, auth=None, *, detect=False):
    if path.suffix.lower() not in EXTENSIONS:
        raise ValueError("expected .lua, .luau or .txt")
    raw = read_file(path)
    folder = make_directory(destination)
    report = dict(file=path.name, sha256=digest(raw), input_bytes=len(raw), cfg_complete=False)
    image = vm = trace = lines = code = None
    stage = "header"
    try:
        report.update(identify(raw))
        if detect:
            method = report["version_source"]
            report["status"] = {"unknown": "unrecognized", "conflict": "conflict"}.get(method, "detected")
            return save_report(folder, report)
        issues = input_issues(report)
        if issues:
            return reject_input(folder, report, issues, stage)
        stage = "unpack"
        image = unpack(raw)
        if image.target not in SUPPORTED:
            report.update(target=image.target, target_source=image.info.get("target_source", "inferred"))
            return reject_input(folder, report, input_issues(report), stage)
        report.update(image.info)
        stage = "inspect"
        vm = Interpreter(image.loader or image.source)
        report["dispatch_loops"] = len(vm.loops)
        if static:
            report["status"] = "static"
        else:
            stage = "trace-runtime"
            lines = run(image, "trace", auth=auth)
            observed = observations(lines)
            report.update(
                trace_bytes=len(lines.data), print_calls=len(observed["calls"]),
                return_count=len(observed["returns"]),
            )
            stage = "trace-read"
            trace = Trace(vm, lines)
            report.update(
                steps=trace.count, frames=len(trace.frames), unknown=trace.unknown,
                trace_definitions=len(trace.definitions),
            )
            stage = "original-runtime"
            original = observations(run(image, "original", auth=auth))
            report.update(trace_matches=observed == original, returns_match=observed["returns"] == original["returns"])
            if observed["calls"] != original["calls"]:
                report["first_different_print"] = next(
                    (i for i, (a, b) in enumerate(zip(observed["calls"], original["calls"]), 1) if a != b),
                    min(len(observed["calls"]), len(original["calls"])) + 1,
                )
            stage = "recovery"
            recovered = Recovery(vm, lines, trace)
            report["recovery"] = recovered.metrics()
            program = Program(trace, recovered)
            report.update(functions=len(program.functions), missing_function_bodies=program.missing)
            stage = "control-flow"
            program.build(trace)
            report["one_sided_branches"] = program.partial
            stage = "emit"
            code = Emitter(image.target).source(program)
            report["cfg_complete"] = True
            report["recovery"]["complete"] = True
            report["source_sha256"] = digest(code)
            stage = "validation-runtime"
            generated = observations(run(image, "plain", code, auth=auth))
            report["source_matches"] = generated == original
            if observed != original or generated != original:
                report.update(original=original, traced=observed, generated=generated)
                raise ValueError("print or return values differ")
            report["status"] = "trace-match"
            report["scope"] = (
                "Prototype control-flow recovery, checked against observed instructions and edges. "
                "Print arguments and main return values match in the supplied host model; "
                "this does not prove equivalence in every external environment."
            )
            (folder / "source.lua").write_bytes(code)
    except Exception as exc:
        message = redact_error(str(exc), auth)[:800]
        report.update(status="incomplete", error=message, failed_stage=stage)
        if isinstance(exc, ExecutionError):
            report["execution_error"] = exc.diagnostics()
        recovery = report.get("recovery")
        if recovery is not None and not report["cfg_complete"]:
            recovery["complete"] = False
            if not recovery["failures"]:
                recovery["failures"].append(dict(stage="cfg", error=message))
        if code:
            (folder / "candidate.lua.txt").write_bytes(code)
    if static or details or report["status"] == "incomplete":
        diagnostics(folder, image, vm, trace, lines)
    return save_report(folder, report)


def inputs(paths, output):
    seen = set()
    for root in paths:
        root = root.resolve()
        base = output or (root if root.is_dir() else root.parent) / "deobfuscated"
        if root.is_dir():
            files = sorted(
                f for f in root.rglob("*")
                if f.is_file() and f.suffix.lower() in EXTENSIONS
                and base not in f.parents and "deobfuscated" not in f.relative_to(root).parts
            )
        else:
            files = [root]
        for path in files:
            if path not in seen:
                seen.add(path)
                yield path, base / (path.relative_to(root) if root.is_dir() else path.name)


def main(argv):
    parser = argparse.ArgumentParser(description="Luraph 15.2 | LuaJIT / Roblox Luau. Default mode runs trusted local scripts.")
    parser.add_argument("files", nargs="+", type=Path, help="Lua files or folders")
    parser.add_argument("-o", "--output", type=Path, help="output directory (default: deobfuscated)")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--static", action="store_true", help="extract and inspect the VM without running Lua")
    mode.add_argument("--detect", action="store_true", help="identify marker and wrapper fingerprint only; never run Lua")
    parser.add_argument("--details", action="store_true", help="keep VM listing, operands, trace and decoded data")
    parser.add_argument("--auth", type=Path, help="JSON credentials file for an authorized protected script")
    args = parser.parse_args(argv)
    if args.detect and (args.auth or args.details):
        parser.error("--detect cannot be combined with --auth or --details")
    auth = json.loads(args.auth.read_text("utf-8-sig")) if args.auth else None
    if auth is not None and not (isinstance(auth, dict) and isinstance(auth.get("key"), str)):
        parser.error("--auth must contain a JSON object with a string key")
    matched = skipped = failed = extracted = detected = 0
    for path, destination in inputs(args.files, args.output and args.output.resolve()):
        try:
            info, folder = process(path, destination, args.static, args.details, auth=auth, detect=args.detect)
            status = info["status"]
            if args.detect and status in ("detected", "unrecognized", "conflict"):
                detected += status == "detected"
                skipped += status == "unrecognized"
                failed += status == "conflict"
                print(
                    f"[{status}] {path.name} | {info['detection_summary']} | "
                    f"{info.get('target', 'unknown')} -> {folder / 'report.json'}"
                )
                continue
            if status == "skipped":
                skipped += 1
                print(f"[skip] {path.name} | {info['error']} -> {folder / 'report.json'}")
                continue
            if status == "trace-match":
                matched += 1
                print(f"[match] {path.name} | {info['steps']} steps | {len(info['one_sided_branches'])} one-sided branches -> {folder / 'source.lua'}")
            elif status == "static":
                extracted += 1
                print(f"[static] {path.name} -> {folder}")
            else:
                failed += 1
                print(f"[incomplete] {path.name} | {info['failed_stage']}: {info['error']} -> {folder / 'report.json'}")
        except (OSError, ValueError) as exc:
            failed += 1
            print(f"[error] {path.name} | {redact_error(str(exc), auth)}", file=sys.stderr)
    if args.detect:
        print(f"Detected: {detected} | Unrecognized: {skipped} | Failed: {failed}")
        return 1 if failed else (0 if detected else 2)
    print(f"Trace matches: {matched} | Static: {extracted} | Skipped: {skipped} | Failed: {failed}")
    return 1 if failed else (0 if matched + extracted else 2)


if __name__ == "__main__":
    if sys.argv[1:2] == ["--worker"]:
        raise SystemExit(worker())
    if len(sys.argv) == 1 and getattr(sys, "frozen", False):
        print("Luraph 15.2 | LuaJIT / Roblox Luau")
        file = input("Trusted script or folder (drag here and press Enter): ").strip().strip('"')
        status = main([file]) if file else 2
        input("Press Enter to close.")
        raise SystemExit(status)
    raise SystemExit(main(sys.argv[1:]))
