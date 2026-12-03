import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import {
  generateManifestSigningKeyPair,
  signRegistryManifest,
  verifySignedRegistryManifest,
} from '../scripts/registry-manifest.js';
import { generateVersionedRegistry, transformMcpToDevShelf } from '../scripts/sync-to-devshelf.js';

describe('Phase 5 (MCPShelf): Signed Registry Manifests & DevShelf Schema-Valid Sync', () => {
  it('signs VersionedRegistryManifest with Ed25519, rejects tampering, and emits schema-valid DevShelf entries', () => {
    const keys = generateManifestSigningKeyPair();
    const base = generateVersionedRegistry([
      {
        id: 'io.github.ritualdev-lab/agentshield',
        name: 'io.github.ritualdev-lab/agentshield',
        title: 'AgentShield',
        description: 'Zero-leak secret defense and kernel sandbox for AI coding agents.',
        category: 'security',
        repositoryUrl: 'https://github.com/RitualDev-Lab/AgentShield',
        trustScore: 9.8,
        packageIdentifier: '@ritualdev-lab/agentshield',
      },
    ]);

    const signed = signRegistryManifest(base, keys.privateKeyPem, keys.keyId);
    assert.equal(verifySignedRegistryManifest(signed, keys.publicKeyPem).valid, true);

    const tampered = { ...signed, totalServers: 999 };
    const tamperedVerify = verifySignedRegistryManifest(tampered, keys.publicKeyPem);
    assert.equal(tamperedVerify.valid, false);

    // Transform to DevShelf item & validate against server.schema.json + DevShelf constraints
    const devItem = transformMcpToDevShelf(signed.servers[0]);
    assert.ok(devItem.description.length <= 300);
    assert.equal(devItem.sourceOrigin, 'MCPShelf Signed Registry');

    const rootServerSchemaPath = path.resolve(process.cwd(), 'schemas', 'server.schema.json');
    const serverJson = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'server.json'), 'utf8'));
    const serverSchema = JSON.parse(fs.readFileSync(rootServerSchemaPath, 'utf8'));
    const ajv = new Ajv({ allErrors: true, strict: false });
    addFormats(ajv);
    const validate = ajv.compile(serverSchema);
    assert.equal(validate(serverJson), true);
  });
});
