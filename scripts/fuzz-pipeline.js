/**
 * ADVERSARIAL FUZZ — push every pure pipeline component past its limits.
 *
 * Batteries:
 *   FAST  — detectService / guessLanguage / detectLayers / staticPeel /
 *           readabilityScore / residualObfuscation / postprocessFile /
 *           verifyCode against 22 hostile inputs (empty, NUL floods, UTF-16,
 *           invalid UTF-8, nesting floods, regex-shape floods, huge lines,
 *           unclosed long comments, escape floods, fake banners).
 *   HEAVY — 3 full deobfuscate() runs (plain tiny / fake-MoonSec shim path /
 *           2 MB near-plain) asserting the never-fail contract: ok===true,
 *           bounded output, bounded time.
 *
 * Any THROW (not returned-error) or unbounded output is a finding → exit 1.
 */
import { detectService, guessLanguage } from '../src/detect.js';
import { detectLayers } from '../src/layers.js';
import { staticPeel } from '../src/static-peel.js';
import { readabilityScore } from '../src/readable.js';
import { residualObfuscation } from '../src/layers.js';
import { postprocessFile } from '../src/postprocess.js';
import { verifyCode } from '../src/validate.js';
import { deobfuscate } from '../src/pipeline.js';

const OUT_LIMIT = 30 * 1024 * 1024; // no peel may exceed 30 MB of text
let failed = 0;
let n = 0;

function record(name, fn, { budgetMs = 30_000 } = {}) {
  n += 1;
  const t0 = Date.now();
  try {
    const out = fn();
    const ms = Date.now() - t0;
    if (ms > budgetMs) { failed += 1; console.error(`  FAIL ${name} — SLOW: ${ms}ms (budget ${budgetMs}ms)`); return; }
    console.log(`  PASS ${name} (${ms}ms${out ? `, ${out}` : ''})`);
  } catch (e) {
    failed += 1;
    console.error(`  FAIL ${name} — THREW: ${String(e?.message || e).slice(0, 160)}`);
  }
}

// ---- hostile corpus -----------------------------------------------------------
const deepEnds = Buffer.from(`do end\n`.repeat(20_000));
const deepParens = Buffer.from(`return (${'('.repeat(50_000)}1${')'.repeat(50_000)})`);
const longLine = Buffer.from(`local a=0;\n${'a=a+a;'.repeat(300_000)}\n`);
const oxFlood = Buffer.from('_0xaaaa '.repeat(200_000));
const wrapShape = Buffer.from(`return(function(${'a,'.repeat(20_000)}z)end)`);
const utf16 = Buffer.from('\ufefflocal x = 1\nprint("hi")\n', 'utf16le');
const invalidUtf8 = Buffer.from('local s = "abc\xff\xfe\x80 def"\nprint(s)\n', 'latin1');
const nulFlood = Buffer.alloc(100_000, 0);
const fffFlood = Buffer.alloc(1_000_000, 0xff);
const crlfFlood = Buffer.from('\r\n'.repeat(100_000));
const unclosedComment = Buffer.from('--[[ unclosed long comment ' + 'x'.repeat(100_000));
const nestedBracket = Buffer.from('--[==[ ' + 'x'.repeat(50_000) + ' ]==]\nprint(1)\n');
const escapeFlood = Buffer.from(`local s = "${'\\x41'.repeat(100_000)}"\n`);
const tinyStrings = Buffer.from(Array.from({ length: 50_000 }, (_, i) => `local v${i}="${i}"\n`).join(''));
const ironbrewPrelude = Buffer.from('local i=string.byte;local r=string.char;local c=string.sub;local s=table.concat;local l=table.insert;local B=math.ldexp;print(1)\n');
const hugeNumber = Buffer.from(`local a = ${'1e9999,'.repeat(20_000)} 1\n`);
const wsOnly = Buffer.from(' \t\n\r '.repeat(50_000));
const fakeLuraph = Buffer.from('-- protected using Luraph Obfuscator v15.1\n' + 'local x = "LPH_NOJIT"\nprint(x)\n');
const fakeMoonsec = Buffer.from('([[This file was protected with MoonSec V3]]):gsub(".+",function(a) end);\nprint("blah")\n');
const bomBinaryMix = Buffer.concat([Buffer.from([0x4d, 0x5a, 0x90, 0x00]), Buffer.from('print("MZ but lua")\n')]);
const longBracketFlood = Buffer.from(`local s = ${'['.repeat(5000)}=${']'.repeat(5000)}${'x'.repeat(1000)}${']' + '='.repeat(5000) + '['.repeat(5000)}\n`);

