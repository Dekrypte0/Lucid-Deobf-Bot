/** Decode the Luraph v14.4.2 LPH# payload and inspect its structure. */
import fs from 'node:fs/promises';

const src = await fs.readFile('var/tokra-6961824067.luau', 'utf8');

// Find the ascii85 LPH# blob
const m = /\[==\[LPH#/.exec(src);
console.log('LPH# blob at:', m?.index);

// Locate the end of the long bracket
let depth = 0, end = -1;
if (m) {
  const open = m[0]; // [==[
  const close = ']==]';
  const start = m.index + open.length;
  end = src.indexOf(close, start);
  console.log('blob length:', end - start);
  const a85 = src.slice(start, end);
  // decode ascii85 (btoa variant used by Luraph: chars 33-117, 'z' = 0)
  let out = [];
  let group = [];
  function flush(g, finalLen) {
    let val = 0;
    for (let i = 0; i < 5; i++) val = val * 85 + (i < g.length ? g[i] - 33 : 84);
    const bytes = [(val >>> 24) & 255, (val >>> 16) & 255, (val >>> 8) & 255, val & 255];
    out.push(...bytes.slice(0, finalLen ?? 4));
  }
  for (let i = 0; i < a85.length; ) {
    const c = a85.charCodeAt(i);
    if (c === 122 /* z */) { out.push(0, 0, 0, 0); i++; continue; }
    if (c < 33 || c > 117) { i++; continue; } // skip whitespace
    group.push(c);
    if (group.length === 5) { flush(group); group = []; }
    i++;
  }
  if (group.length) flush(group, group.length - 1);
  const buf = Buffer.from(out);
  console.log('decoded payload bytes:', buf.length);
  await fs.writeFile('var/tokra-payload.bin', buf);
  // hexdump head
  console.log('head hex:', buf.subarray(0, 64).toString('hex'));
  // extract printable strings >= 6 chars
  const strs = [];
  let cur = '';
  for (const b of buf) {
    if (b >= 32 && b <= 126) cur += String.fromCharCode(b);
    else { if (cur.length >= 6) strs.push(cur); cur = ''; }
  }
  if (cur.length >= 6) strs.push(cur);
  console.log('printable strings (>=6):', strs.length);
  console.log(strs.slice(0, 60).join('\n'));
}
