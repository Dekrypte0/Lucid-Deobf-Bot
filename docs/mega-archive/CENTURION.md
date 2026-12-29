# Centurion 26.2

Use `.cent` (alias `.centurion`) with a `.lua`, `.luau` or `.txt` attachment, or a fenced code block.

**Full high-level source recovery is not verified.** For the fingerprint-bound supplied sample, the command returns a compiled `.cent.candidate.lua` structured-source candidate plus `.cent.partial.json` validation evidence. When the separate readability assets pass their checks, it also returns `.cent.readable.lua` with literal propagation and named fields. Other recognized layouts retain the partial VM analysis route. A VM dump, execution trace, or compiling candidate is never labeled the original script.

The generic engine identifies a recognized program VM entry, interprets the preceding bootstrap with limited modeled libraries, and stops before invoking that factory. It exports the prototype tree, sparse instruction columns, constant descriptors, captured buffers and the original VM factory text. Table IDs preserve shared references. Buffer bytes use base64. Closure entries identify original AST locations; they are not recovered function source. The separate supplied-sample path uses verified native measurements, decoded constants and structured control flow, as documented below; its artifact is still a register-based candidate.

Bootstrap interpretation runs in one worker at a time, with operation, allocation, report-size, memory and time limits. Input code has no modeled filesystem, network, process or dynamic-code-loading APIs. This engine does not use the environment logger as a source-recovery fallback.

Local analysis:

```powershell
node tools/centurion.js samples/centurion/26.2.lua out/centurion/Tomato-obfuscated_3.cent.partial.json
npm run test:centurion
```

The CLI requires `--force` to overwrite existing files. The preserved sample is the exact original byte sequence, without the temporary `task.defer` stub used during the initial investigation. Tests verify its SHA-256 before running the unpacker.

## Offline recovery work

The development analysis tools have recovered all 662 first-layer constants and specialized 6,966 instruction slots across 39 prototypes. These results remain analysis artifacts; the public command has not gained verified source recovery.

The supplied readable anti-tamper reference is preserved byte-for-byte as `samples/centurion/antitamper-26.2.reference.lua` (SHA-256 `c5d8ab91517a1562a32a22716c32e9850877e50374e584702a892d0f7f59561d`). Its observation encoder is implemented in `src/lib/centurion-environment.js`. Tests compare the original reference under native Luau with JavaScript, including every possible string byte, masks, signs, rounding and large numbers.

The sample's numeric emitter differs from the reference for negative magnitudes below 0.5: after rounding to zero it clears the sign byte. `normalizeRoundedZero: true` selects this sample behavior; the default preserves the supplied reference's encoding. The captured sample helper is checked against both sides of the rounding boundary, negative zero, and a tiny negative value observed during the native-type run. Raw-byte encoding also preserves bytes added by integrity-failure paths.

The obfuscated sample uses a different per-build probe suite: its API observations include Path2D and GUI layout, whereas the reference includes sound effects, constraints and TweenService. Observation values, masks and initial rolling hashes must come from the corresponding build. Replaying the reference's final hash as the sample's key is not supported.

The captured sample's environment finalizer hashes the transformed transcript followed by both rolling hashes as big-endian words. It returns two 16-byte halves. The first half and the sample's two embedded salt strings are then hashed to form the 32-byte crypto prefix. This pipeline has been compared with the captured VM helpers using synthetic observations; this verifies the algorithm, not the unknown environment values.

`tools/centurion-crypto-context.js` isolates the sample's crypto tail, unlocks the four sealed constants using the validated native metadata key, constructs both callbacks and invokes their captured installer. Its diagnostic mode uses an explicitly artificial all-zero prefix. Tests confirm that the installer succeeds, the SHA-256 helper matches standard vectors, and the wrong prefix fails second-layer decoding. Forwarding-closure factory calls are excluded from the payload-descriptor boundary.

```powershell
node tools/centurion-analyze.js samples/centurion/26.2.lua recover
node tools/centurion-crypto-context.js --diagnostic
npm run test:centurion
```

The crypto-context report is `out/centurion/crypto-context.partial.json`. It explicitly retains `sourceRecovered: false` and `environmentPrefixVerified: false`. Diagnostic seed bytes are not recovered payload keys. The actual environment-derived prefix, nested prototype decoding and readable source lifting remain outstanding.

## Optional environment probes

