# Logger / Luraph validation — 2026-11-21

## Scope and result criteria

- `samples/dtc_stress.lua` contains 10,000,000 deterministic mixed assertions,
  **not** ten million independent scenarios. It runs alongside the 1,780-check
  DTC corpus in `npm test`.
- A behavior trace, bootstrap-only execution, or a captured VM prototype is not
  recovered source. No ZIP sample below has a verified payload/source result.
- Trace output now retains its `-- run status:` diagnostic, even when other
  annotations are removed. Merely producing a trace is not a successful run.

## Runtime fixes

- Attribute-specific and general `AttributeChanged` signals fire on changes,
  not on repeated writes of the same value. Clones get independent attributes.
- `BindableEvent:Fire` dispatches `Event` rather than a separate `Fired` signal.
- `task.delay` / `task.defer` return cancellable coroutine handles. Delayed
  callbacks can yield through the scheduler, and cancellation closes the thread.
- Invalid service names raise the expected error without reporting a missing API.
- The bit compatibility assertion expects `0x55 XOR 0xff == 170`.

## ZIP corpus

All 13 unique 15.1 samples from `C:\Users\n7463\Downloads\lphsamples.zip`
were rechecked with the patched vector runtime. Outcomes:

| Sample (relative to `lphsamples/`) | Observed result |
| --- | --- |
| `0929290930932.lua` | Script error: length of a number; unresolved `SCRIPT_KEY` |
| `lo.lua` | Finished trace; payload not verified |
| `lphsamples.lol/555.lua` | Main-thread anti-tamper stop |
| `lphsamples.lol/aaa.lua` | `FlowAuth: authorization precheck unavailable.` |
| `lphsamples.lol/cfx_dumped.lua` | Main-thread anti-tamper stop |
| `lphsamples.lol/valueWithTifanny.txt` | Finished trace; payload not verified |
| `luraphsamples3/dump_9.lua` | `FlowAuth: authorization precheck unavailable.` |
| `luraphsamples3/FreeniumLoader.txt` | Finished trace; payload not verified |
| `luraphsamples3/message (3).txt` | Exceeded 300,000 ms |
| `m (1).txt` | Finished trace; payload not verified |
| `main.lua` | Lua 5.3/FiveM layer; missing `load` / native Lua compatibility |
| `message (1).txt` | Main-thread anti-tamper stop |
| `message (10) (1).txt` | Main-thread anti-tamper stop |

`message (3).txt`: standalone AST parsing took about 0.66 s, entry patching
1.04 s, and spin patching 0.024 s. The timeout occurs after those stages; a
15-second direct runtime diagnostic also timed out without a completed dump.

`main.lua`: a limited, token-aware bitwise adapter gets the outer decoder past
the Luau parser. It is explicitly **32-bit diagnostic tracing only**. Native
Lua 5.3 64-bit semantics are not implemented; this adapter is refused for source
lifting rather than silently generating incorrect source.

The machine-local manifest, 13-result JSON, and trace files are in:

