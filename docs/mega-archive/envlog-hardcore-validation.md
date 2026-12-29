# Hardcore env logger validation — 2026-11-22

## Original input and observed result

The user's `C:/Users/n7463/Downloads/Hardcore_EnvLogger_Test_10k.lua` is
preserved byte-for-byte (26,182 bytes) in
`artifacts/hardcore-envlog-2026-11-22/`. SHA-256:

```text
034a0c0099795c3a5c1ca0a26cb5190b666e2c9312c5f933cc68847e646168c3
```

No original predicates, verdict strings or input bytes were edited.
`input.json` records provenance; `audit.json` verifies the preserved copy and
the current Downloads original, and hashes the result JSON/diagnostic files.

| Run | Scored checks | Failed | Score | Status |
| --- | --- | --- | --- | --- |
| Baseline | 110/116 | 6 | 94.8%, A | Finished, non-partial, no uncaught errors |
| Fixed, observed pcall/xpcall | 135/135 | 0 | 100.0%, A+ | Finished, non-partial, no uncaught errors |
| Fixed, native pcall/xpcall | 135/135 | 0 | 100.0%, A+ | Finished, non-partial, no uncaught errors |

The fixed runs contain 3,975 and 3,672 records respectively. Both print the
original `[TEST COMPLETE]` marker and all 135 detailed entries have `PASS`.
The application route also passes with its default limits (3,975 records,
non-partial); that summary is preserved in `default-route.json`.
The count increased because Drawing availability enables more conditional
checks. Despite the filename/banner, the script scores aggregate checks, not
10,000 individual assertions.

## Runtime changes

- `task.spawn`, `task.defer` and `task.delay` accept functions or existing
  suspended coroutine threads, preserve thread identity and nil argument holes,
  and reject missing/invalid callbacks and unschedulable threads. Callback
  exceptions remain uncaught task errors, not successful verdicts. Rescheduling
  reuses one scheduler entry, cancels stale timers and invalidates old signal
  waits. Cancellation also invalidates pending signal waits.
- `task.desynchronize`/`task.synchronize` model per-thread phase changes and
  yield on a transition. Repeating the current phase is idempotent. A runtime
  note explicitly discloses serial simulation, without actual parallelism or
  Actor isolation. Unmanaged coroutine calls are unsupported and error.
- Drawing supports `Image`, `Line`, `Text`, `Circle`, `Square`, `Quad` and
  `Triangle` with independent property state, type validation, fonts,
  receiver-validated idempotent removal, `Destroy` alias and `clear`.
  Writes after removal fail; accepted operations produce trace and executable
  replay lines. Objects are retained until removed. Invalid writes remain
  rejected and do not enter executable replay.
- Sandbox `print`/`warn` publish exactly the already-stringified message to
  `LogService.MessageOut`, using `MessageOutput`/`MessageWarning` respectively.
  Existing output records and error semantics are preserved. The service keeps
  a bounded history with defensive entry copies and `ClearOutput` support.
  Nested output is queued rather than recursively exhausting the host stack;
  unbounded listener output is explicitly limited and marked partial. Host
  trace/console output is not reflected into sandbox listeners.

## Reproduction and regression controls

```powershell
node tools/envlog-hardcore.js
node test/envlog-hardcore.js
npm test
npm run test:corpus
```

The evidence runner uses the application `runEnvLogger` route, 30 wall-clock
seconds, 20,000 trace records and 30 virtual seconds. It never substitutes an
input or edits a verdict. Outputs are saved as `after.json`/`after.envlog.lua`
and `after-native.json`/`after-native.envlog.lua`; baseline evidence is retained.

`test/envlog-hardcore.js` is included in `npm test` and covers six groups:
the unchanged original in both protected-call modes; a deliberately broken
task.spawn control which still produces two original `FAIL` entries; task
identity/scheduling/error contracts (including replacing a wait during a signal
firing); explicitly limited phase transitions; Drawing state/negative controls
and executable replay; and LogService callbacks/history/recursion limits.
The focused regression reports **6/6** and simulation tests report **30/30**.
Full-suite logs are saved as `npm-test.log` and `npm-corpus.log`; the final
`verification.json` records command exit codes and checks that runtime/test
hashes stayed unchanged during those runs.

Both final full commands completed with **exit code 0**, and the checked
runtime/test hashes remained unchanged throughout. Main tests: **66/66**;
offline bot: **33/33**; requested DTC: **70/70** (one explicitly partial
scenario); simulation: **30/30**; observation: **9/9**; follow-up: **6/6**;
Hardcore: **6/6**; Obscura: **13/13**. The corpus's four JavaScript groups and
**7/7** Python checks passed. Datatype verdict controls remain **8/8**, with
the previously documented original `20.lua` still reporting `dtc_6` on both
runtimes; a green regression suite does not change that original verdict.

## Limits

The original grade string includes “REAL EXECUTOR”; it is the script's label,
not a claim that this simulator is an executor. Drawing does not render pixels
or decode binary images, and TextBounds uses approximate metrics. Parallel
phases execute serially, time is virtual, and Actor restrictions/isolation are
not reproduced. The original only checks the presence of the two phase APIs;
their modeled transitions are separately covered by focused tests.

The original GC checks mostly score pcall success; their passing does not
establish real garbage-collector behavior. `collectgarbage` remains a stub.
Existing unresolved obfuscated sources and automatically uninvoked module
exports remain unresolved; this work does not establish their payload coverage.
Reply support and byte-exact supplied `.luraph` delivery were not changed.
No bot restart or live Discord validation was performed.