`tools/centurion-live-probe.js` can prepare fingerprint-bound reference probes and a guarded copy of this exact obfuscated sample. The guarded copy replaces the payload continuation, imposes instruction and time limits, and destroys only the instances created through its tracked constructor. It captures selected crypto registers without entering the payload.

```powershell
node tools/centurion-live-probe.js reference
node tools/centurion-live-probe.js sample
node tools/centurion-live-probe.js sample-metadata --save
```

Generating these files does not execute them. The `--serve` option exposes the prepared script through a short-lived loopback endpoint and accepts bounded JSON probe reports at its random route. No verified live environment report has been obtained yet. A successful dispatch acknowledgement alone does not establish execution or validate a prefix. These probes are separate from the Discord command and its offline worker.

`sample-metadata --save` generates `out/centurion/sample-metadata.guarded-probe.luau`. When actually run in the target environment, it attempts to save `centurion-sample-metadata-report.json` through that environment's `writefile` API. If writing is unavailable or fails, it prints the JSON with the `CENT_REPORT_JSON` marker. This file has no loopback dependency and stops before the payload continuation. The metadata override is explicit and uses the independently recovered first-layer native metadata hash.

## Native-type diagnostics

`tools/centurion-lune-probe.js` combines native Lune value types with the existing offline Instances and GUI models. The bridge recognizes native UDim2 values in property checks, Path2D control points, and curve coordinate extraction. It also adapts coroutine self-defer, the zero-argument BrickColor constructor, rotation-order enums, and signed-int16 constructor inputs. These adaptations do not establish Roblox engine parity. The sample requires a Lune palette implementation matching the 0-based palette behavior checked by `tools/centurion-offline-probe.js`; the current local analysis uses a separately installed Lune 0.11.2.

```powershell
node tools/centurion-lune-probe.js
node tools/centurion-lune-probe.js --expected-stack-delta --decode-only
node tools/centurion-validate-environment.js out/centurion/sample.lune-native-environment.expected-stack.decode.partial.json
```

`--expected-stack-delta` is a diagnostic hypothesis: it replaces the table.sort callback stack difference with the two frames required by the sample. It is recorded in the report and must not be represented as an observed target-environment value. With this hypothesis, the native-type run completes 98 observations and 1,013 raw bytes; both typed and raw hash calculations match the VM. That candidate still fails second-layer deserialization in both the bounded JavaScript evaluator and native Luau. Without the hypothesis, the stack check records failure 36939.

`--decode-only` permits the dataset loader to run but intercepts its decoded-prototype factory call before it can create or execute the protected program. Reports distinguish reaching the original continuation from reaching a structurally checked decoded factory. A buffer bounds failure is a decoding failure; it does not by itself identify which environment observation or decoder assumption is wrong.

`tools/centurion-validate-environment.js` accepts offline reports or the JSON saved by the live probe. It reconstructs the prefix from raw bytes, checks any captured VM prefix, compares all six callback seed bytes when present, verifies the captured hash and transcript helpers, and attempts the guarded second-layer loader. It saves a separate `.prefix-validation.partial.json` report. Neither successful transcript verification nor installing the callbacks is reported as source recovery.

## Data-only second-layer checks

`tools/centurion-sample-serialization.js` implements the data grammar of the captured sample's `O`, `Uv`, and `Nm` readers. It is fingerprint-bound and limits bytes, entries, nesting, and integer continuations. Tables remain Maps, buffers remain Buffers, and trailing bytes are rejected by default. It preserves the reader's unusual fallback tags, sparse signed arrays, run-length arrays, and opcode extensions. Tests compare every tag and the complete captured second-layer container with the original bounded evaluator. This parses the container; the protected prototype data inside it still needs the correct environment-derived key.

Before allocating entries, the reader checks provable minimum byte requirements: one per array value or opcode, two per map pair or run, and one bitmap byte per eight sparse slots. These checks distinguish truncated data from a resource stop without enforcing an invented relationship between an RLE header's declared size and its decoded runs.

`tools/centurion-prefix-check.js` screens five independently encrypted root fields: unused factory metadata, a numeric variant, a capture table, instruction streams, and constant metadata. The current screen is versioned `loader-consumed-values-v3`. The actual factory does not read its eighth argument, `Le`, which receives the first metadata field. Its type and sign therefore do not constrain the screen. The original loader takes only `O`'s first return and discards the cursor: a valid value followed by unused bytes is accepted. Tests demonstrate this with synthetic plaintexts through the captured loader, stopping before the decoded factory. Labeled map values establish that fields four and five supply `V` and `h`; each factory branch indexes these arguments. They therefore join the capture value as required tables. Reader resource limits produce an inconclusive survivor for guarded loading rather than an automatic rejection.

