#!/bin/bash
# Build the final-scan corpus: ≤2 samples per family, size-capped.
set -u
CORPUS=/home/z/my-project/download/bypassx-deobf-bot/var/corpus
mkdir -p "$CORPUS"
BASE_RAW="https://raw.githubusercontent.com/terrorlua/obfuscator-samples/main"
MAX=360000   # 360 KB cap per sample

pull() { # family, path-in-repo, outname
  local fam="$1" rel="$2" out="$3"
  [ -f "$CORPUS/$out" ] && { echo "SKIP $out (exists)"; return 0; }
  local url="$BASE_RAW/$rel"
  local code; code=$(curl -sL --max-time 40 -w '%{http_code}' -o "$CORPUS/$out.tmp" "$url")
  if [ "$code" != "200" ]; then echo "MISS $out (http $code)"; rm -f "$CORPUS/$out.tmp"; return 1; fi
  local sz; sz=$(wc -c < "$CORPUS/$out.tmp")
  if [ "$sz" -lt 900 ] || [ "$sz" -gt "$MAX" ]; then echo "SKIP-SIZE $out ($sz B)"; rm -f "$CORPUS/$out.tmp"; return 1; fi
  mv "$CORPUS/$out.tmp" "$CORPUS/$out"; echo "OK   $out ($sz B)"
}

cd /tmp/obf-terror
for fam in 77fuscator Boronide Hercules IronBrew2 Ironbrew1 Ironbrew3 LPS LuaObfuscator PSU Prometheus wYnFuscate; do
  mapfile -t files < <(git ls-tree -r --name-only HEAD | grep "^$fam/" | head -6)
  n=0
  for f in "${files[@]}"; do
    [ $n -ge 2 ] && break
    base=$(basename "$f")
    if pull "$fam" "$f" "${fam}__${base}"; then n=$((n+1)); fi
  done
done

# MoonSec V2 / V3, MoonVeil, SynapseXen, Luraph v15.1 (already have names)
i=0
for f in $(git ls-tree -r --name-only HEAD | grep '^MoonSec/V3/' | head -4); do
  [ $i -ge 2 ] && break
  pull moonsec-v3 "$f" "moonsec-v3__$(basename "$f")" && i=$((i+1))
done
i=0
for f in $(git ls-tree -r --name-only HEAD | grep '^MoonSec/V2/' | head -4); do
  [ $i -ge 2 ] && break
  pull moonsec-v2 "$f" "moonsec-v2__$(basename "$f")" && i=$((i+1))
done
i=0
for f in $(git ls-tree -r --name-only HEAD | grep '^MoonVeil/2.0.26/' | head -6); do
  [ $i -ge 1 ] && break
  pull moonveil "$f" "moonveil__2.0.26__$(basename "$f")" && i=$((i+1))
done
i=0
for f in $(git ls-tree -r --name-only HEAD | grep '^SynapseXen/v1.1.2/' | head -6); do
  [ $i -ge 2 ] && break
  pull synapsexen "$f" "synapsexen__$(basename "$f")" && i=$((i+1))
done
i=0
for f in $(git ls-tree -r --name-only HEAD | grep '^Luraph/v15.1/' | head -6); do
  [ $i -ge 1 ] && break
  pull luraph-v15x "$f" "luraph-v15x__$(basename "$f")" && i=$((i+1))
done

# Xyraniz local copies (2 per family, size-capped, smallest first)
X=/tmp/obf-samples2
for pair in "goofyscator:Goofyscator/v10-Beta-3-unstable" "wearedevs:WeareDevs" "asteria:Asteria" "catph:Catph" "devlyx:Devlyx" "dexfuscator:Dexfuscator" "realvux:RealVuxObfuscate" "ironbrew-x:IronBrew" "moonveil-x:MoonVeil/2023"; do
  fam="${pair%%:*}"; dir="${pair#*:}"
  [ -d "$X/$dir" ] || { echo "NO DIR $dir"; continue; }
  n=0
  for f in $(find "$X/$dir" -type f \( -name '*.lua' -o -name '*.luau' -o -name '*.txt' \) -size -360k -size +900c | sort | head -8); do
    [ $n -ge 2 ] && break
    out="${fam}__$(basename "$f" | tr ' ' '_')"
    if [ -f "$CORPUS/$out" ]; then n=$((n+1)); continue; fi
    cp "$f" "$CORPUS/$out" && echo "OK   $out ($(wc -c < "$f") B)" && n=$((n+1))
  done
done

echo; echo "=== corpus:"; ls "$CORPUS" | wc -l; du -sh "$CORPUS"
