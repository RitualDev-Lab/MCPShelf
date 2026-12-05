import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  BUILTIN_BLUEPRINTS,
  buildStackArchitectureSvg,
  buildStackMermaidMarkdown,
  extractComparisonRow,
} from '../scripts/phase2-helpers.js';

describe('Phase 2: Stack Blueprints, Server Comparison Matrix & JSON-RPC Tester', () => {
  it('provides built-in stack blueprints and generates valid Mermaid + SVG architecture diagrams', () => {
    assert.ok(BUILTIN_BLUEPRINTS.length >= 3, 'Expected >= 3 built-in stack blueprints');

    const sampleServers = [
      {
        id: 'io.github.RitualDev-Lab/agentshield',
        title: 'AgentShield <Sandbox>',
        trustScore: 9.8,
        riskTier: 'Low',
        sandboxScore: 9.6,
        sandboxTier: 'Zero-Leak Verified',
        tokenFootprint: 210,
        compactedTokenFootprint: 74,
        runtime: 'npx',
        transportType: 'stdio',
        envVars: [],
        estimatedInstalls: 8400,
        publishedAt: '2026-11-20T00:00:00Z',
      },
      {
        id: 'io.github.RitualDev-Lab/dbshield',
        title: 'DBShield Proxy',
        trustScore: 9.5,
        riskTier: 'Moderate',
        sandboxScore: 8.9,
        sandboxTier: 'Safe-for-Agents',
        tokenFootprint: 180,
        compactedTokenFootprint: 63,
        runtime: 'docker',
        transportType: 'stdio',
        envVars: [{ name: 'DB_URL', required: true }],
        githubStars: 1420,
        lastCommit: '2026-12-01T12:00:00Z',
      },
    ];

    const svg = buildStackArchitectureSvg('Indie & Guardrail <Stack>', sampleServers);
    assert.ok(svg.startsWith('<svg') && svg.endsWith('</svg>'));
    assert.ok(svg.includes('Indie &amp; Guardrail &lt;Stack&gt;'));
    assert.ok(svg.includes('AgentShield &lt;Sandbox&gt;'));
    assert.ok(svg.includes('DBShield Proxy'));

    const md = buildStackMermaidMarkdown(
      'Indie Stack',
      sampleServers,
      'https://mcp.ritualdev.in/?stackName=Indie%20Stack&stack=agentshield,dbshield',
    );
    assert.ok(md.includes('```mermaid'));
    assert.ok(md.includes('flowchart LR'));
    assert.ok(md.includes('SkillPrism Context Compaction & Sandbox Gate'));
    assert.ok(md.includes('Zero-Leak Verified (9.6)'));
    assert.ok(md.includes('stackName=Indie%20Stack'));
  });

  it('extractComparisonRow normalizes Trust, Risk, Token Overhead, Stars, and Last Commit cleanly', () => {
    const rowWithStars = extractComparisonRow({
      id: 'srv-1',
      title: 'Starred Server',
      trustScore: 9.4,
      riskTier: 'Low',
      sandboxScore: 9.2,
      sandboxTier: 'Zero-Leak Verified',
      tokenFootprint: 300,
      runtime: 'uvx',
      transportType: 'sse',
      envVars: [{ name: 'API_KEY', required: true }],
      githubStars: 2500,
      lastCommit: '2026-12-02T10:00:00Z',
    });

    assert.equal(rowWithStars.compactedTokenFootprint, 105);
    assert.equal(rowWithStars.starsDisplay, '★ 2,500');
    assert.equal(rowWithStars.lastCommit, '2026-12-02');
    assert.equal(rowWithStars.envCount, 1);

    const rowWithoutStars = extractComparisonRow({
      id: 'srv-2',
      title: 'Standard Server',
      estimatedInstalls: 1234,
      publishedAt: '2026-11-15T00:00:00Z',
    });
    assert.equal(rowWithoutStars.starsDisplay, '1,234 est. installs');
    assert.equal(rowWithoutStars.lastCommit, '2026-11-15');
  });

  it('built site HTML includes blueprints, compare modal, and JSON-RPC schema tester with valid script syntax', () => {
    const indexPath = path.resolve(process.cwd(), 'site', 'index.html');
    const detailPath = path.resolve(
      process.cwd(),
      'site',
      'servers',
      'io-github-ritualdev-lab-agentshield.html',
    );
    assert.ok(fs.existsSync(indexPath), 'Expected built site/index.html');
    assert.ok(fs.existsSync(detailPath), 'Expected built agentshield detail page');

    const indexHtml = fs.readFileSync(indexPath, 'utf-8');
    assert.ok(indexHtml.includes('id="bundleStackName"'));
    assert.ok(indexHtml.includes('id="savedBlueprintsSelect"'));
    assert.ok(indexHtml.includes('id="bundleDiagramContainer"'));
    assert.ok(indexHtml.includes('id="compareModal"'));
    assert.ok(indexHtml.includes('id="compareSelect3"'));

    const detailHtml = fs.readFileSync(detailPath, 'utf-8');
    assert.ok(detailHtml.includes('id="jsonRpcTester"'));
    assert.ok(detailHtml.includes('id="rpcPayloadOutput"'));
    assert.ok(detailHtml.includes('id="rpcInspectorCmd"'));
    assert.ok(detailHtml.includes('@modelcontextprotocol/inspector'));

    // Verify all inline scripts on both pages compile without JS SyntaxErrors
    for (const [label, html] of [
      ['index.html', indexHtml],
      ['agentshield.html', detailHtml],
    ]) {
      const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)]
        .map((m) => m[1])
        .filter((s) => !s.trim().startsWith('{'));
      assert.ok(scripts.length >= 1, `Expected inline scripts in ${label}`);
      for (const s of scripts) {
        assert.doesNotThrow(() => new Function(s), `Inline script syntax error in ${label}`);
      }
    }
  });
});
