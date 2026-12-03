import { describe, it } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { calculateTrustScore } from '../scripts/trust-score.js';
import {
  validateOfficialServerManifest,
  validateAndIntrospect,
} from '../scripts/validate-and-introspect-pr.js';

describe('MCPShelf Unified Trust Score & Schema Gate Suite', () => {
  it('computes deterministic trust scores up to 10.0 across repeated invocations', () => {
    const input = {
      name: 'io.github.RitualDev-Lab/mcpshelf',
      title: 'MCPShelf',
      description: 'Discover, audit trust scores, and 1-click install 400+ verified MCP servers.',
      repositoryUrl: 'https://github.com/RitualDev-Lab/MCPShelf',
      websiteUrl: 'https://mcp.ritualdev.in',
      packageIdentifier: '@ritualdev-lab/mcpshelf',
      hasPackages: true,
      transportType: 'stdio',
      riskTier: 'Low' as const,
    };

    const run1 = calculateTrustScore(input);
    const run2 = calculateTrustScore(input);
    assert.deepStrictEqual(run1, run2);
    assert.strictEqual(run1.score, 10.0);
    assert.strictEqual(run1.rating, 'Very High');
  });

  it('penalizes missing provenance and package metadata below 10.0', () => {
    const bare = calculateTrustScore({
      name: 'anonymous/mcp',
      description: 'Short tool',
    });
    assert.ok(bare.score < 6.0, `Expected score < 6.0, got ${bare.score}`);
  });

  it('validates repository server.json against official 2025-12-11 server.schema.json', () => {
    const serverJson = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'server.json'), 'utf-8'),
    );
    const result = validateOfficialServerManifest(serverJson);
    assert.strictEqual(result.valid, true, result.errors.join('; '));
  });

  it('rejects invalid MCP server.json manifest missing required fields', async () => {
    const bad = validateOfficialServerManifest({
      $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
      name: 'not-valid-reverse-dns',
    });
    assert.strictEqual(bad.valid, false);
    assert.ok(bad.errors.length > 0);

    await assert.rejects(
      validateAndIntrospect({
        $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
        name: 'invalid-name',
        version: '1.0.0',
        packages: [],
      }),
    );
  });
});