Reports predating v2 used a stricter metadata assumption and required full field consumption. Their rejection counts do not cover the larger candidate set. `out/centurion/path2d-third-field-check.partial.json` is retained as historical evidence; its trailing-byte explanations must not be treated as current loader constraints. V2 retained consumed-value semantics but screened only three fields and lacked the minimum-byte prechecks. The default standalone deserializer still rejects trailing data unless `requireEnd: false` is explicitly requested.

The twelve v2 modeled searches tested 678,168 combinations and retained 21 prefixes; no guarded load reached the decoded factory, and five stopped at resource limits. Their unchanged reports are indexed in `out/centurion/consumed-values-v2-search-summary.partial.json`. `out/centurion/consumed-values-v3-recheck.partial.json` rechecks those 21 retained prefixes only: 18 fail proven byte bounds in field three, including all five former resource stops; the other three fail the table requirement in field four. It does not claim to rerun the other combinations. `out/centurion/root-field-audit.partial.json` records the labeled synthetic mapping, and `root-field-uses.partial.json` records relevant factory indexing expressions. Neither artifact contains a recovered environment key.

`tools/centurion-search-prefixes.js` derives observation masks from specialized arithmetic slices and recomputes their rolling-hash dependencies for each candidate. It validates those masks against every complete input report, deduplicates values with identical serialized bytes, and retains at most 32 near misses, prioritizing those that reached more fields. Chained hypotheses retain earlier fixed observations and their labels; reopening a fixed value removes its stale fixed-value entry.

`tools/centurion-search-path2d.js` bounds diagnostic tangent alternatives to at most eight float32 ULP in either direction. It can test raw derivatives or unit tangents while fixing the scale coordinates to zero for offset-only paths. These independent combinations are hypotheses, not captured engine outputs.

```powershell
node tools/centurion-lune-probe.js --expected-stack-delta --path2d-ordered --path2d-unlaid --random-truncate --decode-only
node tools/centurion-search-path2d.js --radius=8 --pin-random out/centurion/sample.lune-native-environment.expected-stack.path-ordered.path-unlaid.random-truncate.decode.partial.json out/centurion/sample.lune-native-environment.expected-stack.path-ordered.path-unlaid.decode.partial.json out/centurion/sample.offline-environment.expected-stack.partial.json out/centurion/sample.lune-native-environment.expected-stack.partial.json
```

`--random-truncate` is another scoped diagnostic hypothesis: truncate fractional negative Random seeds toward zero rather than use the existing model's floor conversion. It changes six observations across two generators, including Shuffle. It does not change the production runtime. `--pin-random` preserves all six observations from the first input report as one correlated choice while varying Path2D and other recorded alternatives. Earlier searches used the stricter pre-v2 screen; those results are historical, and all reports retain `sourceRecovered: false` and `environmentPrefixVerified: false`.

`--int16=floor|truncate|nearest` selects a diagnostic conversion before signed 16-bit wrapping, retaining native Lune vector arithmetic. The default remains `floor`. The four observations at PCs `3537`, `3916`, `2738`, and `3677` become `[-27316, -25520, 3658, -4426]`, `[-27315, -10760, 3659, -4426]`, and `[-27316, -10760, 3659, -4425]` respectively. These are correlated model alternatives; none establishes Roblox constructor behavior. Both additional decode-only probes still fail before the decoded factory. Production datatypes are unchanged.

## Small standalone API probe

`tools/centurion-component-probe.luau` measures the sample's six Random observations, eight Path2D float-bit observations, Color3 hex output, and four integer-vector observations using the original inputs. It does not load the protected sample. It creates an unparented ScreenGui hierarchy, records coordinate conversions and absolute size, then destroys that hierarchy. Results use the `CENT_SAMPLE_COMPONENT` marker; `CENT_SAMPLE_COMPONENT_BEGIN` is printed before API measurements. Stage errors are included in the report.

The probe is tested against the explicitly labeled native-Lune diagnostic model. A confirmed Roblox report is still missing: the connected client acknowledged dispatch of a short standalone probe, but the console returned neither its start marker nor its report. This does not establish whether execution occurred. Component measurements would resolve selected model assumptions; they would not by themselves validate the entire 98-observation environment transcript or recover source.

