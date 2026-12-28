#!/usr/bin/env bash
# Runs ON the VPS (uploaded to /root/.cutover/ by the workflow). No secrets echoed.
set -euo pipefail
export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH
APP=/opt/lucid-deobf

# merge uses the uploaded copy; keep a copy in the app tree for future reference
if [ -f /root/.cutover/envv.txt ]; then
  node /root/.cutover/vps-env-merge.js /root/.cutover/envv.txt
else
  echo "no overlay file — keeping the existing /opt/lucid-deobf/.env"
fi
mkdir -p "$APP/scripts" && cp /root/.cutover/vps-env-merge.js "$APP/scripts/" 2>/dev/null || true
chmod 600 "$APP/.env"

# engine: idempotent — skips if var/engine/bypassx-deobf is already unpacked
node "$APP/bin/prepare-engine.js" || echo "prepare-engine failed (bot will boot degraded; check ENGINE_URL egress)"

# runtimes required by vendored family engines: .NET 8 for the MoonSec V3
# devirtualizer / prebuilt .NET engines, Java for unluac.jar (PSU, 77fuscator,
# MoonSec V3 fallback decompiler), Python 3.10+ for the vendored Luraph v15
# devirtualizer and pes-151 (without it the priority v15 lanes miss and real
# v15 builds fall back to the generic engine). Best-effort so cutover never
# aborts on it.
if ! command -v dotnet >/dev/null 2>&1 || ! command -v java >/dev/null 2>&1 || ! command -v python3 >/dev/null 2>&1; then
  apt-get update -qq >/dev/null 2>&1 || true
fi
if ! command -v dotnet >/dev/null 2>&1; then
  apt-get install -y -qq dotnet-runtime-8.0 >/dev/null 2>&1 || echo "dotnet-runtime-8.0 not installed (install .NET 8 manually for MoonSec V3)"
fi
if ! command -v java >/dev/null 2>&1; then
  apt-get install -y -qq default-jre-headless >/dev/null 2>&1 || echo "default-jre-headless not installed (unluac decompiler degraded)"
fi
if ! command -v python3 >/dev/null 2>&1 || ! python3 -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)' >/dev/null 2>&1; then
  apt-get install -y -qq python3 >/dev/null 2>&1 || echo "python3 not installed (install Python 3.10+ for Luraph v15 ext/pes lanes)"
fi
python3 -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)' >/dev/null 2>&1 \
  && echo "python3 $(python3 -V 2>&1)" \
  || echo "WARN: python3 >= 3.10 unavailable — Luraph v15 ext/pes lanes degraded"

# (re)create the pm2 process so --env-file is guaranteed (Node 22 native env-file support)
pm2 delete lucid-deobf 2>/dev/null || true
pm2 start "$APP/src/index.js" --name lucid-deobf --time --cwd "$APP" --node-args="--env-file=$APP/.env"
pm2 save
sleep 3
pm2 ls
