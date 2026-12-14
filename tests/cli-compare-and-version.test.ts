import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { promisify } from 'node:util';
import {
  buildAuditReport,
  buildComparisonReport,
  buildSearchReport,
  findServer,
  getPackageVersion,
  loadCatalog,
} from '../bin/lib/cli-helpers.js';

const execFileAsync = promisify(execFile);
const cliPath = path.resolve(process.cwd(), 'bin', 'cli.js');
const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf-8'));

describe('CLI Growth Polish: compare, --markdown/--share, slug install & dynamic --version', () => {
  it('prints dynamic version matching package.json for --version and -v', async () => {
    assert.equal(getPackageVersion(), pkg.version);

    for (const flag of ['--version', '-v', 'version']) {
      const { stdout } = await execFileAsync(process.execPath, [cliPath, flag], { encoding: 'utf-8' });
      assert.equal(stdout.trim(), `@ritualdev-lab/mcpshelf v${pkg.version}`);
    }
  });

  it('compares 2 and 3 servers with Trust Score Markdown table, collection link, and install CTA', async () => {
    const { stdout: md2 } = await execFileAsync(
      process.execPath,
      [cliPath, 'compare', 'agentshield', 'dbshield', '--markdown'],
      { encoding: 'utf-8' },
    );

    assert.doesNotMatch(md2, /\x1b\[/, 'Markdown output should not contain ANSI escape codes');
    assert.match(md2, /^### ⚡ MCPShelf Trust Score Comparison/m);
    assert.match(md2, /\| \*\*Trust Score\*\* \|/);
    assert.match(md2, /\| \*\*Code Provenance\*\* \|/);
    assert.match(md2, /https:\/\/mcp\.ritualdev\.in\/servers\/io-github-ritualdev-lab-agentshield\.html/);
    assert.match(md2, /https:\/\/mcp\.ritualdev\.in\/#collection=io-github-ritualdev-lab-agentshield,io-github-ritualdev-lab-dbshield/);
    assert.match(md2, /npx -y @ritualdev-lab\/mcpshelf install io-github-ritualdev-lab-agentshield/);

    const { stdout: md3 } = await execFileAsync(
      process.execPath,
      [cliPath, 'compare', 'agentshield', 'dbshield', 'io-github-ritualdev-lab-fineprint'],
      { encoding: 'utf-8' },
    );
    assert.match(md3, /io-github-ritualdev-lab-fineprint/);
    assert.match(
      md3,
      /https:\/\/mcp\.ritualdev\.in\/#collection=io-github-ritualdev-lab-agentshield,io-github-ritualdev-lab-dbshield,io-github-ritualdev-lab-fineprint/,
    );
  });

  it('supports compare --json and rejects invalid compare invocations', async () => {
    const { stdout: jsonOut } = await execFileAsync(
      process.execPath,
      [cliPath, 'compare', 'agentshield', 'dbshield', '--json'],
      { encoding: 'utf-8' },
    );
    const parsed = JSON.parse(jsonOut);
    assert.equal(parsed.servers.length, 2);
    assert.equal(parsed.topPick, 'io.github.RitualDev-Lab/agentshield');
    assert.equal(
      parsed.shareUrl,
      'https://mcp.ritualdev.in/#collection=io-github-ritualdev-lab-agentshield,io-github-ritualdev-lab-dbshield',
    );
    assert.equal(parsed.nextStep, 'npx -y @ritualdev-lab/mcpshelf install io-github-ritualdev-lab-agentshield');
    assert.ok(parsed.markdown.includes('| Metric |'));

    await assert.rejects(
      () => execFileAsync(process.execPath, [cliPath, 'compare', 'agentshield'], { encoding: 'utf-8' }),
      (err: any) => err.code === 1,
    );

    await assert.rejects(
      () => execFileAsync(process.execPath, [cliPath, 'compare', 'agentshield', 'nonexistent-xyz-server'], { encoding: 'utf-8' }),
      (err: any) => err.code === 1,
    );
  });

  it('supports --markdown, --share, and --json on audit and search, plus slug-based install', async () => {
    const { stdout: auditMd } = await execFileAsync(
      process.execPath,
      [cliPath, 'audit', 'agentshield', '--markdown'],
      { encoding: 'utf-8' },
    );
    assert.match(auditMd, /### 🛡️ MCPShelf Security Audit:/);
    assert.match(auditMd, /https:\/\/mcp\.ritualdev\.in\/servers\/io-github-ritualdev-lab-agentshield\.html/);
    assert.match(auditMd, /npx -y @ritualdev-lab\/mcpshelf install io-github-ritualdev-lab-agentshield/);

    const { stdout: auditShare } = await execFileAsync(
      process.execPath,
      [cliPath, 'audit', 'agentshield', '--share'],
      { encoding: 'utf-8' },
    );
    assert.match(auditShare, /Shareable Audit: https:\/\/mcp\.ritualdev\.in\/servers\/io-github-ritualdev-lab-agentshield\.html/);
    assert.match(auditShare, /Next Step: npx -y @ritualdev-lab\/mcpshelf install io-github-ritualdev-lab-agentshield/);

    const { stdout: searchMd } = await execFileAsync(
      process.execPath,
      [cliPath, 'search', 'agentshield', '--markdown'],
      { encoding: 'utf-8' },
    );
    assert.match(searchMd, /### 🔍 MCPShelf Search Results/);
    assert.match(searchMd, /https:\/\/mcp\.ritualdev\.in\/#collection=/);

    const { stdout: searchShare } = await execFileAsync(
      process.execPath,
      [cliPath, 'search', 'agentshield', '--share'],
      { encoding: 'utf-8' },
    );
    assert.match(searchShare, /Share collection: https:\/\/mcp\.ritualdev\.in\/#collection=/);
    assert.match(searchShare, /Next step: npx -y @ritualdev-lab\/mcpshelf install /);

    const { stdout: installOut } = await execFileAsync(
      process.execPath,
      [cliPath, 'install', 'io-github-ritualdev-lab-agentshield', '--client=terminal'],
      { encoding: 'utf-8' },
    );
    assert.equal(installOut.trim(), 'npx -y @ritualdev-lab/agentshield');
  });

  it('cli-helpers build valid reports for catalog servers', () => {
    const catalog = loadCatalog();
    const a = findServer(catalog, 'agentshield');
    const b = findServer(catalog, 'dbshield');
    assert.ok(a && b);

    const cmp = buildComparisonReport([a, b]);
    assert.equal(cmp.servers.length, 2);
    const audit = buildAuditReport(a);
    assert.equal(audit.id, a.id);
    const search = buildSearchReport('agentshield', [a]);
    assert.equal(search.count, 1);
  });
});
