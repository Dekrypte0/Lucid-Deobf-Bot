# Env logger attachment validation — 2026-11-21

> Historical first-request results below. The follow-up attachments, reply
> support and additional runtime fixes are documented in
> [envlog-reply-validation.md](envlog-reply-validation.md).

## Reproduction and integrity

`artifacts/envlog-request-2026-11-21/inputs.json` maps 20 input names to
17 unique byte sources. The ZIP inventory and SHA-256-preserved copies are
under `knows/`; standalone attachment copies are under `inputs/`.
User attachments and extracted source bytes were not edited. No new answer
cache or per-sample bypass was added.

```powershell
node tools/envlog-request-corpus.js
node test/envlog-observation.js
npm test
npm run test:corpus
```

The corpus runner verifies each input hash before execution and uses the same
application route as `.l`, two workers, a 10-second process timeout, 4,000-record
limit and 30 virtual seconds. `baseline.json`/`baseline/` retain the initial run;
`after.json`/`after/` contain the new structured records and traces.
Each `after/<sha256>.envlog.lua` is the diagnostic attachment format, while
`*.trace.luau` is the raw behavior reconstruction. Probe counts may change with
randomized scripts and are not anti-tamper verdicts.

## Changes verified

- GC instrumentation distinguishes declarations from expressions, orders
  adjacent inserts safely, and reparses the transformed code. It never falls
  back to regex rewriting if AST tooling/input validation fails: original code
  is preserved and the coverage limitation is reported. Indexed/method
  declarations are not re-read for registration, avoiding getter side effects;
  this does not implement a complete VM garbage collector.
- DataStore increment/set options have independent metadata snapshots, return
  copies, and reject non-table inputs rather than silently returning nil.
- An explicit MoonVeil banner no longer routes through generic Luraph heuristics.
- `loadstring` returns `nil, error` for compilation failure and throws for a
  non-string argument. `table.create` and `bit32.bnot` use native Luau behavior.
  `newproxy` is real userdata. `table.freeze` actually blocks direct writes.
- Native constructor and instance-method metadata retain stable function
  identity. Nested `debug.info` calls account for the wrapper frame without
  exposing scheduler functions. User function environments preserve identity;
  modeled C functions reject `setfenv`. `getgenv` is raw-readable but remains
  separate from Roblox `_G`. Legacy scheduler functions have distinct identity.
- `game:IsLoaded()` and RunService context methods are methods, not conflicting
  boolean properties. No regex rewrites user strings/comments/calls.
- Caught failures have `protected-call` records, separate from uncaught errors.
  `protected-summary` counts calls, **not checks passed**. Native error handlers,
  error objects, tuples, nil holes and yields are preserved by the regression
  controls; previewing errors does not invoke user metatables. A native-call
  comparison mode is available through `observeProtectedCalls: false`.
- Runtime/driver/compile stopping reasons survive in Discord attachments.
  A failed process cannot become `finished` merely because no events arrived.
  Runtime errors set `partial: true`; a caught exception alone does not.

## Results on all 17 unique inputs

| Input | Observed result after changes |
| --- | --- |
| `goofyscator.lua` | Original now prints `pass`; no uncaught error. Previously stopped at `GetMetadata().hi`. |
| `download.txt` | Compiles and executes; LeakD still detects the environment and raises its own error. Caught probes and stopping reason are recorded. Previously logger instrumentation broke compilation. |
| `message.txt` | Correctly identified as MoonVeil 2.0.17-beta; sandbox records caught probes, then `string.unpack` reports data too short. Payload completion is not established. |
| `Xhider.lua` | Original syntax error at line 98 (`{...}.error`); not silently repaired. |
| `output.lua` | No prints; missing `FloatCurveKey` is recorded. This is not a successful payload-recovery result. |
| `lphv15second.lua` | Returns a table; exported checks were not automatically called. No observable environment activity. |
| ZIP `25ms.lua` | Returns a table; no observable environment activity. |
| ZIP `Old25ms.lua` | Original ambiguous-statement syntax error at line 58. |
| ZIP `77fuscator0-6-5.lua` | Finishes with a caught probe now visible; no payload output. |
| ZIP `astroprotect-beta.lua` | Returns a table; top-level protected-call statistics visible, exports unvisited. |
| ZIP `astroprotect.lua` | Returns a table; no observable environment activity. |
| ZIP `astroprotectv2-2.lua` | Returns a table; top-level protected-call statistics visible, exports unvisited. |
| ZIP `IronLuaV11.lua` | Prints its clean-environment message and `Script Pass p1.`; no uncaught error. |
| ZIP `Luraphv15.lua` | Still prints `dtc`; failed caught checks are now inspectable rather than disappearing. The original runs 16 grouped checks; completion alone is not a pass. |
| ZIP `Moonveil-2-0-15-Beta.lua` | Returns a table; top-level protected-call statistics visible, exports unvisited. |
| ZIP `Moonveil-2-1-0.lua` | Returns a table; no observable environment activity. |
| ZIP `Wynfuscate.lua` | Still raises its environment-integrity error; caught probe and stop recorded. |

