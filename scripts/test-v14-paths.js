/**
 * Probe: do the v15 recovery stages (vendored ext engine + real-Luau capture)
 * actually work on the Luraph v14.4.2 Tokra sample?
 */
import fs from 'node:fs/promises';
import path from 'node:path';

const file = process.argv[2] || 'var/tokra-6961824067.luau';
const src = await fs.readFile(file, 'utf8');
console.log(`input: ${file} (${src.length} bytes)`);

// --- Path A: vendored ext engine ---
try {
  const { probeExtEngine, runExtDeobf } = await import('../src/luraph15-ext.js');
  const probe = probeExtEngine();
  console.log(`\n[A] vendored ext engine probe: ${JSON.stringify(probe)}`);
  if (probe.available) {
    const t0 = Date.now();
    const ext = await runExtDeobf(src, { timeoutMs: 150_000, version: 'v14.4.2' });
    if (ext) {
      console.log(`[A] HIT in ${Date.now() - t0}ms — phase=${ext.phase} how=${ext.how} code=${ext.code?.length}B`);
      console.log(`[A] head: ${ext.code?.slice(0, 300).replace(/\n/g, ' | ')}`);
      await fs.writeFile('var/tokra-ext-out.lua', ext.code);
    } else {
      console.log(`[A] MISS (${Date.now() - t0}ms)`);
    }
  }
} catch (e) {
  console.log(`[A] ERROR: ${e.message}`);
}

// --- Path B: real-Luau capture ---
try {
  const { captureLuraph15 } = await import('../src/luau-capture.js');
  const luauBin = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'bin', 'luau');
  const t0 = Date.now();
  const cap = await captureLuraph15(src, { luauBin, timeoutMs: 150_000 });
  console.log(`\n[B] real-Luau capture: ok=${cap.ok} in ${Date.now() - t0}ms`);
  if (cap.ok) {
    console.log(`[B] events=${cap.events?.length} checkpoints=${cap.checkpoints?.length} meta=${JSON.stringify(cap.meta || {}).slice(0, 300)}`);
    const { devirtFromCapture } = await import('../src/luraph15-devirt.js');
    const devirt = devirtFromCapture(cap, { detectedName: 'Luraph', version: 'v14.4.2' });
    console.log(`[B] devirt ok=${devirt.ok} applied=${devirt.applied} decrypted=${devirt.decrypted}/${devirt.total} consts=${devirt.consts}`);
    if (devirt.ok) {
      await fs.writeFile('var/tokra-capture-out.lua', devirt.code);
      console.log(`[B] head: ${devirt.code.slice(0, 300).replace(/\n/g, ' | ')}`);
    }
  }
} catch (e) {
  console.log(`[B] ERROR: ${e.message}`);
}
