/**
 * Replay the recorded decrypt events over the captured arrays, then
 * disassemble the fully-decrypted Luraph v15.1 program.
 */
import fs from 'node:fs';

// ---- xorshift29 (exact interpreter semantics) ----
const M29 = 536870911;
const bxor = (a, b) => (a ^ b) >>> 0;
const band = (a, b) => (a & b) >>> 0;
const rshift = (a, b) => (a >>> (b & 31)) >>> 0;
function xorshiftStep(H) {
  H = band(bxor(H, (H << 13) >>> 0), M29);
  H = bxor(H, rshift(H, 13));
  H = band(bxor(H, (H << 14) >>> 0), M29);
  return H >>> 0;
}

// ---- site semantics (from research/decrypt-roles.json) ----
// block sites: {id} → {roles: {arr: bitOffset}, argMap: [seed, start, count]}
const BLOCK_SITES = {
  0: { roles: { s: 0, k: 7, L: 14, O: 21 } },
  1: { roles: { s: 0, k: 7, L: 14, O: 21 } },
  2: { roles: { s: 0, k: 7, L: 14, O: 21 } },
  3: { roles: { L: 0, s: 7, O: 14, k: 21 } },
  4: { roles: { L: 0, s: 7, O: 14, k: 21 } },
  5: { roles: { L: 0, s: 7, O: 14, k: 21 } },
  6: { roles: { s: 0, O: 7, L: 14, k: 21 } },
  7: { roles: { s: 0, O: 7, L: 14, k: 21 } },
  8: { roles: { s: 0, O: 7, L: 14, k: 21 } },
};
// args for block events: [id, I, seed, start, count, B, J, D]
// const sites: idx/seed field mapping per injected arg order {cid, I, s[I], L[I], O[I], B, J, D}
//   cid 100..: shape `local K,T,h=s[I],L[I],y[5]` and `local K,B,T=s[I],L[I],y[5]`
//   → idx=arg3 (s[I]), seed=arg4 (L[I]); the h=74-style uses O[I]/s[I] — resolved per event sanity.

function parseEvents(outText) {
  const events = [];
  for (const line of outText.split('\n')) {
    if (!line.startsWith('DL ')) continue;
    const parts = line.slice(3).split(' ').map(Number);
    events.push({ id: parts[0], I: parts[1], a3: parts[2], a4: parts[3], a5: parts[4], B: parts[5], J: parts[6], D: parts[7] });
  }
  return events;
}

function replay(state, events) {
  const { k, s, L, O } = state;
  let applied = 0;
  for (const ev of events) {
    if (BLOCK_SITES[ev.id] !== undefined) {
      const { roles } = BLOCK_SITES[ev.id];
      let H = (ev.a3 >>> 0);
      const start = ev.a4 >>> 0;
      const count = ev.a5 >>> 0;
      if (!Number.isFinite(start) || !Number.isFinite(count) || count <= 0 || count > 20000) continue;
      let m = start;
      for (let t = 1; t <= count; t++) {
        H = xorshiftStep(H);
        const dec = (arr, bits) => {
          const v = arr[m];
          if (typeof v === 'number') arr[m] = bxor(v, band(rshift(H, bits), 127));
        };
        for (const [arrName, bits] of Object.entries(roles)) dec(state[arrName], bits);
        m++;
      }
      applied++;
    } else if (ev.id >= 100) {
      // const decrypt: idx / seed depending on site kind
      // site kinds by cid: 100..106 — arg order {cid,I,s[I],L[I],O[I],B,J,D}
      // shapes: `s[I],L[I]` (idx,seed) → a3=idx a4=seed; `O[I],s[I]` → a3=seed a4=idx
      let idx = ev.a3, seed = ev.a4;
      if (ev.id === 101) { seed = ev.a3; idx = ev.a4; } // h=74 style: T=O[I] idx, Rq=s[I] seed — logged s,L,O → seed=a3? resolved empirically below
      applyConstDecrypt(state, idx, seed);
      applied++;
    }
  }
  return applied;
}

