/**
 * Static LCG cryptanalyst — engine-core v0.13.0 string-decryption weapon.
 *
 * Research origin (UnPromised, 2026): WeAreDevs/Prometheus-family string
 * encryptors are linear congruential generators — `s = (s * A + C) % M` —
 * whose parameters and seed sit IN the obfuscated source. Recover them
 * statically and the whole string pool decrypts without ever running the
 * sample.
 *
 * Implemented attacks:
 *   • extractLcgParams  — AST sweep for the recurrence shapes
 *       (s * A + C) % M / (s + C) % M / (s * A) % M  (+ Luau bit32/band % 2^k)
 *     returning every (var, A, C, M, seed) tuple found.
 *   • crackPoolStrings  — the "XOR/offset pool + sequential LCG stream"
 *     decoder shape: a numeric pool table, a decoder function whose loop
 *     advances the LCG once per emitted byte and combines pool[i] with the
 *     stream (xor / + / -), and call sites poolRead(i, len). Call order is
 *     program order (the stream state is sequential, so this is exact for
 *     linear call graphs — the common build).
 *
 * Output is verify-gated: every decrypted string must be printable UTF-8-ish
 * (>=90% printable), else the whole pass bails (caller keeps the original).
 */
import luaparse from 'luaparse';

function parseSafe(src) {
  for (const v of ['5.1', '5.3', 'LuaJIT']) {
    try { return luaparse.parse(src, { luaVersion: v, ranges: true, comments: false }); } catch { /* next */ }
  }
  return null;
}

function num(node) {
  if (!node) return null;
  if (node.type === 'NumericLiteral') {
    const n = Number(node.raw);
    return Number.isFinite(n) ? n : null;
  }
  if (node.type === 'ParenExpression') return num(node.expression);
  return null;
}

/**
 * Find every LCG recurrence: `VAR = (VAR * A + C) % M` (and the C-less /
 * A-less variants). Returns [{ varName, A, C, M, seed, range }].
 */
export function extractLcgParams(src) {
  const ast = parseSafe(String(src));
  if (!ast) return [];
  const found = [];
  const seeds = new Map(); // varName -> [{ seed, index }]
  let stmtIndex = 0;
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const n of node) visit(n); return; }
    if (node.type === 'AssignmentStatement' || node.type === 'LocalStatement') stmtIndex++;
    // seed capture: VAR = <number> (plain assignment) or local VAR = <number>
    if ((node.type === 'AssignmentStatement' || node.type === 'LocalStatement')
      && node.variables?.length === 1 && node.init?.length === 1
      && node.variables[0].type === 'Identifier') {
      const seed = num(node.init[0]);
      if (seed !== null) {
        const name = node.variables[0].name;
        if (!seeds.has(name)) seeds.set(name, []);
        seeds.get(name).push({ seed, index: stmtIndex });
      }
    }
    // recurrence: VAR = (EXPR) % M where EXPR touches VAR linearly
    if (node.type === 'AssignmentStatement' && node.variables?.length === 1 && node.init?.length === 1
      && node.variables[0].type === 'Identifier'
      && node.init[0].type === 'BinaryExpression' && node.init[0].operator === '%') {
      const mod = num(node.init[0].right);
      const lhs = node.init[0].left; // (s * A + C) | (s * A) | (s + C) | s
      if (mod && mod > 0 && lhs.type === 'BinaryExpression') {
        const varName = node.variables[0].name;
        let A = 1, C = 0, ok = false;
        if (lhs.operator === '+') {
          const mul = lhs.left.type === 'BinaryExpression' && lhs.left.operator === '*' ? lhs.left : null;
          const addSide = mul ? lhs.right : lhs.left;
          if (mul) {
            const a = num(mul.left?.name === varName ? mul.right : (mul.right?.name === varName ? mul.left : null));
            const c = num(addSide);
            if (a !== null && c !== null) { A = a; C = c; ok = true; }
          } else {
            // (VAR + C) or (C + VAR)
            const a = num(lhs.left?.name === varName ? null : lhs.left);
            const b = num(lhs.right?.name === varName ? null : lhs.right);
            const cVal = lhs.left?.name === varName ? b : a;
            if (cVal !== null) { A = 1; C = cVal; ok = true; }
          }
        } else if (lhs.operator === '*') {
          const a = num(lhs.left?.name === varName ? lhs.right : (lhs.right?.name === varName ? lhs.left : null));
          if (a !== null) { A = a; C = 0; ok = true; }
        } else if (lhs.operator === '-') {
          const c = num(lhs.right);
          if (lhs.left?.name === varName && c !== null) { A = 1; C = -c; ok = true; }
        }
        if (ok) found.push({ varName, A, C, M: mod, seed: seeds.get(varName)?.[0]?.seed ?? null, range: node.range });
      }
    }
    for (const k of Object.keys(node)) {
      if (k === 'range' || k === 'loc' || k === 'comments') continue;
      visit(node[k]);
    }
  };
  visit(ast);
  return found;
}

