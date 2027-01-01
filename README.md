# Lucid Deobf Bot

**The best Discord bot for deobfuscating code.** Send an obfuscated file or a link — get back clean, readable source via [Pastefy](https://pastefy.app), with the obfuscator auto-detected and a **confidence percentage** shown for every guess.

Powered by the [BypassX Deobf](https://github.com/LegendXD221/BypassX-Deobf) static analysis engine (64 Rust crates, engine 0.12.0) — the same engine behind the [web API](https://bypassx-deobf.onrender.com) — plus [webcrack](https://github.com/j4k0xb/webcrack) for JavaScript.

**Current release: v2.44.0** — faster, more honest Luraph recovery. The **vendored Luraph v15.2 dedicated pipeline** (`vendor/luraph152`, dynamic VM trace recovery behind a print/return equivalence gate) now runs FIRST for v15.2 shapes and lifts the real lur152 fixture to full source in ~3.3s; the vendored **rex-deob Luraph v15 engine** joins the fallback chain; the Aero compat/logger lanes now race in parallel with an `AbortController` grace window (first lane to settle triggers delivery/abort); raw engine lifts are preserved byte-faithful via `preserveLift`; and captured inner layers that are still obfuscated are labelled **intermediate obfuscated layer** instead of "full source". Windows uses a platform-matched `luau-envlog.exe` host.

Previous release v2.43.0 wired the **vendored Aero offline engines** into the Luraph route: Luraph-Logger V2 (`vendor/aero/lphx.py`), the Luraph v15.1 compat engine (`vendor/aero/deobf/compat/luraph_v15_1/`, gate-1 complete-lift rubric only), and the Fulcrum Python static fallback (`src/aero-lanes.js`, `src/fulcrum.js`). The battery is **39 suites**.

---

## Highlights

- **Components V2 UI** — every reply is a modern Discord Components V2 card (accent-colored container, sections, separators, link buttons, inline file cards).
- **Auto-detect with confidence %** — weighted byte-signature detection across 46 services; the bot tells you *what* obfuscated the file and *how sure* it is (e.g. `Luraph v15.1 — 99%`).
- **Pure code output with one brand line** — every delivery opens with exactly one header line — `-- This File Was Deobfuscated By Lucid Deobf. discord - https://dsc.gg/luciddeobf` — followed by the deobfuscated code and nothing else. The code itself is forced through a final readable-only gate (re-indent, verify-gated) before it ships.
- **Multi-stage recovery** — targeted family peel → generic auto pipeline (packer chains included) → full 14-family Lua sweep. Fallbacks are automatic and reported in the reply embed.
- **Prefix + slash commands** — `.deobf` and `/deobf` both work everywhere.
- **Dynamic constant harvest (last tier)** — for escrow/anti-tamper VM builds the bot runs ONLY the VM's decryption init inside a jailed fengari Lua VM (no host access, no network, instruction budget + hard SIGKILL) and captures the decrypted string pool — so even "impossible" builds deliver their constants instead of nothing.
- **Honest walls** — when a build is genuinely static-proof the bot says so instead of pasting garbage back. Passthrough echo is detected and rejected.
- **24/7 keep-alive on Render free** — web service + /health checks + 9-minute self-ping through the public URL + an independent GitHub Actions ping every 10 minutes.
- **Hardened** — samples are never executed (pure static analysis), the engine runs in a scrubbed-env 0700 tmpdir with hard timeouts and SIGKILL, and Discord tokens never reach child processes. No vm2/isolated-vm.

## What's new in v2.44.0 (faster honest Luraph recovery — v15.2 first, rex-deob fallback, parallel Aero lanes, preserveLift)

- **Luraph v15.2 dedicated route runs FIRST** (`src/pipeline.js` top of the Luraph block): when `looksLikeLuraph152(working)` matches and `probeLuraph152().available` is true (platform host binary present), the vendored `vendor/luraph152` pipeline runs with dynamic trace recovery only (never `--static`) and a strict `trace-match` gate. `runLuraph152` returns full source only on `report.status === 'trace-match'`; a miss falls through to the normal Luraph routes without double-running the fallback route (`luraph152Tried` guard). Result is delivered with `preserveLift: true` and an honest full-source note quoting trace instructions/functions. Real lur152 fixture → 99 B source (13 instructions, 2 functions) in **~3.3s**, print/return-equivalence verified by re-execution.
- **Windows v15.2 host fixed**: `vendor/luraph152/runtime.py` `_luau_host()` now picks the platform-matched binary first (`luau-envlog.exe` on Windows, `luau-envlog` on POSIX) — the vendored assets ship both the Linux ELF and a locally built Windows PE, and the old fixed order always chose the ELF (`WinError 193` on Windows). The Windows `luau-envlog.exe` (MSVC Release, host-bridge symbols present, gitignored under `vendor/luraph152/assets/`) is built via the `scripts/envlog-host/build_luau.py` recipe (manual cmake with `-DLUAU_BUILD_TESTS=ON -DLUAU_STATIC_CRT=ON -G Ninja`, target `Luau.Repl.CLI`, copy `luau.exe`). `test/luraph152.js` is now **9/9 pass on Windows** (probe, policy, detect, e2e lur152 trace-match, msg8 honest miss, antitamper).
- **Vendored rex-deob Luraph v15 adapter** (`src/rex-deob.js`, `vendor/external/rex-deob/engines/luraph15`): runs the protected script in an offline fake-Roblox Luau harness, dumps VM prototypes, rebuilds source from the trace and decodes constants. Strictly offline (`--no-fetch`, `DEOB_NO_FETCH=1`, fresh temp dir, `spawnHardened` wall clock + process-tree kill); raw output delivered unpolished (`preserveLift`); header parsed (`recovery: N%`, `run status`, `warning`) to label anything short of 100% + finished + no warnings as PARTIAL. Rejects echoes, NUL/invalid output, `luarmor_client`, and the known hybrid v15.1 single-`print("literal")` collapse. Header-only/hybrid v15 shapes are forced through `--plugin luraph_v15`; v14.x/headerless v14 and v15.2 shapes skip rex. Prefers a complete/non-trivial rex lift over Aero trace partials when substantive.
- **Parallel Aero lanes with `AbortController` grace** (`src/aero-lanes.js`, `src/security.js`, `src/pipeline.js`): `spawnHardened` accepts a `signal` (kills the whole process tree via `taskkill /T /F` on Windows), and `deobfuscateAeroLuraphLogger` / `deobfuscateAeroLuraphCompat` accept it too. Compat and logger start together; a logger full lift aborts compat at once; a substantive compat hit aborts logger; otherwise compat gets `COMPAT_GRACE_MS = 12_000` after the logger settles before being aborted, so a slow compat run can no longer block a ready result. Compat hits for checksum/cf96/terrorlua v15.1 land in 8.3–10.7s; repl_closure/repl_trace dropped from ~108s to **18.4s / 18.7s**; hybrid v15.1-real dropped from 55.9s to **26.8s** (rex skipped when compat rejected the single-print collapse and the Aero trace is more substantive).
- **Byte-faithful lifts (`preserveLift`)**: the finalizer skips polish/beautify/rename for raw engine lifts (Aero compat/logger, lord, rex, v15.2 dedicated, v15 ext) and only re-scores readability, so constant initialisers and renames in clean lifts are not destructively rewritten. `src/postprocess.js` `beautifyLua` fixed `midBlock` (`else`/`elseif` dedent) and tightened the trailing-`function` regex.
- **Honest intermediate layer labelling** (`chunkArtifactResult` / Luraph chunk-capture): a captured `load()` chunk that still scores as obfuscated (e.g. repl_heavy's inner payload, residual 84%, TokraScript shape) is delivered with `preserveLift`, `codeName: 'layer-payload.lua'`, stage `chunk-capture:layer`, and a **`Intermediate obfuscated layer only`** note — never "Full source recovered / complete original script".
- **Timings after v2.44.0** (Windows, offline): lur152 3.5s full trace-match; checksum 8.3s compat gate 1 (687 B); cf96 9.7s (806 B); terrorlua v15.1 10.7s (372 B); repl_closure 18.4s lord full; repl_trace 18.7s lord full; repl_heavy 34.6s labelled intermediate layer chunk; v15.1-real 26.8s labelled Aero partial (188 B trace) with rex skipped.

## What's new in v2.43.0 (vendored Aero offline lanes — Luraph-Logger V2, v15.1 compat rubric gate, Fulcrum fallback)

- **Aero engine tree vendored** (`vendor/aero/`, 259 files) with compressed Windows runtimes under `vendor/aero/_rt/*.xz` (Luau / luau-ast / Lune / legacy Luau). `vendor/aero_runtime.py --ensure` stages them into gitignored paths (`vendor/bin/`, engine-local `bin/` dirs) on Windows or links repo binaries on POSIX; `scripts/prepare-aero-runtime.mjs` wraps it, `src/aero-lanes.js` calls it lazily on first probe, and `scripts/build-native.mjs` invokes it on Windows instead of the Linux cmake/make source builds. `scripts/fix-host-typescript.mjs` is now Linux-only and offline-aware.
- **Luraph-Logger V2 lane (`src/aero-lanes.js` → `vendor/aero/lphx.py`)**: runs before the lord engine. `SUCCESS (full)` is delivered as a complete devirtualization; `PARTIAL (fast)` is delivered only as an honestly-labelled **behaviour-trace reconstruction** (noting truncation when the emulator stopped early/looped, and that on layered builds it may cover only the loader/bootstrap preamble). Partial output never early-returns: the lord engine and standard route still run and a substantive lift wins (e.g. v14.7 lord lift beats the smaller trace; v15.2 message8/lur152/fast preamble is never passed off as full source). Empty/comment-only/echoed outputs and encrypted runtime-function dumps are rejected.
- **Luraph v15.1 compat engine lane** (`vendor/aero/deobf/compat/luraph_v15_1/deob.py`): accepts ONLY rubric `main result: devirtualized output` + `gate 1: complete lift` with substantive, parseable code. Gate-2 failed-run runtime junk (`-- Luraph runtime function`, multi-MB dumps), trace-only results, and the known hybrid-build mis-lift that collapses to a single `print("literal")` (`print("blah blah")`) are rejected. Real checksum build → 687 B exact groundtruth-class lift; cf96 → 806 B gate-1 lift; terrorlua v15.1 → 372 B gate-1 lift; v15.1-real falls through to the labelled logger partial.
- **Fulcrum Python fallback** (`src/fulcrum.js` → `vendor/aero/fulcrum/fulcrum_cli.py`): the MEGA static engine still runs first; on a miss (or absent vendor/mega) the Aero engine runs banner-gated with absolute paths and delivers an honest PARTIAL candidate (`sourceRecovered:false`, `equivalenceVerified:false`) with scalar folding.
- **Offline & platform guards**: all Aero/lord/luraph-v15 Python `find_luau()` download fallbacks exit with an instructive offline error when `BYPASSX_DEOBF_NO_NETWORK`/`NO_NETWORK`/`LUCID_OFFLINE` is set; wrappers (`vendor/aero_bridge.py`, `vendor/{voltdeob,luaq,ironbrew1}/deobf.py`) speak stdin/stdout through `spawnHardened`; `src/native-paths.js` resolves `.exe` first on win32 and did not need to change the security model (scrubbed env, wall-clock kill, temp dirs).
- **Detection**: added **Voltfuscator** (banner/name/links) and **LuaQ / Luwave** (`Luaq Obfuscator vX` banner, `obfuscator.cfd`, `[LUAQ` marker) — 46 weighted services. `src/detect.js` service table only; the 16-command catalog is unchanged.
- **v14.8 / headerless 14.x bounded lift**: the lord adapter forces `--devirt-rounds 1` for v14.8 or headerless v14 sources when no version was detected, turning a 200+ s multi-round attempt on the 946 KB barrage-loader groundtruth into a ~12–16 s honestly-labelled partial lift. `src/luraph-lord.js` now finds the run's `<stem>.v15-report.json`, sets `meta.partial` from `recovery_status: "partial"` (or the `-- PARTIAL RECOVERY` header), and builds a `meta.partialNote` (functions lifted / unlifted blocks / unresolved constant requests / runtime stop reason); `src/pipeline.js` forwards that `partialNote` so Discord replies label the result instead of presenting it as full source. Generator guards in `vendor/luraph-lord` (`codegen.py` return-list/assignment split limits, `variables.py` 200-parameter cap + vararg renumbering) keep dense lifts inside Luau limits.
- **Windows test portability**: dynamic `import(path.join(...))` in 8 suites now uses `pathToFileURL(...).href`; new `test/aero-lanes.js` suite (8 checks: helper gates, engine presence, lphx full vs labelled partial, compat gate-1 accept, single-print mis-lift reject, gate-2 6a35 reject, Fulcrum partial fallback). `.gitignore` now ignores `.lphxcache/` (lphx extraction cache) and `vendor/**/*.exe` / `vendor/bin/` stay ignored. `src/harvest.js` resolves the worker/lift-worker URLs with `fileURLToPath` so harvest workers spawn on Windows.
- **Probed this round (Windows, offline)**: v14.7 → lord 1.6 KB lift; v14.8 barrage-loader groundtruth → lord 1-round partial lift (76 KB, 129 functions, all 4 probes present, header `-- PARTIAL RECOVERY`, report `recovery_status: partial`, parses verified); v14.9 → lord exact `print("Hi luraph 14.9")`; v15.0 → lphx full 548 B; v15.1 checksum → compat 687 B gate 1; cf96 → compat 806 B gate 1; v15.1-real → compat mis-lift rejected, lord trivial print rejected, lphx 188 B partial labelled truncated; 6a35 → compat gate-2 rejected, fallback labelled partial; lur152/message8 → lord misses, labelled logger partial; closure-maker → lphx full `print("hello")`. Known host-env failures remain `dashboard.js` (Linux `/bin/bash`), `links.js` (live fetch), `layers.js` e2e (Rust engine binary absent on Windows; prepare-engine is Linux-only), `container-upgrades.js` (native Lua 5.3/5.4/LuaJIT binaries not staged on Windows), and `envlog-runtime.js` e2e (no Windows `bin/luau-envlog`).
- Battery suite count: **39** (`test/aero-lanes.js` added).

## What's new in v2.42.0 (the v15.2 dedicated engine — no static peel)

- **Vendored Luraph v15.2 full pipeline** (`vendor/luraph152/`, from the user-supplied backend archive): unpack → version-marker + wrapper fingerprint → the payload VM's dispatch trees are specialized per opcode and INSTRUMENTED (`vm.py`) → the instrumented build runs inside **`luau-envlog`** under the 817 KB fake Roblox environment (`model.luau`, incl. Path2D/Path2DControlPoint emulation so the 15.2 antitamper runs) → every instruction, constant decode and edge is recorded → the trace is lifted (`ir/flow/recovery`) and re-emitted as real source (`emit.py`) → the recovered source is **re-executed and must reproduce the original's print arguments and return values exactly** (`trace-match`), otherwise the run reports incomplete. The pipeline engages FIRST for `Luraph Obfuscator v15.2` samples (`src/luraph152-ext.js`), before the generic v15 ext engine. **No static peel: the engine's `--static` mode is never invoked** — the trace is the recovery (policy enforced by `test/luraph152.js`).
- **Fully static Linux `luau-envlog` host** (Luau 0.739 + writable-vector patch + the 8-native `__envlog_*` host bridge, `-static` linked): runs on any x86-64 Linux regardless of glibc — built from `scripts/envlog-host/` (recipe patched for static linking on all platforms); the archive's standalone bridge source (`luau-envlog.cpp`) is vendored alongside with the documented adaptation path.
- **Shipped portable CPython** (`vendor/python/`, python-build-standalone 3.12.16, trimmed + stripped): `findPython()` prefers it first, so hosts with no system python3 (Pterodactyl node images) run the pipeline. LuaJIT-target builds would need `lupa` (not shipped) — refused honestly.
- **The 15.2 Path2D antitamper reconstruction adopted** (user-supplied 1:1 rebuild, schema 2): new catalog vector `luraph152-path2d-antitamper`; the static neutralizer stubs the module's gate functions (capture/verify/verifyAll/captureAll/compare/checkIntegrity — a pure integrity gate, same defuse class as LPH_PRECHECK); the generic jail answers capture()-shaped probes with shape-correct **UDim2/Vector2/Path2D/Instance lifecycle/task surfaces + a real `typeof`** (task.spawn/defer/delay now return real finished threads; UDim2.fromOffset/fromScale are production-shaped — leaked detection 12's contract upgraded from trip to pass). The reconstruction's own integrity self-checks pass on the bot Luau host (`checkIntegrity()` → `(true, fingerprint)`).
- Floor: the real lur152 v15.2 fixture lifts to a 7-line exact source (trace-match); message8 recovers a large candidate but the engine's own equivalence gate reports incomplete (honest miss → falls through); terrorlua-big fetches a remote payload — the offline host refuses HTTP (existing routes with HttpGet injection still cover it). Battery suite count: **38**.

## What's new in v2.41.0 (parked intel round — envlog runtime + fingerprint vectors)

- **The archive's Environment Logger runtime is ported and live** (`src/envlog/`): the MEGA bot's 34-module Luau Roblox simulation (datatypes, instances, services, reflection, spatial, unicode, font metrics, world/path2d, filesystem, executor codecs) bundles both profiles (legacy 19-module / premium 29-module) and runs guest scripts under a new **`bin/luau-envlog`** binary — Luau 0.739 + the archive's host-bridge natives (`__envlog_setfenv`/`__envlog_flush`/…) + the vector-metatable patch. The `\x1e`-prefixed record stream (chunked trace-capture reassembly included) is parsed by the hardened runner; 8 real fixtures from the archive's gemini-behavior-1000 corpus run to their verdicts inside the battery. The premium host binary rebuild needs the archive's `artifacts/` snapshot (absent from the extract) — premium runs are refused with that exact reason, never faked.
- **Luraph fingerprint vectors: the missing extractor is built** (`src/luraph-fingerprint.js` + `assets/luraph-fingerprints.json`). 42 deterministic content dims (header markers, literal densities, identifier shape, VM-dispatch geometry, wire-format magics, opcode-decoder arithmetic profile) over 10 real labeled samples spanning 8 versions (v14 → v15.2). Signature-store classification (per-version best-sample cosine on z-scored vectors, threshold + runner-up-margin gating): 10/10 leave-one-out hit, cross-family impostors (IronBrew / Junkie / 25ms / LuaArmor) all stay below the confident threshold. Bannerless/reskinned Luraph builds now get a version guess from content alone.
- **`scripts/build-native.mjs` restored** (it was referenced by `npm postinstall` but never committed — a fresh clone could not even install): provisions `bin/luau` + `bin/luau-ast` (lord build), `bin/luau-envlog` (host-bridge build), and Lua 5.3.6 / 5.4.7 / LuaJIT 2.1 from upstream source, with run-probes per artifact and a `BYPASSX_SKIP_NATIVE=1` escape hatch. Fresh-clone batteries go green without manual steps.
- Battery now **37 suites** (envlog-runtime + luraph-fingerprint joined).

## What's new in v2.40.0 (MEGA archive harvest)

- **Ground-truth equivalence floor spans the full lord-engine range.** Real Luraph builds WITH their known sources (mined from the archive): v14.7 RPG generator, v14.8 barrage loader, v14.9 one-liner, v15.1 checksum-gated build (with a recorded constant-fidelity gap — probed on what the lift verifiably recovers) + a v15.2 real-lift floor (440 KB terrorlua build → 105 KB readable source). The archive's orphaned `lur152.expected` (ADittoKey) was proven unpairable against every kept v15.2 build and rejected — no false ground truth.
- **Centurion 26.2 engine vendored and live** (`vendor/mega`): banner-gate → bounded bootstrap interpreter → prototype tree + instruction columns + captured buffers VM-IR dump. Proven on the archive's byte-exact sample (39 prototypes / 6,966 instruction slots / ~70M modeled operations in ~10 s) — honest partial, never fake source.
- **Fulcrum static engine vendored and live**: SSA normalize → payload-envelope peel → bounded static evaluation → CFG structuring → beautified Luau candidate with honest PARTIAL headers.
- **5 new detection families** with signatures lifted from the archive's own engine modules and verified against real samples: Centurion, Fulcrum, SnowVeil (v1→v3.9 version lift), Obscura, Pipiskafuscator (PF14.x).
- **22 reference docs preserved** under `docs/mega-archive/` (Centurion route, Fulcrum static/dynamic design, SnowVeil authenticated recovery, LPH logger methodology, envlog validation corpus, module maps).

## What's new in v2.39.0

- **Luraph lord engine (14.1–15.2) is the primary Luraph route.** The protected build runs offline in a fake Roblox environment inside a real Luau VM (built from source with `--narrow-cstack` — Luraph measures stack depths); the VM's functions are captured at runtime and the symbolic-interpreter lifter raises them to readable Luau. This finally spans the old 14.1–14.5 gap. Trace-vs-lift discrimination is by header shape, and the lift is verified before delivery.
- **Native runtimes built from source**: Lua 5.3.6 + Lua 5.4.7 + LuaJIT 2.1 (gcc/make at install) alongside the Luau VM — the 64-bit jail and deep verify now run on real interpreters instead of sandbox-only binaries.
- **Third verify grammar**: a native Luau gate (`luau-ast`) joins fengari + the Luau shim, so Luau-native lifts (continue / if-expressions / types) verify natively and failures report the exact Luau error position.
- **Ground-truth floors**: a real Luraph v14.7 build ("MINI RPG WORLD GENERATOR") with known source, plus a 35-family / 1,456-sample corpus floor, are permanent regression tests — the engine must carry the original program's distinctive literals, not just produce output.
- **Infra rebuilt, 31/31 suites green**: 20 modules (config/logger/db/dashboard/keepalive/owner-guard, anti-tamper evidence + self-guard, Discord egress with gateway 1015-bypass, picker sessions, notable-URL classifier, secret redaction, native runtime bridges, rebuilt `.get` command, and more).

## Supported services

### ⬤ Full recovery (devirtualized / unpacked)

| Service | Versions | Notes |
| --- | --- | --- |
| **Luraph** | v11 → **v15.2** (latest) | **v14.1–v15.2: lord engine (primary route)** — offline Luau VM capture + symbolic lift, covering the 14.1–14.5 gap the wire toolkit never spanned; **v2.43.0: Aero Luraph-Logger V2 full-devirt lane + v15.1 compat gate-1 complete-lift lane** (fast partial traces are labelled partial, never full source); **v11–v13.x: wire-toolkit** (quoted-carrier, BE ascii85, per-build constant-pool decryption); v15 odSQ path; jailed-VM constant-pool replay as fallback |
| **MoonSec** | V1 / V2 / V3 | static-key builds fully; **v1.6: the V2/V3 escrow dispatcher now runs end-to-end inside the jailed VM** (Luau shim: compound assigns + if-expressions, `math.ldexp`/`frexp`, full Luau bit32, exploit-probe globals read nil) — the newest anti-dump builds still poison their pool |
| **IronBrew** | 1 (Aztup Brew) & 2 | IronBrew2 = full devirt |
| **Prometheus** | latest, incl. **VMify** | AST + VM pipeline |
| **Hercules** | V2.x (latest) | full devirt |
| **obfuscator.io** | v4.x latest | webcrack: string-array (Base64/RC4), self-defending, control-flow, bundlers |
| **pyArmor** | v6 / v7 / v8 / **v9-pro** | static unpack → reconstructed `.pyc` → decompile; zip the obfuscator output (script + `pyarmor_runtime_*`) for v8/v9 |
| **UPX** | 3.x–5.x | packer chains via engine auto; unpacked binary returns as a Discord attachment |
| luau bytecode, SLua, WeAreDevs, PSU | latest | engine families |

### ◐ Partial recovery / best-effort (detected + attempted)

| Service | Versions | Status |
| --- | --- | --- |
| **MoonVeil** | v1.x → 2.0.26 (latest) | detected with version; current builds are full-VM — honest wall |
| **Centurion** | 26.2 | **v2.40.0: vendored VM-IR unpacker live** (vendor/mega) — bounded bootstrap interpretation, prototype tree + instruction columns + captured buffers; honest partial (never fake source) |
| **Fulcrum** | current (banner builds) | **v2.40.0: vendored MEGA static engine live** — SSA + payload-envelope peel + bounded evaluation + CFG structuring → readable Luau candidate; **v2.43.0:** Aero Python Fulcrum fallback (`vendor/aero/fulcrum/`) when the MEGA engine misses — honest PARTIAL candidate |
| **Voltfuscator** | v7.5–v7.7 | detected (banner/name/links); `vendor/voltdeob` adapter wired through the hardened stdin/stdout bridge (offline) |
| **LuaQ / Luwave** | LuaQ 2.5–2.8.x | detected (`Luaq Obfuscator` banner, `obfuscator.cfd`, `[LUAQ` marker); `vendor/luaq` adapter wired through the hardened stdin/stdout bridge (offline) |
| **SnowVeil** | v1.x → v3.9 | detected with version lift (banner + SVBG framing constant) |
| **Obscura** | current | detected (antitamper VM builds) |
| **Pipiskafuscator** | PF14.x | detected with version (authenticated coroutine register VM) |
| **77fuscator** | v0.4.7 → 0.6.1 (latest) | detected with version; auto pipeline + dynamic harvest recover constants and code for tested 0.6.x builds |
| **Xhider** | latest | detected; MoonSec-style VM |
| **GoofyScator** | current (polymorphic VM) | detected; anti-tamper + proxy-locals |
| **Ironveil** | latest | detected |
| **25ms** | branded builds | detected; routes into VM peelers |
| IronBrew 3, Synapse Xen, wYnFuscate, Boronide, DarkSec, luaobfuscator.com, PSU, generic JS/packers | latest | detected + attempted |

*The bot never pretends: if a build keeps its keys at runtime, you get a clear explanation, not fake output.*

## Commands

| Prefix | Slash | What it does |
| --- | --- | --- |
| `.deobf` | `/deobf file:` `/deobf link:` | Detect + deobfuscate an attached file or linked file → Pastefy link (+ inline preview for small outputs) |
| `.obf [v1\|v2\|v2.1]` | `/obf file:` `/obf link:` `/obf version:` | **Xfuscator** — our own obfuscator: XOR-stream packer with per-byte keys, junk-byte interleave (v2.1) and integrity MAC |
| `.detect` | `/detect file:` `/detect link:` | Detection report only: confidence bar, evidence, runner-up candidates |
| `.beautify` | `/beautify file:` `/beautify link:` | Reformat messy/minified code — no deobfuscation |
| `.strings` | `/strings file:` `/strings link:` | Extract the string table — quick recon of what the file hides |
| `.paste` | `/paste file:` `/paste text:` | Upload any text/file to Pastefy (large content auto-split into parts) |
| `.stats` | `/stats` | Jobs served, success rate, uptime, engine build, database status |
| `.history` | `/history` | Your last deobfuscation jobs (requires the database) |
| `.families` | `/families` | Full support table with version ranges and recovery tiers |
| `.help` | `/help` | Overview |
| `.ping` | `/ping` | Latency |
| `.invite` | `/invite` | Add the bot to your server |

**Owner-only** (locked to `OWNER_ID`, default `1134757298733064203` — hidden from `.help` on purpose; run `.owner` for the live control panel):

| Prefix | Slash | What it does |
| --- | --- | --- |
| `.eval` | `/eval code:` | Evaluate JavaScript in a jailed sandbox running in a **secret-free child process** (no require/process/network, 5 s vm cap, 12 s hard kill) |
| `.exec` | `/exec command:` | Host shell (bash, 90 s default, long output auto-pasted) |
| `.restart` / `.shutdown` | same | Restart / stop the service (Render reboots it) |
| `.db` | `/db sql:` | Raw SQL on the Neon database, or `.db status` |
| `.blacklist` | `/blacklist action:` | Block abusive users/servers everywhere (stored in the DB) |
| `.setprefix` | `/setprefix prefix:` | Set the per-server command prefix (1-8 chars, default `.`; `reset` restores it) — owner-only |
| `.broadcast` | `/broadcast message:` | Message every server (skips blacklisted ones) |
| `.dm` | `/dm user_id: text:` | Direct-message any user |
| `.activity` | `/activity type: text:` | Change presence (playing/listening/watching/competing/clear) |
| `.env` | `/env` | Which environment variables are set — values always masked |
| `.owner` | `/owner` | Control panel: all owner commands + protection-layer status; `/owner audit` for the audit trail |
| `.servers` / `.leave` | same | List servers / leave one |
| `.setstatus` | `/setstatus text:` | Change the bot presence |
| `.logs` | `/logs count:` | Tail the in-process log ring buffer |

### Owner protection — 5 layers on every dangerous command

Dangerous commands (`eval`, `exec`, `restart`, `shutdown`, `db`, `broadcast`,
`dm`, `leave`) pass through `src/owner-guard.js` before anything runs:

1. **L1 identity** — exact user-id match against `OWNER_ID`. No roles, no
   permissions, no server-admin shortcuts, no prefix/suffix spoofing.
2. **L2 PIN** — set `OWNER_PIN` and dangerous commands additionally need it
   (prefix: first argument · slash: the `pin` option). Three wrong tries lock
   the sender out for 15 minutes.
3. **L3 confirm** — the command posts a single-use **⚠ Confirm** danger
   button (30 s expiry). Only the owner's click counts; anyone else who taps
   it is told off and the gate stays armed. Confirming executes; the buttons
   are then swapped for a ✅ Confirmed / 🚫 Cancelled verdict line.
4. **L4 rate limit** — one dangerous op at a time, 10 s cooldown, max 12 per
   hour (`DANGER_COOLDOWN_S`, `DANGER_MAX_PER_HOUR`, `CONFIRM_TIMEOUT_S`).
5. **L5 audit** — every attempt, allowed **or** denied (and which layer fired),
   lands in the `owner_audit` table + the log ring; denial attempts DM the
   owner instantly.

Layer 0: owner commands are never listed in public help.

### RCE hardening — why the bot cannot be exploited into running code

- The deobf engine is **static analysis only** — samples are never executed.
- Engine/child spawns go through `spawnHardened`: env **allowlist** (all
  tokens/secrets stripped — `DISCORD_TOKEN`, `PASTEFY_TOKEN`, `GITHUB_TOKEN`,
  `DATABASE_URL` never reach a child), isolated 0700 tmpdir, no-network env,
  hard SIGKILL timeout, output caps, parent-death kill.
- `.eval` adds two more walls: an **empty-host-object vm sandbox** (no
  constructor chains to climb) inside a **disposable child process** — even a
  hypothetical vm escape finds an empty environment with zero secrets.
- Link fetching is SSRF-hardened (per-hop DNS checks, metadata IPs blocked,
  https upgrade, scheme allowlist, size caps).
- The web server serves only static `/health` + `/ping` + a status page — no
  dynamic input, hardened timeouts, 400 on malformed requests.
- Blacklisted users/servers are refused every public command before dispatch.

### Owner dashboard — one secret URL (v1.5.0, redesigned v2.3.0)

The bot serves a full control panel at **`/dash/<DASHBOARD_TOKEN>`** — the URL
itself is the credential:

- `DASHBOARD_TOKEN` is a long random string. Set it in the Render dashboard
  (recommended, stable across deploys) or leave it unset and the bot generates
  a 192-bit token at boot, prints it **once** in the private Render log
  (`dashboard: ready — private URL path`) and stores it in `var/dash-token`.
  Since v2.3.0 the token is **mirrored into the database** (`dashboard_state`
  table), so the saved URL keeps working across Render redeploys even though
  the container filesystem is ephemeral.
- **It is never leaked:** no link, ping, or mention anywhere in Discord
  messages, the status page, `/health`, robots.txt (which blocks everything),
  the README, or the repo. Wrong guesses return an identical 404, are
  timing-safe-compared, brute-force-blocked per IP (8 tries → 15 min), sent
  `noindex`/`no-store`/`DENY`-framing headers, and never cached. Since v2.3.0
  a **correct token is lockout-immune** — presenting the right URL always
  gets in and clears that IP's lockout (the owner can never lock themselves
  out), and the **Reset rate limits** tool clears cooldowns, API buckets and
  lockouts on demand.

What's on it (v2.3.0 mission-control UI — sidebar layout, 7 tabs, 25+ tools,
no external assets, mobile responsive):

