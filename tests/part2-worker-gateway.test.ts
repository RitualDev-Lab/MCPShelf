import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as http from 'node:http';
import { describe, it } from 'node:test';
import { createWorkerHandler, type Env, type WorkerD1Database, type WorkerKVNamespace } from '../cloudflare/worker.js';

function createMockKV(): WorkerKVNamespace & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    async get(key: string) {
      return store.get(key) ?? null;
    },
    async put(key: string, value: string) {
      store.set(key, value);
    },
  };
}

function createMockD1(): WorkerD1Database & { table: Map<string, string> } {
  const table = new Map<string, string>();
  return {
    table,
    prepare(query: string) {
      let bound: unknown[] = [];
      const stmt = {
        bind(...values: unknown[]) {
          bound = values;
          return stmt;
        },
        async first<T = Record<string, unknown>>() {
          if (query.startsWith('SELECT value_json FROM registry_state')) {
            const val = table.get(String(bound[0]));
            return (val ? { value_json: val } : null) as T | null;
          }
          return null;
        },
        async run() {
          if (query.startsWith('INSERT INTO registry_state')) {
            table.set(String(bound[0]), String(bound[1]));
          }
          return { success: true };
        },
        async all<T = Record<string, unknown>>() {
          return { results: [] as T[] };
        },
      };
      return stmt;
    },
  };
}

function signStandardWebhook(webhookId: string, timestampSec: number, rawBody: string, secret: string): string {
  const keyBytes = secret.startsWith('whsec_') && /^[A-Za-z0-9+/=]+$/.test(secret.slice(6))
    ? Buffer.from(secret.slice(6), 'base64')
    : Buffer.from(secret, 'utf-8');
  const sig = crypto
    .createHmac('sha256', keyBytes)
    .update(`${webhookId}.${timestampSec}.${rawBody}`)
    .digest('base64');
  return `v1,${sig}`;
}

