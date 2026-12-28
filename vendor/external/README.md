# Vendored upstream deobfuscator engines

This directory carries source snapshots of the eight external deobfuscator
repositories wired into Lucid Deobf Bot via `src/external-engines.js`. They are
kept verbatim (aside from excluding upstream `obj/`, `bin/`, `node_modules/`,
sample corpora and test-only fixtures) so upstream credit and behavior remain
intact. Prebuilt .NET binaries are produced by GitHub Actions, never committed
(except where upstream itself tracks the binaries, as below for `rex-deob`).

| Directory | Upstream repository | Upstream author / license | Runtime | Build on GitHub |
|---|---|---|---|---|
| `moonsec-v2/` | `neosnappp/moonsec-v2-deobfuscator` | neosnappp (arena.ai), no license file | Python 3 | not needed (pure Python static) |
| `prometheus/` | `nestedexpression/Prometheus-Deobfuscator` | LeakD, MIT | Node.js | not needed (pure JS static; also in `vendor/omnidbf/`) |
| `ironveil-v1/` | `nestedexpression/IronveilV1` | LeakD, MIT | Node.js | not needed (pure JS static; also in `vendor/omnidbf/`) |
| `6pack/` | `nestedexpression/lua-deobfuscators` | nestedexpression / LeakD, MIT | Node.js + .NET 8 | 2 of 6 .NET sub-engines (see below) |
| `77fuscator/` | `Bytecoded1337/77fuscatorDeobfuscator` | Bytecoded1337, MIT | .NET 8 + Loretta | yes (`deobfuscator.csproj`) |
| `psu/` | `nestedexpression/PSU-Deobfuscator` | nestedexpression, no license file | Node.js + Java (`tools/unluac.jar`) | not needed (pure JS + bundled jar) |
| `moonveil-145/` | `prostone4/Moonveil-1.4.5-Deobfuscator` | LeakD, MIT | .NET 10 + `luau` | yes (`MoonVeil.slnx`) |

## `rex-deob` MoonSec V3 engine

`rex-deob/` is a source snapshot of `Ryanabcraft/rex-deob`. Its
`engines/moonsec/` MoonSec V3 devirtualizer (Lua 5.1 bytecode output) plus
`tools/luadec.exe` / `unluac.jar` / `decom.lua` decompilers are wired as the
`moonsec_v3` family in `src/external-engines.js` (static, requires .NET 8
runtime; no payload interpreter). Upstream ships these binaries in its
repository, so the vendored snapshot keeps them tracked the same way as
`tools/luadec.exe` and the native `liblua54` runtimes.

## `6pack` sub-engines

`goofyscator` (Node ESM), `luaobfuscator` (Node ESM), and
`obfuscator.io-debofuscator` (Node CJS) ship complete sources and run directly.
`hercules` and `xhider` are self-contained .NET 8 projects built by CI.
`IronBrew2Deobfuscator` references a sibling `IronBrew2` bytecode library
(`IronBrew2.Bytecode_Library`, `IronBrew2.Obfuscator.Opcodes`) that is not
present in the upstream repository, so it is preserved as reference source and
excluded from the CI build — IronBrew 2 samples are handled by the Rust engine's
`ironbrew2` family.

## Dynamic engines

`moonveil-145` and `6pack/goofyscator` use a Lua/Luau interpreter to probe or
execute the VM during recovery. The bot's static-only guarantee is preserved:
both are gated behind `EXTERNAL_DYNAMIC=1` and skipped by default. Every other
engine in this directory is purely static.

## Building binaries

`.github/workflows/build-external-engines.yml` builds the .NET projects on
GitHub-hosted runners (Linux + Windows) and publishes their executables as
assets on the `external-engines-v1` GitHub release. `bin/prepare-external-engines.js`
downloads the matching platform archive into `var/external-bin/` at deploy time.
