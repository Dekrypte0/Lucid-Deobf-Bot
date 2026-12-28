/**
 * Lucid Deobf Bot — Luraph replica flat-container lifter.
 *
 * The replica Luraph builds emit a flat VM container: standard Luau bytecode
 * lowered to a custom word-based VM (compiler.lua lowering) and wrapped in
 * the loader's base85+LZMA wire (two [=[LPH...]=] blobs). This module
 *
 *   1. unwraps the wire (unwrapV14Wire) and parses the flat container
 *      (protos, instruction words, upvalue descriptors, constants), then
 *   2. translates every VM instruction back to equivalent standard Luau
 *      bytecode (v14 chunk) and serialises it.
 *
 * The emitted .luac is a normal Luau v14 chunk — hand it to the jte
 * decompiler (src/jte-lift.js) to recover readable Lua source.
 *
 * Scope note: this targets the flat-container layout produced by the supplied
 * replica obfuscator. Real Luraph v15.x method-VM builds do not parse here and
 * fall through to the v15 lanes unchanged.
 *
 * No filesystem/CLI side effects; pure functions over Buffer/string input.
 */
import { unwrapV14Wire, findWireBlobs } from './luraph14-wire.js';

/** XOR key used by the flat container's inline string constants (KS table). */
const KS = [
  0xdd, 0x58, 0xf3, 0x1e, 0xc1, 0x7c, 0xb7, 0xe2, 0x45, 0x80, 0xfb, 0xc6, 0x49, 0xa4, 0xbf, 0xaa,
  0xcd, 0xc8, 0xe3, 0x8e, 0x31, 0xec, 0xa7, 0x52, 0xb5, 0x70, 0xeb, 0xb6, 0xb9, 0x14, 0xaf, 0x1a,
  0x3d, 0xb8, 0xd3, 0x7e, 0x21, 0x5c, 0x97, 0xc2, 0xa5, 0xe0, 0xdb, 0x26, 0xa9, 0x84, 0x9f, 0x8a,
  0x2d, 0x28, 0xc3, 0xee, 0x11, 0xcc, 0x87, 0xb2, 0x95, 0x50, 0xcb, 0x96, 0x99, 0x74, 0x8f, 0x7a,
  0x1d, 0x98, 0x33, 0x5e, 0x01, 0xbc, 0xf7, 0x22, 0x85, 0xc0, 0x3b, 0x06, 0x89, 0xe4, 0xff, 0xea,
  0x0d, 0x08, 0x23, 0xce, 0x71, 0x2c, 0xe7, 0x92, 0xf5, 0xb0, 0x2b, 0xf6, 0xf9, 0x54, 0xef, 0x5a,
  0x7d, 0xf8, 0x13, 0xbe, 0x61, 0x9c, 0xd7, 0x02, 0xe5, 0x20, 0x1b, 0x66, 0xe9, 0xc4, 0xdf, 0xca,
  0x6d, 0x68, 0x03, 0x2e, 0x51, 0x0c, 0xc7, 0xf2, 0xd5, 0x90, 0x0b, 0xd6, 0xd9, 0xb4, 0xcf, 0xba,
  0x5d, 0xd8, 0x73, 0x9e, 0x41, 0xfc, 0x37, 0x62, 0xc5, 0x00, 0x7b, 0x46, 0xc9, 0x24, 0x3f, 0x2a,
  0x4d, 0x48, 0x63, 0x0e, 0xb1, 0x6c, 0x27, 0xd2, 0x35, 0xf0, 0x6b, 0x36, 0x39, 0x94, 0x2f, 0x9a,
  0xbd, 0x38, 0x53, 0xfe, 0xa1, 0xdc, 0x17, 0x42, 0x25, 0x60, 0x5b, 0xa6, 0x29, 0x04, 0x1f, 0x0a,
  0xad, 0xa8, 0x43, 0x6e, 0x91, 0x4c, 0x07, 0x32, 0x15, 0xd0, 0x4b, 0x16, 0x19, 0xf4, 0x0f, 0xfa,
  0x9d, 0x18, 0xb3, 0xde, 0x81, 0x3c, 0x77, 0xa2, 0x05, 0x40, 0xbb, 0x86, 0x09, 0x64, 0x7f, 0x6a,
  0x8d, 0x88, 0xa3, 0x4e, 0xf1, 0xac, 0x67, 0x12, 0x75, 0x30, 0xab, 0x76, 0x79, 0xd4, 0x6f, 0xda,
  0xfd, 0x78, 0x93, 0x3e, 0xe1, 0x1c, 0x57, 0x82, 0x65, 0xa0, 0x9b, 0xe6, 0x69, 0x44, 0x5f, 0x4a,
  0xed, 0xe8, 0x83, 0xae, 0xd1, 0x8c, 0x47, 0x72, 0x55, 0x10, 0x8b, 0x56, 0x59, 0x34, 0x4f, 0x3a,
];

/** Fixed header signature of the flat container's 21 base constants. */
const BASE_SIG = [0x8c, 0x0b, 0x8c, 0x12, 0x8c, 0x04, 0x8c, 0x98, 0x8c, 0x25];
const BASE_COUNT = 21;
const BASE_BYTES = 201;

// ---------------- byte-level helpers ----------------

function uleb(d, p) {
  let v = 0;
  let s = 0;
  for (;;) {
    if (p >= d.length) throw new Error('uleb trunc');
    const b = d[p++];
    v += (b & 0x7f) * 2 ** s;
    if (b < 0x80) return [v, p];
    s += 7;
    if (s > 56) throw new Error('uleb too long');
  }
}

function u32(d, p) {
  if (p + 4 > d.length) throw new Error('u32 trunc');
  return d[p] + d[p + 1] * 256 + d[p + 2] * 65536 + d[p + 3] * 16777216;
}

