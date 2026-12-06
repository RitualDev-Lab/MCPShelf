import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createWorkerHandler } from '../cloudflare/worker.js';
import {
  buildMcpPrefilledIssueUrl,
  parseMcpManifestYaml,
  syncMcpManifest,
  validateMcpManifest,
} from '../scripts/manifest-sync.js';
import { CURATED_MCP_STACK_PRESETS, renderStackCardSvg } from '../scripts/stack-card.js';

test('Phase 4: Reusable GitHub Action & .mcpshelf.yml parser/validator work cleanly', async () => {
  const actionYmlPath = path.resolve(process.cwd(), 'action.yml');
  assert.ok(fs.existsSync(actionYmlPath), 'action.yml must exist at MCPShelf root');
  const actionRaw = fs.readFileSync(actionYmlPath, 'utf8');
  assert.ok(actionRaw.includes('manifest_path'));
  assert.ok(actionRaw.includes('action-entry.mjs'));
  assert.ok(actionRaw.includes('branding:'));
  assert.ok(actionRaw.includes("icon: 'layers'"));
  assert.ok(actionRaw.includes("color: 'green'"));
  const readmeRaw = fs.readFileSync(path.resolve(process.cwd(), 'README.md'), 'utf8');
  assert.ok(readmeRaw.includes('RitualDev-Lab/MCPShelf@v1'));

  const sampleYaml = `
# MCPShelf Manifest
id: io.github.example/weather-mcp
title: Weather MCP Server
description: Real-time forecast lookup & severe weather alerts over MCP stdio.
repositoryUrl: https://github.com/example/weather-mcp
category: developer-tools
installCommand: npx -y @example/weather-mcp
transportType: stdio
license: MIT
`;
  const parsed = parseMcpManifestYaml(sampleYaml);
  const validation = validateMcpManifest(parsed);
  assert.equal(validation.valid, true);
  assert.equal(validation.normalized.id, 'io.github.example/weather-mcp');
  assert.equal(validation.normalized.category, 'developer-tools');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpshelf-manifest-'));
  const tmpFile = path.join(tmpDir, '.mcpshelf.yml');
  fs.writeFileSync(tmpFile, sampleYaml, 'utf8');
  const syncRes = await syncMcpManifest({ manifestPath: tmpFile, dryRun: true });
  assert.equal(syncRes.valid, true);
  assert.equal(syncRes.syncMode, 'dry_run');
  assert.ok(syncRes.issueUrl.includes('template=01_submit_server.yml'));

  const badValidation = validateMcpManifest({
    ...parsed,
    installCommand: 'npx foo; rm -rf /',
  });
  assert.equal(badValidation.valid, false);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Phase 4: renderStackCardSvg renders multi-item SVG with overflow & XML escaping', () => {
  const svg = renderStackCardSvg({
    title: 'Zero-Cost <Agent> Stack',
    items: ['AgentShield', 'SkillPrism', 'DBShield', 'MockForge', 'WebSec', 'FinePrint', 'ExtraTool'],
    brand: 'mcpshelf',
  });
  assert.ok(svg.includes('<svg'));
  assert.ok(svg.includes('Zero-Cost &lt;Agent&gt; Stack'));
  assert.ok(svg.includes('AgentShield'));
  assert.ok(svg.includes('+1 more tools'));
  assert.ok(!svg.includes('<Agent>'));
});

test('Phase 4: Cloudflare Worker GET /api/v1/stack-card.svg serves dynamic SVG cards', async () => {
  const worker = createWorkerHandler();
  const req = new Request(
    'https://mcp.ritualdev.in/api/v1/stack-card.svg?title=Indie%20Stack&items=agentshield,skillprism',
    { method: 'GET' },
  );
  const res = await worker.fetch(req, {});
  assert.equal(res.status, 200);
  assert.ok(res.headers.get('content-type')?.includes('image/svg+xml'));
  const svg = await res.text();
  assert.ok(svg.includes('<svg'));
  assert.ok(svg.includes('Indie Stack'));
});

test('Phase 4: Static stack SVG files, badges.html & Stack modal copy buttons exist after build', () => {
  const stacksDir = path.resolve(process.cwd(), 'site', 'api', 'v1', 'badges', 'stacks');
  if (fs.existsSync(stacksDir)) {
    for (const preset of CURATED_MCP_STACK_PRESETS) {
      const svgPath = path.join(stacksDir, `${preset.slug}.svg`);
      assert.ok(fs.existsSync(svgPath), `Missing stack card SVG: ${preset.slug}.svg`);
      const content = fs.readFileSync(svgPath, 'utf8');
      assert.ok(content.includes('<svg'));
    }
    assert.ok(fs.existsSync(path.join(stacksDir, 'custom.svg')));
  }

  const badgesHtmlPath = path.resolve(process.cwd(), 'site', 'badges.html');
  if (fs.existsSync(badgesHtmlPath)) {
    const html = fs.readFileSync(badgesHtmlPath, 'utf8');
    assert.ok(html.includes('Embeddable GitHub Profile Stack Cards'));
    assert.ok(html.includes('.mcpshelf.yml'));
    assert.ok(html.includes('/api/v1/stack-card.svg'));
  }

  const indexPath = path.resolve(process.cwd(), 'site', 'index.html');
  if (fs.existsSync(indexPath)) {
    const indexHtml = fs.readFileSync(indexPath, 'utf8');
    assert.ok(indexHtml.includes('bundleStackCardImg'));
    assert.ok(indexHtml.includes('copyBundleStackCardMarkdown'));
  }

  const issueUrl = buildMcpPrefilledIssueUrl({
    id: 'io.github.test/demo',
    title: 'Demo',
    repositoryUrl: 'https://github.com/test/demo',
    category: 'security',
    description: 'Security MCP server.',
  });
  assert.ok(issueUrl.includes('server_id=io.github.test%2Fdemo'));
});
