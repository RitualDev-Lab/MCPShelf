import fs from 'node:fs';
import { syncMcpManifest } from './manifest-parser.mjs';

async function main() {
  const manifestPath = process.env.INPUT_MANIFEST_PATH || '.mcpshelf.yml';
  const dryRun = String(process.env.INPUT_DRY_RUN || 'false').toLowerCase() === 'true';
  const githubToken = process.env.INPUT_GITHUB_TOKEN || '';
  const submissionEndpoint =
    process.env.INPUT_SUBMISSION_ENDPOINT || 'https://mcp.ritualdev.in/api/v1/mcpshelf/submit';

  const result = await syncMcpManifest({
    manifestPath,
    dryRun,
    githubToken,
    submissionEndpoint,
  });

  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(
      process.env.GITHUB_OUTPUT,
      [
        `server_id=${result.serverId}`,
        `valid=${result.valid}`,
        `sync_mode=${result.syncMode}`,
        `pr_url=${result.prUrl || ''}`,
        `issue_url=${result.issueUrl}`,
      ].join('\n') + '\n',
      'utf8',
    );
  }

  if (process.env.GITHUB_STEP_SUMMARY) {
    const badgeMd = `[![Verified on MCPShelf](https://mcp.ritualdev.in/api/v1/badges/verified/${result.slug}.svg)](https://mcp.ritualdev.in/servers/${result.slug}.html)`;
    fs.appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      [
        `### ⚡ MCPShelf Auto-Sync (${result.serverId})`,
        `- **Status**: Valid (\`${result.syncMode}\`)`,
        result.prUrl ? `- **Upstream PR**: ${result.prUrl}` : `- **Submission Link**: ${result.issueUrl}`,
        `- **README Badge**: \`${badgeMd}\``,
        '',
      ].join('\n'),
      'utf8',
    );
  }

  console.log(`✅ [MCPShelf Action] Verified ${result.serverId} (mode=${result.syncMode})`);
}

main().catch((err) => {
  console.error('❌ [MCPShelf Action] Error:', err.message);
  process.exit(1);
});
