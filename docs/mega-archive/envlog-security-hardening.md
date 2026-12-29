# Envlogger security hardening — 24 November 2026

The envlogger's AST/runtime analysis runs in a worker process rather than on
the Discord event loop. `envlog-isolation.js`, `bounded-process.js` and
`tools/analysis-job.cs` provide the resource boundary on Windows.

## Enforced limits

- The trusted launcher creates the worker suspended, assigns it to a Windows
  Job Object, then resumes it. Descendants share the job's aggregate memory
  quota and are terminated when the job closes, including detached children.
  The job permits at most 16 active processes.
- Analysis memory defaults to 768 MiB and cannot be raised through analysis
  options. Node's worker heap is separately limited to 256 MiB. Input source
  is capped at 4 MiB (updated 26 November 2026), the serialized request at 32 MiB,
  and ordinary worker output at 16 MiB. Detailed Luraph output has a separate
  32 MiB quota. Timeouts and cancellation terminate the process tree.
- Detailed 15.2 results use lossless gzip/base64 IPC, carrying the journal once
  and rebuilding its selected-run record view in the parent. The wire quota
  stays at 32 MiB; decompression is bounded independently at 128 MiB. Native
  journal frames escape bytes without hex-doubling plain text. Original per-run
  streams are preserved when the optional combined index exceeds its quota.
  The 400,000-event and 250,000-statement-per-block limits do not remove the
  independent native time, memory, wait, statement or output quotas.
- The worker receives an allowlist of environment variables rather than the
  bot's complete environment. The worker protocol rejects invalid/duplicate
  results. HTTP callback count, body bytes and deadlines are bounded.
- The shared analysis queue defaults to one active request. As of 26 November
  2026, waiting requests have no queue deadline or backlog cap, and repeat
  requests from the same user are accepted without a cooldown. Requests run in
  FIFO order; cancellation and failed tasks release their slots. Runtime time,
  memory and output limits apply independently after execution starts.
- Public HTTP targets are resolved and validated for every redirect. The
  connection uses the validated IP set while retaining the original hostname
  for TLS and HTTP. Private/reserved targets and mixed public/private results
  are rejected. Synthetic connector DNS answers use a validated public DoH
  fallback; they are not connected to directly.
- HTTP byte limits apply while reading decompressed streams. Runtime pipes
  and artifact reads also have byte quotas, so truncation occurs before
  unbounded output is accumulated or written.

## Verification and scope

`test/envlog-security.js` checks DNS rebinding, private redirects, streamed and
compressed response limits, queue failure/cancellation, stdout/stderr quotas,
aggregate process-tree memory, detached-child cleanup, bounded runtime
artifacts, event-loop responsiveness and the fixed maximum memory quota.
The complete `npm test` run completed with exit code 0; its final suite reports
13/13 Obscura checks passed. After the CLI packaging changes, the focused
SnowVeil suites also passed: 17/17 root tests and 8/8 source tests.

This is process/resource isolation under the current Windows account. The Job
Object does not create a restricted OS identity or a filesystem/network access
token; capability controls and public-fetch validation remain separate layers.
No claim of protection against arbitrary native-code compromise is made.

## Recovery status

The 15.2 native host observes actual hooked calls on a private implementation
thread before their replacements execute on the guest thread. Argument
descriptions use raw type/identity information without calling guest functions
or formatting metamethods. Observer budget failures preserve their error
identity and remain partial when a guest protected call catches them.

The native `setfenv` boundary preserves Luau validation and numeric stack levels
while shielding private implementation environments. `table` methods and
`loadstring` also use native boundaries. Error attribution checks the actual
innermost Lua frame before removing a private source prefix, so arbitrary guest
error strings and non-string error objects retain their identity.

Missing script HTTP responses raise an explicit offline error after recording
the request. A caught error still leaves a sticky coverage warning in the report
header; nested warning comments also make the result partial. Missing responses
are not represented as successful requests or executable symbolic bodies.
`getgc` currently exposes an explicitly incomplete empty inventory; private
runtime tables and closures are not exposed to implement heap enumeration.

Both `.l` and `.lph` grant recognized Luraph 15.2 a 240-second overall deadline
for their existing bounded attempts. Attempt time, memory, output and event
limits remain independent. Generic `.l` retains its 20-second deadline. Source
parsing accepts surrounding Discord fences without interpreting triple
backticks embedded inside protected strings as a separate code block.

Maze preserves its journal and reports `partial / waiting for child` when
`ReplicatedStorage.GetIcons` is unavailable. Missing child content is not
reported as a recovered payload.

SnowVeil's inner `SVBG 28/10` can be decoded and lifted through the production
recovery engine. The target contains 51 prototypes, 766 constants and 2,213
blocks, of which 2,123 are graph-reachable. Its candidate passes the Luau AST
parser. Record checksums and constant-store authentication are retained;
the outer first/last edge check is not whole-stream cryptographic authentication.
The bot and CLI label register output as partial, with
`sourceRecovered:false`, `executionValidated:false` and
`protectedPayloadExecuted:false`. Handler helpers and inlined effects are not
fully certified. The protected payload has not been executed.

The target's input SHA-256 is
`a7c36c899d7385bf9dd1cd19f1f3a1dc6f37ed3ffcf77c38438132158350657d`.
The production engine completed a fresh exhaustive search in 503.61 seconds,
with 13 GPU validation controls and three candidate keys. Only one passed
the original decoder checks. The generated candidate is 388,454 bytes, with
SHA-256 `99e8b6becdab995c7d352c0ea9c4886c6084a3c0083dd9e71fb1f2f270be6902`.
The source and its authentication report are saved under
`out/BackseatRally_CIA_VehicleMods.snowveil.lift.partial.*`; the input hash was
rechecked after recovery and the saved candidate was parsed again.
See `snowveil-static.md` for the supported layouts and recovery limitations.

## Bot restart

The earlier 24 November startup evidence is recorded in
`%LOCALAPPDATA%/Temp/opencode/bot-security-final-readiness.json`; its process
IDs are historical. Current Luraph 15.2 release/startup evidence is recorded in
`artifacts/lph-v152-release-native-errors-20261126/REPORT.json` and the adjacent
`startup-verified.json`, including process identity, executable hash and fresh Discord
readiness after the launching PowerShell exits.