Repeated standalone/ZIP names share the same verified source hash, not a
separately edited reference variant. Seven table-returning inputs explicitly
report no observable environment activity. They are not seven passed DTCs.

## Final regression validation

Both full commands completed successfully after the changes:

- `npm test`: IronBrew static **22/22**, Logunk **31/31**, source lifter
  **15/15**, CLI **6/6**, main **66/66**, offline bot **28/28**, requested DTC
  **70/70**, simulation **30/30**, datatype input-verdict **8/8**, observation
  **8/8**.
- One requested DTC scenario remains explicitly partial at the simulation
  horizon; its later callback is not verified. The datatype totals verify the
  expected original failures as well as the separate passing references.
- `npm run test:corpus`: all four JavaScript groups and **7/7** Python tests
  passed, including provenance and exact provided-source delivery controls.
- Final artifact audit verified all **20** input-name copies against SHA-256,
  all **17** unique results and **51** output files, including stopping reasons
  in diagnostic attachments. No supplied source bytes were changed.

`artifacts/datatype-inputs/latest.json` contains the latest datatype outcomes
and stable runtime fingerprints. Its earlier `summary.md` is a historical
snapshot, not the final full-suite status above. Regression totals do not mean
all supplied protected scripts passed or their payloads executed.

## Limitations and test corrections

- Observing protected calls adds Lua frames and overhead. Stack-ceiling,
  traceback and timing probes can detect the observer; this work does not
  claim transparent instrumentation. Disabling observation loses caught-error
  logging, not a promise of passing those checks.
- In the supplied `Luraphv15.lua`, remaining mismatches include the raw instance
  metatable facade, native-vector/Vector3 representation, signal raw identity,
  Enum helpers and release-specific Path2D precision. They remain visible in
  caught records. No failing branch is forced to pass.
- The current CLI cannot thaw a genuinely frozen table without a native
  readonly API. `setreadonly(frozen, false)` explicitly errors instead of
  reporting a fake thaw; the test verifies either real thawing or rejection
  with unchanged frozen state. Ordinary legacy `setreadonly` flags are still
  only a partial executor model.
- The existing *synthetic* `samples/dtc_suite.lua` incorrectly expected boolean
  `game.IsLoaded`/RunService methods, thrown loadstring syntax errors, a pinned
  length for nil-filled `table.create`, and signed `bit32.bnot`. Those
  assertions were corrected to their API contracts. No attached fixture was
  changed to improve its pass count.
- Datatype regression `20.lua` still raises its original `dtc_6` on both
  runtimes. The ordinary trace now correctly reports `partial: true` for this
  uncaught error; the VM dump adapter has separate status semantics. The
  regression asserts that distinction without hiding the error. Original
  datatype verdicts remain **2/3 per runtime**; only the separate reference
  adjusts the reversed `Random:NextInteger(50, 10)` expectation.
- Host filesystem/process access is not exposed to analyzed code. Returned
  exports and event paths are not invoked speculatively. Syntax errors,
  missing datatypes and protected runtime failures are not recovered source.

The previously provided exact-source Luraph pair remains a separate
`user-provided` source-delivery feature; these env logger changes do not prove
execution or lifting of that protected payload.

No bot restart or live Discord verification was performed for these changes.
Discord report/attachment behavior was exercised through the offline bot tests.
