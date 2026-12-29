# SnowVeil v3.8/v3.9: authenticated source recovery and partial bootstrap analysis

`.log4` attempts authenticated payload-source recovery for the supported
byte-permutation/SSA and direct-root SSA layouts. Full results are executable Luau, delivered as
`*.snowveil.deobf.lua` with a Lua preview and `authenticated source; VM removed`
footer. They do not contain a VM dispatcher or recorded-output replay. Original
identifiers/comments and bootstrap environment probes are not recovered.

Recognized register layouts, including an authenticated inner `SVBG 28/10`,
produce `*.snowveil.lift.partial.lua`. These are syntax-checked static candidates
with `partial:true`, `sourceRecovered:false` and `executionValidated:false`.
The file, `snowveil-v3.9-register-partial` route and delivery footer explicitly
identify unverified equivalence.
Handler-form recognition does not certify every helper body or inlined effect.
In the supplied v3.9 corpus, `hi`, `output3`, `hitboxzumhub`, `pOwnOauf`,
`dem.envlog`, `f`, `output2` and `printhello` reach this candidate stage.
`output1`, `output4` and `tlg` use the authenticated SSA source route.
All 11 have Luau artifacts; this does not certify the eight partial candidates
or establish support for every SnowVeil variant.

Unsupported structures, unavailable GPU search, and failed integrity checks
return **PARTIAL** `*.snowveil.static.partial.json`, including a
`fullSourceAttempt.reason`. When direct SVCP records authenticate but a closure
form cannot be lifted, the JSON identifies the authenticated payload and the
unsupported lift boundary without emitting source. Neither case falls back to
the legacy runtime sandbox. Older SnowVeil and IronBrew1 routes retain their
previous behavior. Existing output files are not replaced.

SnowVeil v3.9 banners use a separate `snowveil-v3.9-*` route and result label.
Detection does not imply that every v3.9 stream or VM form is supported; the
same authentication, bounded data-only initializer, and fail-closed lift limits apply.

## Full-source path used by `.log4`

1. `snowveil-source.js` parses and authenticates the bootstrap using the static
   stages below. `snowveil-key.js` extracts framing, string lengths, decoder
   parameters and necessary type-word constraints from AST/lowered CFG data.
   Filenames, input hashes and randomized selector IDs are not lookup keys.
   `snowveil-framing.js` follows the actual protected decoder call and its
   linked decoded-length/edge checks, not adjacent constant-pool entries.
   `snowveil-constraints.js` follows type/typeof aliases, typed helper arguments
   and returned standard-library members; these are search filters, not bytes
   substituted into the result.
2. `tools/snowveil-key-search.py` uses the installed OpenCL GPU driver for a
   fresh exhaustive 32-bit search, with CPU/GPU and synthetic controls. No
   published source, cached state, or ready-made key is used. An independent
   decoder must validate the unique candidate against the original edge hash.
   Block widths need not be word-aligned: the kernel assembles its prefix
   window across word boundaries. It accepts 12–16 prefix bytes with at least
   four repeated-byte constraints, then rejects false positives independently.
3. `snowveil-initializer.js` evaluates only a bounded constant initializer and
   the data-only prefix of the main VM. Modeled library/geometry values are
   capability-free; no host files, network, bootstrap probes, or protected
   payload are invoked. This is limited input-code evaluation, **not** a claim
   of entirely static processing or full Roblox runtime equivalence.
