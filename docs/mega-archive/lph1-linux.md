# LPH1 on Linux / WSL

The hidden `.LPH1` command runs a private copy of the supplied engine inside
Debian WSL on Windows, or directly on Linux x86-64. The import in
`vendor/luraph-v15-1-original` is copied byte for byte from the supplied
`Luraph_v15_1_DeobfuscatorРабочий.zip` and remains unchanged.
`UPSTREAM_IMPORT.json` records the archive and individual file SHA-256 hashes.

The invocation is `node deob.js <input> -o <output> --timeout 900` with
`PYTHON_BIN=python3`. Plugin detection, execution budget, rerun count,
devirtualization rounds and dump unwrapping come from the original engine.
The bot gives the whole job 30 minutes. The earlier Windows
runtime, forced plugin and Node memory limit are no longer used by this command.

On Windows, run `tools/install-lph1-wsl.ps1` from an administrator PowerShell to
install WSL, Debian, Node.js and Python. The script checks the Linux executables
and builds them using the original `build_luau.py --portable --jobs 4` if needed.
It records setup status in `logs/lph1-wsl-setup.json` and never reboots Windows.
The WSL distribution defaults to `Debian`; set `LPH1_WSL_DISTRO` before starting
the bot to use another prepared distribution.

The supplied Linux runtime uses AVX-512 instructions and fails with SIGILL on
the current i7-13650HX. Its portable build retains the original Vector3 and
stack-ceiling patches and uses Luau tag `0.739`. Only the cached Linux runtime
is rebuilt; imported files in `vendor/` stay unchanged. Build details and binary
hashes are saved as `LINUX_BUILD.json` in the Linux engine cache.

`tools/lph1-patches.py` applies checked replacements to a separate `recovery-*`
cache. Its key includes the original manifest identity, patch contents and
runtime build record. `RECOVERY_PATCHES.json` records the changed file hashes.
The worker and setup check both select this patched cache. Recovery changes:

- Recognize an opcode fetch split between a declaration and a `do` block in
  both the JavaScript instrumentation and Python VM mapper.
- Yield at recognized `repeat` dispatch loops before interpreting their body;
  ordinary `repeat` loops still execute normally.
- Preserve literal closure upvalues, including booleans, numbers and strings.
- Keep a fuller constant round if a later round collapses to less recovered code.
  This uses lift statistics as a heuristic, not a proof of correctness.
- Keep register-walk hints within one captured dump. Table IDs can be reused for
  different protos in later constant rounds, so cross-dump hints are unsound.
- Return the available behavior trace when lifting produces an empty file or
  only a `devirt:` error stub.

Jobs and the engine cache run on the Linux filesystem under `~/.cache/lph1/`.
Input and output files cross the Windows boundary through temporary job folders.
The worker starts with an empty environment plus the required Linux paths,
without bot credentials. Timeout and cancellation stop the Linux process group;
temporary files are removed when the job finishes.

Attach a `.lua`, `.luau` or `.txt` file to `.LPH1`, provide code/a link, or reply
to the input message. For a loadstring logger dump that requires its outer
script, attach both files with their original matching filenames, such as
`loadstring3_dump_lua.txt` and `loadstring3.lua`.

Discord receives a result card with processing time and one `.lua` attachment
for Discord's built-in file preview. The file uses the bot's usual comment
removal and filename formatting and starts with:

```lua
-- 15.1 luraph shotted by reversed++ bot
-- dsc.gg/reversed
-- be skidd
```

Partial results use `.dump.lua`, other candidates use
`.candidate.lua`. Engine diagnostics and local paths are not attached. Engine
errors use short messages. Successful execution does not establish complete
source recovery.

Results are sent to Discord from memory after the worker finishes. The command
does not create permanent output copies in Downloads or artifacts. Temporary
Windows transfer files and Linux job files are deleted after each request,
including failed and timed out requests. Copies created during the initial
standalone comparison were removed at the user's request; the reports retain
the validation metadata.

Validation:

```powershell
npm run test:lph1
wsl -d Debian -u root --exec python3 /mnt/c/Users/n7463/lua-deobfuscator-bot/test/lph1-linux.py
wsl -d Debian -u root --exec python3 /mnt/c/Users/n7463/lua-deobfuscator-bot/test/lph1-recovery.py
wsl -d Debian -u root --exec python3 /mnt/c/Users/n7463/lua-deobfuscator-bot/tools/lph1-linux.py check /mnt/c/Users/n7463/lua-deobfuscator-bot/vendor/luraph-v15-1-original
node tools/lph1-adapter-check.js "C:/Users/n7463/Downloads/m_1.txt" --report logs/lph1-adapter-check.json --timeout-ms 120000
```

`tools/lph1-corpus.py` deduplicates local samples, selects the 15.1 headers and
compares syntax, lifting statistics and unresolved operations. Use `--original`
for the imported engine, `--timeout 240` for the comparison limit and `--jobs 1`
on this machine. The reports contain metrics and bounded diagnostics; temporary
inputs, recovered Lua and child processes are removed after each sample.
Syntax validity and function counts alone do not establish usable recovery.

The 2026-11-28 corpus contains 82 unique inputs, including 13 with a 15.1 header.
The original comparison is `logs/lph1-corpus-baseline.json`.
`logs/lph1-corpus-verified.json` records an experimental variant that relaxed
captured-table protection. That change was removed. The subsequent comparison in
`logs/lph1-corpus-safe.json` still exceeded 240 seconds on `m_1.txt`, against 23
seconds in the baseline, so table protection alone did not explain the regression.
The isolated comparison in `logs/lph1-hints-comparison.json` identified cross-dump
register hints as an unsound cache: table IDs can refer to different protos on a
constant rerun. The final patch scopes these hints to `Program`. The regression
test proves that a reused table ID cannot inherit another capture's jump registers.
`logs/lph1-fixed-m1.json` completes both constant rounds in 21 seconds, with the
baseline's 34 lifted functions and nine unresolved blocks. The real command and
Node adapter complete in 26 seconds, return an explicitly partial `.dump.lua`,
validate its syntax and header, and remove all transfer files; only metrics are
retained in `logs/lph1-adapter-check.json`.
Reports also include an
8 MiB input which exceeds the bot's 4 MiB limit and cannot establish bot support.

The final 13-input report is `logs/lph1-corpus-final.json`: ten commands
completed, two timed out, and one failed before producing output. Of the ten
completed cases, six produced partial lifts and four used behavior-trace
fallbacks; none established complete recovery. The lift improvements include
`0929290930932.lua` (23 functions, three unresolved blocks) and `aaa.lua`
(44 functions, 13 unresolved blocks, 360 error markers). The four trace-only
outputs are short diagnostics, not recovered payloads. The 8 MiB sample remains
outside the bot's input limit.

On 2026-11-28, the supplied 1,542,205-byte
`99ba879f8b2ec51c_obfuscated.lua` produced 703,591 bytes in 147 seconds through
the bot adapter before the recovery patches. A direct invocation in Linux produced an identical file,
including an identical SHA-256:
`eef525abd9f040e1d7ac5d5783742dd8dc4623f9ff3450c26c246bd3654fa853`.
The result passed the Luau AST parser, contains unresolved lifting operations,
and is delivered as a partial dump. The engine also reports a script error
during tracing; complete recovery and runtime correctness are not established.
The comparison is saved in
`artifacts/lph1-linux-parity-curHEs/parity.report.json`.
