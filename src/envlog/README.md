# envlog runtime (v2.41.0 — MEGA archive harvest, second round)

The archive's **Environment Logger**: a 34-module Luau simulation of the
Roblox API (datatypes, instances, services, reflection, spatial, unicode,
font metrics, world/path2d, filesystem, executor codecs) that runs guest
scripts inside a faithful sandbox and streams an ordered JSON record trace
(`\x1e`-prefixed lines between `ENVLLOG-BEGIN`/`ENVLLOG-END` markers).

Ported from the MEGA lua-deobfuscator-bot archive (`src/envlog/`), adapted
to this bot: ESM, hardened spawn (`src/security.js`), repo binary layout.

## Layout

| Path | Contents |
| --- | --- |
| `runtime/` | premium runtime (29 modules, 2026-12-07 snapshot) |
| `runtime-legacy/` | legacy runtime (19 modules, pre-archive-compat) |
| `api-reflection.json` | Roblox API reflection data (bundled) |
| `lune-reflection.json` | Lune reflection snapshot (bundled) |
| `lune/export-reflection.luau` | regenerates the snapshot under Lune |
| `bundle.mjs` | module bundler (both profiles) |
| `runner.mjs` | harness builder + hardened run + stream parser |
| `tape.mjs` | human-readable record renderer |

## Binary requirement

The runtime drives guest code through Lua 5.1-style `loadstring` + `setfenv`.
Stock Luau CLI has `loadstring` but no `setfenv`; `bin/luau-envlog` (built by
`scripts/build-native.mjs` from `scripts/envlog-host/` — Luau 0.739 + vector
metatable patch + the archive's host bridge natives) provides both. The
capability probe refuses to run on an inadequate binary with an honest
`status: 'unavailable'` result.

## Profiles

`legacy` (default) is fully available. `premium` (`BOT_PROFILE=premium`) is
present in tree but its host binary rebuild needs the archive's
`artifacts/lph-v152-host-engine-iLB09l/Repl.cpp` snapshot, which our extract
does not carry — premium runs are refused with that reason.

## Test

`test/envlog-runtime.js` (registered in `test/all.js`) covers: bundling both
profiles, the capability probe, chunked record-stream reassembly, and real
end-to-end fixture runs from `test/fixtures/gemini-behavior-1000/`.
