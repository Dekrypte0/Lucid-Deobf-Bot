/**
 * envlog tape renderer (v2.41.0) — ESM port of the archive's
 * `src/lib/envlog-tape.js` (68 lines, dependency-free).
 *
 * Renders the ordered record stream into the human-readable "tape" format
 * the archive's logger UI shipped (one line per record, kind-tagged).
 */
import { inspect } from 'node:util';

function scalar(value) {
  if (typeof value === 'string') return value.length > 200 ? `${value.slice(0, 200)}…(${value.length})` : value;
  if (typeof value === 'number' || typeof value === 'boolean' || value === null || value === undefined) return String(value);
  try { return inspect(value, { depth: 2, breakLength: 120, maxArrayLength: 12 }); }
  catch { return '[uninspectable]'; }
}

function describe(record) {
  const kind = String(record.kind || 'record');
  switch (kind) {
    case 'call': return `${record.path || record.target || '?'}(${(record.args || []).map(scalar).join(', ')})`;
    case 'output': return `print> ${scalar(record.message ?? record.text)}`;
    case 'error': return `[${record.where || 'runtime'}] ${scalar(record.message)}`;
    case 'limit': return `limit(${record.resource}) ${scalar(record.message)}`;
    case 'note': return `note ${scalar(record.text ?? record.message)}`;
    case 'execution': return `returned (${(record.returnedTypes || []).join(', ') || 'none'})`;
    case 'statistics': return `operations ${JSON.stringify(record.operations || {})}`;
    case 'scheduler': return `scheduler ${JSON.stringify(record.totals || record.stats || {})}`;
    default: {
      const extra = { ...record };
      delete extra.kind;
      return `${kind} ${Object.keys(extra).length ? scalar(extra) : ''}`.trim();
    }
  }
}

export function renderTape(records) {
  const lines = [];
  for (const record of records) {
    if (record && typeof record === 'object') lines.push(describe(record));
    else lines.push(scalar(record));
  }
  return lines.join('\n');
}