4. The decoded stream header selects SVBG or SVCP independently of compression.
   A compressed SVCP uses the existing context/header/page authenticator and
   SSA lifter; it is not sent through the SVBG constant-mask recognizer.
   The independent static stream decoder must agree with the data-only prefix.
   For an inner `SVBG`, immutable authenticated string-pool reads are resolved
   using the existing initializer result, without evaluating the initializer
   twice. The static stream decoder retains prototype checksum and constant
   header/page checks. Register output remains a partial candidate.
   `snowveil-payload.js` checks the SVCP context, global/header/page
   ChaCha20-Poly1305 tags, record directories and prototype Adler-32 checksums.
   `snowveil-lift.js` emits ordinary Luau for the supported SSA subset, including
   its numeric loop, boolean constants, comparisons, constant-key indexing and
   bounded acyclic conditionals. Expression results are materialized at their
   operation sites, preserving one-time indexing/evaluation. Shared acyclic
   tails can be duplicated in ordinary if/else source; constant-false paths
   are pruned and reported separately from graph-unreachable blocks.
   Register operations within SVCP SSA graphs can produce an explicitly
   partial register lift. Closures receive authenticated shared register
    cells or forwarded capture cells. The mixed SSA/register path in
    `snowveil-ssa.js` treats capture slots as debug metadata; capture kind/index
    select the actual shared cell. It handles parallel edge copies and bounded
    reducible CFG loops through the register structurer. Unknown capture kinds,
    invalid cell references, unsupported handlers and unstructured transfers
    reject. This helper subset is not certified for behavioral equivalence.
    A direct SVCP payload that authenticates but fails lift checks is reported
    as authenticated partial JSON.
5. The AST parser checks the emitted syntax. `snowveil-beautify.js` formats
    generated Luau with four-space indentation and the bot header, then the
    parser checks it again. Original escaped string literals are preserved by
    byte-based source positions, including non-UTF-8 bytes. Simplification keeps
    multiple returns, evaluation order and captured-local observations intact.
    Production does **not** run the recovered program: its report retains
    `executionValidated:false`. JSON diagnostics remain JSON.

Requirements: Node and the vendor Luau AST parser. The outer byte-permutation
layout additionally requires Python (`SNOWVEIL_PYTHON` can select its executable)
and an installed OpenCL GPU/driver. A single process
runs at most one key search at a time. Exhaustive search has a 600-second
budget and its child process a 610-second timeout. GPU batch size adapts to
measured kernel time, up to 2,097,152 candidates; the 1.25-second per-kernel
watchdog check and 1,024-candidate result cap remain enforced.
The supported counter/layout and handler forms are limited, not universal
SnowVeil support. Authentication establishes decoded-data integrity, not
general semantic equivalence of every possible wrapper.

### Direct-root layouts

`snowveil-normalize.js` evaluates the same bounded, capability-free constant
initializer at a root-level library boundary, resolves immutable pool reads and
library identities, and folds split literal strings. Mutated pool bindings,
unsupported captures and host capabilities reject. A separate lexical selector
scope is specialized for each dispatch loop; sibling dispatch loops are not
accidentally mixed.

`snowveil-direct-format.js` follows the actual stream-reader call, header checks,
byte/span cursors and word endianness. A linked direct `SVCP` stream uses the
existing payload authenticator/lifter. A direct `SVBG 28/10` stream must have an
explicitly recognized unmasked constant reader; absence of a mask/LZ loop is
not enough. Records and all constant header/page tags remain mandatory.
For a pooled root that embeds its `SVBG 28/10` as a root-local byte string, the
fallback snapshots that literal only when its reader invocation and unmasked
constant reader are structurally linked and no prior root write can replace it.
The decoded register result remains explicitly partial.

For a structurally linked direct base85 stream, the data-only prefix reuses the
independently decoded bytes. Decoder scratch bindings must remain private;
external writes, escaping bindings and unrecognized calls reject. This avoids
rebuilding a large intermediate word table without raising initializer budgets
or invoking the VM.

### New 3.9 fixtures (November 26, 2026)

The original bytes and SHA-256 values are recorded in
`samples/snowveil39-new/manifest.json`. The first two protected inputs reduce to
`getfenv().print("passed 3.9")` and `return`, with partial warnings retained.
The third authenticates and lifts 76 prototypes, 1,258 constants and 21,123 of
21,233 decoded blocks. The remaining 110 blocks are graph-unreachable. Its
output removes the outer VM but remains a large partial candidate: native/
managed helper equivalence, environment/debug behavior, closure caching and
any nested obfuscation are not certified. These results do not establish
universal SnowVeil support.

