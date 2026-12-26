# Engine source provenance

This standalone Rust engine was copied from `Dekrypte0/BypassX-Deobf-Bot`
at upstream commit `66e43f3de9a0a19760380ea3a3a6df62132ac49d`.

- Upstream engine project: `engine/`
- License: MIT; see `LICENSE` in this directory.
- CI workflow copied from `.github/workflows/build-engine.yml` at the same commit; its differential-harness paths were adjusted for this vendored `engine/` layout.
- This engine is a static generic Lua/Luau rewriter. It normalizes escaped
  short string literals and folds literal `string.char(...)` calls. It does not
  currently devirtualize Luraph, MoonSec, or MoonVeil families.
- The engine never executes input Lua/Luau. The differential test harness uses
  a separate sandboxed Lua runtime.
