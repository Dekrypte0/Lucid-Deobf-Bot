# .lph — detailed environment logging

`.lph` is the Luraph logger and `.luraph` remains a compatibility alias.
The old `.deobf` command is removed;
source-recovery libraries remain available to internal static routes.

## Input and output

- Attach `.lua`, `.luau` or `.txt`, paste/inline code, give a source URL, or reply
  to one message containing a source. Direct input wins over the reply.
- One progress message becomes the detailed report plus `.envlog.lua` attachment.
  Large logs are losslessly gzip-compressed, never shortened to the preview.
- A source URL is downloaded before execution. Luraph 15.2 commands allow a
  bounded HTTP session with `https://api.jnkie.com` through the Node broker.
  Other script-requested hosts remain offline; there is no live Roblox/Studio.
- Runtime/parser/launcher failures still produce a diagnostic attachment.
- Input sources are accepted up to 4 MiB; the ordinary logger and the detailed
  Luraph logger retain separate output quotas.
- Discord code fences must wrap the supplied source. Triple backticks inside
  encoded Lua strings are preserved instead of being treated as message markup.
- Recognized Luraph 15.2 inputs use a 240-second command deadline in both `.l`
  and `.lph`, covering at most four 50-second native attempts plus analysis.
  Luraph 15.1 is accepted by `.lph` through the same native offline logger;
  its ordinary `.l` and source-recovery routes remain unavailable.
  Generic `.l` inputs retain their 20-second deadline. Neither protected route
  prefetches script-requested HTTP content. For 15.2 commands, both routes use
  the native worker with the Junkie session available.
- `.l` and `.lph` accept a standalone source comment such as
  `--!placeid=123456789` (also `--! PlaceId = 123456789`). The simulated
  `game.PlaceId` uses that value. The report names the active spoof, and the
  canonical macro is retained as the first line of the `.envlog.lua` attachment.
- A script may have its own PlaceId allowlist. In that case, use one of the
  IDs the script accepts; spoofing an arbitrary ID does not bypass its other
  checks or remote authorization.

## What is observed

`src/lib/lph.js` invokes `tools/lph-next-worker.js` for Luraph 14.x, 15.1 and 15.2 and
`tools/lph-worker.py` for the legacy profiles. The legacy worker uses the shared
version-specific protected profiles and `--no-devirt --no-tidy --no-fold
--keep-preamble`.

The runtime records chronological global/property reads, calls/arguments,
write attempts/returns, emitted statements, modeled callback entry/results,
and `loadstring` compilation. Proxy IDs are stable within a run. Repeated real
events remain repeated. Each isolated replay has its own run and sequence ID;
the journals are not concatenated as if they were consecutive execution.

An event is flushed before control returns to the script. Final rendering is
not required to retain the journal. The raw stopping reason is flushed before
the recursive renderer runs, so a renderer crash does not overwrite it.
The native `LPH-T` journal escapes control, percent and non-ASCII bytes without
hex-doubling ordinary text. Readers also accept legacy `LPH` frames. Original
per-run streams remain intact; the bounded tuple index is optional and readers
merge it with those streams by run/sequence identity. The worker transports the
journal once in a gzip/base64 frame and reconstructs the selected-run record
view in the parent. The wire limit remains 32 MiB, with a separate 128 MiB
decompression bound.
Nested compiler input bytes are captured in per-run files and included as inert
hex in the delivered log. Capturing/compiling code does **not** prove it ran.
An offline source-recovery job can replay its parent within the existing
four-attempt limit to instrument newly decoded VM chunks. The parent supplies
the original arguments, environments and shared state; a saved compiler input
alone is not necessarily a standalone script. Failed discovery preserves the
preceding capture and its incomplete-coverage status. Once an HTTP session has
started, the job is never replayed for discovery or recovery.

Injected `__SPIN`, `__ENT`, `__PID`, `__PLAST`, `__SKIPP`, `__PF`, `__PA`, `__PK`
reads are instrumentation, not user activity; their count is kept separately.
Harness-installed `spawn/delay/wait` defaults do not become invented user calls.