Delivered Lua results omit branding headers and explanatory comments. Recovery
quality and partial-candidate warnings remain in the Discord report and metadata.

`npm run test:snowveil-39-new` verifies these fixtures without running their
protected payloads. Independently constructed Luau programs exercise loops,
parallel phi copies, fresh and forwarded capture cells, nil holes, dynamic top,
zero-result calls, table-write side effects and formatting byte preservation.
This test is included in `npm test`. Input remains limited to 2 MiB, and the
Luraph 15.1 refusal remains exactly `15.1 not supported stupid`.

`snowveil-pooled.js` handles the supplied older pooled prototype roots without
calling their closure factory or VM dispatcher. A bounded initializer evaluator
reads the entry prototype, follows its record reader and independently checks
constant-store ChaCha20-Poly1305 header/page tags with Node crypto. Stores must
occur in the linked prototype record. Lazy strings must equal the authenticated
records. Empty pooled contexts omit `C1\0`; the standard SVCP context rule is
unchanged. Prototype reader checks are not cryptographic record authentication.

The pooled reducer follows the actual opcode AST and concrete operands. It
accepts row records or separate opcode/next/operand arrays, flat or sharded
registers, field permutations and constant arithmetic/bit32 operand transforms.
It currently requires a single entry prototype, zero arguments/captures, empty
control metadata, a linear instruction chain, zero-result calls and an explicit
return. Unknown opcodes/helpers and altered terminal boundaries reject.
Environment/debug and managed-closure call fast paths remain uncertified and
are listed as omissions; all pooled outputs are partial candidates.

The bounded initializer models `string.format` only for `%c` and `%%`, including
binary bytes. Other conversions reject rather than guessing formatting rules.

Run `npm run test:snowveil-pooled` for independent generated roots with fresh
keys/opcodes, both layouts, shared nil positions and negative authentication/
boundary checks. The ordinary test suite includes it. Set `SNOWVEIL_39_CORPUS`
to the extracted sample directory and run `npm run test:snowveil-39` to validate
all 11 production routes. Optional `SNOWVEIL_39_OUTPUT` saves the source,
per-sample reports and `manifest.json`. The saved workspace artifacts are
in [`artifacts/snowveil-39`](../artifacts/snowveil-39).

`snowveil-register.js` supports a bounded reducible register CFG subset.
Dependency producer sites, locked operands, instruction order and fingerprint
links are checked. Fingerprints come from authenticated constant records and
resolve register/capture indexes before emitting source; they are not ignored
or replaced with captured indexes. Supported forms include shared capture
cells, fresh cell identities, dynamic varargs, numeric/generalized iteration,
namecalls, and structured loops/branches. Immediate dominators avoid full
quadratic dominance sets on large graphs. Unsupported handlers and nonlocal
loop transfers reject. Register results remain partial candidates: form
recognition does not certify every helper/metamethod mutation.

Direct SVBG/SVCP root reports set `search.notApplicable:true`. Pooled roots also
need no GPU search: these files do not contain the outer permutation cipher.
Production still
does not execute the protected payload or the emitted source.

## Supported static stages

1. Parse Luau using `vendor/luau/luau-ast[.exe]`, without evaluating the input.
2. Locate the bootstrap stream structurally. Read its alphabet, chunk literals,
   seed, xorshift shifts and compressed length from the AST, not the filename.
3. Decode base85, decrypt big-endian words and expand the bounded LZ stream.
   `snowveil-lz.js` verifies cursor initialization/advances, flags, literal
   appends, reference distance/length and copy operations. Closed arithmetic,
   renamed bindings, do-blocks and inverted conditions are recognized without
   executing the input decoder; its extracted parameters drive our own LZ
   implementation. A matching inventory of literals is not sufficient.
4. Parse **SVBG version 28, revision 10**, validate prototype Adler-32 checksums.
5. Authenticate constant headers/pages with ChaCha20-Poly1305. Extract the
   constant mask's closed arithmetic expressions and decode binary strings,
   numbers, booleans and nil. Non-JSON numbers use explicit string values.