function decodeConst(data, pos) {
  const tag = data[pos++];
  if (tag === 0xa1 || tag === 0x8c) return [{ kind: 'int', value: data[pos] >>> 0, tag }, pos + 1];
  if (tag === 0x7b || tag === 0x9e) return [{ kind: 'int', value: data[pos] | (data[pos + 1] << 8), tag }, pos + 2];
  if (tag === 0xb4) {
    const [n, q] = uleb(data, pos);
    if (q + n > data.length) throw new Error('str trunc');
    const blob = data.subarray(q, q + n);
    const out = Buffer.alloc(blob.length);
    for (let i = 0; i < blob.length; i++) out[i] = i < 2 ? blob[i] : (blob[i] ^ KS[(i - 2) % 256]);
    return [{ kind: 'str', value: out.subarray(2).toString('utf8'), raw: out, tag }, q + n];
  }
  if (tag === 0x80 || tag === 0x65 || tag === 0xb2) {
    const stored = u32(data, pos);
    const signed = stored >= 0x80000000 ? stored - 0x100000000 : stored;
    return [{ kind: 'int', value: -signed, stored: signed, tag }, pos + 4];
  }
  if (tag === 0xdf) {
    const lo = u32(data, pos);
    const hi = u32(data, pos + 4);
    let stored = hi * 2 ** 32 + lo;
    if (stored >= 2 ** 63) stored -= 2 ** 64;
    return [{ kind: 'int', value: -stored, stored, tag }, pos + 8];
  }
  if (tag === 0x57 || tag === 0xca) return [{ kind: 'nil', tag }, pos];
  throw new Error(`unknown const tag 0x${tag.toString(16)} at ${pos - 1}`);
}

function parseOneProtoHeader(data, pos) {
  const [nup, p1] = uleb(data, pos);
  let p = p1;
  if (nup > 256) throw new Error('nup');
  const ups = [];
  for (let i = 0; i < nup; i++) { const r = uleb(data, p); ups.push(r[0]); p = r[1]; }
  const [regs, p2] = uleb(data, p); p = p2;
  if (regs > 1024) throw new Error('regs');
  const [f3, p3] = uleb(data, p); p = p3;
  if (f3 > 255) throw new Error('f3');
  const optCount = u32(data, p); p += 4;
  if (optCount > 256) throw new Error('optCount');
  const opts = [];
  for (let i = 0; i < optCount; i++) {
    const k = u32(data, p); p += 4; opts.push(k);
    if (k & 1) { const a = u32(data, p); p += 4; const b = u32(data, p); p += 4; opts.push(a, b); }
  }
  const [rawInstr, p4] = uleb(data, p); p = p4;
  if (rawInstr > 1e7) throw new Error('rawInstr');
  return { ups, regs, f3, opts, rawInstr, pos: p };
}

const constAllowedMagic = (m) => m === 51309 || (m >= 52309 && m <= 82308);
const protoAllowedMagic = (m) => m === 1746 || (m >= 1946 && m <= 4945);
const instrAllowedMagic = (m) => m === 7821 || (m >= 8121 && m <= 20120);

/**
 * Parse one flat-container section starting at byte offset `s` in `data`.
 * Returns the parsed container shape or null when the offset doesn't line up.
 */
export function parseContainerAt(data, s = 35865, opts = {}) {
  const [rawC, p1] = uleb(data, s);
  const flag = data[p1];
  const baseStart = p1 + 1;
  if (baseStart + BASE_BYTES > data.length) return null;
  // sanity-parse the fixed 21 base constants: their byte length must match
  {
    let p = baseStart;
    try { for (let i = 0; i < BASE_COUNT; i++) p = decodeConst(data, p)[1]; } catch { return null; }
    if (p !== baseStart + BASE_BYTES) return null;
  }
  const baseConsts = (() => {
    const cs = []; let p = baseStart;
    for (let i = 0; i < BASE_COUNT; i++) { const [c, np] = decodeConst(data, p); cs.push(c); p = np; }
    return cs;
  })();
  const extrasStart = baseStart + BASE_BYTES;
  let pExtra = extrasStart;
  const extras = [];
  const extraOpts = opts.extraCount != null ? [opts.extraCount] : null;
  const extraMax = opts.extraCount != null ? opts.extraCount : 400;
  for (let extraCount = 0; extraCount <= extraMax; extraCount++) {
    if (extraOpts && extraCount !== extraOpts[0]) { // still need to build extras up to that
      try { const [c, np] = decodeConst(data, pExtra); extras.push(c); pExtra = np; } catch { break; }
      continue;
    }
    const nconst = BASE_COUNT + extraCount;
    const magicConst = rawC - nconst;
    if (extraOpts || constAllowedMagic(magicConst)) {
      const pAfterConsts = pExtra;
      try {
        const [rawP, pAfterP] = uleb(data, pAfterConsts);
        const protoCands = [];
        const nprotoMax = Math.min(200, rawP - 1);
        for (let nproto = 1; nproto <= nprotoMax; nproto++) {
          const magicProto = rawP - nproto;
          if (protoAllowedMagic(magicProto)) protoCands.push({ nproto, magicProto });
        }
        for (const { nproto, magicProto } of protoCands) {
          let hdr;
          try { hdr = parseOneProtoHeader(data, pAfterP); } catch { continue; }
          // build instruction boundaries for proto 0
          const maxCount = Math.min(hdr.rawInstr, Math.floor((data.length - hdr.pos) / 4), 200000);
          const bounds = new Array(maxCount + 1);
          bounds[0] = hdr.pos;
          let q = hdr.pos;
          let got = 0;
          try {
            for (let k = 1; k <= maxCount; k++) {
              for (let z = 0; z < 4; z++) q = uleb(data, q)[1];
              bounds[k] = q; got = k;
            }
          } catch { /* partial */ }
          const tryCounts = [];
          if (hdr.rawInstr - 7821 >= 1) tryCounts.push(hdr.rawInstr - 7821);
          const lo = Math.max(1, hdr.rawInstr - 20120);
          const hi = Math.min(got, hdr.rawInstr - 8121);
          for (let k = lo; k <= hi; k++) if (k !== hdr.rawInstr - 7821) tryCounts.push(k);
          for (const count of tryCounts) {
            if (count < 1 || count > got) continue;
            const magicInstr = hdr.rawInstr - count;
            if (!instrAllowedMagic(magicInstr)) continue;
            const startNext = bounds[count];
            if (nproto > 1) {
              // prefilter next proto header
              try {
                const nh = parseOneProtoHeader(data, startNext);
                if (nh.opts.length !== 0) continue;
                if (nh.rawInstr < magicInstr) continue;
              } catch { continue; }
            }
            // full parse
            let p2 = hdr.pos;
            let curHdr = hdr;
            const protos = [];
            let good = true;
            try {
              for (let pi = 0; pi < nproto; pi++) {
                if (pi > 0) { curHdr = parseOneProtoHeader(data, p2); p2 = curHdr.pos; }
                const nins = curHdr.rawInstr - magicInstr;
                if (nins < 0 || nins > 200000) { good = false; break; }
                const instrs = new Array(nins);
                for (let k = 0; k < nins; k++) {
                  const a = uleb(data, p2); const b = uleb(data, a[1]); const c = uleb(data, b[1]); const d = uleb(data, c[1]);
                  p2 = d[1];
                  instrs[k] = [a[0], b[0], c[0], d[0]];
                }
                protos.push({ ...curHdr, ninstr: nins, instrs });
              }
              if (!good) continue;
              const [mainIdx, pFinal] = uleb(data, p2);
              if (pFinal !== data.length || mainIdx >= nproto) continue;
              return {
                magic: { const: magicConst, proto: magicProto, instr: magicInstr },
                flag,
                consts: [...baseConsts, ...extras.slice(0, extraCount)],
                baseCount: BASE_COUNT,
                nproto,
                protos,
                main: mainIdx,
                start: s,
              };
            } catch { /* next */ }
          }
        }
      } catch { /* next extraCount */ }
    }
    if (extraOpts) break;
    // extend extras by one for next iteration
    try { const [c, np] = decodeConst(data, pExtra); extras.push(c); pExtra = np; } catch { break; }
  }
  return null;
}