For 14.x, 15.1 and 15.2, the offline Node worker uses `vendor/luraph-v15-next` and prefers the
`luau-envlog` native host. Host boundaries keep environment implementations off
the guest's Lua stack while preserving errors, multiple returns, coroutine yields
and caller identity. Ordinary standard-library calls use their original C
functions when no modeled proxy argument is present. VM stack limits are unchanged.
Internal budget escapes check the entire chain of suspended host callers before
yielding. A non-yieldable metamethod or standard-library callback retains the
original budget verdict instead of a spurious yield-boundary error.
`setfenv` is a native API boundary too: validation order, function/numeric
targets and zero-result thread-environment updates match the underlying Luau
API, while private runtime functions remain protected. Errors originating in
private API implementations use the guest call location. Guest callback errors,
including arbitrary strings resembling a runtime location, retain their identity.
`loadstring` and `table` methods use the same native boundary/stdlib fast paths.

With the native host, the first trace pass omits VM entry hooks; decoded chunks
receive only bounded spin watchdogs. A failed native pass may be retried with
diagnostic entry hooks, within the same four-attempt limit. A completed native
capture survives a failed discovery replay and is not replaced by entry-hook
fallback. Each job result identifies the native host and native trace pass.

The diagnostic path suppresses attributed bytecode-corrupting writes. If that
leaves the VM spinning, it can replay with the attributed integrity check returning `false`. Spinning
checks without a buffer write use live VM frames for attribution; these replays
carry a heuristic coverage warning. An earlier, longer capture survives a shorter
or failed replay. `selectedRun` identifies its matching configuration, status and
records; other attempts remain available as separate diagnostic journals.

Protected GUI fixture `samples/ewwfsad-obfuscated_2.lua` reaches creation of
`TestGui`, its frame, label and button, and `print("Script fertig")` through both
real `.l` and `.lph` command handlers. The command regression replaces Discord
transport only and checks the attached observations; an untriggered click handler
must not produce a `WalkSpeed = 200` assignment.

The bundled `samples/lur152.lua` installs a `print` replacement and actually calls
it with `"hooked :D"`. Native observation records this as a `hook-call`, without
running the original `print`. The separate golden file's `ADittoKey` assignment
and HTTP request are still not observed, and equivalence to that golden remains
unverified. A `finished` status describes runtime completion, not arbitrary
expected payload coverage. Script-requested HTTP content outside the Junkie
session is not fetched.
`hookfunction` arguments are logged as references without invoking them. Function
replacement is implemented for native closures created by the embedding boundary,
including `print` and `warn`. Existing aliases see the replacement; returned
originals and clones preserve their prior implementation, and `restorefunction`
removes the replacement. Hook callbacks run on the guest thread and retain nil
results, error identity and coroutine yields. Arbitrary unmanaged Lua/C closures
remain unsupported and produce an explicit partial-coverage warning. Hook-call
descriptions never invoke function arguments or guest formatting metamethods.
`newcclosure` uses an actual native continuation on the calling guest thread,
including a C caller frame and nil-preserving yield/resume. These managed C
wrappers also support clone, chained hooks and restore.

The supplied 15.1 input `4e142da92ee28b90e6a7ebee30a8c82cf69f6d92e33294649605cf94a623c3da.lua`
used route `luraph_v15_next-lph` and produced `partial-trace` with 1,370 journal
events. Its reached Junkie precheck had no offline response; metrics are retained in
`logs/lph15-1-new-file.json`, without retaining the temporary source or worker files.
`npm run test:lph15-real` verifies the original input's SHA-256, the isolated library
route and the real `.lph` handler with mocked attachment/Discord transport. It checks
the partial report, the single output attachment and removal of temporary source
and runtime files after each execution. Set `LPH15_INPUT` to another location of
this exact input; the test skips when the input is absent and fails on a different hash.

The offline environment keeps a per-run virtual filesystem: writes, appends,
folder creation, listing and deletion affect subsequent reads without accessing
the host filesystem. `GuiService:GetGuiInset()` returns two concrete `Vector2`
values for the chrome-free offline viewport. Deprecated signal aliases
`connect`, `wait` and `disconnect` use the same subscriptions and suspension
logic as their canonical methods. `FontFace` validates the `Font` datatype
separately from the `Font` enum property.
RunService flag methods validate their receiver, including calls made through
`pcall`; an invalid receiver raises the same colon-call error as the live client.

