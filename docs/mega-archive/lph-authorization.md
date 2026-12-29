# Luraph loader authorization

For `.l` / `.lph`, supply a key with the current message and attach the Lua file or reply to it:

```text
.l --key "your-key"
```

An explicit key takes priority over literal `SCRIPT_KEY` initializers at the start of an attached source. Supported initializers use `SCRIPT_KEY`, `_G.SCRIPT_KEY`, `getgenv().SCRIPT_KEY`, or quoted bracket members on `_G` / `getgenv()`. Leading comments are preserved. Local declarations, assignments after other statements, and compound expressions are not rewritten. Without an explicit key, the source is unchanged.

The key initializes the main environment, `getgenv()` and `_G`, including nested `loadstring` chunks. Known keys and supplied header values are redacted from bot reports and run logs after execution.

When required by the provider, original executor identity headers can be supplied with `--header "Header-Name: original-value"`. These headers are limited to the Junkie API origin. The logger does not invent identity headers or treat a failed authorization as successful.

## Interpreting a precheck failure

The report preserves the actual HTTP status. For HTTP 401 / 403, it additionally distinguishes:

- `provider-denial`: `PC-DENIED`, `LDR-DENIED`, or a recognized provider error code.
- `html-block`: an HTML response or an HTTP challenge; this does not establish a key-validation result.
- `unclassified`: no recognized provider response was observed.

Only an allowlist of error codes, a fixed marker, the status and the request-body byte count enter the added diagnostic event. Raw response text, key values, request bodies, cookies and identity headers are excluded from this metadata. The original HTTP response still reaches the loader unchanged.

`PC-DENIED` without a specific code does not establish whether the cause is the key, expiry, a device binding or provider settings. A body-byte count proves only its length, not its correctness. A partial trace ending at precheck is not a recovered payload.

## Saved analysis directories

The first use of a fresh `artifactDirectory` writes directly to that directory. A subsequent or concurrent run uses a new `analysis-*` child directory, preserving prior files and preventing cached runs from being mistaken for a fresh authorization result. The returned `artifactDirectory` identifies the actual location. Raw analysis artifacts can contain secrets and should not be shared as bot reports.