function asSourceText(input) {
  if (typeof input === 'string') return input;
  if (Buffer.isBuffer(input)) return input.toString('latin1');
  if (input instanceof Uint8Array) return Buffer.from(input).toString('latin1');
  return '';
}

/**
 * Cheap structural probe: does this look like a two-LPH-blob Luraph loader
 * whose flat container should be attempted? Never decompresses.
 */
export function looksLikeFlatContainer(input) {
  try {
    const src = asSourceText(input);
    if (!src || !/lura\.ph|Luraph/i.test(src)) return false;
    return findWireBlobs(src).length >= 2;
  } catch {
    return false;
  }
}

/**
 * Parse a flat container from either:
 *   - a Lua source string / Buffer (the loader source with two LPH blobs), or
 *   - a Uint8Array of the already-decompressed container bytes.
 * Returns the parsed container shape or `{ error }`.
 */
export function parseFlatContainer(input, opts = {}) {
  let data;
  if (!(input instanceof Uint8Array) || Buffer.isBuffer(input)) {
    const src = asSourceText(input);
    let wire;
    try {
      wire = unwrapV14Wire(src, { maxOutBytes: opts.maxWireBytes ?? 8 * 1024 * 1024 });
    } catch (e) {
      return { error: String(e?.message || e) };
    }
    if (wire.error || !wire.data) return { error: wire.error || 'no wire data', blobs: wire.blobs };
    data = wire.data;
  } else {
    data = input;
  }

  // Locate the fixed 21 base constants blob (starts 8c 0b 8c 12 8c 04 8c 98 8c 25)
  const baseStarts = [];
  scan: for (let i = 0; i + BASE_SIG.length <= data.length; i++) {
    for (let k = 0; k < BASE_SIG.length; k++) if (data[i + k] !== BASE_SIG[k]) continue scan;
    baseStarts.push(i);
  }
  // try starts from the last base-const occurrence (section 2 sits at file tail)
  const starts = [];
  for (let bi = baseStarts.length - 1; bi >= 0; bi--) {
    const bs = baseStarts[bi];
    // flag byte precedes base consts; header uleb precedes flag
    if (bs >= 1) {
      for (let l = 1; l <= 5; l++) {
        const s = bs - 1 - l;
        if (s < 0) continue;
        try {
          const [, end] = uleb(data, s);
          if (end === bs - 1 && !starts.includes(s)) starts.push(s);
        } catch { /* skip */ }
      }
    }
  }
  if (data.length > 35865 && !starts.includes(35865)) starts.push(35865);
  for (const s of starts) {
    try {
      const r = parseContainerAt(data, s, opts.extraCount != null ? { extraCount: opts.extraCount } : {});
      if (r) return { ...r, data };
    } catch { /* next start */ }
  }
  return { error: 'container parse failed', data, baseStarts };
}

// ---------------- Luau bytecode emitter ----------------