Finite repeated waits are not classified as infinite loops from their rendered
statements. Main-thread waits run deferred work whose modeled deadline has
arrived, so a spawned task can finish a wait and release a joining main thread.
Deferred callbacks with the same deadline keep registration order, cancelled
threads stay cancelled, and future timers do not run before their deadline.
This is modeled scheduling; exhausted general runtime budgets remain explicit.
Repeated spawns of the same function execute each invocation, and a nested spawn
cannot replace the outer call's returned thread. An arbitrary main-thread yield
is reported as suspended/partial and is not automatically resumed. A caught
budget error cannot turn an exhausted run into a finished capture.
The multi, 14.x and archive runtimes also use general budgets rather than wait
counts or repetition guesses. The `.lph1` cache applies the same removal through
`tools/lph1-patches.py`; the pinned 15.1 import stays byte-for-byte unchanged.
The offline Windows process launcher keeps its 60-second ceiling. An explicit
`runtimeBudgetMs` above 45,000 ms is rejected before launch, reserving the existing
15-second shutdown allowance rather than failing with `invalid job limit`.

## Junkie HTTP sessions

Both `.l` and `.lph` enable this session for recognized Luraph 15.2 inputs.
Library callers opt in with `{ junkieHttp: true }`; omitting it retains offline
execution. The script must supply its own valid authorization inputs, including
`SCRIPT_KEY` where required. The logger does not generate keys or change server
decisions.

Request attempts are recorded before body validation, so an invalid or unset
`SCRIPT_KEY` does not remove the Junkie URL from the delivered Lua log. Invalid
body types raise an explicit error before any network request is sent.

`request`, `http_request` and their executor aliases send the original method,
body bytes and end-to-end headers to the exact HTTPS origin `api.jnkie.com`.
Hop-by-hop headers and caller-supplied content lengths are removed. DNS answers
are checked and pinned by the existing safe transport. Redirects are returned
to the script without following them. Responses preserve body bytes, headers,
status and `Success` (true only for 2xx), including 401/403 responses.

The same VM coroutine resumes after each response; requests do not trigger an
offline replay. Once any live request has been attempted, discovery/diagnostic
replays stop to avoid repeating server-side changes. Cookies are scoped to this
analysis and their paths, and discarded on completion. Limits are 16 requests,
8 seconds per request, 1 MiB per request body and 4 MiB of aggregate response
bodies, within the existing VM/command deadline. Session metadata exposes only
request/failure counts and response byte totals. HTTP response events record
the URL, status and byte count. Temporary response modules are removed after
the runtime exits. An explicitly retained artifact directory can still contain
source and observed calls supplied by the script.

Other hosts retain `HTTP response unavailable (offline)`. HTTP calls from a
non-yieldable context or a separate task/coroutine fail explicitly before
sending a request; this bridge resumes the main script coroutine. Unsupported
runtime/game dependencies still make coverage partial; a successful HTTP status
does not establish full payload coverage.

Validation: `npm run test:junkie-http` uses synthetic scripts and a mocked HTTP
transport. It verifies continued execution in the same coroutine, cookies,
binary response fidelity, server rejection, origin/resource restrictions and
the absence of network replays, without contacting Junkie.

## Bounds and honest coverage

- A missing HTTP response raises `HTTP response unavailable (offline)` after
  recording the real request. It does not become a symbolic `Body`, successful
  status or empty downloaded program. Caught failures retain a coverage warning
  in the report header. Warnings inside callbacks also make the result partial.
- A reached `require` records the call and raises `Module source unavailable
  (offline)`. The offline profile has no Roblox module tree or asset sources;
  it must not return a successful symbolic module and invent later effects.
  The selected run retains a `module-unavailable` event and `missingModules` in
  its result. The report names the dependency and requests its source. Caught
  failures and callback failures still retain partial coverage. The module body
  can be supplied as a separate logger input to observe its behavior.
- `getgc` calls are observed, but heap enumeration is unavailable in this offline
  profile. The empty inventory is explicitly marked as incomplete; it does not
  represent a real Roblox game's functions or tables.
- Windows launchers assign a Job Object before resuming the suspended process.
  Offline runtimes retain their 1 GiB limit; the interactive HTTP runtime uses
  a 768 MiB process-tree limit. Both use a minimal environment and optimization
  level 1. The outer analysis worker retains its aggregate 768 MiB limit.
- At most 50 seconds per runtime attempt, 180 seconds overall command budget
  (240 seconds for recognized 15.2 inputs),
  and four normal driver attempts. The native 14.x, 15.1 and 15.2 detailed profiles allow up to
  400,000 events and 250,000 statements per block; explicit lower event limits
  are respected. Other profiles retain their separate event defaults. There is
  no per-block wait-count limit: finite task, legacy and signal waits can exceed
  50 calls. General time, statement, event, output and process budgets still
  bound an unending run and keep its trace partial.
