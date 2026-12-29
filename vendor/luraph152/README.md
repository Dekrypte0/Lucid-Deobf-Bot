# vendor/luraph152 — vendored Luraph v15.2 deobfuscation pipeline ("wadaw")

Provenance: user-supplied archive `luraph.15.2.bywp1d.rar` (backend/, 2026-12-28),
integrated into Lucid Deobf Bot v2.42.0. Source headers read
`# ts a file that came from discord.gg/tbjBPTRnp`. Licenses for the bundled
third-party assets live in `assets/LICENSE-*` (envlog / Luau / lupa).

## Layout

- `deobf.py` — CLI entry (`deobf.py <file> -o <dir> [--details]`); never run
  with `--static` (bot policy: dynamic trace recovery only — no static peel).
- `unpack.py / fingerprint.py / vm.py` — v15.2 wire unpack, version-marker +
  wrapper fingerprinting, payload-VM dispatch specialization + instrumentation.
- `runtime.py / execution.py` — bounded process control; drives the
  envlog-instrumented Luau host (patched for Linux: resolves `luau-envlog`
  first, then `luau-envlog.exe`, `LURAPH152_LUAU_HOST` overrides).
- `record.lua / recover.lua` — trace recorder + post-run VM-path decoder,
  injected into `assets/model.luau` (the 817 KB fake Roblox environment,
  includes Path2D/Path2DControlPoint emulation so Luraph 15.2 antitamper
  surface runs).
- `ir.py / flow.py / recovery.py / emit.py` — trace → IR → control-flow
  recovery → source emission, with behavioral validation: the recovered source
  is re-executed and must reproduce the original's print arguments and return
  values exactly (`trace-match`), otherwise the run reports `incomplete`.
- `assets/luau-envlog` — Linux x86-64 build of the envlog host: Luau 0.739 +
  writable-vector-metatable patch + `__envlog_*` 8-native host bridge
  (setfenv/native/resume/thread/hook/flush/isyieldable/newcclosure). Built
  FULLY STATIC (`-static`) from `scripts/envlog-host/` (Luau 0.739), so it
  runs on any x86-64 Linux regardless of glibc. Windows original
  (`luau-envlog.exe`) is not shipped.
- `host/luau-envlog.cpp` — the archive's standalone host-bridge source (585
  lines; implements `lua_envloghook` + all natives itself). It is the same
  bridge as `scripts/envlog-host/runtime/host_bridge.hpp` with two cosmetic
  differences: it names the patched Closure field `envlog_hook` (the Luau-side
  patch calls it `envlogRedirect`) and defines `lua_envloghook` locally (the
  recipe normally appends `runtime/lua_closure_hooks.inc` to lapi.cpp). To
  build from THIS file instead of the shipped hpp: (1) rename
  `envlog_hook` → `envlogRedirect` (3 sites), (2) skip the lua_closure_hooks.inc
  append in `scripts/envlog-host/patch_lua_hooks.py`, (3) copy this file to
  `CLI/src/EnvlogHostBridge.h` instead of host_bridge.hpp, (4) build with
  `build_luau.py --host-bridge --vector-only --portable --static`.

## Bot wiring

`src/luraph152-ext.js` — hardened adapter (probe / detect / full run). The
pipeline (`src/pipeline.js`) engages it FIRST for samples carrying the
`Luraph Obfuscator v15.2` header, before the generic v15 ext engine. `--auth`
(Junkie escrow / api.jnkie.com network mode) is deliberately not wired —
everything here runs offline with auth=None.

Python: the shipped portable CPython at `vendor/python/` (python-build-standalone
3.12.16, trimmed: no test/idlelib/tkinter/tcl-tk/pip, binaries stripped) is
preferred by `src/py-vendor.js` findPython() so hosts without a system python
(Pterodactyl node images) still run the pipeline. LuaJIT-target samples would
need `lupa` (not shipped) — the engine reports that honestly.

Floor verified in-sandbox (v2.42.0 session): lur152 real sample → trace-match,
7-line exact source; terrorlua-big (440 KB) and message8 exercised in
`test/luraph152.js`; message8 recovers a large candidate but the engine's own
equivalence gate reports `incomplete` (honest miss → the pipeline falls
through to the other v15 routes).
