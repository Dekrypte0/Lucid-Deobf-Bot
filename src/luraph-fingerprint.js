/**
 * Luraph fingerprint vectors (v2.41.0) — the parked-intel extractor.
 *
 * The MEGA archive harvest (v2.40.0) preserved real Luraph builds across
 * versions; this module turns them into a numeric reference library:
 *
 *   · extractVector(source) — 42 deterministic content dimensions
 *     (header markers, literal densities, identifier shape, VM-dispatch
 *     geometry, wire-format magics, opcode-decoder arithmetic profile);
 *   · buildLibrary(labeledSamples) — per-version centroids over the real
 *     corpus (test/fixtures/mega + thirdparty), persisted to
 *     assets/luraph-fingerprints.json with sample hashes for provenance;
 *   · classifyVersion(source|vector) — nearest-centroid (cosine) match with
 *     a runner-up margin. Banners still win (detect.js indicator regexes);
 *     this classifies bannerless/reskinned builds.
 *
 * All arithmetic is plain content math — no execution, no regex on huge
 * strings, O(n) over the byte stream. Deterministic across platforms.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const LIBRARY_PATH = path.join(HERE, '..', 'assets', 'luraph-fingerprints.json');

export const DIM_NAMES = [
  'header_version_marker',      // 1  "Luraph Obfuscator vN" text present
  'header_minor',               // 2  parsed minor version (14.8 → 14.8; else 0)
  'lph_macro_density',          // 3  LPH_* macros per KB
  'long_string_density',        // 4  long-bracket literals per KB
  'numeric_literal_density',    // 5  numeric literals per KB
  'hex_literal_share',          // 6  hex literals / numeric literals
  'underscore_hex_share',       // 7  0xNNNNNNNN-style wide hex / hex
  'escape_density',             // 8  \xNN / \\ escapes per KB
  'blob_share',                 // 9  share of bytes inside >96-char opaque runs
  'max_ident_len',              // 10 longest identifier (capped 32)
  'ident_entropy',              // 11 distinct identifiers / all identifiers
  'single_letter_ident_share',  // 12 one-char identifiers / identifiers
  'dup_param_functions',        // 13 functions with repeated param names (share)
  'line_count_log',             // 14 log2(lines+1)
  'avg_line_len',               // 15 bytes / lines (capped 4096)
  'max_line_len_log',           // 16 log2(max line length+1)
  'size_log',                   // 17 log2(bytes+1)
  'single_blob_marker',         // 18 one string holds >60% of the file
  'dispatch_loops',             // 19 while/do per KB (VM dispatcher)
  'elseif_chain',               // 20 elseif per KB (opcode switch)
  'function_density',           // 21 function keywords per KB
  'end_density',                // 22 end keywords per KB
  'then_density',               // 23 then keywords per KB
  'luau_bc_magic',              // 24 \27Luau / \x1bLua marker inside strings
  'zstd_magic',                 // 25 zstd/LZMA magic inside strings
  'luajit_hdr',                 // 26 \x1bLJ marker inside strings
  'vararg_density',             // 27 ... per KB
  'repeat_density',             // 28 repeat/until per KB
  'concat_op_density',          // 29 .. per KB
  'len_op_density',             // 30 # per KB
  'table_ctor_density',         // 31 { } constructors per KB
  'numfor_density',             // 32 numeric for per KB
  'goto_density',               // 33 goto per KB
  'byte_string_ops',            // 34 string.byte/string.char per KB
  'bitop_density',              // 35 bit32/bit .band/.bxor per KB
  'mod_op_density',             // 36 % per KB (opcode decode `% n`)
  'idiv_op_density',            // 37 // per KB
  'shift_op_density',           // 38 << / >> per KB
  'env_probe',                  // 39 getfenv/getgenv/getrawmetatable per KB
  'bootstrap_shape',            // 40 (function(...) ... end)(...) wrapper
  'semicolon_density',          // 41 ; per KB (minified generator style)
  'quote_switch_share',         // 42 double-quote strings / all strings
];

function countRe(text, re) {
  const m = text.match(re);
  return m ? m.length : 0;
}

function clamp(v, lo = 0, hi = 1e9) { return Math.min(hi, Math.max(lo, v)); }

/**
 * @param {string|Buffer} source
 * @returns {{vector:number[], dims:Object<string,number>, bytes:number}}
 */