// Luau opcodes (v14).
const LOP = {
  LOADNIL: 2, LOADB: 3, LOADN: 4, LOADK: 5, MOVE: 6, GETGLOBAL: 7, SETGLOBAL: 8,
  GETUPVAL: 9, SETUPVAL: 10, CLOSEUPVALS: 11, GETIMPORT: 12, GETTABLE: 13, SETTABLE: 14,
  GETTABLEKS: 15, SETTABLEKS: 16, GETTABLEN: 17, SETTABLEN: 18, NEWCLOSURE: 19,
  NAMECALL: 20, CALL: 21, RETURN: 22, JUMP: 23, JUMPBACK: 24, JUMPIF: 25, JUMPIFNOT: 26,
  JUMPIFEQ: 27, JUMPIFLE: 28, JUMPIFLT: 29, JUMPIFNOTEQ: 30, JUMPIFNOTLE: 31, JUMPIFNOTLT: 32,
  ADD: 33, SUB: 34, MUL: 35, DIV: 36, MOD: 37, POW: 38, ADDK: 39, SUBK: 40, MULK: 41,
  DIVK: 42, MODK: 43, POWK: 44, AND: 45, OR: 46, ANDK: 47, ORK: 48, CONCAT: 49, NOT: 50,
  MINUS: 51, LENGTH: 52, NEWTABLE: 53, DUPTABLE: 54, SETLIST: 55, FORNPREP: 56, FORNLOOP: 57,
  FORGLOOP: 58, FORGPREP_INEXT: 59, FASTCALL3: 60, FORGPREP_NEXT: 61, NATIVECALL: 62,
  GETVARARGS: 63, DUPCLOSURE: 64, PREPVARARGS: 65, LOADKX: 66, JUMPX: 67, FASTCALL: 68,
  COVERAGE: 69, CAPTURE: 70, SUBRK: 71, DIVRK: 72, FASTCALL1: 73, FASTCALL2: 74, FASTCALL2K: 75,
  FORGPREP: 76, JUMPXEQKNIL: 77, JUMPXEQKB: 78, JUMPXEQKN: 79, JUMPXEQKS: 80, IDIV: 81, IDIVK: 82,
};

// ---------------- VM operand helpers ----------------
const regOf = (w) => (w >> 3) - 1;      // register-kind word
const litOf = (w) => (w >> 3);          // literal word
const kOf = (w) => (w >> 3) - 1;        // constant word ((idx+1)<<3)

class LuauProto {
  constructor(flatId, flat) {
    this.flatId = flatId;
    this.flat = flat;
    this.children = [];      // local child flatIds
    this.childIndex = new Map();
    this.consts = [];        // [{kind,value}] dedup
    this.constIndex = new Map();
    this.code = [];          // final uint32 words
    this.maxstack = 2;
    this.numparams = 0;
    this.isvararg = 0;
    this.numupvalues = flat.ups.length;
    this.ups = flat.ups;
  }
  addConst(kind, value) {
    const key = kind + '\0' + (kind === 'num' ? Object.is(value, -0) ? '-0' : String(value) : String(value));
    if (this.constIndex.has(key)) return this.constIndex.get(key);
    const idx = this.consts.length;
    this.consts.push({ kind, value });
    this.constIndex.set(key, idx);
    return idx;
  }
  addChild(flatId) {
    if (this.childIndex.has(flatId)) return this.childIndex.get(flatId);
    const idx = this.children.length;
    this.children.push(flatId);
    this.childIndex.set(flatId, idx);
    return idx;
  }
}

const VM_OPNAMES = {
  0: 'SETLIST_MULTI', 2: 'RET_PACK', 4: 'CMP_EQ', 8: 'CONCAT', 17: 'BRANCH_FALSE', 21: 'RET_MULTI',
  23: 'GETTABLE', 24: 'GETUPVAL_RAW', 31: 'SET_BOOL', 37: 'LOADK', 40: 'NEG', 48: 'CMP_LT',
  50: 'CLOSURE', 53: 'SETTABLE', 57: 'GETVARARGS_N', 62: 'RET_ONE', 67: 'RET_MARK', 68: 'ADD',
  79: 'SETUPVAL', 82: 'CALL', 88: 'MUL', 90: 'SUB', 91: 'PROLOGUE', 92: 'MOD', 94: 'GETVARARGS_ALL',
  102: 'LOADNIL', 104: 'MOVE', 105: 'JUMP', 110: 'RET_NONE', 115: 'GETGLOBAL', 121: 'GETTABLEKS',
  122: 'CMP_GE', 126: 'NAMECALL', 129: 'GETUPVAL', 132: 'SETTABLEKS', 133: 'NOT', 138: 'DIV',
  141: 'LENGTH', 143: 'CLOSEUPVALS', 145: 'NEWTABLE', 151: 'BRANCH_TRUE',
};

function branchTargetVM(i, w) {
  const kind = w & 7;
  const off = w >> 3;
  if (kind === 1) return i + 1 + off;       // forward
  if (kind === 4) return i + 1 - off;       // backward
  throw new Error(`branch word 0x${w.toString(16)} at vm pc ${i} has kind ${kind}`);
}