6. Decode selectors, recipes, operands, immediates, destinations, captures,
   and block control-flow tokens. Support per-prototype and per-block
   shuffled selector orders and both operand orders.

Input and decoded-stream hashes are recorded. JSON strings use Latin-1 byte
mapping, so arbitrary binary strings remain reversible.

This is generalized **within the recognized bootstrap family**, not universal
support for every SnowVeil file. Encrypted prototype records, other stream
versions, changed serialization/crypto forms and unsupported AST patterns fail
closed. Partial bootstrap reports preserve instruction selectors as opaque
IDs. Dependency arrays are preserved; their anti-tamper hash semantics and
debug/environment probes are not reconstructed. The separate full-source
path searches decoder states instead of reproducing those probes. Integrity
checks alone do not establish runtime equivalence or original-source recovery.
Input is never reformatted before extracting data.

## Separate experimental semantic analysis

`src/lib/snowveil-bootstrap.js` recognizes used handler **forms** from AST
bodies, specializing closed dead branches and fallback dispatchers. It lowers
recipes to named operations, coalesces sequential CFG chains, and constructs a
bounded reaching-definition graph. Names and randomized selector IDs are not
routing conditions. Form recognition is not proof that every helper and side
effect is equivalent to the named operation.

`src/lib/snowveil-summaries.js` follows register/capture cell identities across
closure sites, including forwarded captures. The serialized `slot` field is
not a binding: `kind` and `index` choose the cell. Single-write, non-cyclic
captured bindings without capture writes can supply callable-reference facts.
Interprocedural private-cell effects and successful-return counts refine the
definition graph. Unknown calls remain opaque; protected-call failure tuples
are included, and native contracts use an explicit standard-Luau catalogue,
not a blanket library-name prefix.

Heap diagnostics link allocation-site aliases and weak may-writes to table
reads. Non-scalar calls create opaque heap versions. These are dependency
edges, not exact last-write, key-alias or recovered table-value claims. Bounded
backward slices include heap versions and captured call inputs; bounded DAG
rendering also limits work on highly shared, non-cyclic expressions.

These facts assume standard builtin identities and no external debug upvalue
mutation. `src/lib/snowveil-values.js` extracts guarded scalar-expression DAGs
from single-path, non-cyclic definition graphs and substitutes callee capture
transforms into callers. The mixer and nonce-generator formulas of both
specimens are resolved symbolically, including the mutable checksum and
counter. No native primitive is called on behalf of the input; these formulas
are not unconditional key values or recovered source. Scalar operands without
metamethods and normal call completion are explicit additional assumptions.

Heap/metamethod behavior and environment probes remain unresolved by this
diagnostic. It does not itself recover decoder-key values or the second VM.
The full-source path reuses its lowering to find string lengths, but the
semantic-analysis CLI remains separate and does not alter existing reports.

## CLI

```powershell
node tools/snowveil-static.js input.lua inspection.json
node tools/snowveil-static.js input.lua required.json --require-source
node tools/snowveil-bootstrap.js input.lua new-analysis.json
node tools/snowveil38-deobfuscate.js input.lua
```

The first writes a **partial bootstrap report**. The second refuses partial
results and writes nothing. Existing outputs are never overwritten. Requires
the AST parser and Node's ChaCha20-Poly1305 support, not Python, Lupa, Roblox,
or the executable SnowVeil sandbox.
The third command writes a separate semantic/def-use diagnostic, never Lua.
The fourth uses the same source-recovery engine as `.log4`. Its default output
is `*.snowveil.deobf.lua` for supported source recovery, or
`*.snowveil.lift.partial.lua` for a partial register candidate. Console output
and the JSON report retain the quality flags and unverified-equivalence warning.
An optional explicit output path must end in `.lua`; existing input/output/report
files are never overwritten. Bootstrap-only results do not produce Lua.

## Tests

