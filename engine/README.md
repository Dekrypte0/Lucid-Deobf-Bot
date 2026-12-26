# BypassX Rust engine (`bypassx-deobf`)

Standalone static Lua/Luau generic rewriter copied from upstream
`Dekrypte0/BypassX-Deobf-Bot` commit
`66e43f3de9a0a19760380ea3a3a6df62132ac49d`. License: MIT; see `LICENSE`.

## Current capability

- Decodes supported escapes in short Lua string literals.
- Folds `string.char(...)` calls with literal integer arguments.
- Detects some obfuscator-family markers for reporting only.
- Never executes input Lua/Luau and opens no network connections.

**Luraph, MoonSec, and MoonVeil devirtualization are not implemented.** A
successful rewrite is not proof of valid Lua syntax or semantic equivalence.

## CLI

```text
bypassx-deobf --version
bypassx-deobf detect <input> [--max-bytes N]
bypassx-deobf deobfuscate <input> --out <file> [--max-bytes N]
```

`detect` prints a JSON report. `deobfuscate` writes the rewritten file and
prints a JSON report to stdout. The report currently marks output as
unverified. Exit codes: `0` success, `2` usage/unsafe path, `3` rejected input,
`4` malformed input/output cap, `5` I/O error. Input defaults to an 8 MiB cap
(maximum 64 MiB); output is capped at 32 MiB.

## Build and test

Requires Rust 1.85.0 or newer. No crates.io dependencies.

```sh
cargo fmt --all -- --check
cargo clippy --locked --all-targets --all-features -- -D warnings
cargo test --locked --all-targets
cargo build --locked --release --target x86_64-unknown-linux-gnu
```

Bot adapter test (after building the engine): `node test/engine-legacy.js`.

The copied `.github/workflows/build-engine.yml` runs formatting, lint, tests,
a Linux release build, and the differential checks. Pushing `engine-vX.Y.Z`
triggers a GitHub Release containing `bypassx-deobf.gz`, the uncompressed
binary, and `SHA256SUMS`. The workflow's Actions artifact is a ZIP wrapper and
is not itself the executable or the executable's SHA-256.

## Bot adapter

`src/engine.js` detects version `0.1.x` and translates the bot's
`lua deobfuscate` / `auto` commands to `deobfuscate <input> --out <file>`.
It rejects byte-identical outputs as echoes and explicitly fails for
`pyarmor unpack` / `py decompile` because this build has no such subcommands.

Do not replace this binary with a 0.12.0 build without re-running
`node test/engine-legacy.js`; that adapter is version-gated.