// Translate one flat proto's instructions into symbolic Luau instructions.
function translateProto(lp, flatProto, allLProtos, stats) {
  const instrs = flatProto.instrs;
  const n = instrs.length;
  const items = []; // {op,a,b,c,d,aux,targetVm?/targetItem?/targetAfterItem?}
  const push = (it) => { items.push(it); return it; };

  // scratch registers above VM proto's declared register count
  const scratchBase = Math.max(flatProto.regs, 1);
  let scratchUsed = 0;
  const allocScratch = (k = 1) => { const r = scratchBase + scratchUsed; scratchUsed += k; return r; };
  let maxReg = Math.max(flatProto.regs, flatProto.regs + 1);

  // helpers to emit
  const emitAD = (op, a, d = 0) => push({ op, a, d, kind: 'ad' });
  const emitABC = (op, a, b = 0, c = 0) => push({ op, a, b, c, kind: 'abc' });
  const emitAux = (op, a, aux, b = 0, c = 0) => push({ op, a, b, c, aux, kind: 'abc' });
  const emitBranch = (op, a, vmTarget, aux = null) => push({ op, a, kind: 'branch', targetVm: vmTarget, aux });

  // constants
  const addLoadConst = (dest, c) => {
    if (c.kind === 'nil') return emitABC(LOP.LOADNIL, dest, 0, 0);
    if (c.kind === 'int') {
      // use LOADK with float const for uniformity (matches luau-compile)
      const ki = lp.addConst('num', c.value);
      return emitAD(LOP.LOADK, dest, ki);
    }
    if (c.kind === 'str') {
      const ki = lp.addConst('str', c.value);
      return emitAD(LOP.LOADK, dest, ki);
    }
    throw new Error(`unsupported const kind ${c.kind}`);
  };
  const addConstKey = (c) => {
    if (c.kind === 'int') return lp.addConst('num', c.value);
    if (c.kind === 'str') return lp.addConst('str', c.value);
    if (c.kind === 'nil') return lp.addConst('nil', null);
    throw new Error('bad const key kind ' + c.kind);
  };
  const vmConst = (w) => {
    const ci = kOf(w);
    const c = lp.flat.consts[ci];
    if (!c) throw new Error(`const idx ${ci} out of range`);
    return c;
  };

  // pre-scan numparams from prologue
  if (n > 0 && instrs[0][2] === 91) {
    lp.numparams = litOf(instrs[0][3]);
  }
  const isMain = lp.flatId === (flatProto.__mainId ?? 0);
  lp.isvararg = isMain ? 1 : 0;
  if (!isMain) {
    for (const ins of instrs) if (ins[2] === 57 || ins[2] === 94) { lp.isvararg = 1; break; }
  }

  // vmOffset[i] = index into `items` where VM instruction i's first emitted
  // Luau word lives.
  const vmOffset = new Array(n + 1).fill(-1);
  let i = 0;
  while (i < n) {
    const [w1, w2, op, w4] = instrs[i];
    vmOffset[i] = items.length;
    const name = VM_OPNAMES[op] || `OP${op}`;
    switch (op) {
      case 91: // PROLOGUE
        break;
      case 102: { // LOADNIL w1=reg
        const dest = regOf(w1);
        emitABC(LOP.LOADNIL, dest, 0, 0);
        maxReg = Math.max(maxReg, dest + 1);
        break;
      }
      case 37: { // LOADK w1=const w4=dest
        const dest = regOf(w4);
        addLoadConst(dest, vmConst(w1));
        maxReg = Math.max(maxReg, dest + 1);
        break;
      }
      case 104: { // MOVE w1=src w2=dest
        const src = regOf(w1), dest = regOf(w2);
        emitABC(LOP.MOVE, dest, src, 0);
        maxReg = Math.max(maxReg, dest + 1, src + 1);
        break;
      }
      case 31: { // SET_BOOL dest = true (maybe followed by NOT(dest) => false)
        const dest = regOf(w4);
        const nx = instrs[i + 1];
        if (nx && nx[2] === 133 && regOf(nx[3]) === dest && regOf(nx[1]) === dest) {
          emitABC(LOP.LOADB, dest, 0, 0);
          vmOffset[i + 1] = items.length;
          i += 2;
          maxReg = Math.max(maxReg, dest + 1);
          stats.peephole++;
          continue;
        }
        emitABC(LOP.LOADB, dest, 1, 0);
        maxReg = Math.max(maxReg, dest + 1);
        break;
      }
      case 133: { // NOT w2=src w4=dest
        const src = regOf(w2), dest = regOf(w4);
        emitABC(LOP.NOT, dest, src, 0);
        maxReg = Math.max(maxReg, dest + 1, src + 1);
        break;
      }
      case 68: { // ADD w1=b w2=a w4=dest => dest = w2 + w1
        emitABC(LOP.ADD, regOf(w4), regOf(w2), regOf(w1));
        maxReg = Math.max(maxReg, regOf(w4) + 1, regOf(w2) + 1, regOf(w1) + 1);
        break;
      }
      case 90: { // SUB w1=b w2=dest w4=a => dest = w4 - w1
        emitABC(LOP.SUB, regOf(w2), regOf(w4), regOf(w1));
        maxReg = Math.max(maxReg, regOf(w2) + 1, regOf(w4) + 1, regOf(w1) + 1);
        break;
      }
      case 88: { // MUL w1=dest w2=b w4=a => dest = w4 * w2
        emitABC(LOP.MUL, regOf(w1), regOf(w4), regOf(w2));
        maxReg = Math.max(maxReg, regOf(w1) + 1, regOf(w4) + 1, regOf(w2) + 1);
        break;
      }
      case 138: { // DIV w1=b w2=dest w4=a => dest = w4 / w1
        emitABC(LOP.DIV, regOf(w2), regOf(w4), regOf(w1));
        maxReg = Math.max(maxReg, regOf(w2) + 1, regOf(w4) + 1, regOf(w1) + 1);
        break;
      }
      case 92: { // MOD w1=a w2=dest w4=b => dest = w1 % w4
        emitABC(LOP.MOD, regOf(w2), regOf(w1), regOf(w4));
        maxReg = Math.max(maxReg, regOf(w2) + 1, regOf(w1) + 1, regOf(w4) + 1);
        break;
      }
      case 40: { // NEG w1=dest w2=src
        emitABC(LOP.MINUS, regOf(w1), regOf(w2), 0);
        maxReg = Math.max(maxReg, regOf(w1) + 1, regOf(w2) + 1);
        break;
      }
      case 141: { // LENGTH w1=dest w2=src
        emitABC(LOP.LENGTH, regOf(w1), regOf(w2), 0);
        maxReg = Math.max(maxReg, regOf(w1) + 1, regOf(w2) + 1);
        break;
      }
      case 48: { // CMP_LT dest(w4) = (w1 < w2)
        const dest = regOf(w4), left = regOf(w1), right = regOf(w2);
        emitABC(LOP.LOADB, dest, 0, 0);
        const t = emitABC(LOP.LOADB, dest, 1, 0);
        // jump over t if NOT (left<right) => JUMPIFNOTLT
        insertBranchBefore(items, t, LOP.JUMPIFNOTLT, left, right);
        maxReg = Math.max(maxReg, dest + 1, left + 1, right + 1);
        break;
      }
      case 122: { // CMP_LE: dest(w4) = (w1 <= w2) [cmp_ge(d,a,b) lowers to emit(122,b,a,d)]
        const dest = regOf(w4), left = regOf(w1), right = regOf(w2);
        emitABC(LOP.LOADB, dest, 0, 0);
        const t = emitABC(LOP.LOADB, dest, 1, 0);
        // skip t when right < left (i.e. NOT (left <= right))
        insertBranchBefore(items, t, LOP.JUMPIFLT, right, left);
        maxReg = Math.max(maxReg, dest + 1, left + 1, right + 1);
        break;
      }
      case 4: { // CMP_EQ dest(w1) = (w2 == w4)
        const dest = regOf(w1), left = regOf(w2), right = regOf(w4);
        emitABC(LOP.LOADB, dest, 0, 0);
        const t = emitABC(LOP.LOADB, dest, 1, 0);
        insertBranchBefore(items, t, LOP.JUMPIFNOTEQ, left, right);
        maxReg = Math.max(maxReg, dest + 1, left + 1, right + 1);
        break;
      }
      case 145: { // NEWTABLE w4=dest
        const dest = regOf(w4);
        emitAux(LOP.NEWTABLE, dest, 0, 0, 0);
        maxReg = Math.max(maxReg, dest + 1);
        break;
      }
      case 53: { // SETTABLE w1=tbl w2=key w4=val
        const tbl = regOf(w1), key = regOf(w2), val = regOf(w4);
        emitABC(LOP.SETTABLE, val, tbl, key);
        maxReg = Math.max(maxReg, tbl + 1, key + 1, val + 1);
        break;
      }
      case 132: { // SETTABLEKS w1=tbl w2=val w4=keyConst
        const tbl = regOf(w1), val = regOf(w2);
        const ki = addConstKey(vmConst(w4));
        emitAux(LOP.SETTABLEKS, val, ki, tbl, 0);
        maxReg = Math.max(maxReg, tbl + 1, val + 1);
        break;
      }
      case 121: { // GETTABLEKS w1=dest w2=keyConst w4=tbl
        const dest = regOf(w1), tbl = regOf(w4);
        const ki = addConstKey(vmConst(w2));
        emitAux(LOP.GETTABLEKS, dest, ki, tbl, 0);
        maxReg = Math.max(maxReg, dest + 1, tbl + 1);
        break;
      }
      case 23: { // GETTABLE w1=key w2=tbl w4=dest
        const dest = regOf(w4), tbl = regOf(w2), key = regOf(w1);
        emitABC(LOP.GETTABLE, dest, tbl, key);
        maxReg = Math.max(maxReg, dest + 1, tbl + 1, key + 1);
        break;
      }
      case 115: { // GETGLOBAL w1=dest w2=keyConst
        const dest = regOf(w1);
        const ki = addConstKey(vmConst(w2));
        emitAux(LOP.GETGLOBAL, dest, ki, 0, 0);
        maxReg = Math.max(maxReg, dest + 1);
        break;
      }
      case 126: { // NAMECALL w1=keyConst w2=obj w4=dest
        const dest = regOf(w4), obj = regOf(w2);
        const ki = addConstKey(vmConst(w1));
        emitAux(LOP.NAMECALL, dest, ki, obj, 0);
        maxReg = Math.max(maxReg, dest + 2, obj + 1);
        break;
      }
      case 82: { // CALL w1=argsEnc w2=base w4=resEnc
        const nargs = litOf(w1), base = regOf(w2), nres = litOf(w4);
        emitABC(LOP.CALL, base, nargs, nres);
        maxReg = Math.max(maxReg, base + 1);
        break;
      }
      case 62: { // RET_ONE w2=reg
        emitABC(LOP.RETURN, regOf(w2), 2, 0);
        break;
      }
      case 110: { // RET_NONE
        emitABC(LOP.RETURN, 0, 1, 0);
        break;
      }
      case 21: { // RET_MULTI w4=reg
        emitABC(LOP.RETURN, regOf(w4), 0, 0);
        break;
      }
      case 67: { // RET_MARK + op2 + op21 pattern
        const nx1 = instrs[i + 1], nx2 = instrs[i + 2];
        if (nx1 && nx1[2] === 2 && nx2 && nx2[2] === 21) {
          const last = regOf(w1), a = regOf(nx2[3]);
          const b = last - a + 2;
          if (b < 2) throw new Error(`bad return range vm pc ${i}: A=${a} last=${last}`);
          emitABC(LOP.RETURN, a, b, 0);
          vmOffset[i + 1] = items.length;
          vmOffset[i + 2] = items.length;
          i += 3;
          stats.retPack++;
          continue;
        }
        // fallback: ignore marker
        break;
      }
      case 2: // RET_PACK (part of the RET_MARK pattern)
        break;
      case 8: { // CONCAT dest(w2==w4) = w1 .. oldR[w2]
        const left = regOf(w1), dest = regOf(w2);
        const tmp = allocScratch(2);
        maxReg = Math.max(maxReg, tmp + 2, left + 1, dest + 1);
        emitABC(LOP.MOVE, tmp, left, 0);
        emitABC(LOP.MOVE, tmp + 1, dest, 0);
        emitABC(LOP.CONCAT, dest, tmp, tmp + 1);
        stats.concatOps++;
        break;
      }
      case 151: { // BRANCH_TRUE w1=cond w4=jumpword
        const cond = regOf(w1);
        const target = branchTargetVM(i, w4);
        emitBranch(LOP.JUMPIF, cond, target);
        break;
      }
      case 17: { // BRANCH_FALSE w4=cond w1=jumpword
        const cond = regOf(w4);
        const target = branchTargetVM(i, w1);
        emitBranch(LOP.JUMPIFNOT, cond, target);
        break;
      }
      case 105: { // JUMP w1=jumpword
        const target = branchTargetVM(i, w1);
        emitBranch(LOP.JUMP, 0, target);
        break;
      }
      case 89: { // JUMPIFEQ w1=A w2=B w4=jumpword
        const a = regOf(w1), b = regOf(w2);
        const target = branchTargetVM(i, w4);
        emitBranch(LOP.JUMPIFEQ, a, target, b);
        break;
      }
      case 95: { // JUMPIFNOTEQ w1=A w4=B w2=jumpword
        const a = regOf(w1), b = regOf(w4);
        const target = branchTargetVM(i, w2);
        emitBranch(LOP.JUMPIFNOTEQ, a, target, b);
        break;
      }
      case 50: { // CLOSURE w1=dest w2=protoWord
        const dest = regOf(w1);
        const childFlat = (w2 >> 3) - 1;
        const childLp = allLProtos[childFlat];
        if (!childLp) throw new Error(`closure target proto ${childFlat} missing`);
        const localIdx = lp.addChild(childFlat);
        emitAD(LOP.NEWCLOSURE, dest, localIdx);
        // CAPTURE words for each upvalue of child
        for (const w of childLp.ups) {
          const low = w & 3;
          let kind, idx;
          if (low === 1) { kind = 0; idx = (w >> 2) - 1; }      // VAL from parent reg
          else if (low === 0) { kind = 1; idx = (w >> 2) - 1; } // REF from parent reg
          else if (low === 2) { kind = 2; idx = (w >> 2); }     // UPVAL from parent upval
          else throw new Error(`bad upvalue word ${w}`);
          emitABC(LOP.CAPTURE, kind, idx, 0);
        }
        maxReg = Math.max(maxReg, dest + 1);
        break;
      }
      case 129: { // GETUPVAL w2=dest w4=upIndexLit
        const dest = regOf(w2);
        emitABC(LOP.GETUPVAL, dest, litOf(w4), 0);
        maxReg = Math.max(maxReg, dest + 1);
        break;
      }
      case 24: { // GETUPVAL_RAW w2=upIndexLit w4=dest
        const dest = regOf(w4);
        emitABC(LOP.GETUPVAL, dest, litOf(w2), 0);
        maxReg = Math.max(maxReg, dest + 1);
        break;
      }
      case 79: { // SETUPVAL w1=upIndexLit w2=valReg
        emitABC(LOP.SETUPVAL, regOf(w2), litOf(w1), 0);
        break;
      }
      case 143: { // CLOSEUPVALS w2=reg
        emitABC(LOP.CLOSEUPVALS, regOf(w2), 0, 0);
        break;
      }
      case 57: { // GETVARARGS_N w2=lit(B-1) w4=dest
        const dest = regOf(w4);
        const b = litOf(w2) + 1;
        emitABC(LOP.GETVARARGS, dest, b, 0);
        maxReg = Math.max(maxReg, dest + 1);
        break;
      }
      case 94: { // GETVARARGS_ALL w4=dest
        const dest = regOf(w4);
        emitABC(LOP.GETVARARGS, dest, 0, 0);
        maxReg = Math.max(maxReg, dest + 1);
        break;
      }
      case 0: { // SETLIST_MULTI w2=lit(aux-1) w4=tableReg
        const tbl = regOf(w4);
        const first = litOf(w2) + 1;
        emitAux(LOP.SETLIST, tbl, first, tbl + 1, 0);
        stats.setlistMulti++;
        break;
      }
      default:
        throw new Error(`unhandled VM op ${op} (${name}) at proto ${lp.flatId} pc ${i} words ${w1},${w2},${op},${w4}`);
    }
    i++;
  }
  vmOffset[n] = items.length;

  // First pass: assign word positions to items
  let wordPos = 0;
  for (const it of items) {
    it.wordPos = wordPos;
    it.wordLen = (it.aux !== null && it.aux !== undefined) ? 2 : 1;
    wordPos += it.wordLen;
  }
  let totalWords = wordPos;

  // If any branch targets vmOffset[n] (one past end), append synthetic RETURN 0 1
  let needEndReturn = false;
  for (const it of items) {
    if (it.kind === 'branch' && it.targetVm === n) needEndReturn = true;
  }
  if (needEndReturn) {
    const ret = { op: LOP.RETURN, a: 0, b: 1, c: 0, kind: 'abc', wordPos: totalWords, wordLen: 1 };
    items.push(ret);
    totalWords += 1;
  }

  // Map vmInstruction index -> word offset using item index
  const vmWord = new Array(n + 1).fill(-1);
  for (let k = 0; k < n; k++) {
    const itemIdx = vmOffset[k];
    if (itemIdx < 0 || itemIdx >= items.length) vmWord[k] = totalWords;
    else vmWord[k] = items[itemIdx].wordPos;
  }
  vmWord[n] = totalWords;

  // Resolve branches
  for (const it of items) {
    if (it.kind !== 'branch') continue;
    let targetWord;
    if (it.targetVm !== undefined && it.targetVm !== null) {
      targetWord = vmWord[it.targetVm];
      if (targetWord < 0) throw new Error(`unresolved vm target ${it.targetVm} in proto ${lp.flatId}`);
    } else if (it.targetItem) {
      targetWord = it.targetItem.wordPos;
    } else if (it.targetAfterItem) {
      targetWord = it.targetAfterItem.wordPos + it.targetAfterItem.wordLen;
    } else throw new Error('branch without target');
    const d = targetWord - (it.wordPos + 1);
    if (d < -32768 || d > 32767) throw new Error(`branch displacement ${d} out of range in proto ${lp.flatId}`);
    it.d = d;
    if (it.op === LOP.JUMP && d < 0) it.op = LOP.JUMPBACK;
  }

  // Encode words
  const code = [];
  const u32 = (x) => x >>> 0;
  for (const it of items) {
    let word;
    if (it.kind === 'ad') {
      const d = it.d ?? 0;
      word = u32((it.op & 0xff) | ((it.a & 0xff) << 8) | ((d & 0xffff) << 16));
    } else if (it.kind === 'branch') {
      // A + D (16-bit) in B/C; optional AUX word
      word = u32((it.op & 0xff) | ((it.a & 0xff) << 8) | ((it.d & 0xffff) << 16));
    } else {
      word = u32((it.op & 0xff) | ((it.a & 0xff) << 8) | ((it.b & 0xff) << 16) | ((it.c & 0xff) << 24));
    }
    code.push(word);
    if (it.aux !== null && it.aux !== undefined) code.push(u32(it.aux));
  }
  if (code.length !== totalWords) throw new Error(`code length mismatch ${code.length} vs ${totalWords}`);
  lp.code = code;
  lp.maxstack = Math.min(255, Math.max(maxReg + 2, scratchBase + scratchUsed + 2, lp.numparams + 1, 2));
  lp.stats = { ...stats, codeWords: code.length, maxstack: lp.maxstack, regs: flatProto.regs };
}