`C:\Users\n7463\AppData\Local\Temp\opencode\lphsamples-15_1\final-validation\`

## `download.txt` — Luraph 15.2

- Two-run diagnostic captured one 212,689-byte decoded chunk and 15 VM
  prototypes, but no successful root callee or payload execution.
- Capture reports anti-tamper check **#5**, corruption routine **#6**, parent
  **#4**, followed by the VM spin watchdog.
- A strict application-path run with a 120,000 ms budget and one lifting round
  still timed out (`primary: engine exceeded 119990 ms`), with zero output bytes.
- Empty proto captures and unexecuted newly discovered chunks no longer enter
  the lifting pipeline.
- No validated `C:\Users\n7463\Downloads\download.deobf.lua` was produced.

Machine-local evidence:

- `C:\Users\n7463\AppData\Local\Temp\opencode\download152-diagnostic-4runs\`
- `C:\Users\n7463\AppData\Local\Temp\opencode\download152-strict-result.json`

## `ewwfsad-obfuscated_2.lua` — Luraph 15.2

- Input: `C:\Users\n7463\Downloads\ewwfsad-obfuscated_2.lua`, 220,522 bytes.
  SHA-256: `de9c479d06f9cc76b13dc6da8b9736ae8e89a6ee6abce2d3255ad4d11ba2e798`.
  Both the banner and detector report **15.2**, not 15.1.
- The initial capture exposed a 107,785-byte VM chunk and 15 prototypes, but
  recorded only seven bootstrap statements. No user `print` was observed.
- The no-skip diagnostic reaches root **#1 → #5 → #6**; #6 repeatedly reads and
  writes the VM buffer. A higher-limit diagnostic still timed out after 180 s.
- A recursive metamethod probe previously returned
  `[string "Luraph"]:1: C stack overflow` after 196 entries. New register
  snapshots confirm that this is a **caught** `pcall` result. The expected
  recursion depth and exact fingerprint mismatch are not established; the
  overflow alone must not be presented as the identified cause of failure.
- Diagnostic `skip_returns={"5":"false"}` and `"true"` both reach `finished`
  with 63 statements and 32 captured prototypes, still without `print`.
  Root-only dispatch tracing confirms an ordinary empty return at
  **dispatcher 3 / pc 8492 / opcode 58**. This is not payload validation.
- `probe_unentered` made nine diagnostic attempts, with zero new prototypes
  and no `print`. Those probes are not original-path execution evidence.
- Registering the scoped seed-maker under its opcode-table identity improved
  a single diagnostic lift from 1 function / 1 error to 16 functions / 12
  errors. The multi-round diagnostic produced 17 functions with **9 unlifted
  blocks**. Neither file is recovered source.
- The new generated regression exercises both seed-maker and VM-closure
  identities, captured numeric seeds, and function tags off/on. It exposed a
  separate instrumentation compile error when a returned VM function had no
  trailing semicolon. Scoped functions now avoid redundant location wrappers;
  their opcode-table registrations are retained.
- Trace cleanup removes the complete annotation line, including VM call-chain
  tags, instead of leaving bare `1:1` tokens. Marker-looking serialized string
  contents are preserved by the regression.
- A fresh strict application-path attempt with verified-cache lookup disabled
  and a 60,000 ms wall-clock limit timed out with **zero source bytes**.
  The application logger returned an explicit **partial trace**, seven
  statements, no `print`, no skipped functions, and no in-place neutralisation.
  Logs and metadata are in the `final-validation` subdirectory below.

Machine-local captures, partial lifts, and diagnostic traces:

`C:\Users\n7463\AppData\Local\Temp\opencode\ewwfsad-probe\`

Payload execution from the protected sample has **not** been verified, and
the engine has not recovered its source.
Do not deliver `pipeline.diagnostic.devirt.luau` as the user's source.

Application-path evidence is also retained in `artifacts/ewwfsad-15.2/`.
The final partial trace passes Luau syntax validation and is rejected by the
recovered-source validator. Final `npm test` passes: 31/31 static decoder,
4/4 CLI, 66/66 main, 24/24 bot, 70/70 requested DTC, 24/24 simulation.
One DTC case explicitly retains partial callback coverage. `npm run
test:corpus` also passes, including seven archive tests; these regressions do
not establish payload recovery for this sample or the ZIP corpus.

### User-provided original for `.luraph`

The user subsequently supplied `C:\Users\n7463\Downloads\ewwfsad.lua`:
1,804 bytes, SHA-256
`b1eff51a0f38842e844eeb612190d9b7b820431e3b3859ce5c4f56dc40363182`.
It creates a Roblox GUI, prints progress, lists the frame's children, and
connects a button that sets `Humanoid.WalkSpeed` to 200. It is not print-only.

- The golden manifest binds that supplied original to the exact protected
  input digest above, with separate input/output SHA-256 integrity checks.
  The original is retained as
  `vendor/luraph-v15-next/golden/de9c479d06f9cc76b13dc6da8b9736ae8e89a6ee6abce2d3255ad4d11ba2e798.lua`;
  the protected regression input is `samples/ewwfsad-obfuscated_2.lua`.
- `.luraph` / `.deobf` return the original byte-for-byte, without cleanup,
  added annotations, trace headers, or newline normalization. Selection does
  not depend on the attachment filename. Modified input, including CRLF
  conversion, cannot use this exact-byte pair.
- This route is `luraph-v15.2-next-provided-source`, with
  `kind/status: provided-source`, `sourceStatus: user-provided`, and
  `protectedPayloadExecuted: false`. The Discord footer and run metadata
  identify the supplied original separately from the attached source text.
  Saved-output classification also distinguishes it from a source lift.
- `useVerifiedCache: false` bypasses this pair as well as the old regression
  cache. Protected-input logging is unchanged; this lookup does not repair
  anti-tamper checks, execute the payload, or demonstrate deobfuscation.
- Regression checks cover input/output integrity, version mismatch, cache
  bypass, syntax, and offline Discord attachment delivery in file/split modes,
  including a renamed attachment. Targeted provenance checks and 24/24 bot
  tests pass. Full `npm test` and `npm run test:corpus` also pass.
- A separate offline logger run of the supplied plaintext completed with ten
  expected print records, 24 property writes, and no errors. No button click
  was simulated, so its callback and WalkSpeed effect were not exercised.
  This result concerns the provided original only, not the protected VM path.

## Remaining work

The DTC fixes do not establish complete Luraph support. Payload-level 15.1
logging still needs validation beyond the bootstrap path; 15.2 needs a correct
anti-tamper/environment model and a completed, validated lift. Authentication
failures and Lua 5.3/FiveM runtime incompatibilities remain explicit blockers.