`tools/centurion-component-values.js` imports the JSON object printed by that probe. It checks the sample fingerprint, known PCs, value kinds, complete shuffle permutations, color strings, and finite exact integers. A failed stage cannot pin even its partially recorded observations. Complete stages are pinned together, and all later observation masks are recomputed. Remaining recorded alternatives pass through the current versioned screen; at most eight survivors are checked with the captured loader, intercepted before the decoded factory. Importing a report never asserts that its origin is authentic or sets either recovery flag to true.

```powershell
node tools/centurion-component-values.js path/to/component-report.json out/centurion/sample.offline-environment.expected-stack.partial.json out/centurion/sample.lune-native-environment.expected-stack.partial.json
```

## Correlated Random diagnostics

The official Luau `VM/src/lmathlib.cpp` verifies the PCG multiplier and increment used by the local model, but implements `math.random`, not Roblox's `Random` userdata. `math.randomseed` there accepts a signed 32-bit seed. It does not establish the userdata's 64-bit seeding or integer draw implementation. The official `Random.yaml` documentation describes floor conversion in prose and truncation toward zero in its seed parameter, so it does not settle negative fractional seeds. Its Fisher-Yates description also does not specify traversal direction or internal draw width.

`tools/centurion-random-hypotheses.js` provides a sample-bound wrapper around a bounded, standalone BigInt generator for labeled diagnostic alternatives. Its existing reverse/32-bit baseline agrees with the six saved observations for both seed conversions; the truncate baseline also agrees with the standalone probe in the scoped Lune model. The additional families vary scaled 32/64-bit integer draws and forward/reverse Fisher-Yates. Each family preserves all six correlated observations, generator advancement, and the shuffle permutation. These alternatives are not measured engine behavior and do not change production Random. The exact-product `word64` hypothesis does not model the third-party implementation's general wide-range split-product arithmetic; published narrow-range comparisons do not validate it.

`tools/centurion-search-random.js` combines the six additional Random families with three int16 conversions and derivative/unit Path2D tangents within two ULP, using zero position scales. It excludes the two previously searched reverse/32-bit baselines. The versioned screen and all rolling masks are recomputed for every candidate. All 36 families completed: 45,000 combinations, no screen survivors. Results are indexed in `out/centurion/random-hypotheses-search-summary.partial.json`. This result excludes only the stated model combinations; it does not establish engine observations or recover source.

```powershell
node tools/centurion-search-random.js out/centurion/sample.lune-native-environment.expected-stack.path-ordered.path-unlaid.random-truncate.decode.partial.json out/centurion/sample.lune-native-environment.expected-stack.path-ordered.path-unlaid.decode.partial.json out/centurion/sample.offline-environment.expected-stack.partial.json out/centurion/sample.lune-native-environment.expected-stack.partial.json
```

## Independent numerical comparisons and REE diagnostics

The numerical comparisons use `Anime-Vanguards/roblox-engine-emulator` pinned to commit `6582c118dbed0748169aee20bd2ce5956330040a`, specifically `src/path2d.rs`, `src/lua/types.rs`, and `tools/parity/{probes,expected}/{path2d,random}.{luau,txt}`. Its fixture headers identify Studio `0.747.0.7471481`, Path2D capture date November 14, 2026, and Random capture date November 19, 2026. These are third-party published captures, not Roblox observations collected in this session. The source repository's license is GPL-2.0; no third-party source module or executable has been added to the production bot.

`tools/centurion-path2d-hypotheses.js` independently evaluates a bounded float32 cubic, measures length with adaptive midpoint chords, and parameterizes arc length with 32 RK4 steps. The existing runtime already uses RK4; the earlier description of its current arc inversion as a 1,024-segment polyline was incorrect. Regression comparisons cover the published cubic length and four arc positions/tangents, including the endpoint residual. Singular curves fail explicitly. All eight correlated sample observations match the ordered/unlaid Lune diagnostic and REE component output. The alternative sized-parent model divides positions by the truncated 1,024-pixel dimensions; neither parent model is promoted to verified engine behavior.

`--random-weighted` selects `a * (1 - u) + b * u` in the scoped Lune diagnostic. The standalone BigInt helper supports the same explicitly named `numberMode`. With the sample's truncated negative seed, the low NextNumber word at PC `2596` changes from `1680081309` to `1680081308`; the other five Random observations stay the same. With the floored seed, both interpolation forms produce the same six sample observations. Tests compare the weighted helper with the published unit-number, bounded-number, and narrow-integer sequences for seeds `0`, `42`, and `-7`, and with the weighted standalone probe under Lune. These comparisons do not validate all Random methods or seed/range edge cases.

