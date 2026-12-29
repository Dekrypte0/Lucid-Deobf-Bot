# Luraph 14.7 / 14.8 / 14.9 merged fork

Revision: **v27-merged**, based on the user's v26 ZIP and the installed engine.
This is a local fork, not an upstream GitHub publication.

## Integration

- Immutable upstream: `vendor/luraph-v14-v26-upstream/`.
- Active shared core: `vendor/luraph-multi/obfuscators/luraph_v14_shared/`.
- Public 14.7/14.8/14.9 Python adapters retain module identity and CLI imports.
- Version-specific drivers retain their separate anti-tamper/root-selection logic.
- The legacy `.deobf` source-recovery path prefers the merged core for these release families, including a
  numeric patch suffix (for example, `14.9.1`). The primary gets 65% of the
  remaining time; native fallback can use the remainder. Detection/routing
  support is **not proof that every build can be recovered**.
- Existing runtime/Hardcore fixes, `.l`/`.envlog` reply behavior and exact-hash
  user-provided-source delivery were not replaced by the ZIP's older files.

The public command is now `.lph` (compatibility alias `.luraph`): a detailed
offline environment logger, not a promise of source restoration. The original
source-recovery route remains separately available as hidden `.deobf`.
See [the logger contract](lph-logger.md) for journals and the all-version corpus.

## Changes beyond v26

- Shared VM mapping/lifting fixes now apply to all three adapters.
- Local/global/table/property/function-declaration and directly returned VM
  closures are recognized; binary string keys use byte-safe Luau quoting.
- PC ownership uses exact parser declaration identity, not just variable names.
- Grouped, reversed, negated and boolean-composed opcode predicates are handled.
- Nested function declarations are excluded from false outer captures;
  ambiguous/shadowed capture names are not guessed.
- Direct `return function(...)` is instrumented through a reserved runtime
  table slot, without adding locals, wrapper functions or calls. Flattened
  factories can use a lexically captured opcode array as prototype identity.
  Returned VM lexical scopes are restored from creation-time captures instead
  of replaying the factory with guessed arguments.
- V14 symbolic nil/unbound hooks are gated to v14 lifters; unrelated engines
  retain real nil/unbound errors.
- Trace reconstructions, explicit devirt errors and partial/unresolved output
  do not pass as a successful source result. Passing syntax/quality checks
  produces an **unverified candidate**, not a source-equivalence guarantee.
- Multi-value opcode fetches and `repeat` watchdogs preserve parser boundaries.
- Captured helpers bind to exact table/receiver declarations, including tables
  forwarded as arguments through known constructor methods. Helper closures
  retain their captured table environment; same-name/slot guesses are excluded.
- Allocation skips are rolled back if they lose captures and crash earlier.
  Disabling an initializer is not a fingerprint fix.
- Incomplete graphs, unresolved emitted values and runtime helper stubs count
  as failures. Research output is never a verified replacement.
- Argument-count expressions retain their vararg dependency during parameter
  extraction; unresolved table reads produce an explicit devirt failure rather
  than an empty expression.

## Checks

```powershell
npm run test:luraph-v14
npm test
npm run test:corpus
python tools/luraph-v14-audit.py --out new-audit.json
```

The dedicated suite parses/maps all three original ZIP samples and reparses
instrumented derivatives **without executing their protected code**. Hand-written
synthetic tests cover binding shapes, opcode predicates, source capture,
offline lifting and frame-preserving runtime hooks for all three adapters.
Only those trusted synthetic fixtures are executed in the new v14 tests.

Provenance, before snapshots, audit, and validation logs are kept in
`artifacts/luraph-v14-v27-merge-2026-11-22/`.
The original integration run passed both `npm test` and `npm run test:corpus`
(exit 0), including 16 v14 Python tests. Static mapper counts were 63/63 for 14.7,
1/1 for 14.8 and 4/1 for 14.9 (dispatchers/makers); see
[`VALIDATION.md`](../artifacts/luraph-v14-v27-merge-2026-11-22/VALIDATION.md).