```powershell
npm run test:snowveil-static
npm run test:snowveil-bootstrap
npm run test:snowveil-source
npm run test:snowveil-polymorphic
npm run test:snowveil-root
$env:SNOWVEIL_39_CORPUS = 'C:\path\to\extracted-v3.9-samples'
npm run test:snowveil-39
$env:SNOWVEIL_39_CORPUS = $null
$env:SNOWVEIL_GPU_CONTROLS = '1'
npm run test:snowveil-polymorphic
Remove-Item Env:SNOWVEIL_GPU_CONTROLS
$env:SNOWVEIL_SPECIMENS = 'C:\path\a.lua;C:\path\b.lua'
npm run test:snowveil-static
npm run test:snowveil-bootstrap
$env:SNOWVEIL_SOURCE_SPECIMEN = 'C:\path\wdw.snowveil.lua'
npm run test:snowveil-source
```

Synthetic profiles vary identifiers, alphabets, seeds, shifts, mask parameters,
selector shuffles and operand order. Tests cover binary constants, integrity
failures, bounds, stripped banners, no-overwrite and `.log4` routing.
Semantic tests also cover randomized handler forms, cyclic dataflow, shared
cells, dynamic return counts and CFG coalescing.

Source tests cover independent authenticated stores, tamper rejection,
initializer capabilities/budgets and Lua semantics, parameterized geometry,
independent lifted payloads and actual `.log4` file/preview/metadata delivery.
The optional specimen test uses the real command with an arbitrary attachment
name, performs fresh GPU search, checks authentication/quality metadata and
parses the new attachment without executing it. CLI delivery is checked using
that same freshly authenticated result, without a second exhaustive search.
Only independent synthetic programs are executed by the source/root unit tests.

Polymorphism tests independently generate LZ forms with changed parameters,
invert guards, rename bindings and mutate data links/effects while keeping the
byte input unchanged. Shuffled synthetic definition graphs exercise decoder
framing and deliberately disconnected length/edge checks. Helper/resolver
constraints, small handler sets, empty macro tables, branching truthiness and
one-time metatable indexing are covered. Optional GPU controls use independent
random ciphertext and synthetic profiles at widths 129, 130, 131 and 132,
checking all byte alignments without performing an exhaustive key search.

Direct-root tests build independent authenticated payloads with fresh random
keys, alphabets, seeds, contexts and selector IDs. They cover binary output,
split strings, denied capabilities, changed span/cursor/endianness links,
corrupt global tags, duplicate nil/forwarding selectors and independently
generated dependency masks. Independent synthetic register output is executed
in vendor Luau; tests cover fresh-cell closure identity, zero-stack empty
returns, first-statement syntax, and immediate dominators compared with
finite-set analysis. Missing authentication and unsupported transfers reject.

`BackseatRally_CIA_VehicleMods.snowveil.lua` has an inner `SVBG 28/10` containing
51 prototypes, 766 constants and 2,213 blocks. The static candidate lifts all
2,123 graph-reachable blocks and passes the Luau AST parser. It was not run,
and behavioral equivalence is unverified. The original first/last edge hash
is a decoder-state check, not whole-stream cryptographic authentication;
prototype Adler-32 checksums and constant-store AEAD tags are checked separately.

## Supplied v3.8 specimens

| Specimen | Bootstrap prototypes | Constants | Blocks | Used instruction/terminator forms | CFG chains |
| --- | ---: | ---: | ---: | ---: | ---: |
| `wdw.snowveil.lua` | 84 | 1025 | 3540 | 27 / 11 | 536 |
| `wgre.snowveil.lua` | 80 | 1009 | 3514 | 28 / 11 | 526 |
| `download.lua` | 78 | 1007 | 3460 | — | — |