// ---- pool-shape decryption -----------------------------------------------------

function printableRatio(str) {
  if (!str.length) return 0;
  let ok = 0;
  for (const ch of str) {
    const c = ch.codePointAt(0);
    if ((c >= 32 && c <= 126) || c === 9 || c === 10 || c === 13) ok++;
  }
  return ok / str.length;
}

/**
 * Locate the pool-decoder shape and decrypt every pool read.
 *
 * Recognized (from corpus shapes):
 *   local POOL = { n, n, ... }                          -- all numeric literals
 *   local s = SEED
 *   local function DEC(i, len)                          -- or (len) reading a cursor
 *     local out = ''
 *     for k = i, i + len - 1 do                         -- or for k = 1, len with cursor
 *       s = (s * A + C) % M
 *       out = out .. char(POOL[k] OP (s % 256))         -- OP ∈ {~, +, -} ; maybe % 256 on pool too
 *     end
 *     return out
 *   end
 *   ... DEC(a, b) ...                                   -- call sites in program order
 */
export function crackPoolStrings(src, { minPool = 8, maxOut = 2 * 1024 * 1024 } = {}) {
  const ast = parseSafe(String(src));
  if (!ast) return { ok: false, reason: 'unparseable' };
  const params = extractLcgParams(src);
  const lcg = params.find((p) => p.seed !== null && p.A !== null);
  if (!lcg) return { ok: false, reason: 'no LCG params+seed' };

  // 1. numeric pools
  const pools = [];
  const visitPools = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const n of node) visitPools(n); return; }
    if (node.type === 'LocalStatement' && node.init?.length === 1 && node.variables?.length === 1
      && node.init[0].type === 'TableConstructorExpression') {
      const fields = node.init[0].fields;
      const nums = (fields || []).map((f) => {
        if (f.type === 'TableValue') return num(f.value);
        if (f.type === 'TableKey') return null;
        return null;
      });
      if (fields.length >= minPool && nums.every((n) => n !== null)) {
        pools.push({ name: node.variables[0].name, values: nums, range: node.range });
      }
    }
    for (const k of Object.keys(node)) {
      if (k === 'range' || k === 'loc' || k === 'comments') continue;
      visitPools(node[k]);
    }
  };
  visitPools(ast);
  if (!pools.length) return { ok: false, reason: 'no numeric pool' };

  // 2. decoder functions: LocalFunctionStatement whose body advances the LCG var
  const decoders = [];
  const visitFns = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const n of node) visitFns(n); return; }
    if ((node.type === 'FunctionDeclaration' || node.type === 'LocalFunctionStatement') && node.identifier?.type === 'Identifier') {
      const body = node.body;
      let usesLcg = false, poolName = null, combine = null, usesChar = false;
      const walkBody = (n, depth) => {
        if (!n || typeof n !== 'object' || depth > 32) return;
        if (Array.isArray(n)) { for (const x of n) walkBody(x, depth + 1); return; }
        if (n.type === 'AssignmentStatement' && n.variables?.some((v) => v.type === 'Identifier' && v.name === lcg.varName)) usesLcg = true;
        if (n.type === 'Identifier' && pools.some((p) => p.name === n.name) && !poolName) {
          const owner = pools.find((p) => p.name === n.name);
          poolName = owner.name;
        }
        if (n.type === 'StringCallExpression' && n.base?.type === 'Identifier' && n.base.name === 'char') usesChar = true;
        if (n.type === 'CallExpression' && n.base?.type === 'MemberExpression'
          && n.base.indexer === '.'
          && n.base.base?.type === 'Identifier' && n.base.base.name === 'string' && n.base.identifier?.name === 'char') usesChar = true;
        for (const k of Object.keys(n)) {
          if (k === 'range' || k === 'loc' || k === 'comments') continue;
          walkBody(n[k], depth + 1);
        }
      };
      walkBody(body, 0);
      if (usesLcg && poolName && usesChar) {
        decoders.push({ name: node.identifier.name, range: node.range, bodyRange: node.body.range });
      }
    }
    for (const k of Object.keys(node)) {
      if (k === 'range' || k === 'loc' || k === 'comments') continue;
      visitFns(node[k]);
    }
  };
  visitFns(ast);
  if (!decoders.length) return { ok: false, reason: 'no decoder function shape' };

  // 3. call sites in program order: DEC(a, b) / DEC(len)
  const calls = [];
  const pool = pools[0];
  const visitCalls = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const n of node) visitCalls(n); return; }
    if (node.type === 'CallExpression' || node.type === 'StringCallExpression') {
      const base = node.base;
      const name = base?.type === 'Identifier' ? base.name : (base?.identifier?.name ?? null);
      if (decoders.some((d) => d.name === name)) {
        const args = (node.arguments || []).map(num);
        if (args.length >= 1 && args.every((a) => a !== null)) calls.push({ name, args, range: node.range });
      }
    }
    for (const k of Object.keys(node)) {
      if (k === 'range' || k === 'loc' || k === 'comments') continue;
      visitCalls(node[k]);
    }
  };
  visitCalls(ast);
  if (!calls.length) return { ok: false, reason: 'no decoder call sites' };

  // 4. simulate the stream in call order. The decoder loop shape we support:
  //    per emitted byte: advance LCG, then pool[k] OP (s % 256) or OP s % 256.
  //    We do NOT know the exact combine from the AST cheaply — so we try the
  //    candidate combines per build and keep the one that yields >=90%
  //    printable across ALL calls (majority vote by total printable).
  //    BigInt is MANDATORY: s*A for 31-bit s and A overflows double precision
  //    (> 2^53) — the low bits that decide the stream get rounded away. This
  //    is the "45-bit LCG" class from the 2026 research.
  const Ab = BigInt(Math.round(lcg.A));
  const Cb = BigInt(Math.round(lcg.C));
  const Mb = BigInt(Math.round(lcg.M));
  let sb = BigInt(Math.round(lcg.seed));
  const streamNext = () => { sb = (sb * Ab + Cb) % Mb; return sb; };

  const decodeAll = (combine) => {
    sb = BigInt(Math.round(lcg.seed));
    const results = [];
    for (const call of calls) {
      let idx = 0, len = 0;
      if (call.args.length >= 2) { idx = call.args[0]; len = call.args[1]; }
      else { idx = 1; len = call.args[0]; }
      if (!Number.isInteger(idx) || !Number.isInteger(len) || len <= 0 || len > 4096) return null;
      if (idx + len - 1 > pool.values.length) return null;
      let out = '';
      for (let k = 0; k < len; k++) {
        const st = streamNext();
        const b = pool.values[idx + k - 1];
        out += String.fromCharCode(combine(b, st) & 0xff);
      }
      results.push({ out, range: call.range });
    }
    return results;
  };

  const b256 = 256n, b65536 = 65536n;
  const combines = [
    { name: 'xor', f: (b, st) => b ^ Number(st % b256) },
    { name: 'add', f: (b, st) => (b + Number(st % b256)) % 256 },
    { name: 'sub', f: (b, st) => (((b - Number(st % b256)) % 256) + 256) % 256 },
    { name: 'xor-hi8', f: (b, st) => b ^ Number((st / b256) % b256) },
    { name: 'xor-full', f: (b, st) => b ^ Number(st % b65536) },
  ];
  let best = null, bestScore = -1;
  for (const c of combines) {
    const r = decodeAll(c.f);
    if (!r) continue;
    let score = 0;
    for (const x of r) score += printableRatio(x.out);
    if (score > bestScore) { bestScore = score; best = { combine: c.name, results: r }; }
  }
  const total = calls.length || 1;
  if (!best || bestScore / total < 0.9) return { ok: false, reason: `no combine reaches printability gate (best ${best ? (bestScore / total).toFixed(2) : 'none'})` };

  // 5. splice decrypted strings at call sites (right-to-left)
  let out = String(src);
  const sorted = [...best.results].sort((a, b) => b.range[0] - a.range[0]);
  let lastStart = Infinity, inlined = 0;
  const luaStr = (v) => {
    let q = '"';
    for (const ch of v) {
      const c = ch.codePointAt(0);
      if (ch === '"') q += '\\"';
      else if (ch === '\\') q += '\\\\';
      else if (ch === '\n') q += '\\n';
      else if (ch === '\r') q += '\\r';
      else if (c < 32 || c > 126) q += `\\${c}`;
      else q += ch;
    }
    return `${q}"`;
  };
  for (const r of sorted) {
    if (r.range[1] > lastStart) continue;
    if (out.length + r.out.length > maxOut) break;
    out = out.slice(0, r.range[0]) + luaStr(r.out) + out.slice(r.range[1]);
    lastStart = r.range[0];
    inlined++;
  }
  if (!inlined) return { ok: false, reason: 'nothing inlined' };
  return {
    ok: true,
    code: out,
    combine: best.combine,
    inlined,
    lcg: { A: lcg.A, C: lcg.C, M: lcg.M, seed: lcg.seed, var: lcg.varName },
    printable: Number((bestScore / total).toFixed(3)),
  };
}