`tools/centurion-ree-probe.js` runs the unchanged standalone component probe or the fingerprint-bound decode-only sample under a separately installed REE `0.17.0`, using an isolated temporary project, offline mode, and process/wall limits. Reports explicitly set `backend.observedEngine: false`. REE's print-argument separator is a space; the adapter normalizes only structured diagnostic markers to the tab separator expected by existing readers. Original messages remain in `summary.output` and, when normalization changes a message, in `rawMessage`. Reprocessing the two saved reports repaired their parsing without replaying either completed engine call.

The component report contains all 19 observations and no stage failures. `out/centurion/sample.ree-sample.metadata.expected-stack.partial.json` contains all 98 observations, 1,013 raw bytes, matching raw and typed rolling hashes, and no recorded integrity failures. Its candidate prefix is `8659fbdf8b361a735ce7871da7bdf76b6dab5d9ff9227e38d3bc8a42e4f85225`. Isolated validation matches the captured prefix and all six callback seed bytes, verifies six hash vectors and twelve transcript vectors, then fails root decoding with a buffer-bounds error. The v3 screen rejects that candidate in field one. A self-consistent transcript is therefore still not an environment key.

The decoded-factory interceptor now records arrival and bounded structural diagnostics before stopping. It no longer treats unused argument eight (`Le`) as a register count, constrains its type/sign, or labels argument fourteen as a verified parameter count. A native-Luau regression supplies negative, fractional, string, table, boolean, and nil metadata; every case stops at the capture boundary without executing the factory. Factory arrival itself never sets source recovery or environment-prefix verification to true.

`tools/centurion-search-ree.js` preserves six Random values, eight Path2D values, four int16 values, the two grid-cell values, and the two constrained-value reads as correlated groups. It tests three distinct recorded/model Random sequences, two parent hypotheses, three int16 conversions, and each complete recorded grid/constrained pair. Other recorded property alternatives can still combine backends and are labeled accordingly. All 72 families completed: **1,152 combinations, zero screen survivors, zero decoded-factory arrivals**. Results are saved in `out/centurion/ree-correlated-search-summary.partial.json`. The earlier exploratory `ree-correlated-prefix-search.partial.json` tested 256 independent property combinations; it is a separate, overlapping search, not additional unique coverage.

```powershell
$env:REE_BIN = Join-Path $env:OPENCODE_TMP 'centurion-ree-0.17.0\ree.exe'
node tools/centurion-ree-probe.js component
node tools/centurion-ree-probe.js sample --metadata --expected-stack-delta
node tools/centurion-search-ree.js out/centurion/sample.ree-sample.metadata.expected-stack.partial.json out/centurion/sample.lune-native-environment.expected-stack.path-ordered.path-unlaid.random-truncate.decode.partial.json out/centurion/sample.offline-environment.expected-stack.partial.json out/centurion/sample.lune-native-environment.expected-stack.partial.json
```

## Complete relative-stack and property-order audits

PC `1397` records a rolling digest of relative error-handler stack depths, not error text. `tools/centurion-stack-probe.js` derives the original 55-function check table from the fingerprint-bound disassembly and native-name metadata. It verifies the later `table.unpack`, `math.sqrt`, and `table.find` bindings directly against their instructions. The standalone native Luau probe also reproduces the missing-argument checks at indices `101..105` and the callback checks at `201/205/209`. Each group is folded relative to its own non-callable baseline, in the sample's actual group order, with multiplier `8159`.

The saved native report, `out/centurion/sample.native-luau-stack.partial.json`, contains **63 measurements** and digest `1186304694`, matching REE's complete stack group. Its Luau executable SHA-256 is `9b0181083a16ac8022189ad17fffc1ddc3eced1780f4c631051909e3f5581eb9`. All 54 callable entries in the first group have relative depth one; the secondary deltas are `[0,1,1,1,1]` and the callback deltas are `[2,2,0]`. Lune differs at `rawset` and `table.freeze`, and also succeeds on the missing-argument `getmetatable` and `tostring` calls, storing zero at indices `103/104`. Including all those differences reproduces Lune's digest `499986102`. The standalone CLI measurements remain distinct from a Roblox execution.