- Native journal writes flush stdout without synthetic padding. Older engines
  retain the exact-padding compatibility fallback; only those exact padding
  lines are stripped. Detailed Luraph workers and artifact readers allow 32 MiB
  of retained output, with a separate 256 MiB pre-strip pipe limit. The generic
  Windows launcher still defaults to 8 MiB unless the caller requests more.
  Ordinary analysis keeps its independent 16 MiB output quota.
- Strings in event descriptions are bounded to 512 bytes; event descriptions
  to 2,048 bytes. Source input and retained nested compiler captures are capped
  at 4 MiB per source. The runtime also enforces decoded-source budgets; capture
  metadata records expected/retained bytes and completeness. Limits produce
  explicit partial/stopping diagnostics.
- Callback arguments and the Roblox world are **modeled**. Disconnected,
  cancelled and unvisited callbacks do not establish real payload coverage.
- Hot library internals, raw table access and every overwrite of an existing
  global are not transparently intercepted. The observer can change timing.
  Driver anti-tamper reruns retain their assumptions; fabricated allocations
  and experimental staging are disabled. Initializer-skipping is not a fix.
- The native trace route converts bounded hexadecimal floating literals (for
  example `0X1.7P5` becomes `46`) before parsing, including decoded compiler
  layers. Strings and comments remain byte-preserved. Overflowing or longer than
  13 significant hexadecimal digits are left to the frontend for diagnosis.
  The existing bitwise adapter remains a diagnostic 32-bit approximation;
  native Lua 5.3 integer semantics are not established by that trace.

## 14.x native route

Detailed 14.x logging now uses the installed native offline host through
`tools/lph-next-worker.js`, with route `luraph_v14_native-lph`. Version detection
accepts the older "generated using" banner as well as "protected using" and
"obfuscated using". The source banner remains unchanged. The first pass keeps native VM entry
behavior; a failed pass can use diagnostic hooks and retains the selected run's
journal. Missing HTTP bodies and heuristic function skips keep partial coverage.
Generic scripts retain the Python worker. Source lifting in the internal v14
engine remains separate from `.lph` environment observations.

The supplied OxygenBot v26 `luraph_v14_7` files match the already preserved import
in `vendor/luraph-v14-v26-upstream`. The C# archive was also inspected:
`luraph-csharp.zip`, SHA-256
`d4a3239fa8f8ec9f18c7ce3cae0757966fea2efbc45b12dba24eb16f9e9a535f`.
Its reader-offset inference and hardcoded opcode/operand profiles depend on the
particular build. They are not used as universal decode settings. Numeric tokens
support binary/hexadecimal spellings with separators, and dispatcher recognition
uses the actual AST, including negated/compound comparisons and a split opcode
fetch. Recognition leaves the AST intact and rejects blocks with extra effects.
Lua `goto`/labels and full Lua 5.3 64-bit operations remain unsupported; `i.lua`
still requires that frontend and is not reported as successfully recovered.

`logs/lph14-native-probe.json` compares five identical inputs through the old and
native runtime. The old worker exhausted its 8 MiB output limit on both selected
14.7 fixtures, OnyxUI, and the bundled 14.9 fixture. The native route completed
the bundled fixtures, reached OnyxUI's observed UI path, and retained the real
HTTP dependency errors for the loader inputs.
`tools/lph14-corpus.js` runs unique 14.x files sequentially and retains metrics,
source hashes and bounded diagnostics only. Temporary input/output files are
removed by the adapter. Run it with:

```powershell
node tools/lph14-corpus.js samples "C:/Users/n7463/Downloads/lphsamples(1)" --report logs/lph14-native-corpus.json
node test/lph14.js
```

The final 36-input report is `logs/lph14-native-corpus.json`: eight traces,
23 partial traces and five frontend failures. Twelve partial traces stop at an
unavailable offline HTTP response. All 36 use the native 14.x route; none hits
the output byte limit. These counts describe observed paths, not recovered
original source. The command test reaches `GENERATION COMPLETE!` in the protected
14.7 RPG fixture and the expected `Hi luraph 14.9` in the 14.9 fixture.

