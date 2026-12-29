/**
 * v2.14.0 sweep probe — run runLift + liftFromHarvest directly on the PARTIAL
 * samples and print the exact failure point for each, so the fix targets the
 * real wall (not a guess).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { liftVM } from '../src/harvest.js';
import { liftFromHarvest } from '../src/vm-lift.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const report = JSON.parse(fs.readFileSync(path.join(root, 'var/final-scan-report.json'), 'utf8'));
const rows = Array.isArray(report) ? report : (report.rows || report.samples || []);

// The PARTIAL/65 rows: map family+bytesIn → file
const targets = rows
  .filter((r) => r.grade === 'rough' || (r.grade === 'readable' && ['IronBrew2', 'PSU'].includes(r.family)))
  .map((r) => r.file);

console.log(`probing ${targets.length} sample(s)\n`);
for (const rel of targets) {
  const p = path.resolve(root, rel);
  if (!fs.existsSync(p)) { console.log(`${rel} — MISSING`); continue; }
  const name = path.basename(rel);
  const t0 = Date.now();
  try {
    const h = await liftVM(p, { timeoutMs: 100_000 });
    const nS = (h.strings || []).length;
    const nC = (h.chunks || []).length;
    const snap = h.lift && h.lift.snap;
    let liftNote = 'no snap';
    let verdict = '';
    if (snap) {
      const rowsN = Array.isArray(snap.instrs) ? snap.instrs.length : 0;
      const lift = liftFromHarvest(h.lift, { detectedName: name });
      liftNote = `mode=${snap.mode} instrs=${rowsN} consts=${Array.isArray(snap.consts) ? snap.consts.length : 0} probes=${Array.isArray(h.lift.probes) ? h.lift.probes.length : 0}`
        + ` → ok=${lift.ok}${lift.ok ? ` classified=${lift.classified}/${lift.total} branches=${lift.branches || 0} bytes=${(lift.code || '').length}` : ` note="${lift.note}"`}`;
      if (lift.ok) verdict = `*** DEVRT NOW POSSIBLE: ${lift.code.length}B ***`;
    }
    console.log(`${name} [${(h.ran === false ? 'init-incomplete' : 'ran')}] strings=${nS} chunks=${nC} probes=${(h.lift && h.lift.probes || []).length}`);
    console.log(`  ${liftNote} ${verdict} (${Math.round((Date.now() - t0) / 1000)}s)`);
  } catch (e) {
    console.log(`${name} — ERROR: ${String(e.message || e).slice(0, 160)}`);
  }
}