`--audit-environment` adds bounded property inputs, cached reads, and every stack group to the guarded sample report. Audit version two also preserves the single interleaved sequence of eleven property write/read events. Its output suffix is `.audit-v2`; older `.audit` reports retain their original raw output. The REE version-two audit preserves the same 98 observations, 1,013 transcript bytes, rolling hashes, and rejected candidate prefix as the earlier report. The protected factory remains intercepted.

The interleaved sequence establishes that the constrained-value cache is read after `MaxValue` changes from `9.91` to `-17.411`, and the Humanoid cache is read after `MaxHealth` changes from approximately `198` to `136`. `tools/centurion-property-hypotheses.js` replays those exact writes and read positions, independently varying no clamping, clamping on value writes, and clamping on both writes and limit changes. It does not copy the emulator's cached read values into a model. For constrained values the three `(current,cached)` observation pairs are `(35239,112000)`, `(-17411,9910)`, and `(-17411,-17411)`; the modeled cached health alternatives are `231`, `198`, and `136`. These are explicit diagnostic hypotheses, not verified Roblox setter behavior.

With `--property-audit`, `tools/centurion-search-ree.js` pins the complete measured stack digest and tests all nine property-setter combinations with the existing whole Random, Path2D, int16, and grid-cell groups. The new run completed **324 families / 1,296 combinations / zero screen survivors / zero decoded-factory arrivals**. Its report is `out/centurion/ree-correlated-property-search-summary.partial.json`; it is separate from the earlier search and overlaps some of its candidates.

`tools/centurion-search-native-path.js` separately pins the native stack digest, weighted/truncated Random sequence, and REE's int16 sequence, then varies each of four tangent bit patterns within eight ULP. Grid-cell and constrained-value pairs remain correlated, positions use the unlaid-parent model, and the other choices come from the saved reports. All **32 families / 2,672,672 combinations** completed with **zero screen survivors and zero decoded-factory arrivals**, in approximately 674 seconds of recorded search time. The report is `out/centurion/native-stack-path-radius-8.partial.json`. This run uses the earlier recorded property pairs, so it does not cover the full product of the new limit-update hypotheses and the tangent ULP ranges. Neither search establishes environment correctness or source recovery.

The rejection counts by field are `[2113275,556244,3149,4,0]`. The four candidates whose screens reached field four were additionally checked with the captured bounded loader via `tools/centurion-prefix-check.js`; none reached the decoded factory. Three stopped on buffer bounds, while one stopped on an evaluator assertion combining an invalid-key check with a table-size bound. That assertion does not independently resolve the native loader's behavior. Each full diagnostic is retained as `out/centurion/prefix-check.<prefix>.partial.json`; no completed loader call was replayed to obtain the same report.

```powershell
node tools/centurion-stack-probe.js
node tools/centurion-ree-probe.js sample --metadata --expected-stack-delta --audit-environment
node tools/centurion-search-ree.js --property-audit out/centurion/sample.ree-sample.metadata.expected-stack.audit-v2.partial.json out/centurion/sample.lune-native-environment.expected-stack.path-ordered.path-unlaid.random-truncate.random-weighted.int16-truncate.decode.audit.partial.json out/centurion/sample.offline-environment.expected-stack.partial.json
node tools/centurion-search-native-path.js --radius=8 out/centurion/sample.ree-sample.metadata.expected-stack.audit.partial.json out/centurion/sample.lune-native-environment.expected-stack.path-ordered.path-unlaid.random-truncate.random-weighted.int16-truncate.decode.audit.partial.json out/centurion/sample.offline-environment.expected-stack.partial.json
npm run test:centurion
```

At this earlier stage, the full Centurion regression run passed **47 tests, zero failures, zero skips**, including complete stack folding, binding verification, interleaved audit capture, and the difference between value-write and limit-update clamping. The Potassium heartbeat dispatched to Roblox PID `24660` returned an acknowledgement but no console marker; a matching marker was also absent from the local Roblox logs. That particular dispatch supplied no Roblox measurements.

The environment-transcript blocker described in the historical sections was subsequently resolved by the genuine Roblox capture below. High-level reconstruction and whole-program equivalence remain incomplete; `.cent` retains `sourceRecovered: false`.

## Verified Roblox capture and structured source candidate — December 2, 2026