- **Overview** — bot/engine/database/gateway/host status cards, jobs this
  boot, all-time DB counters, memory + load, guild totals, protection status.
- **Power tools** — a shared code input (paste or URL, optional family hint)
  feeding the analyzers, plus 14 tool cards: **deobfuscate** (full pipeline
  from the browser), **detect**, **beautify**, **extract strings**, jailed
  **eval**, **host shell**, **broadcast**, **DM user**, **set presence**,
  **ID lookup** (guild/user/channel + blacklist state), **invite generator**,
  **engine rebuild**, **reset rate limits**, **restart/shutdown** (two-step
  confirm). Every output has copy + download.
- **Guilds** — every server with **name, member count, id, join date, icon**
  and full per-guild control: disable the bot there entirely, turn `deobf`
  or `detect` on/off, set a **custom prefix** per server, send a message to
  any channel, leave the server (all enforced at dispatch, owner bypasses).
- **Database** — raw Neon **SQL runner** with `status` shortcut, **JSON
  backup** download (all tables), **recent jobs** history viewer, and the
  **blacklist** manager.
- **Logs** — live tail of the in-process log ring with optional 5s auto-refresh.
- **Audit** — every owner action from Discord **and** the dashboard.
- **Bot commands** — the full command registry with owner/danger chips.

