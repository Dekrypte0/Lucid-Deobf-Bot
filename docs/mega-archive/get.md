# .get — download a script

`.get` returns the downloaded Lua file with its original bytes and obfuscation.
It does not run the deobfuscation command. `.help` lists it and `.help get`
shows the accepted input and key syntax.

```text
.get https://example.com/script.lua
.get jnkie:script-id
.get jnkie:script-id SCRIPT_KEY = "your-key"
.get jnkie:script-id --key "your-key" --header "Your-Executor-Fingerprint: your-device-value"
.get https://api.jnkie.com/api/v1/luascripts/delivery/script-id --key "your-key"
.get https://api.jnkie.com/api/v1/luascripts/precheck/script-id/build-id --key "your-key"
```

Paste a loader after `.get`, attach a `.lua`, `.luau` or `.txt` file, or reply to
a message containing one. The key can be supplied on the `.get` message when
replying to a loader. Both `SCRIPT_KEY = "your-key"` and
`getgenv().SCRIPT_KEY = "your-key"` in a pasted loader are recognized. A key
supplied on the command takes precedence over the loader's literal assignment.
Keys are scoped to the command; there is no shared default key.
SDK loaders using `Junkie.script_id = "token"` and `Junkie.load_script()` are
resolved directly to that script's public loader. Pasted loaders that include
key UI imports select the script endpoint rather than downloading the UI.
If no key is supplied, delivery uses the official `KEYLESS` value. The service
must permit keyless access; this does not grant access to scripts requiring a key.

For device-bound keys, repeat `--header "Name: value"` to supply the original
device/session headers from your executor. Use its actual header names and
values. These are per-command values, retained across API authorization requests
and never forwarded to the CDN or another origin. They are redacted from command
errors and are not stored as a default identity. The bot does not create an HWID
or retry rejected keys with a different identity. A server response such as
`LDR-DENIED:HWID_REQUIRED`, `HWID_MISMATCH`, or another denial is reported with its
code; one key alone cannot satisfy a device-bound authorization requirement.

Junkie public/download loaders and delivery responses are followed to their
downloaded script. Delivery requests send the key as a plain-text POST body.
Standalone precheck links are resolved through the public loader for the same
script token. Precheck returns authorization state, not Lua source; `.get` does
not issue a GET to precheck or perform a separate validation that could consume
a one-time key. The current public loader chooses the authorization endpoint.
The build suffix of a precheck URL is not a download version selector; this
route retrieves the script's current public release.
HTTP 301, 302, 303, 307 and 308 redirects support relative and absolute locations
and count toward the eight-link limit. Cookies remain scoped to the Junkie API.
POST redirects use GET for 301, 302 and 303; 307 and 308 preserve the body on the
same origin and reject forwarding a nonempty body to another origin.
Luraph 15.2 authorization loaders use the bounded Junkie HTTP broker in the same
VM, with the supplied key initialized as a string. Cookies persist from the
initial Junkie download through authorization. As soon as the server returns
a protected script or a download URL, the loader stops and the downloaded file
is attached. The final protected script is not executed.

HTTP failures, `PC-DENIED`, invalid response types, unavailable runtime
dependencies and timeouts produce errors, without a success attachment. No
successful authorization response is fabricated. Only script-requested
`https://api.jnkie.com` traffic is enabled during the authorization run. Download
URLs returned by the server use the existing DNS-validated fetcher without
forwarding the key or Junkie cookies to another origin.

The resolver follows at most eight links and five nested loader stages, with
a 120-second command budget per source and a 4 MiB aggregate download limit.
The Junkie session retains its 16-request, 8-second/request and 4 MiB response
limits. Each returned script remains bounded by the 4 MiB input limit.

Validation uses `npm run test:get`, with mocked server responses and the real
isolated Luau runtime for authorization continuation. Successful live Junkie
authorization requires a valid script URL and, when applicable, its key.
