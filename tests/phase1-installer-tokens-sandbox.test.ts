import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { promisify } from 'node:util';
import {
  detectInstalledClients,
  installServer,
  installServerToClient,
} from '../bin/lib/ide-installer.js';
import {
  estimateCompactedTokens,
  scanSecurityRisks,
} from '../scripts/security-scanner.js';
import {
  generateAllBadges,
  generateSandboxBadgeSvg,
  generateTokenFootprintBadgeSvg,
} from '../scripts/generate-badges.js';

const execFileAsync = promisify(execFile);

describe('Phase 1: IDE Auto-Installer, SkillPrism Token Compaction & Sandbox Scoring', () => {
  it('detects installed IDEs accurately in isolated home directories', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpshelf-detect-'));
    try {
      const cursorPath = path.join(tmpDir, '.cursor', 'mcp.json');
      const zedPath = path.join(tmpDir, '.config', 'zed', 'settings.json');
      const claudePath = path.join(tmpDir, 'Claude', 'claude_desktop_config.json');
      const windsurfPath = path.join(tmpDir, '.codeium', 'windsurf', 'mcp_config.json');
      const vscodePath = path.join(tmpDir, 'Code', 'User', 'mcp.json');

      fs.mkdirSync(path.dirname(cursorPath), { recursive: true });
      fs.mkdirSync(path.dirname(zedPath), { recursive: true });
      fs.writeFileSync(zedPath, '{}', 'utf-8');

      const detected = detectInstalledClients({
        paths: {
          claude: claudePath,
          cursor: cursorPath,
          windsurf: windsurfPath,
          zed: zedPath,
          vscode: vscodePath,
        },
      });

      const active = detected.filter((d) => d.detected).map((d) => d.client);
      assert.deepEqual(active.sort(), ['cursor', 'zed']);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('merges mcpServers and Zed context_servers safely with timestamped backups and respects dryRun', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpshelf-install-'));
    try {
      const claudePath = path.join(tmpDir, 'claude_desktop_config.json');
      const zedPath = path.join(tmpDir, 'zed-settings.json');

      fs.writeFileSync(
        claudePath,
        JSON.stringify({ mcpServers: { existing: { command: 'node', args: ['old.js'] } } }, null, 2),
        'utf-8',
      );
      fs.writeFileSync(
        zedPath,
        JSON.stringify({ theme: 'One Dark', context_servers: { legacy: { command: { path: 'npx', args: ['-y', 'legacy'], env: {} } } } }, null, 2),
        'utf-8',
      );

      const sampleServer = {
        id: 'io.github.RitualDev-Lab/agentshield',
        name: 'agentshield',
        packageIdentifier: '@ritualdev-lab/agentshield',
        envVars: [{ name: 'AGENTSHIELD_API_KEY', required: true }],
      };

      // Dry-run must not mutate disk or create backups
      const dryOutcome = installServer(sampleServer, {
        client: 'claude,zed',
        dryRun: true,
        paths: { claude: claudePath, zed: zedPath },
      });
      assert.equal(dryOutcome.results.length, 2);
      assert.equal(dryOutcome.results[0].written, false);
      assert.equal(dryOutcome.results[0].backupPath, null);
      assert.ok(!fs.readFileSync(claudePath, 'utf-8').includes('agentshield'));

      // Live install creates backup and merges both schemas cleanly
      const claudeRes = installServerToClient({
        server: sampleServer,
        client: 'claude',
        configPath: claudePath,
        dryRun: false,
      });
      assert.ok(claudeRes.backupPath && fs.existsSync(claudeRes.backupPath));
      const claudeSaved = JSON.parse(fs.readFileSync(claudePath, 'utf-8'));
      assert.ok(claudeSaved.mcpServers.existing);
      assert.equal(claudeSaved.mcpServers.agentshield.command, 'npx');
      assert.deepEqual(claudeSaved.mcpServers.agentshield.args, ['-y', '@ritualdev-lab/agentshield']);
      assert.equal(claudeSaved.mcpServers.agentshield.env.AGENTSHIELD_API_KEY, '<AGENTSHIELD_API_KEY>');

      const zedRes = installServerToClient({
        server: sampleServer,
        client: 'zed',
        configPath: zedPath,
        dryRun: false,
      });
      assert.ok(zedRes.backupPath && fs.existsSync(zedRes.backupPath));
      const zedSaved = JSON.parse(fs.readFileSync(zedPath, 'utf-8'));
      assert.equal(zedSaved.theme, 'One Dark');
      assert.ok(zedSaved.context_servers.legacy);
      assert.equal(zedSaved.context_servers.agentshield.command.path, 'npx');
      assert.deepEqual(zedSaved.context_servers.agentshield.command.args, ['-y', '@ritualdev-lab/agentshield']);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('supports bin/cli.js install --client=zed --dry-run --json without mutating files', async () => {
    const cliPath = path.resolve(process.cwd(), 'bin', 'cli.js');
    const { stdout } = await execFileAsync(
      process.execPath,
      [cliPath, 'install', 'io.github.RitualDev-Lab/agentshield', '--client=zed', '--dry-run', '--json'],
      { encoding: 'utf-8' },
    );
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.serverId, 'io.github.RitualDev-Lab/agentshield');
    assert.equal(parsed.results[0].client, 'zed');
    assert.equal(parsed.results[0].dryRun, true);
    assert.ok(parsed.results[0].config.context_servers);
  });

  it('computes sandboxScore, sandboxTier, and SkillPrism compacted tokens deterministically', () => {
    const safeScan = scanSecurityRisks({
      name: 'math-helper',
      title: 'Math Helper',
      description: 'Offline arithmetic calculator',
      trustScore: 9.6,
    });
    assert.equal(safeScan.sandboxTier, 'Zero-Leak Verified');
    assert.ok(safeScan.sandboxScore >= 9.0);
    assert.equal(safeScan.sandboxChecks.zeroEnvSecrets, true);
    assert.equal(safeScan.sandboxChecks.noShellExec, true);

    const fsScan = scanSecurityRisks({
      name: 'fs-writer',
      title: 'Workspace File Editor',
      description: 'Write and edit files inside workspace directory',
    });
    assert.equal(fsScan.sandboxTier, 'Safe-for-Agents');
    assert.ok(fsScan.sandboxScore >= 7.5 && fsScan.sandboxScore < 9.0);

    const shellScan = scanSecurityRisks({
      name: 'shell-runner',
      title: 'Shell Command Executor',
      description: 'Execute arbitrary bash and subprocess commands',
    });
    assert.equal(shellScan.sandboxTier, 'Sandbox Caution');
    assert.ok(shellScan.sandboxScore < 7.5);

    assert.equal(estimateCompactedTokens(400), 140);
    assert.equal(estimateCompactedTokens(35), 20);
  });

  it('generates tokens/<slug>.svg and sandbox/<slug>.svg SVG badges cleanly', (t) => {
    const tokenSvg = generateTokenFootprintBadgeSvg(420, 147);
    assert.ok(tokenSvg.startsWith('<svg') && tokenSvg.endsWith('</svg>'));
    assert.ok(tokenSvg.includes('~420 (147 SkillPrism)'));

    const sandboxSvg = generateSandboxBadgeSvg(9.6, 'Zero-Leak Verified');
    assert.ok(sandboxSvg.startsWith('<svg') && sandboxSvg.endsWith('</svg>'));
    assert.ok(sandboxSvg.includes('Zero-Leak Verified 9.6'));
    assert.ok(sandboxSvg.includes('#10b981'));

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpshelf-badges-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const { count, outDir } = generateAllBadges(dir);
    assert.ok(count > 1600, `Expected > 1600 total badges, found ${count}`);
    assert.ok(fs.existsSync(path.join(outDir, 'tokens', 'io-github-ritualdev-lab-agentshield.svg')));
    assert.ok(fs.existsSync(path.join(outDir, 'sandbox', 'io-github-ritualdev-lab-agentshield.svg')));
  });
});