describe('Part 2: Cloudflare Worker Edge Gateway Suite', () => {
  it('queries real catalog servers and devshelf tools with pagination, category, and multi-word search', async () => {
    const worker = createWorkerHandler();

    const healthRes = await worker.fetch(new Request('https://api.ritualdev.in/api/v1/health'), {});
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as { stats: { mcpServers: number; devTools: number } };
    assert.ok(health.stats.mcpServers >= 350);
    assert.ok(health.stats.devTools >= 500);

    const serversRes = await worker.fetch(
      new Request('https://api.ritualdev.in/api/v1/servers?q=agentshield+secret&limit=5&offset=0'),
      {},
    );
    assert.equal(serversRes.status, 200);
    const serversBody = (await serversRes.json()) as { total: number; count: number; servers: Array<{ id: string }> };
    assert.ok(serversBody.total >= 1);
    assert.equal(serversBody.servers[0].id, 'io.github.RitualDev-Lab/agentshield');

    const detailRes = await worker.fetch(
      new Request('https://api.ritualdev.in/api/v1/servers/io.github.RitualDev-Lab/dbshield'),
      {},
    );
    assert.equal(detailRes.status, 200);
    const detail = (await detailRes.json()) as { id: string };
    assert.equal(detail.id, 'io.github.RitualDev-Lab/dbshield');

    const toolsRes = await worker.fetch(
      new Request('https://api.ritualdev.in/api/v1/tools?q=ripgrep&limit=5'),
      {},
    );
    assert.equal(toolsRes.status, 200);
    const toolsBody = (await toolsRes.json()) as { total: number; tools: Array<{ name: string }> };
    assert.ok(toolsBody.total >= 1);
    assert.equal(toolsBody.tools[0].name.toLowerCase(), 'ripgrep');
  });

  it('hardens POST /api/v1/submit with schema validation, origin/CSRF check, body caps, auth/Turnstile, and rate limiting', async () => {
    const db = createMockD1();
    const subKv = createMockKV();

    // Start local mock Turnstile verification server
    let turnstilePort = 0;
    const turnstileServer = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}') as { response?: string };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: parsed.response === 'valid-turnstile-token' }));
      });
    });
    await new Promise<void>((resolve) =>
      turnstileServer.listen(0, '127.0.0.1', () => {
        turnstilePort = (turnstileServer.address() as { port: number }).port;
        resolve();
      }),
    );

    try {
      const worker = createWorkerHandler();
      const env: Env = {
        DB: db,
        SUBMISSIONS_KV: subKv,
        MCPSHELF_API_KEYS: JSON.stringify([{ key: 'dev-secret-key', roles: ['developer'] }]),
        MCPSHELF_TURNSTILE_SECRET: 'ts-secret',
        TURNSTILE_VERIFY_URL: `http://127.0.0.1:${turnstilePort}/siteverify`,
        MCPSHELF_MAX_BODY_BYTES: '1024',
        MCPSHELF_RATE_LIMIT_MAX: '7',
        MCPSHELF_RATE_LIMIT_WINDOW_MS: '60000',
      };

      // 1. Untrusted Origin rejected (CSRF)
      const badOrigin = await worker.fetch(
        new Request('https://api.ritualdev.in/api/v1/submit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
          body: JSON.stringify({ target: 'mcpshelf', item: { name: 'a', description: 'b' } }),
        }),
        env,
      );
      assert.equal(badOrigin.status, 403);

      // 2. Oversized body rejected (413)
      const oversized = await worker.fetch(
        new Request('https://api.ritualdev.in/api/v1/submit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-api-key': 'dev-secret-key' },
          body: JSON.stringify({ target: 'mcpshelf', item: { name: 'big', description: 'x'.repeat(2000) } }),
        }),
        env,
      );
      assert.equal(oversized.status, 413);

      // 3. Unauthenticated without Turnstile token rejected (401)
      const unauth = await worker.fetch(
        new Request('https://api.ritualdev.in/api/v1/submit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ target: 'mcpshelf', item: { name: 'foo', description: 'Valid description text' } }),
        }),
        env,
      );
      assert.equal(unauth.status, 401);

      // 4. Invalid URL scheme rejected (400)
      const badUrl = await worker.fetch(
        new Request('https://api.ritualdev.in/api/v1/submit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-api-key': 'dev-secret-key' },
          body: JSON.stringify({
            target: 'mcpshelf',
            item: {
              name: 'bad-url-mcp',
              description: 'Valid description for testing',
              repositoryUrl: 'javascript:alert(1)',
            },
          }),
        }),
        env,
      );
      assert.equal(badUrl.status, 400);

      // 5. Valid Turnstile token accepted and persisted to D1/KV (201)
      const turnstileOk = await worker.fetch(
        new Request('https://api.ritualdev.in/api/v1/submit', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://mcp.ritualdev.in',
            'cf-turnstile-response': 'valid-turnstile-token',
          },
          body: JSON.stringify({
            target: 'mcpshelf',
            item: {
              name: 'io.github.example/edge-mcp',
              description: 'Production MCP server submitted via edge worker',
              repositoryUrl: 'https://github.com/example/edge-mcp',
              packageIdentifier: '@example/edge-mcp',
            },
          }),
        }),
        env,
      );
      assert.equal(turnstileOk.status, 201);
      const created = (await turnstileOk.json()) as { success: boolean; submissionId: string; trustScore: number };
      assert.equal(created.success, true);
      assert.ok(created.submissionId.startsWith('sub_'));
      assert.ok(created.trustScore >= 8.5);
      assert.ok(db.table.has('submissions'));
      assert.ok(subKv.store.has(created.submissionId));

      // 6. Rate limiting triggers 429 on 8th request
      const r6 = await worker.fetch(new Request('https://api.ritualdev.in/api/v1/health'), env);
      const r7 = await worker.fetch(new Request('https://api.ritualdev.in/api/v1/health'), env);
      const r8 = await worker.fetch(new Request('https://api.ritualdev.in/api/v1/health'), env);
      assert.equal(r6.status, 200);
      assert.equal(r7.status, 200);
      assert.equal(r8.status, 429);
      assert.ok(r8.headers.get('retry-after'));
    } finally {
      await new Promise<void>((resolve) => turnstileServer.close(() => resolve()));
    }
  });

  it('verifies Standard Webhooks on /webhooks/dodo timing-safely, blocks replays across isolates, and syncs sponsors_data', async () => {
    const db = createMockD1();
    const sponsorsKv = createMockKV();
    const secretBytes = Buffer.from('0123456789abcdef0123456789abcdef', 'utf-8');
    const whsec = `whsec_${secretBytes.toString('base64')}`;
    const env: Env = {
      DB: db,
      SPONSORS_KV: sponsorsKv,
      DODO_WEBHOOK_SECRET: whsec,
    };

    const worker1 = createWorkerHandler();

    // 1. Fail closed when secret unset
    const failClosed = await worker1.fetch(
      new Request('https://api.ritualdev.in/webhooks/dodo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'webhook-signature': 'v1,abc' },
        body: '{}',
      }),
      { DB: db },
    );
    assert.equal(failClosed.status, 500);

    // 2. Reject invalid Standard Webhooks signature
    const nowSec = Math.floor(Date.now() / 1000);
    const payload = JSON.stringify({
      id: 'evt_edge_std_1',
      type: 'payment.succeeded',
      data: {
        product_id: 'pdt_0NrFSmrXT8zU2u5BKGJ7y',
        metadata_serverId: 'io.github.RitualDev-Lab/dbshield',
        metadata_tier: 'partner_annual',
      },
    });

    const badSig = await worker1.fetch(
      new Request('https://api.ritualdev.in/api/v1/webhooks/dodo', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'webhook-id': 'msg_1',
          'webhook-timestamp': String(nowSec),
          'webhook-signature': 'v1,aW52YWxpZHNpZ25hdHVyZQ==',
        },
        body: payload,
      }),
      env,
    );
    assert.equal(badSig.status, 401);

    // 3. Valid Standard Webhooks signature succeeds & normalizes partner_annual -> partner + metadata_serverId
    const validSig = signStandardWebhook('msg_1', nowSec, payload, whsec);
    const okRes = await worker1.fetch(
      new Request('https://api.ritualdev.in/webhooks/dodo', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'webhook-id': 'msg_1',
          'webhook-timestamp': String(nowSec),
          'webhook-signature': validSig,
        },
        body: payload,
      }),
      env,
    );
    assert.equal(okRes.status, 200);
    const okBody = (await okRes.json()) as { success: boolean; serverId: string; tier: string };
    assert.equal(okBody.success, true);
    assert.equal(okBody.serverId, 'io.github.RitualDev-Lab/dbshield');
    assert.equal(okBody.tier, 'partner');

    // Verify sponsors_data synced cleanly
    const sponsorsRes = await worker1.fetch(new Request('https://api.ritualdev.in/api/v1/sponsors'), env);
    assert.equal(sponsorsRes.status, 200);
    const sponsorsBody = (await sponsorsRes.json()) as {
      activeBoosts: Array<{ serverId: string; tier: string }>;
    };
    const dbShieldBoost = sponsorsBody.activeBoosts.find(
      (b) => b.serverId === 'io.github.RitualDev-Lab/dbshield',
    );
    assert.ok(dbShieldBoost);
    assert.equal(dbShieldBoost.tier, 'partner');

    // 4. Fresh worker isolate rejects replay of same event via D1/KV persistence
    const worker2 = createWorkerHandler();
    const replayRes = await worker2.fetch(
      new Request('https://api.ritualdev.in/api/v1/webhooks/dodo', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'webhook-id': 'msg_1',
          'webhook-timestamp': String(nowSec),
          'webhook-signature': validSig,
        },
        body: payload,
      }),
      env,
    );
    assert.equal(replayRes.status, 409);

    // 5. Verify t=...,v1=<hex> format and expired timestamp rejection
    const expiredTs = nowSec - 1000;
    const cancelPayload = JSON.stringify({
      id: 'evt_edge_cancel_1',
      type: 'subscription.cancelled',
      data: { metadata: { serverId: 'io.github.RitualDev-Lab/dbshield' } },
    });
    const tSigExpired = crypto
      .createHmac('sha256', whsec)
      .update(`${expiredTs}.${cancelPayload}`)
      .digest('hex');
    const expiredRes = await worker2.fetch(
      new Request('https://api.ritualdev.in/api/v1/webhooks/dodo', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'webhook-signature': `t=${expiredTs},v1=${tSigExpired}`,
        },
        body: cancelPayload,
      }),
      env,
    );
    assert.equal(expiredRes.status, 401);
  });

  it('persists analytics events in D1/KV and creates Dodo boost checkout URLs', async () => {
    const db = createMockD1();
    const analyticsKv = createMockKV();
    const env: Env = { DB: db, ANALYTICS_KV: analyticsKv };
    const worker = createWorkerHandler();

    const evRes = await worker.fetch(
      new Request('https://api.ritualdev.in/api/v1/analytics/event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://mcp.ritualdev.in' },
        body: JSON.stringify({
          event: 'outbound_click',
          serverId: 'io.github.ritualdev-lab/agentshield',
          title: 'AgentShield',
          targetUrl: 'https://github.com/RitualDev-Lab/AgentShield',
        }),
      }),
      env,
    );
    assert.equal(evRes.status, 202);

    const badEvOrigin = await worker.fetch(
      new Request('https://api.ritualdev.in/api/v1/analytics/event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://untrusted.example' },
        body: JSON.stringify({ event: 'pageview', serverId: 'registry-home' }),
      }),
      env,
    );
    assert.equal(badEvOrigin.status, 403);

    const summaryRes = await worker.fetch(
      new Request('https://api.ritualdev.in/api/v1/analytics/summary?serverId=io.github.ritualdev-lab/agentshield'),
      env,
    );
    assert.equal(summaryRes.status, 200);
    const summary = (await summaryRes.json()) as {
      totals: { outboundClicks: number };
      servers: Array<{ serverId: string; outboundClicks: number }>;
    };
    assert.equal(summary.totals.outboundClicks, 1);
    assert.equal(summary.servers[0].serverId, 'io.github.ritualdev-lab/agentshield');

    const checkoutRes = await worker.fetch(
      new Request('https://api.ritualdev.in/api/v1/boosts/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://mcp.ritualdev.in' },
        body: JSON.stringify({
          serverId: 'io.github.RitualDev-Lab/agentshield',
          tier: 'partner_annual',
          email: 'founder@ritualdev.in',
        }),
      }),
      env,
    );
    assert.equal(checkoutRes.status, 200);
    const checkout = (await checkoutRes.json()) as {
      success: boolean;
      tier: string;
      checkoutUrl: string;
    };
    assert.equal(checkout.success, true);
    assert.equal(checkout.tier, 'partner');
    assert.match(checkout.checkoutUrl, /metadata\.serverId=io\.github\.RitualDev-Lab%2Fagentshield/);
    assert.match(checkout.checkoutUrl, /metadata\.tier=partner/);
  });
});
