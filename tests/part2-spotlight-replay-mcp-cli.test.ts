import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
import { DodoWebhookProcessor } from '../scripts/dodo-webhook.js';
import { createApiServer } from '../scripts/rest-api.js';
import { buildMcpFounderOutreach } from '../scripts/spotlight-trial.js';
import { RuntimeFileStateStore } from '../scripts/state-store.js';

describe('Part 2: Metadata Alignment, Restart Replay Rejection, MCP SDK & CLI Submit', () => {
  it('aligns spotlight-trial checkout metadata with rest-api and dodo-webhook normalization', async () => {
    const outreach = buildMcpFounderOutreach({
      serverId: 'io.github.example/sql-mcp',
      serverTitle: 'SQL MCP',
      outboundClicks: 10,
      installCopies: 5,
    });
    const spotlightUrl = new URL(outreach.spotlightCheckoutUrl);
    const partnerUrl = new URL(outreach.partnerAnnualCheckoutUrl);
    assert.equal(spotlightUrl.searchParams.get('metadata.serverId'), 'io.github.example/sql-mcp');
    assert.equal(spotlightUrl.searchParams.get('metadata.tier'), 'spotlight');
    assert.equal(partnerUrl.searchParams.get('metadata.serverId'), 'io.github.example/sql-mcp');
    assert.equal(partnerUrl.searchParams.get('metadata.tier'), 'partner');

    // Also verify DodoWebhookProcessor normalizes legacy metadata_serverId & partner_annual
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpshelf-meta-'));
    try {
      const store = new RuntimeFileStateStore({ stateDir: tmpDir });
      const secret = 'test-secret-meta-align';
      const processor = new DodoWebhookProcessor({ stateStore: store, webhookSecret: secret });
      const payload = JSON.stringify({
        id: 'evt_meta_align_1',
        type: 'payment.succeeded',
        data: {
          metadata: {
            metadata_serverId: 'io.github.example/sql-mcp',
            tier: 'partner_annual',
          },
        },
      });
      const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
      const res = await processor.handleWebhook(payload, sig);
      assert.equal(res.success, true);
      assert.equal(res.serverId, 'io.github.example/sql-mcp');
      assert.equal(res.tier, 'partner');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('persists processedEvents in stateStore so webhook replays are rejected across restarts', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpshelf-replay-'));
    try {
      const store1 = new RuntimeFileStateStore({ stateDir: tmpDir });
      const secret = 'test-secret-replay-restart';
      const processor1 = new DodoWebhookProcessor({ stateStore: store1, webhookSecret: secret });

      const payload = JSON.stringify({
        id: 'evt_restart_replay_100',
        type: 'payment.succeeded',
        data: {
          metadata: { serverId: 'io.github.RitualDev-Lab/agentshield', tier: 'spotlight' },
        },
      });
      const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');

      const first = await processor1.handleWebhook(payload, sig);
      assert.equal(first.success, true);
      assert.equal(first.statusCode, 200);

      // Simulate process/isolate restart with a fresh stateStore & DodoWebhookProcessor instance
      const store2 = new RuntimeFileStateStore({ stateDir: tmpDir });
      const processor2 = new DodoWebhookProcessor({ stateStore: store2, webhookSecret: secret });

      const replay = await processor2.handleWebhook(payload, sig);
      assert.equal(replay.success, false);
      assert.equal(replay.statusCode, 409);
      assert.match(replay.error || '', /replay rejected/i);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('runs bin/mcp.js via @modelcontextprotocol/sdk stdio transport with v1.3.0 and multi-word tokenized search', async () => {
    const mcpPath = path.resolve(process.cwd(), 'bin', 'mcp.js');
    const child = spawn(process.execPath, [mcpPath], { stdio: ['pipe', 'pipe', 'pipe'] });

    const messages: any[] = [];
    let buffer = '';
    child.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf-8');
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (line.trim()) {
          messages.push(JSON.parse(line));
        }
      }
    });

    const waitForId = async (id: number, timeoutMs = 4000): Promise<any> => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const found = messages.find((m) => m.id === id);
        if (found) return found;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error(`Timed out waiting for JSON-RPC response id=${id}`);
    };

    try {
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: { name: 'mcpshelf-test-client', version: '1.0.0' },
          },
        })}\n`,
      );
      const initRes = await waitForId(1);
      assert.equal(initRes.result.serverInfo.name, 'io.github.RitualDev-Lab/mcpshelf');
      assert.equal(initRes.result.serverInfo.version, '1.3.0');

      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`);
      const listRes = await waitForId(2);
      const toolNames = listRes.result.tools.map((t: any) => t.name);
      assert.ok(toolNames.includes('search_mcp_servers'));
      assert.ok(toolNames.includes('get_mcp_server'));
      assert.ok(toolNames.includes('get_install_config'));
      assert.ok(toolNames.includes('audit_mcp_security'));

      // Multi-word non-contiguous tokenized query ("agentshield secret")
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'search_mcp_servers',
            arguments: { query: 'agentshield secret', limit: 5 },
          },
        })}\n`,
      );
      const searchRes = await waitForId(3);
      const parsedSearch = JSON.parse(searchRes.result.content[0].text);
      assert.ok(parsedSearch.count >= 1);
      assert.equal(parsedSearch.results[0].id, 'io.github.RitualDev-Lab/agentshield');

      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: {
            name: 'get_install_config',
            arguments: { serverId: 'io.github.RitualDev-Lab/dbshield', client: 'zed' },
          },
        })}\n`,
      );
      const installRes = await waitForId(4);
      const parsedInstall = JSON.parse(installRes.result.content[0].text);
      assert.equal(parsedInstall.client, 'zed');
      assert.ok(parsedInstall.configuration.context_servers);
    } finally {
      child.kill();
    }
  });

  it('supports mcpshelf submit (--dry-run and live API POST) and multi-word search in bin/cli.js', async () => {
    const cliPath = path.resolve(process.cwd(), 'bin', 'cli.js');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpshelf-cli-'));
    const manifestPath = path.join(tmpDir, 'manifest.json');
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({
        name: 'io.github.example/cli-submitted-mcp',
        description: 'CLI submitted MCP server with automated validation',
        repositoryUrl: 'https://github.com/example/cli-submitted-mcp',
        packageIdentifier: '@example/cli-submitted-mcp',
        category: 'developer-tools',
      }),
      'utf-8',
    );

    const store = new RuntimeFileStateStore({ stateDir: tmpDir });
    const apiServer = createApiServer({ stateStore: store, requireAuth: false });
    await new Promise<void>((resolve) => apiServer.listen(0, '127.0.0.1', resolve));
    const port = (apiServer.address() as { port: number }).port;

    try {
      // 1. Dry-run succeeds locally without posting
      const { stdout: dryOut } = await execFileAsync(
        process.execPath,
        [cliPath, 'submit', manifestPath, '--dry-run'],
        { encoding: 'utf-8' },
      );
      assert.match(dryOut, /Dry-run mode enabled/i);
      const beforeSubs = await store.getJson<any[]>('submissions', []);
      assert.equal(beforeSubs.length, 0);

      // 2. Live submit posts to configured API endpoint
      const { stdout: liveOut } = await execFileAsync(
        process.execPath,
        [cliPath, 'submit', manifestPath, `--api-url=http://127.0.0.1:${port}`],
        { encoding: 'utf-8' },
      );
      assert.match(liveOut, /Successfully queued! Submission ID: sub_/);
      const afterSubs = await store.getJson<any[]>('submissions', []);
      assert.equal(afterSubs.length, 1);
      assert.equal(afterSubs[0].item.name, 'io.github.example/cli-submitted-mcp');

      // 3. Multi-word search via CLI
      const { stdout: searchOut } = await execFileAsync(
        process.execPath,
        [cliPath, 'search', 'agentshield', 'secret'],
        { encoding: 'utf-8' },
      );
      assert.match(searchOut, /io\.github\.RitualDev-Lab\/agentshield/);
    } finally {
      apiServer.closeAllConnections?.();
      await new Promise<void>((resolve) => apiServer.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
