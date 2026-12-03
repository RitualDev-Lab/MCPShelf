import { test, describe, before, after } from 'node:test';
import assert from 'node:assert';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { createApiServer } from '../scripts/rest-api.ts';

describe('Unified REST API Suite (MCPShelf & DevShelf)', () => {
  let server: http.Server;
  const TEST_PORT = 4999;
  const BASE_URL = `http://localhost:${TEST_PORT}`;
  const submissionsPath = path.resolve(process.cwd(), 'data', 'submissions.json');
  let submissionsExisted = false;
  let submissionsSnapshot = '';

  before(async () => {
    submissionsExisted = fs.existsSync(submissionsPath);
    if (submissionsExisted) {
      submissionsSnapshot = fs.readFileSync(submissionsPath, 'utf-8');
    }
    server = createApiServer();
    await new Promise<void>((resolve) => server.listen(TEST_PORT, () => resolve()));
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (submissionsExisted) {
      fs.writeFileSync(submissionsPath, submissionsSnapshot, 'utf-8');
    } else if (fs.existsSync(submissionsPath)) {
      fs.unlinkSync(submissionsPath);
    }
  });

  test('GET /api/v1/health returns health and stats for both platforms', async () => {
    const res = await fetch(`${BASE_URL}/api/v1/health`);
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.status, 'healthy');
    assert.ok(body.stats.mcpServers >= 350, 'Should have 350+ MCP servers');
    assert.ok(body.stats.devTools > 500, 'Should have 500+ DevShelf tools');
  });

  test('GET /api/v1/servers searches MCPShelf servers', async () => {
    const res = await fetch(`${BASE_URL}/api/v1/servers?q=agentshield`);
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.ok(body.servers.length >= 1);
    assert.strictEqual(body.servers[0].id, 'io.github.RitualDev-Lab/agentshield');
  });

  test('GET /api/v1/servers/:id retrieves server with install config', async () => {
    const res = await fetch(`${BASE_URL}/api/v1/servers/io.github.RitualDev-Lab/dbshield`);
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.id, 'io.github.RitualDev-Lab/dbshield');
    assert.ok(body.installSnippets.terminal.includes('@ritualdev-lab/dbshield'));
  });

  test('GET /api/v1/tools searches DevShelf tools', async () => {
    const res = await fetch(`${BASE_URL}/api/v1/tools?q=ripgrep`);
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.ok(body.tools.length >= 1);
    assert.strictEqual(body.tools[0].name.toLowerCase(), 'ripgrep');
  });

  test('POST /api/v1/submit validates and queues an MCP server', async () => {
    const res = await fetch(`${BASE_URL}/api/v1/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        target: 'mcpshelf',
        item: {
          name: 'test-mcp-server',
          description: 'A test MCP server for verification',
          category: 'developer-tools',
          repositoryUrl: 'https://github.com/example/test-mcp',
          packageIdentifier: '@example/test-mcp'
        }
      })
    });
    assert.strictEqual(res.status, 201);
    const body = await res.json();
    assert.strictEqual(body.success, true);
    assert.strictEqual(body.target, 'mcpshelf');
    assert.ok(body.submissionId.startsWith('sub_'));
  });

  test('POST /api/v1/submit validates and queues a DevShelf tool', async () => {
    const res = await fetch(`${BASE_URL}/api/v1/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        target: 'devshelf',
        item: {
          name: 'SuperDevTool',
          description: 'Free open source development tool',
          repositoryUrl: 'https://github.com/example/super-dev-tool',
          category: 'cli-tools'
        }
      })
    });
    assert.strictEqual(res.status, 201);
    const body = await res.json();
    assert.strictEqual(body.success, true);
    assert.strictEqual(body.target, 'devshelf');
    assert.ok(body.submissionId.startsWith('sub_'));
  });

  test('POST /api/v1/boosts/checkout rejects missing serverId', async () => {
    const res = await fetch(`${BASE_URL}/api/v1/boosts/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tier: 'hero' })
    });
    assert.strictEqual(res.status, 400);
    const body = await res.json();
    assert.strictEqual(body.success, false);
    assert.ok(body.error.includes('serverId is required'));
  });

  test('POST /api/v1/boosts/checkout generates checkout URL with metadata', async () => {
    const res = await fetch(`${BASE_URL}/api/v1/boosts/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serverId: 'io.github.test-creator/my-mcp',
        tier: 'hero',
        email: 'creator@example.com'
      })
    });
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.success, true);
    assert.strictEqual(body.serverId, 'io.github.test-creator/my-mcp');
    assert.strictEqual(body.tier, 'hero');
    assert.strictEqual(body.productId, 'pdt_0NpjONNytUpW7gzjoDlYW');
    assert.strictEqual(body.priceUSD, 49);
    assert.ok(body.checkoutUrl.includes('checkout.dodopayments.com/buy/pdt_0NpjONNytUpW7gzjoDlYW'));
    assert.ok(body.checkoutUrl.includes('metadata.serverId=io.github.test-creator%2Fmy-mcp'));
    assert.ok(body.checkoutUrl.includes('metadata.tier=hero'));
    assert.ok(body.checkoutUrl.includes('email=creator%40example.com'));
  });
});