Every dashboard mutation lands in the `owner_audit` table as
`user_id = dashboard`. The served client script is parse-checked by
`test/dashboard.js` (the v2.0 dashboard shipped a dead script — that class of
breakage can't pass CI again).

### Database — Neon Postgres (free tier)

The bot works fully without a database; set **`DATABASE_URL`** (Neon
connection string, e.g. `postgresql://…@ep-…-pooler…neon.tech/neondb?sslmode=require`)
to unlock persistence. The schema bootstraps itself on first boot:

- `deobf_history` — every deobf/detect job → `.history`, `.stats` all-time counters
- `owner_audit` — the 5-layer audit trail → `.owner audit`
- `blacklist` — global user/server blocks, enforced at dispatch (30 s cache)
- `guild_settings` — **per-guild controls from the dashboard** (60 s cache)
- `bot_stats` — all-time success counters

**Free-tier overload protection** (the DB must never be the bottleneck):
max 2 concurrent queries with a bounded 16-deep queue (overflow fails soft),
a **circuit breaker** (5 consecutive failures → 5-minute cool-down where all
calls return instantly without touching Neon), **coalesced stat writes**
(buffered in memory, one batched UPSERT every 30 s), and short-TTL caches on
every read path (blacklist 30 s, guild settings 60 s, dashboard state 15 s).
If Neon is unreachable the bot logs a warning and keeps working — every DB
failure is isolated. `npm i` pulls `pg` automatically.

`.deobf` accepts the file attached to your message **or** as a reply to a message containing one. It also accepts **links** — paste any of these after the command:

- `pastefy.app/<id>` — Pastefy pastes (fetched via the API)
- `github.com/u/r/blob/…` / `/raw/…` — GitHub files (private repos work when the server has `GITHUB_TOKEN`)
- `gist.github.com/u/<id>` — gists (first file)
- `pastebin.com/<id>` — Pastebin (rewritten to `/raw/`)
- `discord.com/channels/…/<message>` — Discord message links: I read the message's first attachment (or its text)
- any direct URL to the raw obfuscated file

Every redirect hop is DNS-checked and private/reserved/metadata addresses (127/8, 10/8, 169.254/16 including cloud metadata, …) are blocked — the link fetcher is SSRF-hardened like the rest of the pipeline. Size limit 10 MB (configurable). Results arrive as a Components V2 card with **paste + raw buttons**, an inline preview, and the recovered file attached.

### Accuracy: verified output, not promises

Every recovered file is **parsed before delivery** — Lua through a real Lua
grammar check (jailed fengari compile, Luau retried via a syntax shim) and
JavaScript through a V8 parse. When the engine returns several candidates the
pipeline **promotes the first one that actually parses**, and the success card
shows the honest result:

- `Verified: ✓ Lua syntax OK` — the delivered code parses cleanly
- `Verified: ⚠ syntax check failed — …` — rare; the best available output is still delivered, honestly labeled
- `Verified: ○ binary output — no source parser` — unpacked binaries

Large recovered files no longer fail to paste: the Pastefy client now splits
content into **multi-part pastes** (the old single-request path hit Pastefy's
~1.1 MB request limit and returned 413 — that was the "failed to paste" bug).
Chunking budgets the JSON-escaped size, splits on line boundaries, and every
part is verified fetchable.

## Quick start (self-host)

```bash
git clone https://github.com/LegendXD221/Lucid-Deobf-Bot
cd Lucid-Deobf-Bot
npm install
cp .env.example .env   # fill in DISCORD_TOKEN + CLIENT_ID
npm start
```

1. Create an application at the [Discord Developer Portal](https://discord.com/developers/applications) → **Bot** → Reset Token → copy into `.env`.
2. **Enable `MESSAGE CONTENT INTENT`** on the same page (required for prefix commands).
3. Copy the **Application ID** into `CLIENT_ID` (slash commands self-register on boot; set `GUILD_ID` for instant guild-only registration while developing).
4. `npm start` downloads the deobf engine once (~50 MB) from the GitHub release, then connects.

Local testing without Discord:

```bash
npm run prepare-engine                 # fetch the engine
node test/run.js path/to/obfuscated.lua        # detect + deobf + paste
node test/run.js --detect-only file.lua        # detection report only
node test/links.js                             # link support: unit + live fetch tests
node test/e2e-links.js                         # link → deobf end-to-end (needs engine)
```

## Deploy on a VPS (pm2, 24/7)

Reference deployment (Ubuntu 22.04+/Debian 12+, node ≥ 22 from apt):

```bash
apt-get install -y nodejs npm git ca-certificates cron
git clone https://github.com/LegendXD221/Lucid-Deobf-Bot.git /opt/lucid-deobf
cd /opt/lucid-deobf && npm ci --omit=dev && node bin/prepare-engine.js
cp .env.example .env && nano .env      # DISCORD_TOKEN + CLIENT_ID (+ DATABASE_URL optional)
npm i -g pm2
pm2 start src/index.js --name lucid-deobf --time --max-memory-restart 900M
pm2 save && (crontab -l; echo '@reboot pm2 resurrect') | crontab -
```

The keep-alive HTTP server listens on `PORT` (default 3000) and answers `/health`; the self-ping layer is Render-specific and disables itself when `PUBLIC_URL` is unset.

## Deploy on Render (free tier, 24/7)

This repo ships a [Blueprint](render.yaml): **Render → New → Blueprint** → pick the repo → fill `DISCORD_TOKEN` / `CLIENT_ID` / `PUBLIC_URL` → deploy. It runs as a **free web service** (`node bin/prepare-engine.js && node src/index.js`) whose keep-alive HTTP server answers Render health checks.

Render free services sleep after 15 idle minutes — three layers prevent that:

1. **Self-ping** — every 9 min the service hits its own `PUBLIC_URL/health` through the public load balancer (localhost pings don't count for Render's idle timer).
2. **GitHub Actions** — [.github/workflows/keepalive.yml](.github/workflows/keepalive.yml) pings `/health` every 10 min (set the repo secret `KEEPALIVE_URL` to your service URL).
3. **/health** — live status JSON (discord state, engine version, job counters) also rendered as a human status page at `/`.

## Configuration

| Env | Default | Meaning |
| --- | --- | --- |
| `DISCORD_TOKEN` | — | **required** bot token |
| `CLIENT_ID` | — | **required for slash/invite** application id |
| `GUILD_ID` | — | instant slash registration to one guild (dev) |
| `PREFIX` | `.` | prefix-command prefix (per-server override via `.setprefix`, bot owner only) |
| `PASTEFY_TOKEN` | anonymous | Pastefy API key (free at pastefy.app/apikeys) |
| `PASTEFY_EXPIRE_DAYS` | `30` | paste expiry (0 = never) |
| `ENGINE_URL` | release asset | engine `.gz` download URL |
| `ENGINE_PATH` | — | use a local engine binary instead |
| `MAX_UPLOAD_MB` | `10` | attachment cap |
| `ENGINE_TIMEOUT_S` | `180` | per-run wall clock |

## How detection works

Every service carries weighted byte-level indicators (version headers, VM macros, runtime markers, identifier floods, binary magics) scanned over the first 256 KB + last 64 KB. Scores blend absolute evidence strength with the gap to the runner-up, so a version-header hit reads 90–99% while a lone heuristic stays 35–60%. Version strings are extracted straight from headers (`Luraph Obfuscator v15.1`, `MoonVeil 2.0.26`, `77fuscator 0.6.1`, …). Calibrated against the public [terrorlua/obfuscator-samples](https://github.com/terrorlua/obfuscator-samples) corpus (Luraph v1→v15.2, MoonVeil, 77fuscator, MoonSec, IronBrew 1/2/3, PSU, Boronide, Hercules, Prometheus, SynapseXen, wYnFuscate).

## Architecture

```
Discord (discord.js v14, Components V2 UI)
  ├── prefix + slash command layer          src/commands, src/index.js
  ├── V2 reply builders                     src/replies.js     (containers, sections, buttons, file cards)
  ├── detection  (weighted signatures)      src/detect.js
  ├── pipeline   (routing + retries)        src/pipeline.js
  │     ├── Rust engine bridge              src/engine.js      (lua peel / auto / pyarmor / py decompile)
  │     ├── Luraph lord engine (primary)    src/luraph-lord.js (offline Luau VM capture + symbolic lift, v14.1–v15.2)
  │     ├── webcrack worker (isolated)      src/webcrack-worker.js (obfuscator.io, JS)
  │     ├── dynamic constant harvest        src/harvest.js + src/harvester-worker.js (jailed fengari VM)
  │     ├── Luau → Lua shim                 src/luau-shim.js   (compound-assign rewrite)
  │     └── post-process (pure output)      src/postprocess.js
  ├── Pastefy delivery                      src/pastefy.js
  ├── keep-alive HTTP server                src/keepalive.js   (/health, status page, self-ping)
  └── hardening                             src/security.js    (env scrub, tmpdir, timeouts, SIGKILL)
```

The engine binary is fetched at boot from the repo's GitHub Release — no Rust toolchain needed to run the bot.

## Credits & prior art

Built standing on excellent open-source work:

- [webcrack](https://github.com/j4k0xb/webcrack) — the obfuscator.io killer
- [Svenskithesource/PyArmor-Unpacker](https://github.com/Svenskithesource/PyArmor-Unpacker) & [Lil-House/Pyarmor-Static-Unpack-1shot](https://github.com/Lil-House/Pyarmor-Static-Unpack-1shot) — pyArmor research
- [PhoenixZeng/LuraphDeobfuscator](https://github.com/PhoenixZeng/LuraphDeobfuscator), [Lethal-Luka/IronbrewDeobfuscator](https://github.com/Lethal-Luka/IronbrewDeobfuscator), [ben-sb/obfuscator-io-deobfuscator](https://github.com/ben-sb/obfuscator-io-deobfuscator), [BlackCatOfficialytb/xhider-deobfuscator](https://github.com/BlackCatOfficialytb/xhider-deobfuscator) — technique references
- [LordLarpcorrupt/Luraph-14.x-15.2-deobfuscator](https://github.com/LordLarpcorrupt/Luraph-14.x-15.2-deobfuscator) — the lord engine vendored at `vendor/luraph-lord` (primary Luraph 14.x–15.2 route)
- [terrorlua/obfuscator-samples](https://github.com/terrorlua/obfuscator-samples) — labeled sample corpus used for calibration
- [upx/upx](https://github.com/upx/upx), [Pastefy](https://pastefy.app)

**What this bot adds over the OSS bots:** 27-service detection with confidence %, Luraph v11–v15.2 (wire toolkit + lord-engine VM capture/lift), a 64-crate static engine (Lua VMs + Python + packers in one), a jailed-VM dynamic constant harvester for escrow builds, pure-output policy, honest walls, Components V2 UX, dual prefix/slash commands, 24/7 free-tier keep-alive, and hardened sandboxing.

## License

MIT — see [LICENSE](LICENSE).