// Insert a branch item immediately before `beforeItem` (used for compare-to-bool).
function insertBranchBefore(items, beforeItem, op, left, right) {
  const idx = items.indexOf(beforeItem);
  if (idx < 0) throw new Error('insertBranchBefore: item not found');
  const it = { op, a: left, kind: 'branch', targetAfterItem: beforeItem, aux: right };
  items.splice(idx, 0, it);
}

// ---------------- Luau chunk writer (v14, types v3) ----------------
function ulebBytes(v) {
  const out = [];
  v = BigInt(v);
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v !== 0n) b |= 0x80;
    out.push(b);
  } while (v !== 0n);
  return Buffer.from(out);
}
class Buf {
  constructor() { this.parts = []; }
  push(b) { this.parts.push(Buffer.isBuffer(b) ? b : Buffer.from(b)); }
  u8(v) { this.parts.push(Buffer.from([v & 0xff])); }
  u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); this.parts.push(b); }
  f64(v) { const b = Buffer.alloc(8); b.writeDoubleLE(v, 0); this.parts.push(b); }
  uleb(v) { this.parts.push(ulebBytes(v)); }
  buf() { return Buffer.concat(this.parts); }
}

/**
 * Lift a flat container into a standard Luau v14 bytecode chunk.
 * Accepts a loader source string/Buffer or a raw container Uint8Array.
 * Returns { luac, parsed, lps, stats, protoStats, mainId }; throws on parse
 * or translation failure.
 */
