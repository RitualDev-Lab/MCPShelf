import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { loadCatalog } from '../bin/lib/cli-helpers.js';
import { installServerToClient } from '../bin/lib/ide-installer.js';

const url = 'https://example.org/mcp';
const remote = { id: 'org.example/test', runtime: 'remote', transportType: 'streamable-http',
  installSnippets: { terminal: url, cursorMcp: JSON.stringify({ url }) } };

it('uses client-specific remote entries and leaves Claude Desktop for manual setup', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-preview-'));
  try {
    const configPath = path.join(dir, 'config.json');
    for (const [client, root, entry] of [
      ['cursor', 'mcpServers', { url }],
      ['windsurf', 'mcpServers', { serverUrl: url }],
      ['vscode', 'servers', { type: 'http', url }],
      ['zed', 'context_servers', { url }],
    ] as const) {
      const result = installServerToClient({ server: remote, client, configPath, dryRun: true });
      assert.deepEqual(result.config[root][result.serverKey], entry);
      assert.equal(result.written, false);
    }
    const manual = installServerToClient({ server: remote, client: 'claude', configPath });
    assert.equal(manual.written, false);
    assert.match(manual.manualSetup, /example\.org/);
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

it('keeps manifest header requirements without writing secrets or changing existing settings', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-dropin-'));
  try {
    fs.mkdirSync(path.join(dir, 'community'));
    const headers = [{ name: 'Authorization', value: 'sensitive-example' }];
    fs.writeFileSync(path.join(dir, 'community', 'demo.json'), JSON.stringify({
      id: remote.id, title: 'Demo', serverJson: { remotes: [{ type: 'streamable-http', url, headers }] },
    }));
    const [server] = loadCatalog(dir);
    const configPath = path.join(dir, 'existing.json');
    fs.writeFileSync(configPath, '{}');
    const result = installServerToClient({ server, client: 'cursor', configPath });
    assert.equal(result.written, false);
    assert.match(result.manualSetup, /Authorization/);
    assert.ok(!JSON.stringify(result).includes('sensitive-example'));
    assert.equal(fs.readFileSync(configPath, 'utf8'), '{}');
    assert.equal(fs.readdirSync(dir).length, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

it('distinguishes a compiled URL identifier from an explicit command', () => {
  const opts = { client: 'cursor', dryRun: true, configPath: path.join(os.tmpdir(), 'unused-mcpshelf-test', 'mcp.json') };
  for (const [server, entry] of [
    [{ ...remote, packageIdentifier: url }, { url }],
    [{ ...remote, packageIdentifier: 'my-cli', installSnippets: { terminal: 'npx -y my-cli' } },
      { command: 'npx', args: ['-y', 'my-cli'] }],
    [{ id: 'org.example/docker', runtime: 'docker', installSnippets: { terminal: 'docker run example' } },
      { command: 'docker', args: ['run', 'example'] }],
  ] as const) {
    const result = installServerToClient({ server, ...opts });
    assert.deepEqual(result.config.mcpServers[result.serverKey], entry);
  }
});
