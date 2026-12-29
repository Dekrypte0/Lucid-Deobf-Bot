# MEGA archive reference docs (v2.40.0 harvest)

Reference documentation mined from the MEGA `lua-deobfuscator-bot` archive
(the leaked env-logger bot collection). These docs describe the archive's own
subsystems — they are preserved verbatim as engineering reference for the
matching families in this bot:

- `CENTURION.md` — Centurion 26.2 VM unpack route (sample-bound; our vendored
  engine lives under `vendor/mega/centurion/`).
- `fulcrum.md` — Fulcrum static/dynamic deobfuscation + env-log chooser.
- `snowveil-static.md` — SnowVeil v3.8/v3.9 authenticated source recovery.
- `lph-logger.md`, `lph1-linux.md`, `lph-authorization.md`, `luraph-*.md` —
  Luraph payload logger methodology (14.x / 15.1 / 15.2 native captures).
- `envlog-*.md` — simulated-Roblox env logger validation methodology
  (trace fidelity, DTC corpus, antitamper, security hardening).
- `module-maps.md` — offline module dependency maps for the env logger.
- `potassium-rpc.md`, `get.md`, `get-capture.md`, `loadstring-hooker.md`,
  `logger-handoff-current.md` — surrounding tooling.

Everything here is documentation only; no credentials, tokens or private
captures are included.