Both pass checksums and authenticated constant decoding. Their decoded SVBG
SHA-256 values are respectively
`605876cb09455c3f0a72fb8ef23f1c756aa499e203151800a4191e0bbf3ec0dc`
and `24472116e7e18d54cbbf25fdf151491fd01479712a07d13b117be07dc0613b93`.
These values are validation records, not decoder routing conditions.
The added `download.lua` also passes bootstrap authenticators, with decoded
SVBG SHA-256 `835e320f54ab6255aec69a23a30b62a76c0dd8d18ccb702a8185e56422972550`.

WDW now also recovers both protected functions, 57 constants and all 115
reachable main-VM blocks (118 decoded). The ordinary source produces the
five expected output lines, including `hello from the deobfuscation challenge`.
An earlier independently recovered source was compared against the original
authenticated main VM, with 257 XOR controls. This does not establish native
Roblox equivalence of the simulator or support for every SnowVeil variant.

WGRE now recovers its protected function, two constants and seven reachable
blocks (eight decoded); the ordinary program prints `worst obfuscator`.
Its 132-byte block framing is read from the actual decoder invocation.

`download.lua` now recovers one protected function and 25 constants, with 106
decoded blocks. Its 130-byte cipher blocks are deliberately not word-aligned.
The lifted program preserves Character/CharacterAdded selection,
WaitForChild, Humanoid WalkSpeed/UseJumpPower/JumpPower assignments and output
branches. Fourteen graph-reachable blocks are removed only through proven
constant conditions; one other block is graph-unreachable. Separate native
checks compared this source with the original authenticated main VM under
table-based Roblox-shaped environments with Character present and absent;
outputs and final Humanoid properties matched. WGRE also matched its original
authenticated main VM. These checks bypass bootstrap probes for validation
only, not bootstrap/SVCP data authentication, and do not claim full Roblox
userdata/runtime equivalence.

`r3wer.snowveil.lua` now uses the direct `SVBG` path: one function, five
constants, nine decoded/eight reachable blocks and two resolved dependencies.
It prints `hello reporterbot here` and `10`; ignoring dependencies would
incorrectly add string-valued registers.

The separately supplied `download.snowveil.lua` (not `download.lua`) uses the
direct `SVCP` path: one function, two constants, ten decoded/nine reachable
blocks. It prints `v3.8 passed lmao sigma 67`. Both recovered programs were
compared with their original authenticated main VMs in native Luau after
substituting only the separately modeled initializer values. Original main
authenticators were retained; bootstrap probes were not executed. This is
specimen validation, not a universal equivalence proof.

### Guarded mixer/nonce formulas

For a numeric checksum `S` and numeric mixer input `V`, the extracted DAGs
give the following successful-call transform (all shifts/rotates are bit32):

```text
A = S xor V
B = A xor lshift(A, left)
C = B xor rshift(B, right)
M(S,V) = lrotate(band(C + addend, 0xffffffff), rotate)

nonce(S,N):
  S' = M(S, salt xor N)
  N' = N + 1
  return S'
```

| Specimen | left | right | addend | rotate | salt |
| --- | ---: | ---: | ---: | ---: | ---: |
| `wdw.snowveil.lua` | 12 | 10 | 60500421 | 9 | 2044472543 |
| `wgre.snowveil.lua` | 3 | 8 | 3539556995 | 23 | 58179062 |

These parameters are decoded data, not a filename/selector lookup table in
the implementation. The formulas do **not** establish `S` or `N` at a decoder
call: earlier debug/environment probes, failure paths, heap effects and call
order must still be resolved. No payload or VM execution supplied the values.

### Remaining work for broader source recovery

- Strengthen full-handler/helper validation beyond recipe-form recognition;
  reject unsupported additional effects and changed dispatch conventions.
- Generalize search counters and cipher layouts beyond the supported
  profile; alternatively resolve probe dependencies rather
  than searching the decoder state.
- Expand main-VM lifting to other formats, captures, branched joins and dynamic
  multiple-return semantics, with fail-closed validation.
- Validate lifted source on independent payloads and unsupported variants.

The experimental semantic diagnostic remains partial. `.log4` counts only a
successful authenticated/syntax-checked lift as source recovery; other results
retain explicit partial metadata.