export function extractVector(source) {
  const text = Buffer.isBuffer(source) ? source.toString('latin1') : String(source);
  const bytes = Buffer.byteLength(text, 'latin1');
  const kb = Math.max(bytes / 1024, 0.0625); // floor for tiny sources
  const lines = text.split('\n').length;

  const idents = countRe(text, /\b[A-Za-z_]\w*\b/g);
  const singleLetter = countRe(text, /\b[A-Za-z_]\b/g);
  const identsSet = new Set(countRe(text, /\b[A-Za-z_]\w*\b/g) ? text.match(/\b[A-Za-z_]\w*\b/g) : []);
  const maxIdent = Math.min(32, (text.match(/\b[A-Za-z_]\w*\b/g) || []).reduce((m, s) => Math.max(m, s.length), 0));

  const numerics = countRe(text, /\b\d+\b|\b0[xX][0-9a-fA-F]+\b/g);
  const hexes = countRe(text, /\b0[xX][0-9a-fA-F]+\b/g);
  const wideHexes = countRe(text, /\b0[xX][0-9a-fA-F]{7,}\b/g);

  // opaque blob share: contiguous "high-entropy-looking" runs
  let blobBytes = 0;
  const runRe = /[A-Za-z0-9+/=\u0080-\uFFff]{96,}/g;
  let m;
  while ((m = runRe.exec(text)) !== null) blobBytes += m[0].length;

  // largest single quoted/long-bracket string as a share of the file
  let singleBlob = 0;
  const longStr = /\[(=*)\[[\s\S]*?\]\1\]/g;
  while ((m = longStr.exec(text)) !== null) singleBlob = Math.max(singleBlob, m[0].length);
  const qStr = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g;
  while ((m = qStr.exec(text)) !== null) singleBlob = Math.max(singleBlob, m[0].length);

  const dupParams = countRe(text, /function\s*\(([^)]*)\)/g) > 0
    ? (text.match(/function\s*\(([^)]*)\)/g) || []).filter((s) => {
        const names = s.slice(s.indexOf('(') + 1, -1).split(',').map((x) => x.trim()).filter(Boolean);
        return names.length >= 3 && new Set(names).size < names.length;
      }).length : 0;
  const functions = countRe(text, /\bfunction\b/g);

  const esc = countRe(text, /\\x[0-9a-fA-F]{2}|\\\d{1,3}|\\u\{[0-9a-fA-F]+\}|\\\\|\\["']/g);
  const qAll = countRe(text, /"/g) + countRe(text, /'/g);
  const qDouble = countRe(text, /"/g);

  const v = {};
  v.header_version_marker = /(?:protected using|protected by|generated using|generated with|obfuscated using|obfuscated by|generated by) Luraph/i.test(text) ? 1 : 0;
  const vm = /Luraph Obfuscator v?(\d+)\.(\d+(?:\.\d+)?)/i.exec(text);
  v.header_minor = vm ? Number(`${vm[1]}.${vm[2]}`) : 0;
  v.lph_macro_density = countRe(text, /\bLPH_[A-Z]+\b/g) / kb;
  v.long_string_density = countRe(text, /\[(=*)\[/g) / kb;
  v.numeric_literal_density = numerics / kb;
  v.hex_literal_share = numerics ? hexes / numerics : 0;
  v.underscore_hex_share = hexes ? wideHexes / hexes : 0;
  v.escape_density = esc / kb;
  v.blob_share = bytes ? blobBytes / bytes : 0;
  v.max_ident_len = maxIdent;
  v.ident_entropy = idents ? identsSet.size / idents : 0;
  v.single_letter_ident_share = idents ? singleLetter / idents : 0;
  v.dup_param_functions = functions ? dupParams / functions : 0;
  v.line_count_log = Math.log2(lines + 1);
  v.avg_line_len = clamp(lines ? text.length / lines : 0, 0, 4096);
  const maxLen = text.split('\n').reduce((mx, l) => Math.max(mx, l.length), 0);
  v.max_line_len_log = Math.log2(maxLen + 1);
  v.size_log = Math.log2(bytes + 1);
  v.single_blob_marker = bytes ? singleBlob / bytes : 0;
  v.dispatch_loops = countRe(text, /\bwhile\b[^]{0,40}?\bdo\b/g) / kb;
  v.elseif_chain = countRe(text, /\belseif\b/g) / kb;
  v.function_density = functions / kb;
  v.end_density = countRe(text, /\bend\b/g) / kb;
  v.then_density = countRe(text, /\bthen\b/g) / kb;
  v.luau_bc_magic = /\\27Lua|\x1bLuau|\x1bLua\b|\\x1bLua/i.test(text) ? 1 : 0;
  v.zstd_magic = /\x28\xb5\x2f\xfd|\x5d\x00\x00(?:\x01|\x00)|7z\xbc\xaf\x27\x1c|lzma/i.test(text) ? 1 : 0;
  v.luajit_hdr = /\x1bLJ|\\27LJ|\\x1bLJ/i.test(text) ? 1 : 0;
  v.vararg_density = countRe(text, /\.\.\./g) / kb;
  v.repeat_density = countRe(text, /\brepeat\b/g) / kb;
  v.concat_op_density = countRe(text, /\.\./g) / kb;
  v.len_op_density = countRe(text, /[^.]#[A-Za-z_{(]/g) / kb;
  v.table_ctor_density = countRe(text, /\{/g) / kb;
  v.numfor_density = countRe(text, /\bfor\b[^=]{0,80}=[^,]+,[^d]{0,40}\bdo\b/g) / kb;
  v.goto_density = countRe(text, /\bgoto\b/g) / kb;
  v.byte_string_ops = countRe(text, /string\.(byte|char|sub)/g) / kb;
  v.bitop_density = countRe(text, /\b(bit32|bit)\.(band|bor|bxor|lshift|rshift|arshift)|\bbit\.op\b/g) / kb;
  v.mod_op_density = countRe(text, /%/g) / kb;
  v.idiv_op_density = countRe(text, /\/\//g) / kb;
  v.shift_op_density = countRe(text, /<<|>>/g) / kb;
  v.env_probe = countRe(text, /\b(getfenv|getgenv|getrawmetatable|setfenv)\b/g) / kb;
  v.bootstrap_shape = /^\s*\(?\s*function\s*\(/.test(text) && /\)\s*\)\s*\(?[^)]*\)?\s*;?\s*$/.test(text.trim()) ? 1 : 0;
  v.semicolon_density = countRe(text, /;/g) / kb;
  v.quote_switch_share = qAll ? qDouble / qAll : 0;

  const dims = {};
  for (const name of DIM_NAMES) dims[name] = Number.isFinite(v[name]) ? v[name] : 0;
  const vector = DIM_NAMES.map((n) => dims[n]);
  return { vector, dims, bytes };
}

function norm(a) {
  let s = 0;
  for (const x of a) s += x * x;
  return Math.sqrt(s) || 1;
}

function standardize(vec, norm) {
  if (!norm || !Array.isArray(norm.mean)) return vec;
  return vec.map((x, i) => {
    const std = norm.std[i] > 1e-9 ? norm.std[i] : 1;
    return (x - norm.mean[i]) / std;
  });
}

function cosine(a, b) {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot / (norm(a) * norm(b));
}

export function loadLibrary() {
  return JSON.parse(fs.readFileSync(LIBRARY_PATH, 'utf8'));
}

/**
 * @param {string|Buffer|number[]} sourceOrVector
 * @param {object} [library] defaults to assets/luraph-fingerprints.json
 * @returns {{ok:boolean, version?:string, confidence?:number, runnerUp?:{version:string,similarity:number}, detail?:string}}
 */
export function classifyVersion(sourceOrVector, library = null) {
  let lib = library;
  try { lib = lib || loadLibrary(); } catch {
    return { ok: false, detail: 'fingerprint library missing (build it: node src/luraph-fingerprint.js --build)' };
  }
  let vec;
  if (Array.isArray(sourceOrVector)) vec = sourceOrVector;
  else vec = extractVector(sourceOrVector).vector;
  // library-standardized cosine: every dim is z-scored against the library's
  // own mean/std, so byte-count-scale dims can no longer dominate the dot
  // product (raw vectors saturated at ~1.0 similarity across all versions).
  vec = standardize(vec, lib.norm);
  // signature-store scoring: a version's score is its BEST sample match
  // (Luraph ships heterogeneous builds even within one version — e.g. the
  // two v14.7 shapes sit ~0.3 apart, so a single centroid would split them).
  // Centroids stay in the file as per-version summaries.
  const perVersion = new Map(); // version -> { similarity, sample }
  for (const s of lib.samples || []) {
    if (!Array.isArray(s.vector)) continue;
    const sim = cosine(vec, standardize(s.vector, lib.norm));
    const cur = perVersion.get(s.version);
    if (!cur || sim > cur.similarity) perVersion.set(s.version, { similarity: sim, sample: s.name });
  }
  let best = null;
  let runnerUp = null;
  for (const [version, { similarity, sample }] of perVersion.entries()) {
    if (!best || similarity > best.similarity) {
      runnerUp = best;
      best = { version, similarity, sample };
    } else if (!runnerUp || similarity > runnerUp.similarity) {
      runnerUp = { version, similarity };
    }
  }
  if (!best) return { ok: false, detail: 'empty library' };
  const margin = runnerUp ? best.similarity - runnerUp.similarity : 1;
  // confidence blends absolute similarity with the runner-up margin; the
  // ok-gate needs BOTH the absolute threshold and a decisive margin.
  const decisive = margin >= 0.08;
  const confidence = Math.round(clamp(best.similarity * (0.75 + 0.25 * Math.min(1, margin * 4)), 0, 1) * 100);
  return {
    ok: best.similarity >= (lib.threshold ?? 0.72) && decisive,
    version: best.version,
    confidence,
    runnerUp,
    matchedSample: best.sample,
    detail: `cosine ${best.similarity.toFixed(4)} vs runner-up ${runnerUp ? runnerUp.version : 'n/a'} ${runnerUp ? runnerUp.similarity.toFixed(4) : ''}`,
  };
}

/**
 * Build the library from labeled samples: [{ version, name, file|text }].
 * @param {Array<{version:string,name:string,file?:string,text?:string}>} labeled
 * @param {object} [opts] { outPath }
 */
export function buildLibrary(labeled, opts = {}) {
  const entries = new Map();
  const samples = [];
  for (const item of labeled) {
    const buf = item.file ? fs.readFileSync(item.file) : Buffer.from(item.text, 'utf8');
    const { vector } = extractVector(buf);
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    const name = item.name || path.basename(item.file || 'inline');
    samples.push({
      version: item.version, name, sha256: sha, bytes: buf.length,
      vector,
      file: item.file ? path.relative(path.join(HERE, '..'), item.file) : undefined,
    });
    if (!entries.has(item.version)) entries.set(item.version, []);
    entries.get(item.version).push(vector);
  }
  const out = {
    format: 'bypassx-luraph-fingerprints/1',
    builtAt: new Date().toISOString(),
    dims: DIM_NAMES.length,
    dimNames: DIM_NAMES,
    // calibrated on the real corpus: admits true-build variance (v14.7's
    // second shape sits at 0.76) while keeping the worst cross-family
    // impostor out (IronBrew peaks at 0.66; Junkie/25ms/LuaArmor lower).
    threshold: 0.72,
    // z-score normalization stats over ALL library samples (per dim)
    norm: (() => {
      const n = DIM_NAMES.length;
      const all = samples.length;
      const mean = new Array(n).fill(0);
      const std = new Array(n).fill(0);
      const vecs = [...entries.values()].flat();
      for (let i = 0; i < n; i++) {
        for (const v of vecs) mean[i] += v[i];
        mean[i] /= vecs.length || 1;
        for (const v of vecs) std[i] += (v[i] - mean[i]) ** 2;
        std[i] = Math.sqrt(std[i] / (vecs.length || 1));
      }
      void n; void all;
      return { mean, std };
    })(),
    entries: [...entries.entries()].map(([version, vectors]) => {
      const centroid = vectors[0].map((_, i) => {
        let s = 0;
        for (const v of vectors) s += v[i];
        return s / vectors.length;
      });
      return { version, samples: vectors.length, centroid };
    }),
    samples,
  };
  const outPath = opts.outPath || LIBRARY_PATH;
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(out, null, 1)}\n`);
  return out;
}

// ------------------------------------------------------------------ CLI
//   node src/luraph-fingerprint.js <files...>       classify files
//   node src/luraph-fingerprint.js --build          rebuild the library
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--build')) {
    const FIX = path.join(HERE, '..', 'test', 'fixtures');
    const labeled = [
      { version: 'v14.4.2', file: path.join(FIX, 'luraph-v14.4.2-sample.lua') },
      { version: 'v14.7', file: path.join(FIX, 'luraph-v14.7-sample.lua') },
      { version: 'v14.7', file: path.join(FIX, 'luraph-v14.7-rpg-groundtruth-input.lua') },
      { version: 'v14.8', file: path.join(FIX, 'mega', 'luraph-v14.8-groundtruth-input.lua') },
      { version: 'v14.9', file: path.join(FIX, 'mega', 'luraph-v14.9-groundtruth-input.lua') },
      { version: 'v15.0', file: path.join(FIX, 'luraph-v15.0-sample.lua') },
      { version: 'v15.1', file: path.join(FIX, 'luraph-v15.1-real-sample.lua') },
      { version: 'v15.1', file: path.join(FIX, 'mega', 'luraph-v15.1-checksum-groundtruth-input.lua') },
      { version: 'v15.2', file: path.join(FIX, 'mega', 'luraph-v15.2-lur152-sample.lua') },
      { version: 'v14', file: path.join(FIX, 'thirdparty', 'bloxfruits-luraph14-obf.lua') },
    ].filter((x) => { try { fs.accessSync(x.file); return true; } catch { return false; } });
    const lib = buildLibrary(labeled);
    console.log(`library: ${lib.entries.length} versions, ${lib.samples.length} samples → ${LIBRARY_PATH}`);
    for (const e of lib.entries) console.log(`  ${e.version}: ${e.samples} sample(s)`);
  } else {
    const files = process.argv.slice(2);
    for (const f of files) {
      const buf = fs.readFileSync(f);
      const { vector, bytes } = extractVector(buf);
      const cls = classifyVersion(vector);
      console.log(`${path.basename(f)} (${bytes}B) → ${cls.ok ? cls.version : 'no confident match'} ` +
        `(${cls.confidence ?? 0}%, ${cls.detail || ''})`);
    }
  }
}
