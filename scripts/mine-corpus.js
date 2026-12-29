/**
 * BIGGEST SCAN Wave 1 — corpus miner.
 *
 * Mines obfuscated samples from the two research checkouts into var/corpus/
 * using the existing `Family__hash.lua` naming convention, with sha256
 * de-duplication against everything already in the corpus.
 *
 * Usage: node scripts/mine-corpus.js
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CORPUS = path.join(ROOT, 'var', 'corpus');
const UNVEILR = '/home/z/my-project/research/unveilr-v3/restored_files';
const DUMPER = '/home/z/my-project/research/dumper-and-env-loggers';
const LARRY = path.join(DUMPER, 'larry old src');

const MAX_BYTES = 2 * 1024 * 1024; // pipeline-friendly cap

// (sourcePath, corpusPrefix) — only OBFUSCATED samples; plain scripts excluded.
const MINE = [
  // unveilr-v3 leaked corpus (Luraph v13/v14/v15 + sub-variants + junkie/25ms/wearedevs)
  [`${UNVEILR}/luraph/anticheat.txt`, 'luraph-v15'],
  [`${UNVEILR}/luraph/anticheat-mini.txt`, 'luraph-v15'],
  [`${UNVEILR}/luraph/crack.txt`, 'luraph-v15'],
  [`${UNVEILR}/luraph/debuginfodtc.txt`, 'luraph-v15'],
  [`${UNVEILR}/luraph/doesntworkpleasefix.txt`, 'luraph-v15'],
  [`${UNVEILR}/luraph/grrr.txt`, 'luraph-v15'],
  [`${UNVEILR}/luraph/lpherr.txt`, 'luraph-v15'],
  [`${UNVEILR}/luraph/script1.txt`, 'luraph-v15'],
  [`${UNVEILR}/luraph/script2.txt`, 'luraph-v15'],
  [`${UNVEILR}/luraph/script3.txt`, 'luraph-v15'],
  [`${UNVEILR}/luraph/um.txt`, 'luraph-v15'],
  [`${UNVEILR}/luraph/xxzz.txt`, 'luraph-v15'],
  [`${UNVEILR}/broken/hookop.txt`, 'luraph-v14'],
  [`${UNVEILR}/broken/hookop2.txt`, 'tokrascript'],
  [`${UNVEILR}/chilli.txt`, 'luraph-v14'],
  [`${UNVEILR}/protected_dtcs.txt`, 'luraph-v14'],
  [`${UNVEILR}/cerb.lua`, 'luraph-v13'],
  [`${UNVEILR}/38errors.lua`, '25ms'],
  [`${UNVEILR}/deobfuscate.lua`, 'wearedevs'],
  [`${UNVEILR}/junkie.lua`, 'junkie'],
  [`${UNVEILR}/JunkieKeySys.txt`, 'junkie-keysys'],
  [`${UNVEILR}/instasteal.txt`, 'string-table'],
  [`${UNVEILR}/broken/moonveil.txt`, 'moonveil'],
  [`${UNVEILR}/pandadev.txt`, 'ironbrew1'],
  // larry old src per-obfuscator samples
  [`${LARRY}/25ms/obf.lua`, '25ms'],
  [`${LARRY}/custom/obf.lua`, 'custom-obf'],
  [`${LARRY}/customprometheus/obf.lua`, 'prometheus-custom'],
  [`${LARRY}/ironbrew1/obf.lua`, 'ironbrew1'],
  [`${LARRY}/ironbrew2/obf.lua`, 'ironbrew2'],
  [`${LARRY}/junkie/obf.lua`, 'junkie'],
  [`${LARRY}/junkie/obf2.lua`, 'junkie'],
  [`${LARRY}/luarmor/obf.lua`, 'luarmor'],
  [`${LARRY}/luraph/obf.lua`, 'luraph-old'],
  [`${LARRY}/luraph/obf2.lua`, 'luraph-old'],
  [`${LARRY}/luraph/obf4.lua`, 'luraph-old'],
  [`${LARRY}/luraph/obf6.lua`, 'luraph-old'],
  [`${LARRY}/moonveil/obf.lua`, 'moonveil'],
  [`${LARRY}/somecoolobfuscator/obf.lua`, 'somecoolobfuscator'],
  [`${LARRY}/wearedevs/example2.lua`, 'wearedevs'],
  [`${LARRY}/wearedevs/obf2.lua`, 'wearedevs'],
  [`${LARRY}/wearedevs/usage1.lua`, 'wearedevs'],
];

// remaining wearedevs files in larry old src (glob the rest)
const wdDir = path.join(LARRY, 'wearedevs');
if (fs.existsSync(wdDir)) {
  for (const f of fs.readdirSync(wdDir)) {
    const p = path.join(wdDir, f);
    if (!fs.existsSync(p) || !fs.statSync(p).isFile()) continue;
    if (MINE.some(([s]) => s === p)) continue;
    MINE.push([p, 'wearedevs']);
  }
}

fs.mkdirSync(CORPUS, { recursive: true });

const existing = new Set();
for (const f of fs.readdirSync(CORPUS)) {
  existing.add(crypto.createHash('sha256').update(fs.readFileSync(path.join(CORPUS, f))).digest('hex'));
}

let added = 0, skippedDup = 0, skippedSize = 0, missing = 0;
for (const [src, prefix] of MINE) {
  if (!fs.existsSync(src)) { missing++; continue; }
  const data = fs.readFileSync(src);
  if (data.length === 0) continue;
  if (data.length > MAX_BYTES) { skippedSize++; continue; }
  const hash = crypto.createHash('sha256').update(data).digest('hex').slice(0, 16);
  if (existing.has(hash)) { skippedDup++; continue; }
  existing.add(hash);
  const out = path.join(CORPUS, `${prefix}__${hash}.lua`);
  fs.writeFileSync(out, data);
  added++;
}

console.log(`mined: +${added} new | dup: ${skippedDup} | too-big: ${skippedSize} | missing: ${missing}`);
console.log(`corpus size now: ${fs.readdirSync(CORPUS).length} samples`);