const FAST = [
  ['empty buffer', () => Buffer.alloc(0)],
  ['1 byte 0xFF', () => Buffer.from([0xff])],
  ['NUL flood 100k', () => nulFlood],
  ['0xFF flood 1MB', () => fffFlood],
  ['do/end nesting flood ×20k', () => deepEnds],
  ['50k-deep parens', () => deepParens],
  ['2.1MB single line', () => longLine],
  ['_0x identifier flood', () => oxFlood],
  ['prometheus wrapper shape ×20k', () => wrapShape],
  ['UTF-16LE BOM lua', () => utf16],
  ['invalid UTF-8 in strings', () => invalidUtf8],
  ['CRLF flood', () => crlfFlood],
  ['unclosed long comment', () => unclosedComment],
  ['nested long bracket level-2', () => nestedBracket],
  ['100k hex escapes', () => escapeFlood],
  ['50k tiny strings', () => tinyStrings],
  ['ironbrew prelude (fp check)', () => ironbrewPrelude],
  ['huge exponent flood', () => hugeNumber],
  ['whitespace only', () => wsOnly],
  ['fake luraph banner + garbage', () => fakeLuraph],
  ['fake moonsec banner + garbage', () => fakeMoonsec],
  ['MZ header + lua text', () => bomBinaryMix],
  ['long-bracket [ flood', () => longBracketFlood],
];

/** Run every pure consumer over one hostile buffer. */
function pureBattery(name, buf) {
  const label = (s) => `${s} <${name}>`;
  record(label('detectService'), () => {
    const d = detectService(buf);
    return d.best ? `${d.best.service.id}@${d.best.confidence}%` : 'none';
  }, { budgetMs: 10_000 });
  record(label('guessLanguage'), () => guessLanguage(buf), { budgetMs: 10_000 });
  record(label('detectLayers'), () => {
    const l = detectLayers(buf);
    return l.multi ? 'multi' : (l.layers?.[0]?.name || 'none');
  }, { budgetMs: 10_000 });
  record(label('staticPeel'), () => {
    const lang = guessLanguage(buf);
    const r = staticPeel(buf, { detected: null, lang });
    if (!r.ok) throw new Error('staticPeel not ok');
    if (r.code.length > OUT_LIMIT) throw new Error(`output ${r.code.length}B > limit`);
    return `${r.code.length}B`;
  }, { budgetMs: 25_000 });
  record(label('verifyCode'), () => {
    const v = verifyCode(buf.toString('utf8'), { lang: 'lua', filename: 'fuzz.lua' });
    return v.status;
  }, { budgetMs: 25_000 });
  record(label('readability+residual'), () => {
    const rs = readabilityScore(buf.toString('utf8'), 'lua');
    const res = residualObfuscation(buf.toString('utf8'), 'lua');
    return `${rs.score}/${res?.confidence ?? '-'}`;
  }, { budgetMs: 25_000 });
  record(label('postprocessFile'), () => {
    const p = postprocessFile('fuzz.lua', buf);
    return `${p.passes.length} passes`;
  }, { budgetMs: 25_000 });
}

console.log(`\n== FAST battery: ${FAST.length} hostile inputs × 7 pure consumers ==`);
for (const [name, mk] of FAST) pureBattery(name, mk());

console.log(`\n== HEAVY battery: full deobfuscate() × 3 ==`);
const HEAVY = [
  ['plain tiny lua', Buffer.from('local x = 42\nprint("blah blah")\n')],
  ['fake moonsec V3 banner', fakeMoonsec],
  ['2MB near-plain lua', Buffer.from(`-- padding\n${'local a=1 print(a)\n'.repeat(110_000)}`)],
];
for (const [name, buf] of HEAVY) {
  n += 1;
  const t0 = Date.now();
  try {
    const r = await deobfuscate({ buffer: buf, filename: 'fuzz.lua' });
    const ms = Date.now() - t0;
    if (!r.ok) throw new Error(`not ok: ${r.note || 'no note'}`);
    if (!r.binaryOutput && r.code && r.code.length > OUT_LIMIT) throw new Error(`output ${r.code.length}B`);
    if (ms > 180_000) throw new Error(`too slow: ${ms}ms`);
    console.log(`  PASS heavy <${name}> — ok, ${r.code?.length ?? 'binary'}B out, ${ms}ms, detected=${r.detected?.id}`);
  } catch (e) {
    failed += 1;
    console.error(`  FAIL heavy <${name}> — ${String(e?.message || e).slice(0, 200)}`);
  }
}

console.log(`\n${n - failed}/${n} fuzz checks passed`);
if (failed) process.exit(1);