const CONST_KEY = 535359694;
function applyConstDecrypt(state, idx, seed) {
  const off = bxor(state.y5[idx] >>> 0, CONST_KEY) >>> 0;
  state.y5[idx] = off;
  const buf = state.buf;
  if (off >= buf.length) return null;
  const vi = readVarint(buf, off + 1);
  if (!vi) return null;
  const { v: len, next } = vi;
  if (len <= 0 || next + len > buf.length) return null;
  const key32 = ((seed >>> 0) * 16843009) >>> 0;
  let p = next;
  const end = next + len;
  const end32 = end - (len % 4);
  for (; p + 4 <= end; p += 4) {
    buf.writeUInt32LE(bxor(buf.readUInt32LE(p), key32), p);
  }
  for (; p < end; p++) buf[p] = bxor(buf[p], band(seed >>> 0, 255));
  return { idx, len, text: buf.toString('latin1', next, end) };
}

function readVarint(buf, pos) {
  const b0 = buf[pos];
  if (b0 === undefined) return null;
  if (b0 < 128) return { v: b0, next: pos + 1 };
  const b1 = buf[pos + 1];
  if (b1 === undefined) return null;
  if (b1 < 128) return { v: (b0 - 128) * 128 + b1, next: pos + 2 };
  const b2 = buf[pos + 2];
  if (b2 === undefined) return null;
  if (b2 < 128) return { v: (b0 - 128) + (b1 - 128) * 16384 + b2 * 128, next: pos + 3 };
  const b3 = buf[pos + 3];
  if (b3 === undefined) return null;
  return { v: (b0 - 128) * 2097152 + (b1 - 128) * 128 + (b2 - 128) * 16384 + (b3 % 128) + (b3 - (b3 % 128)) * 2097152, next: pos + 4 };
}

// ---- main ----
const caps = JSON.parse(fs.readFileSync('/tmp/checkpoints.json', 'utf8'));
const c0 = caps[0];
const state = {
  k: c0.k.slice(), s: c0.s.slice(), L: c0.L.slice(), O: c0.O.slice(),
  Y: (c0.Y || []).slice(), c: (c0.c || []).slice(), r: (c0.r || []).slice(),
  y5: c0.y5.slice(),
  buf: Buffer.from(c0.y4hex, 'hex'),
};
const outText = fs.readFileSync('/tmp/final-out.txt', 'utf8');
const events = parseEvents(outText);
console.log(`events: ${events.length}`);
const applied = replay(state, events);
console.log(`applied: ${applied}`);

// how much of the stream decrypted? opcodes should be 0..~100
let valid = 0, total = 0;
for (let i = 1; i < state.k.length; i++) {
  const v = state.k[i];
  if (v === undefined || v === null) continue;
  total++;
  if (v >= 0 && v <= 110) valid++;
}
console.log(`opcodes in range: ${valid}/${total}`);

// const strings
const strs = [];
for (let i = 1; i < Math.min(state.y5.length, 900); i++) {
  const off = state.y5[i];
  if (typeof off !== 'number' || off <= 0 || off >= state.buf.length) continue;
  const vi = readVarint(state.buf, off + 1);
  if (!vi || vi.v <= 0 || vi.next + vi.v > state.buf.length) continue;
  const txt = state.buf.toString('latin1', vi.next, vi.next + vi.v);
  const pr = [...txt].filter(ch => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) <= 126).length / txt.length;
  if (txt.length >= 3 && pr > 0.8) strs.push({ i, len: vi.v, txt: txt.slice(0, 90) });
}
console.log(`\nreadable const strings: ${strs.length}`);
for (const t of strs.slice(0, 50)) console.log(`  [${t.i}] len=${t.len} ${JSON.stringify(t.txt)}`);

fs.writeFileSync('/tmp/decrypted-state.json', JSON.stringify({
  k: state.k, s: state.s, L: state.L, O: state.O, y5: state.y5,
  y4hex: state.buf.toString('hex'),
}));
console.log('\nsaved /tmp/decrypted-state.json');
