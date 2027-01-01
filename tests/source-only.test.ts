import assert from 'node:assert/strict';
import { it } from 'node:test';
import { normalizeCommunityDropin } from '../scripts/community-dropins.js';
import { generateServerDetailHtml } from '../scripts/build-site.js';
import { generateInstallSnippets } from '../scripts/sync-official-registry.js';
import { installServerToClient } from '../bin/lib/ide-installer.js';

const manifest = {
  name: 'io.github.orkunkinay/agentlane', title: 'AgentLane',
  description: 'Browser automation from a local checkout', version: '0.2.0-preview',
  repository: { url: 'https://github.com/example/agentlane' },
  websiteUrl: 'https://example.org/setup',
};
const input = { id: manifest.name, title: manifest.title, description: manifest.description,
  repositoryUrl: manifest.repository.url, category: 'web-automation', serverJson: manifest };

it('does not infer an npm package or browser tools from a source repository (#195)', () => {
  const entry = normalizeCommunityDropin(input);
  assert.equal(entry.installSnippets.terminal, '');
  assert.ok(!entry.packageIdentifier);
  assert.deepEqual(entry.capabilities.tools, []);
  const html = generateServerDetailHtml(entry, [], [entry]);
  assert.ok(html.includes(manifest.websiteUrl));
  assert.doesNotMatch(html, /id="cursorDeepLinkBtn"|npx -y agentlane|fetch_page_content/);
  const result = installServerToClient({ server: entry, client: 'cursor', configPath: 'unused.json', dryRun: true });
  assert.equal(result.written, false);
  assert.match(result.manualSetup, /example.org\/setup/);
});

it('keeps registry names out of install snippets and respects explicit packages', () => {
  assert.deepEqual(Object.values(generateInstallSnippets(manifest)), ['', '', '', '']);
  const packages = [{ registryType: 'npm', identifier: 'real-package', version: '1' }];
  assert.equal(generateInstallSnippets({ ...manifest, packages }).terminal, 'npx -y real-package');
  assert.equal(normalizeCommunityDropin({ ...input, installCommand: 'uvx actual-name' }).installSnippets.terminal, 'uvx actual-name');
});

it('keeps remote-only endpoints distinct from source checkouts', () => {
  const remotes = [{ type: 'streamable-http', url: 'https://example.org/mcp' }];
  const entry = normalizeCommunityDropin({ ...input, serverJson: { ...manifest, remotes } });
  assert.equal(entry.installSnippets.terminal, remotes[0].url);
  assert.equal(generateInstallSnippets({ ...manifest, remotes }).terminal, remotes[0].url);
});
