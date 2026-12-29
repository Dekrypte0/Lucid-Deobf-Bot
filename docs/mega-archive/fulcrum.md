# Fulcrum deobfuscation and environment logging

Use `.fulcrum` (alias `.fulc`) with a Lua/Luau attachment, code, URL or reply. Discord shows **Choose a method**, with a green **Env Log** button and a gray **Deobf** button beside it. Only the command author can choose. The buttons close after a choice and expire after two minutes without running analysis. Explicit `--envlog`, `--deob` and `--static` flags skip the chooser.

**Env Log** produces a beautified `.fulcrum.envlog.lua` trace, a `.fulcrum.events.json` event journal and a `.fulcrum.runtime.report.json` diagnostic report. The journal preserves the captured event order, arguments, timing and thread information provided by the runtime, including events omitted from the readable trace. Existing runtime truncation and capture limits still apply. The report includes event counts, missing HTTP responses, module dependencies, scheduler statistics, errors and stopping reasons. Complete `loadstring` sources are exported with exact bytes and hashes; up to eight also receive separate `.pretty.lua` copies under a shared 15-second formatting budget, without invoking them. Discord bundles excess captures into `.captured.json.gz` and compresses large diagnostic attachments.

**Deobf** produces a `.fulcrum.deobfuscated.lua` code candidate and a `.fulcrum.deob.report.json` report. A separate environment trace, event journal and complete sources intercepted by `loadstring` are also exported. This remains partial deobfuscation, with unresolved VM code retained. The local CLI and library still default to deobfuscation.

The decoder pass executes recognized local data functions and constant library calls in a separate Luau process. Confirmed results replace the original calls, then feed arithmetic folding and dispatcher recovery. It accepts immutable scalar/function captures and rejects external writes, writes through argument tables, unsupported calls and environment mutation. Binary strings, multiple returns, zero returns and grouping are preserved. Calls that fail or exceed a batch limit remain in the candidate. Unvisited branches and declared functions remain in the Lua output.

Private constructor tables retain fields that closures cannot change. The analysis removes discarded aliases from its escape checks, follows bounded conditional write indices and revisits guards when another closure invalidates a field. An escaping table or an unbounded write still discards its known values. These checks improve dispatcher recovery without using observed runtime values as constants for unvisited paths.

Captured sources receive their own decoder pass. A simple, unconditionally invoked `loadstring` envelope can be replaced by the matching complete captured chunk. Up to four nested envelopes are peeled, preserving invocation arguments and return handling. Other wrappers remain intact. Each exact capture and its `.decoded.lua` candidate have separate hashes; a captured but uninvoked function is never forced to run. Discord bundles extra captures in gzip JSON when the total attachment count would exceed ten.

The original input also runs in the isolated Roblox simulator with process-tree memory, output and wall-clock limits. Filesystem APIs use a virtual filesystem. Runtime HTTP requests are recorded without making network requests. Missing responses stop that stage rather than substituting invented code. Returned functions are not called just to expand coverage. A trace describes the observed run; it does not recover unvisited branches or certify whole-program equivalence. Decoder batches have a 256 MiB process-tree limit, five-second deadline and 4 MiB output budget. The pass assumes stock Luau library functions; explicit writes to libraries or environments disable the affected evaluation.

For local processing:

```powershell
node tools/fulcrum.js "C:\path\input.lua"
node tools/fulcrum.js "C:\path\input.lua" --http-map responses.json --timeout 30000
node tools/fulcrum.js "C:\path\input.lua" --envlog
node tools/fulcrum.js "C:\path\input.lua" --static
npm run test:fulcrum
```

The CLI writes artifacts beside the input and refuses to overwrite any existing artifact, including the separate `.deobfuscated.trace.lua`. An optional second argument selects the Lua output path. Captured Lua retains its exact bytes, with separate SHA-256 hashes. `responses.json` maps HTTP/HTTPS URL strings to known response text (UTF-8 JSON; at most 32 entries and 4 MiB of response bodies). This supplies data to the simulator without requesting the remote server. Use `.fulcrum --envlog`, CLI `--envlog`, or library mode `envlog` for trace-only output.

The library entry point is `require('./src/lib/fulcrum').run(source, { encoding: 'utf8' })`; attachment text uses `encoding: 'latin1'`, or supply a Buffer directly. Runtime options include `httpMap`, `moduleMap`, `fileMap`, `placeId`, `playerIdentity` and `timeoutMs`. Reports retain native evaluation counts, residual dispatchers, runtime status, observed coverage, stop reasons, capture completeness and process limits. No result claims recovered original names or verified whole-program equivalence. `sourceRecovered` stays false.

## Optional static cleanup

Use `.fulcrum --static`, the CLI's `--static` option, `run(source, { mode: 'static' })` or `runStatic(source)`. This writes `.fulcrum.partial.lua` and `.fulcrum.report.json` without executing input-defined code.

The pass folds scalar arithmetic, prunes constant branches, expands bounded initialization loops and builds control-flow graphs for recognized arithmetic and single-register numeric dispatchers. Mutable data registers remain dynamic. Unknown calls invalidate mutable facts, and unsupported states retain their dispatcher. Functions and encrypted string helpers can remain in the candidate.

Beautify runs automatically for every successful library, bot and CLI result. It uses four-space indentation, precedence-aware parentheses, multiline calls/tables/signatures and `elseif` chains. Printable ASCII string escapes are decoded; binary and Unicode literals preserve their source spelling. Explicit grouping that limits a call or varargs to one result is retained.

A bounded cleanup pass removes unused local bindings, inert dead assignments, unreachable suffixes and redundant `do` blocks. It protects captured cells, preserves effectful calls and table writes, and keeps scopes containing live local declarations. Recognized library aliases receive unique names such as `string_byte_fn`; other identifiers are not claimed to be recovered source names. The report's `formatting` object records the printer settings and cleanup counts.

Static results remain **partial**. Original source, original names and whole-program equivalence are not recovered. A successful static result has passed Luau AST parsing; that does not establish runtime correctness. The static mode never executes input-defined functions. Differential static tests execute the small fixtures written in `test/fulcrum.js`; runtime tests exercise the simulator in `test/fulcrum-runtime.js`. `test/fulcrum-deob.js` compares dynamically decoded trusted fixtures with their inputs and checks layer peeling, hostile decoder limits and delivery.

Reports include input/output SHA-256 digests, byte sizes, transformation counts, recognized dispatcher sites and retained-site reasons. State counts cover the emitted CFG; they do not measure the percentage of original program behavior recovered. Duplicate emitted functions can result from structuring shared CFG regions.

Analysis runs in a worker with a memory limit, an operation budget, a deadline and at most two concurrent jobs. The bundled `vendor/luau/luau-ast` parser is required. UTF-8 source bytes are preserved; malformed UTF-8 is rejected. Results exceeding 16 MiB are rejected.