## Authorized real-corpus research (2026-11-22)

The user subsequently authorized execution of copies of
`C:\Users\n7463\Downloads\mm2.luau_3.txt` and the entire `lphsamples` corpus,
including its nested ZIP. These research runs are separate from synthetic tests.
They use the fake local runtime without network/Roblox, with a suspended process
assigned to a Windows Job Object before execution, 1 GiB memory and at most 60 s
per runtime attempt. The research launcher uses Luau optimization level 1.

- 129 members were inventoried. There are **32 target entries / 27 unique
  14.7/14.8/14.9 sources**: 7 / 7 / 18 entries respectively.
- The nested 26-file ZIP contains 15.2 sources, outside this target. Headerless
  sources were also inspected statically, but a matching VM does not prove their
  version.
- `stable-v3`: 23 nonempty captures, 3 failed captures, 1 empty dump. **This is
  not 23 source restorations. No target has a verified complete restoration.**
- `67f2bd5eb7b6ccbd.txt` captures 533 prototypes / 5757 tables and reaches UI
  creation after the `repeat` watchdog fix. Its lift still contains bootstrap
  code and unresolved runtime dependencies.
- New MM2 retains 33 prototypes / 786 tables after rejecting a destructive
  allocation skip. It still fails at `table.create(-20099)` in prototype #2.
- `i.lua` uses Lua 5.3 hex floats / 64-bit bitwise semantics unsupported by this
  Luau frontend/runtime. It is not a damaged file. `download.lua.txt` times out;
  `download.txt` gives an empty dump; a chunk in `df.lua` crashes the AST parser.
- Hash checks confirm all 129 members/copies and the previous `mm2.lua_8.txt`
  remain unchanged; see `ORIGINAL-HASHES-v4.json` in the research directory.

Per-file evidence is in
[`REPORT-v5.md`](../artifacts/luraph-v14-real-corpus-2026-11-22/REPORT-v5.md),
with machine-readable stage logs under
`artifacts/luraph-v14-real-corpus-2026-11-22/results/`.
The report preserves failed/timeout verdicts even when an incomplete candidate
was saved. `render-lift-v5` has 20 scaffold-only outputs, 4 unusable captures,
1 failed lift, 1 timeout/worker exit, and 1 zero-error candidate ending in an
empty infinite loop. None is usable verified payload source. Syntax succeeds
for 21 artifacts after the vararg/unresolved-expression rendering fixes; this
does not turn scaffolding into recovered source.

Reproduce a new evidence report without executing protected source:

```powershell
python tools/luraph-v14-corpus.py report artifacts/luraph-v14-real-corpus-2026-11-22/manifest.json --static-run static-v3 --capture-run stable-v3 --lift-run render-lift-v5 --out artifacts/luraph-v14-real-corpus-2026-11-22/NEW-REPORT
```

The experimental declaration-based staging path is disabled by default
(`DEVIRT_V14_STAGING=1` opts in). Its synthetic equivalence tests are not specimen
restoration proof.

Final validation passed `npm test` and `npm run test:corpus` (26 v14 Python tests).
See [`VALIDATION-v5.md`](../artifacts/luraph-v14-real-corpus-2026-11-22/VALIDATION-v5.md).

## Limits

There is no guarantee for every polymorphic build of 14.7/14.8/14.9. The mapper
still expects opcode fetch followed by the dispatch `if`; unknown wrappers,
anti-tamper checks, missing lazy constants, ambiguous captures and unresolved
VM/helper semantics can prevent recovery. Returned closures with multiple
return expressions are intentionally not rewritten. Sharing one array between
different logical prototypes is not covered by the flattened-identity tests.

Finding a VM in a real sample is not full deobfuscation. Real protected copies
were executed only in the explicitly authorized research described above;
partial output remains partial. No live Discord run or bot restart was performed.
