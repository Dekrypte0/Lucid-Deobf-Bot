# Env logger reply and follow-up validation — 2026-11-22

The later Hardcore attachment and task/Drawing/LogService changes are documented
separately in [envlog-hardcore-validation.md](envlog-hardcore-validation.md).

## Scope and reproduction

Ten attachments were preserved byte-for-byte in
`artifacts/envlog-reply-request-2026-11-21/inputs.json`. Eight are source inputs;
`out.envlog.lua` and `api_surface.lua.envlog.lua` are diagnostic evidence and
were not executed. Their corresponding original API-surface source was not
provided. Hash verification precedes every corpus run.

```powershell
node test/bot.js
node test/envlog-observation.js
node test/envlog-followup.js
node tools/envlog-followup-corpus.js after
npm test
npm run test:corpus
```

The follow-up corpus uses the application route, a 10-second timeout, 4,000
records and 30 virtual seconds. Protected runs use `--budget 2 --max-runs 1`.
Baseline evidence is in `baseline.json`/`baseline/`; after-run evidence is in
`after.json`/`after/`. No user-source bytes, failing predicates or verdict
strings were rewritten to manufacture success.

## Changes

- `.l`/`.envlog` can fetch one replied-to message containing plain/fenced
  Luau, a source attachment or a URL. Explicit command input wins; reply
  chains are not followed. Mixed attachments prefer the source over screenshots
  and old `.envlog.lua` logs. Inaccessible/empty replies have actionable errors.
  The `luau` fence token is matched before its `lua` prefix.
- Raw Instance metatable access has receiver-validated modeled `__index`,
  `__newindex` and `__namecall` operations with modeled native metadata, rather
  than empty functions. Internal `__` storage keys are not facade members.
- Signal lookups return distinct views sharing semantic identity, connections
  and waiters. `Disconnect` validates the receiver, does not disconnect on an
  invalid dot-call and remains idempotent.
- Enum `FromName`/`FromValue` return fresh helper closures, validate receivers
  and input types, and expose modeled native function metadata.
- `vector` uses native Luau float32 values and validation instead of table
  stubs. `type` reports `vector`, Roblox `typeof` reports `Vector3`; supported
  modeled Vector3/CFrame operations and property/replay serialization are tested.
  This is not a claim that every native-vector/Vector3 operation is interchangeable.
- UI Path2D coefficient arithmetic, adaptive length and arc integration use
  float32 intermediates. Position queries return UDim2 (the legacy builder
  remains Vector2). The supplied release-729 exact-value checks pass without
  adding sample-specific constants to runtime code.
- `debug.info` and script-visible `debug.traceback` project out logger's
  protected-call observer frames while retaining user/C frames and the driver
  boundary. Native-versus-observed stack/traceback equivalence has a regression.
  Timing/overhead and arbitrary stack probes are still not transparent.
- Protected VM function tagging no longer wraps named declarations such as
  `function _G.api(...)` as anonymous expressions. The unchanged `ggg_1.txt`
  now passes parsing after tagging; its subsequent runtime failure is not hidden.

## Test expectation corrections

The synthetic `samples/dtc_suite.lua` previously expected a zero-argument
`vector.create()` to succeed and `typeof` to return `vector`. It now asserts
numeric components, native `type == vector`, Roblox `typeof == Vector3` and a
missing-argument error. Its UI Path2D position test now asserts UDim2 and the
actual midpoint, not Vector2. The checks were strengthened, not deleted.
The suite separately reports **1780 passed, 0 failed** after these corrections.
User attachments were not edited.

API references: [vector library](https://create.roblox.com/docs/reference/engine/libraries/vector)
and [Path2D](https://create.roblox.com/docs/reference/engine/classes/Path2D).

## Results on all eight unchanged source inputs

| Input | Baseline → after | Coverage boundary |
| --- | --- | --- |
| `out.lua` (Storm) | Timeout → timeout, no prints | Still unresolved. A separate 60-second native-protected-call run also timed out; raising the timeout is not a fix. |
| `Luraphv15.lua` | `dtc` → `ud` | All original grouped compatibility checks return normally, including exact release-729 values; no protected-payload execution claim. |
| `lphv15second.lua` | Returns table → returns table | No API activity; exported checks not invoked. |
| `ggg_1.txt` | Instrumented compile error → `readu8(nil)` runtime error | Function-declaration corruption is fixed. Its startup decoder expects a caller-supplied buffer, which a zero-argument invocation does not provide. |
| `download.txt` (new attachment) | Returns table → returns table | Different from the earlier LeakD attachment; exported checks not invoked. |
| `logic.lua.txt` | Trace → trace, 48 records | Observed Luraph v6.7 behavior, not verified payload completion or recovered source. |
| `Wynfuscate.lua` | Integrity abort → finishes without that error | Native and observed modes now agree; no output/payload completion verdict. |
| `27.lua` | `pass` → `pass` | Already passed before these changes. |

For `ggg_1.txt`, `Qs(...)` packs the caller arguments and forwards them through
`Ls` to `is`; its startup branch assigns `L.q = ...` and calls
`buffer.readu8(L.q, 0)`. Without an argument, `L.q` is nil. The same error
occurs with VM hooks disabled, folding disabled and tamper neutralization
disabled, and in the ordinary simulator. An AST-extracted startup-only slice
reproduces this on native Luau without the simulator
(`ggg-native-bootstrap.luau`/`.json`). This slice is diagnostic evidence, not a
recovery or a claim of full-source native execution. The original caller/loader
or its buffer input is needed; fabricating buffer bytes would not be a logger fix.

`audit.json` verifies all ten preserved copies **and** the corresponding current
Downloads files against their original SHA-256 values, plus all eight result
JSON/diagnostic attachment pairs. No input bytes changed.

## Final regression validation

Both `npm test` and `npm run test:corpus` completed successfully after the runtime
changes. Main tests: **66/66**; offline bot: **33/33**; requested DTC: **70/70**
(one explicitly partial simulation scenario); simulation: **30/30**;
observation: **9/9**; follow-up original-input regression groups: **6/6**.
Datatype input-verdict controls: **8/8**, while the original `20.lua` still
reports `dtc_6` on both runtimes; these controls are not eight passing originals.
The corpus's four JavaScript groups and **7/7** Python checks passed.

## Known boundaries

Returned modules/functions are not invoked automatically. Caught probes are
not uncaught errors or passed DTC counts. A trace, `finished`, parsed source or
captured prototype alone does not establish payload execution. Existing
protected-driver neutralization/skip strategies remain separately disclosed;
they are not proof of original-program equivalence.

The earlier hash-gated `.luraph` provided-source feature is unchanged: it
delivers the exact user-provided source, not proof of protected-payload lifting.
No bot restart or live Discord validation was performed; reply/report behavior
is covered by offline bot tests.