`out/centurion/sample-decode.live-1796215866830.json` is the completed guarded Potassium capture. It contains all **98 observations**, **1,012 raw transcript bytes**, matching raw/typed rolling hashes, no integrity failures and no metadata override. The observed prefix is `78577020f5e5e166bbbbc8f2ce0d18b4c4f58e405f5be4a07dc7511ebd14e603`; the callback seed bytes are `[69,116,27,252,148,44]`. The final rolling hashes are `714905603` and `2397770193`. The capture stops at the decoded factory; it does not execute protected payload closures.

`tools/centurion-recover-payload.js` independently decodes and deep-compares every **183 second-layer descriptors** and **843 constants** with that report. All 183 measured lazy seed callbacks return `2`. The verified payload-data SHA-256 is `ee89abb7b2de3cea11f8b722e4c68afadf9c4f10def35a2b8f02349880905eb0`. The supplied anti-tamper reference remains structural guidance; its different constants are not substituted into the sample.

The first-layer and second-layer lazy resolvers use overlapping numeric constant IDs. Interception is restricted to the second-layer proxy shape, including its child-token map at `-3`; intercepting the first-layer mutator's constant namespace previously replaced a numeric operand with the unrelated string `"__concat"`. Fixing that namespace collision allows the actual bytecode mutator to decrypt the remaining instruction blocks. Apparent out-of-bounds endings are not replaced with artificial returns.

The current payload lift contains **184 prototypes**, **13,771 instruction slots**, **12,591 reachable instructions**, **zero unresolved instructions**, and no invalid reachable jumps. All prototypes structure successfully, producing 2,662 basic blocks and 58 natural loops. Closure constructors, shared capture cells, cached closure identity, vararg counts and trailing nil results are retained. A 644-instruction first-layer helper is also emitted as structured source rather than depending on the original VM dispatcher.

Generated and checked artifacts:

- `out/centurion/payload.verified-data.json`: independently checked descriptors/constants; `sourceRecovered: false`.
- `out/centurion/payload.disassembly.partial.json`: specialized instruction statements, frames, explicit control flow and reachable validation.
- `out/centurion/payload.source.candidate.luau`: self-contained structured source for all 184 prototypes and one helper. It retains register storage and generated temporary names; it is not the original high-level source.
- `out/centurion/payload.source.validation.json`: syntax, dependency closure and native Lune compilation checks. The source SHA-256 is `58d284ead007a3f1af631b08a98741c3adf9ef9995374ef4182a409f9fc43a9a`.
- `out/centurion/payload.flow.validation.json`: **636 synthetic traces**, covering every one of the **12,591 reachable instructions**, with matching instruction order and condition-evaluation order before/after structuring. Payload statements are replaced by inert instruction markers; this is control-flow verification, not whole-program equivalence.
- `out/centurion/payload.mutator.validation.json`: **93 captured decoder calls** on independent argument-table copies, comparing original and lifted helper returns and mutations. All comparisons match; payload closures are not invoked.
- `out/centurion/payload.handlers.validation.json`: **68,693 successful synthetic handler comparisons**, **3,037 rejected cases**, **zero bounded cases**, **zero mismatches**. The full run selected 11,955 instructions and covered 11,831 with at least one successful case. The remaining 636 reachable instructions were excluded by the constructor/helper/environment filter; 124 selected instructions had only rejected cases. This is not whole-program equivalence.

`src/lib/centurion-candidate.js` binds delivery to the exact input fingerprint and the independently checked source hash. It requires all four base validation records, complete control-flow coverage, the helper audit and the full synthetic handler report. The latter is checked against its pinned source/results hashes, unique prototype IDs, row accounting and recorded totals. Focused runs, stale source bindings and claims of complete handler equivalence are rejected. Missing, changed, oversized or inconsistent base assets fall back to the generic partial worker. The base source and four validation files listed above must accompany deployment. Regenerating a different candidate requires reviewing its evidence and updating the pinned source hash; arbitrary uploaded samples cannot opt into this path.

For the recognized supplied sample, `.cent` delivers the candidate and validation JSON together for `.lua`, `.luau` and `.txt` attachments, plus the independently gated readable view when available. Both source attachments bypass comment/junk display cleanup and are tested against their pinned SHA-256 after attachment construction. The command never promotes `sourceRecovered` or `equivalenceVerified` to true. No bot restart, commit, push, or protected payload execution is performed by these changes.

