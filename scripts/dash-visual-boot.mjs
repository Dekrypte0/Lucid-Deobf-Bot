/**
 * Boot the owner dashboard in isolation for a visual check.
 * Same pattern as test/dashboard.js — fake Discord client, no DB needed.
 * Usage: node scripts/dash-visual-boot.mjs  → serves on 127.0.0.1:8791
 */
import http from 'node:http';
import { setDashboardClient, handleDashboard } from '../src/dashboard.js';

process.env.DASHBOARD_TOKEN = 'visual-check-token-0123456789abcdef';

const fakeGuild = {
  id: '999888777666555444',
  name: 'Visual Check Guild',
  memberCount: 1337,
  iconURL: () => null,
  joinedTimestamp: Date.now(),
  ownerId: '111',
  channels: { cache: new Map([['ch1', { id: 'ch1', name: 'general', isTextBased: () => true, viewable: true }]]) },
};
const fakeClient = {
  user: { tag: 'BypassX Deobf#0267', id: '1568531740530581586' },
  ws: { ping: 42 },
  guilds: { cache: new Map([['999888777666555444', fakeGuild]]), has: (id) => id === '999888777666555444', get: (id) => (id === '999888777666555444' ? fakeGuild : null) },
  channels: { fetch: async () => { throw new Error('nope'); } },
};
setDashboardClient(fakeClient);

const server = http.createServer((req, res) => {
  handleDashboard(req, res, (req.url || '/').split('?')[0]).catch(() => {
    try { res.writeHead(500); res.end(); } catch { /* ignore */ }
  });
});
server.listen(8791, '127.0.0.1', () => {
  console.log('dashboard up: http://127.0.0.1:8791/dash/visual-check-token-0123456789abcdef');
});