export function liftFlatContainer(input, opts = {}) {
  const parsed = parseFlatContainer(input, opts);
  if (parsed.error) throw new Error('flat container parse failed: ' + parsed.error);
  const { consts, protos, main } = parsed;
  const mainId = (main >= 1 && main <= protos.length) ? main - 1 : 0;
  const lps = protos.map((p, id) => new LuauProto(id, { consts, ups: p.ups, __mainId: mainId }));
  const stats = { peephole: 0, retPack: 0, concatOps: 0, setlistMulti: 0 };
  const protoStats = [];
  for (let id = 0; id < protos.length; id++) {
    protos[id].__mainId = mainId;
    const st = { peephole: 0, retPack: 0, concatOps: 0, setlistMulti: 0 };
    translateProto(lps[id], protos[id], lps, st);
    protoStats.push({ id, ...st, ...lps[id].stats });
  }
  // Collect string table globally from all proto constants
  const strMap = new Map();
  const strings = [];
  const getStrIdx = (s) => {
    if (strMap.has(s)) return strMap.get(s);
    const idx = strings.length + 1; // 1-based
    strings.push(s);
    strMap.set(s, idx);
    return idx;
  };
  for (const lp of lps) for (const c of lp.consts) if (c.kind === 'str') getStrIdx(c.value);

  const out = new Buf();
  out.u8(14); // bytecode version
  out.u8(3);  // types version
  out.uleb(strings.length);
  for (const s of strings) { const b = Buffer.from(s, 'utf8'); out.uleb(b.length); out.push(b); }
  out.u8(0); // userdata type names terminator
  out.uleb(lps.length);
  for (const lp of lps) {
    const body = new Buf();
    body.u8(lp.maxstack);
    body.u8(lp.numparams);
    body.u8(lp.numupvalues);
    body.u8(lp.isvararg);
    body.u8(0); // flags (no LPF_INLINABLE cost)
    body.uleb(0); // type info length
    body.uleb(lp.code.length);
    for (const w of lp.code) body.u32(w);
    body.uleb(lp.consts.length);
    for (const c of lp.consts) {
      if (c.kind === 'nil') body.u8(0);
      else if (c.kind === 'bool') { body.u8(1); body.u8(c.value ? 1 : 0); }
      else if (c.kind === 'num') { body.u8(2); body.f64(c.value); }
      else if (c.kind === 'str') { body.u8(3); body.uleb(getStrIdx(c.value)); }
      else throw new Error('bad emitted const kind ' + c.kind);
    }
    body.uleb(lp.children.length);
    for (const ch of lp.children) body.uleb(ch);
    body.uleb(0); // linedefined
    body.uleb(0); // debugname string index
    body.u8(0); // has line info
    body.u8(0); // has debug info
    body.uleb(0); // version>=11 extra section count
    const bodyBuf = body.buf();
    out.uleb(bodyBuf.length);
    out.push(bodyBuf);
  }
  out.uleb(mainId);
  const luac = out.buf();
  for (const lp of lps) delete lp.flat;
  return { luac, parsed, lps, stats, protoStats, mainId };
}
