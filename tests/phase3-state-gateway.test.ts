import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { createApiServer } from '../scripts/rest-api.js';
import {
  CloudflareD1StateStore,
  CloudflareKvStateStore,
  RuntimeFileStateStore,
} from '../scripts/state-store.js';

describe('Phase 3 (MCPShelf): Persistent D1/KV State, RBAC Auth, Rate Limiting & Body Size Caps', () => {
  it('CloudflareD1StateStore and CloudflareKvStateStore persist JSON cleanly over REST APIs', async () => {
    const d1Table = new Map<string, string>();
    const kvStore = new Map<string, string>();

    let cfPort = 0;
    const cfServer = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => {
        const url = new URL(req.url || '/', `http://127.0.0.1:${cfPort}`);
        if (url.pathname.endsWith('/d1/database/db-1/query') && req.method === 'POST') {
          const parsed = JSON.parse(body) as { sql: string; params: unknown[] };
          if (parsed.sql.startsWith('CREATE TABLE')) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true, result: [{ results: [] }] }));
            return;
          }
          if (parsed.sql.startsWith('INSERT INTO')) {
            d1Table.set(String(parsed.params[0]), String(parsed.params[1]));
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true, result: [{ results: [] }] }));
            return;
          }
          if (parsed.sql.startsWith('SELECT value_json')) {
            const val = d1Table.get(String(parsed.params[0]));
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                success: true,
                result: [{ results: val ? [{ value_json: val }] : [] }],
              }),
            );
            return;
          }
        }
        if (url.pathname.includes('/storage/kv/namespaces/kv-1/values/')) {
          const key = decodeURIComponent(url.pathname.split('/values/')[1]);
          if (req.method === 'PUT') {
            kvStore.set(key, body);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true }));
            return;
          }
          if (req.method === 'GET') {
            const val = kvStore.get(key);
            if (!val) {
              res.writeHead(404);
              res.end();
              return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(val);
            return;
          }
        }
        res.writeHead(404);
        res.end();
      });
    });

    await new Promise<void>((res) =>
      cfServer.listen(0, '127.0.0.1', () => {
        cfPort = (cfServer.address() as { port: number }).port;
        res();
      }),
    );

    try {
      const apiBaseUrl = `http://127.0.0.1:${cfPort}`;
      const d1 = new CloudflareD1StateStore({
        accountId: 'acc-1',
        databaseId: 'db-1',
        apiToken: 'cf-tok',
        apiBaseUrl,
      });
      await d1.setJson('submissions', [{ id: 'sub_1', status: 'queued' }]);
      const d1Read = await d1.getJson<Array<{ id: string }>>('submissions', []);
      assert.equal(d1Read[0].id, 'sub_1');

      const kv = new CloudflareKvStateStore({
        accountId: 'acc-1',
        namespaceId: 'kv-1',
        apiToken: 'cf-tok',
        apiBaseUrl,
      });
      await kv.setJson('subscribers', [{ email: 'user@acme.test' }]);
      const kvRead = await kv.getJson<Array<{ email: string }>>('subscribers', []);
      assert.equal(kvRead[0].email, 'user@acme.test');
    } finally {
      await new Promise<void>((res) => cfServer.close(() => res()));
    }
  });

  it('enforces API auth, admin/security_auditor/developer RBAC, body size caps (413), and rate limiting (429) without mutating git data JSON', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpshelf-state-'));
    const stateStore = new RuntimeFileStateStore({ stateDir: tmpDir });

    const dataDir = path.resolve(process.cwd(), 'data');
    const gitSubmissionsPath = path.join(dataDir, 'submissions.json');
    const gitSubscribersPath = path.join(dataDir, 'subscribers.json');
    const subExisted = fs.existsSync(gitSubmissionsPath);
    const subBefore = subExisted ? fs.readFileSync(gitSubmissionsPath, 'utf-8') : null;
    const subrExisted = fs.existsSync(gitSubscribersPath);
    const subrBefore = subrExisted ? fs.readFileSync(gitSubscribersPath, 'utf-8') : null;

    const server = createApiServer({
      stateStore,
      requireAuth: true,
      apiKeys: [
        { key: 'key-admin-1', roles: ['admin'] },
        { key: 'key-auditor-1', roles: ['security_auditor'] },
        { key: 'key-dev-1', roles: ['developer'] },
      ],
      rateLimitMax: 6,
      rateLimitWindowMs: 60_000,
      maxBodyBytes: 512,
    });

    await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      // 1. Unauthenticated submit fails with 401
      const unauth = await fetch(`${base}/api/v1/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: 'mcpshelf', item: { name: 'a', description: 'b' } }),
      });
      assert.equal(unauth.status, 401);

      // 2. security_auditor cannot submit (403)
      const audSubmit = await fetch(`${base}/api/v1/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': 'key-auditor-1' },
        body: JSON.stringify({ target: 'mcpshelf', item: { name: 'a', description: 'b' } }),
      });
      assert.equal(audSubmit.status, 403);

      // 3. Oversized payload rejected with 413 Payload Too Large
      const oversized = await fetch(`${base}/api/v1/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': 'key-dev-1' },
        body: JSON.stringify({
          target: 'mcpshelf',
          item: { name: 'big', description: 'x'.repeat(1000) },
        }),
      });
      assert.equal(oversized.status, 413);

      // 4. Developer can submit; admin can moderate; git data/*.json stays untouched
      const devSubmit = await fetch(`${base}/api/v1/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': 'key-dev-1' },
        body: JSON.stringify({
          target: 'mcpshelf',
          item: {
            name: 'secure-mcp',
            description: 'Hardened server',
            repositoryUrl: 'https://github.com/example/secure-mcp',
          },
        }),
      });
      assert.equal(devSubmit.status, 201);
      const created = (await devSubmit.json()) as { submissionId: string };

      const adminPatch = await fetch(`${base}/api/v1/submissions/${created.submissionId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'x-api-key': 'key-admin-1' },
        body: JSON.stringify({ status: 'approved' }),
      });
      assert.equal(adminPatch.status, 200);

      // 5. Exhaust remaining rate limit quota -> 429 Too Many Requests
      const r6 = await fetch(`${base}/api/v1/submissions`, {
        headers: { 'x-api-key': 'key-auditor-1' },
      });
      assert.equal(r6.status, 200);

      const r7 = await fetch(`${base}/api/v1/health`);
      assert.equal(r7.status, 429);
      assert.ok(r7.headers.get('retry-after'));

      // Verify tracked data/*.json was NOT modified at all
      if (subExisted) {
        assert.equal(fs.readFileSync(gitSubmissionsPath, 'utf-8'), subBefore);
      }
      if (subrExisted) {
        assert.equal(fs.readFileSync(gitSubscribersPath, 'utf-8'), subrBefore);
      }
    } finally {
      await new Promise<void>((res) => server.close(() => res()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
