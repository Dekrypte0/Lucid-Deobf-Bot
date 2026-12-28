# Unluau drop-in (Luau bytecode decompiler)

`src/unluau.js` wraps [bananasov/unluau](https://github.com/bananasov/unluau)
(Apache-2.0, see `LICENSE`) — `Unluau.CLI` 1.0.9-alpha, a .NET decompiler for
Luau bytecode (RSB1 containers and raw Luau chunks). The upstream project
publishes build artifacts from its own release pipeline, so **no binary is
committed here**. `dist/` is gitignored.

## Activate the lane

Pick one:

1. **Drop-in (default):** place the published CLI in
   `deobfuscators/unluau/dist/`:
   - Windows framework-dependent build: `Unluau.CLI.exe`, or
   - portable layout: `Unluau.CLI.dll` + `Unluau.dll` + `CommandLine.dll` +
     `Serilog*.dll` + `Unluau.CLI.runtimeconfig.json` + `Unluau.CLI.deps.json`
     (launched via `dotnet` with `DOTNET_ROLL_FORWARD=LatestMajor`).
2. **Explicit override:** set `UNLUAU_BIN` (or `UNLUAU_CLI`) to an executable or
   `.dll` path.
3. **Build from an upstream checkout** (.NET SDK 10+):

   ```
   dotnet publish path/to/Unluau.CLI.csproj -c Release -o deobfuscators/unluau/dist
   ```

Verify with `/health` (`unluau.available`), or:

```
node -e "import('./src/unluau.js').then(m => console.log(m.unluauStatus()))"
```

Without the binary, uploads that sniff as Luau bytecode still route to the
`unluau` lane and are delivered honestly as a binary artifact with a note —
they are never mislabeled as recovered source.