Repeated adjacent Lua call sequences in rendered logs are represented by a
counted `for` loop when the output parses and is at most 512 KiB. This keeps
finite warning/clear-output floods compact while preserving their call order and
iteration count. Unsupported syntax and larger logs are left unchanged.

For the supplied `daence.lua.txt` (SHA-256
`66c0bb2622b3f2c67cf2386e77d8d1ced6c14d23dc6d0396bb3e91b55d8804f5`), VM tracing
confirmed two explicit coroutine bodies, each calling `warn` and
`LogService:ClearOutput()` 512 times, around `require(script.AtomicBinding)`.
The warning text is a constant passed by the script; no `Player:Move()` was
observed. The previous runtime returned a symbolic module despite having no
module source, then reached the second flood and the recovery-success print.
The fixed real `.lph` handler retains the first 512 warnings and the require call,
reports `script.AtomicBinding` as missing, and returns `partial-trace` without
inventing the downstream success. The module body is absent from the supplied
input, so its behavior remains unavailable. `logs/daence-module-fix-metrics.json`
contains metrics only; temporary Lua inputs, outputs and VM captures are deleted.

## Reproduce

```powershell
node tools/envlog.js samples/env_smoke.lua --detailed --timeout 180000
node tools/lph-corpus.js artifacts/luraph-v14-real-corpus-2026-11-22/manifest.json artifacts/new-lph-run --authorize-execution
node test/lph.js
node test/lph-modules.js
npm run test:lph
npm run test:lph-host
npm run test:lph-payload
npm run test:lph-environment
npm run test:lph-hooks
node test/lph-scheduler.js
npm test
npm run test:corpus
```

To rebuild the native host, run
`python vendor/luraph-v15-next/build_luau.py --host-bridge`. The native-host tests
require that executable; they also exercise nested yields, error identity,
guest-thread identity and standard-library callback stack context.

The 26 November 2026 native API/error build is installed from
`artifacts/lph-v152-host-engine-Q3rgRz` (SHA-256
`378134dcbf20117dbb17f0455930c3709c5c30c11bec593ec1f932bfb4681b2e`).
Its installation manifest preserves the previous executable and hash.
`artifacts/lph-v152-final-native-errors-tests-v3` records `test:lph` and
`npm test` exits and before/after source hashes. Native API regressions cover
validation, caller locations and guest error identity. Scheduler regressions cover
finite waits, joined tasks, deadlines, cancellation, nil arguments and explicit
limits, including asynchronous budget failures after the main chunk returns.
The immutable live receiver checks are in
`artifacts/lph-v152-live-compat-20261126.json`; they run compatibility probes only,
not protected payloads or script-requested HTTP stages.

The latest targeted protected-input proof is
`artifacts/lph-v152-final-native-errors-proof-v3/REPORT.json`. `ffff_clean.txt`
now executes its Chuoi Hub missing-key warning and `Kick` in native passes;
its later loop remains partial. `message (1).txt` reaches the real KX loader
configuration error. Neither selected capture skips a VM function.
The two JNKIE inputs reach their actual POST and stop because no HTTP response
was supplied, replacing the previous misleading downstream length error.
Two inputs still require a buffer through their entry varargs. RG still reaches
its modeled game setup but cannot enumerate the game's heap and exhausts its
wait budget. The settings fixture reaches its Pastebin dependency; the earlier
Hud/Exit continuation used a symbolic HTTP result and is not accepted as complete
payload evidence.

`StealAnEggg.txt` still completes UI loading and writes the virtual-file `"done"`
marker with complete 859,014-byte compiler captures. Its missing HTTP response
and caught module errors remain visible, and its coverage is now correctly
partial. Earlier `trace` labels in `lph-v152-scheduler-corpus` and
`lph-v152-remaining-compact-ui-v2` predate strict HTTP handling and the nested
warning fix; they must not be treated as complete payload coverage.
The current evidence summary, source hashes and bot-start verification are in
`artifacts/lph-v152-release-native-errors-20261126/REPORT.md` and its adjacent
`REPORT.json`.

The authorized corpus includes **128 source entries / 84 unique hashes**, all
versions and headerless files, including the nested 26-file 15.2 ZIP. Identical
bytes reuse one execution, but each source entry receives a separate log.
Diagnostics-only files count as delivered reports, not observed payloads.
The final all-file table lives in
`artifacts/lph-corpus-2026-11-22-v2/REPORT.md`.
