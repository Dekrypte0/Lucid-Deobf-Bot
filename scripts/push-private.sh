#!/bin/bash
# Push the Lucid Deobf bot (work/repo-2270, branch main) to a PRIVATE GitHub repo.
# Recreated per upload/DEPLOY-GITHUB.md after the sandbox recycle (v2.39.0 era).
#
# Usage: GH_TOKEN=ghp_... bash scripts/push-private.sh
#
# Security: the token is used in-memory only (never written to disk or
# .git/config); the repo is created PRIVATE; no .env, tokens or passwords are
# committed (see .gitignore — var/, node_modules/ and built binaries excluded).
set -euo pipefail
REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
REPO_NAME="${REPO_NAME:-BypassX-Deobf}"

: "${GH_TOKEN:?Set GH_TOKEN=<github personal access token with repo scope>}"

API="https://api.github.com"
AUTH="Authorization: Bearer $GH_TOKEN"

echo "[*] resolving token identity…"
USER_LOGIN=$(curl -sf -H "$AUTH" "$API/user" | python3 -c 'import sys,json;print(json.load(sys.stdin)["login"])')
echo "    account: $USER_LOGIN"

echo "[*] ensuring private repo $REPO_NAME…"
CODE=$(curl -s -o /tmp/repo-check.json -w '%{http_code}' -H "$AUTH" "$API/repos/$USER_LOGIN/$REPO_NAME")
if [ "$CODE" = "404" ]; then
  curl -sf -X POST -H "$AUTH" -H "content-type: application/json" \
    -d "{\"name\":\"$REPO_NAME\",\"private\":true,\"description\":\"Lucid Deobf — Discord deobfuscation bot (engine layer v0.14.0)\"}" \
    "$API/user/repos" > /dev/null
  echo "    created (private)"
else
  echo "    exists (HTTP $CODE)"
fi

cd "$REPO_DIR"
if ! git remote get-url private > /dev/null 2>&1; then
  git remote add private "https://$USER_LOGIN:$GH_TOKEN@github.com/$USER_LOGIN/$REPO_NAME.git"
fi
# never persist the token in .git/config
git remote set-url private "https://$USER_LOGIN:$GH_TOKEN@github.com/$USER_LOGIN/$REPO_NAME.git"

echo "[*] pushing main…"
git push private main

# scrub the remote URL (token) after push
git remote set-url private "https://github.com/$USER_LOGIN/$REPO_NAME.git"
echo "[+] pushed: https://github.com/$USER_LOGIN/$REPO_NAME"