```powershell
node tools/centurion-recover-payload.js out/centurion/sample-decode.live-1796215866830.json --source
node tools/centurion-verify-structure.js
node tools/centurion-verify-mutator.js out/centurion/sample-decode.live-1796215866830.json
node tools/centurion-check-source.js out/centurion/payload.source.candidate.luau
node tools/centurion-verify-instructions.js out/centurion/sample-decode.live-1796215866830.json --progress
node tools/centurion-refine-source.js
node tools/centurion-verify-mutator.js out/centurion/sample-decode.live-1796215866830.json --source=out/centurion/payload.source.readable.luau
npm run test:centurion
```

The latest full Centurion suite passes **88 tests, zero failures, zero skips**, including branch folding, nested-function ranges, byte-string comparisons, logical result adjustment, unused-temporary handling and pinned-source reproducibility. The separate shared delivery/comment/junk regressions pass **61 tests, zero failures, zero skips**. These verify the bounded generic worker, sample fingerprint gating, unchanged source attachment bytes, partial-quality reporting, capture/vararg behavior and structured-loop cases. They do not establish equivalence of the entire protected application or recover its original local names.

`test/centurion-source-native.js` executes only fabricated source programs in native Lune. It checks shared capture cells, distinct closures, cached identity, independent invocations, loop continuation and exits, temporary-variable scope, trailing nil result counts, simultaneous assignment destinations, metamethod observations and error order. The real protected payload is not executed by these tests.

`tools/centurion-verify-instructions.js` separately compares individual original VM handlers and their lifted statements on synthetic register banks, frame values and inert callbacks. Constructor/environment-dependent instructions are excluded. A callback cap and per-case operation budget keep fabricated iterators bounded. Rejected input types and exhausted budgets are recorded separately from successful comparisons. This diagnostic cannot promote whole-program equivalence; its report must be read with its coverage and exclusions.

## Readability refinement

`tools/centurion-refine-source.js` derives `out/centurion/payload.source.readable.luau` from the unchanged pinned candidate. Its SHA-256 is `120b4923a71b0e11f6ffdf711dafc04086a14e21c07eb52e1a91db968b421150`. The pass resolves **217 constant temporary guards** (including 213 empty, unexecuted branches), substitutes **952 known literal register reads**, removes **976 overwritten scalar stores** and renders **568 literal field accesses** with names. It also simplifies **90 constant-left logical expressions** and removes **1,507 unreferenced scalar temporaries**, including **1,030 complete declarations**. The source shrinks from 998,628 to 896,958 bytes. It still contains register tables and generated names.

Temporary guards are resolved only from scalar constants and uncaptured `temp_*` locals; a local used by a nested function is excluded, and loop boundaries discard temporary facts. Selected branches keep a native `do` scope. Propagation and store removal then operate only while the bank is private: they stop before its table identity or a capturing closure can escape, including an escape inside either remaining branch of a conditional. Unknown writes, dynamic reads, unsupported statements, branch merges and loop boundaries discard the relevant facts or pending removals. Loop-carried constants and `repeat` continuation paths are not inferred. Source edits use byte offsets; UTF-8 text, binary escape sequences, signed zero, nil/false values, result counts and keyword field names are preserved. Calls and observable table accesses retain their order.

Nested register functions inside an already folded branch retain that branch's source ownership, avoiding overlapping edits. Logical simplification examines only literal scalar left operands, uses Lua truthiness (including truthy zero and empty strings), and groups the selected expression to preserve one-result adjustment for calls and varargs. Temporary removal counts references by lexical binding, including nested captures. It removes only unreferenced `temp_*` names from uninitialized declarations or single-name declarations with literal scalar initializers. Initializer calls, multi-result assignments, annotations and captured bindings remain intact.

`out/centurion/payload.refinement.validation.json` binds the readable view to the base hash and records syntax, dependency closure and native Lune compilation. The separately checked `payload.refinement.mutator.validation.json` extracts only `helper_0` from the actual readable file and compares it with the original decoder on all **93 captured calls**, including returned values and argument-table mutations. Its result digest matches the base helper audit: `d055771846d47288e931ded3a1de5175cd0eedfc7cf1fca5b08f468a88d58376`. The remaining payload functions are not executed by this audit.

To deploy the optional readable attachment, include its source, refinement validation and refinement helper audit alongside the five base assets. Missing or inconsistent optional assets omit only the readable attachment; the verified base candidate remains available. Both whole-program recovery flags remain false. The native tests compare fabricated original/refined programs for branches, loops and continuation paths, dynamic indices, simultaneous assignments, escaped tables, metatable callbacks, independent captured state, binary/UTF-8 strings, logical result adjustment, initializer effects and observable failures.
