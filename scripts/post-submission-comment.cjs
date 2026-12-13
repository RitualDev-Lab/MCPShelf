module.exports = async function postSubmissionComment({ github, context, prUrl, prNumber, serverSlug, serverTitle }) {
  const username = context.payload.issue.user.login;
  const slug = serverSlug || 'mcp-server';
  const title = serverTitle || 'MCP Server';

  const commentBody = [
    `🎉 **Thank you @${username} for submitting ${title} to MCPShelf!**`,
    '',
    prUrl
      ? `We have automatically introspected your server manifest and opened a Pull Request:\n👉 **[Pull Request #${prNumber}](${prUrl})**`
      : 'Your submission has been verified and processed.',
    '',
    '### 🛡️ Automated Verification & Introspection Pipeline',
    '- **Security & Sandbox Scan**: Privileges, shell execution, and network access scanned.',
    '- **Trust Score Rubric**: Objective scoring applied across code provenance, package integrity, and schema compliance.',
    '- **Free 14-Day Spotlight + Live Analytics**: Activated on merge alongside live outbound click & install copy telemetry.',
    '- **Client Configs**: 1-Click install configs generated for Cursor, Claude Desktop, Windsurf, Cline, and Zed.',
    '- **Co-Author Attribution**: You are credited as Co-Author on the submission commit.',
    '',
    '---',
    '',
    '### 🏷️ Display the "Verified on MCPShelf" Badge in your README',
    'Once merged, your server will be live at `https://mcp.ritualdev.in/servers/' + slug + '.html`.',
    'You can showcase official verification directly in your repository README:',
    '',
    '```markdown',
    `[![Verified on MCPShelf](https://mcp.ritualdev.in/api/v1/badges/verified/${slug}.svg)](https://mcp.ritualdev.in/servers/${slug}.html)`,
    '```',
    '',
    'Or with your live Trust Score:',
    '```markdown',
    `[![Trust Score](https://mcp.ritualdev.in/api/v1/badges/trust/${slug}.svg)](https://mcp.ritualdev.in/servers/${slug}.html)`,
    '```',
    '',
    '---',
    '',
    '### 🚀 Optional: Promote Your MCP Server',
    'Once merged, you also get a **Free 14-Day Category Spotlight** upon claiming your listing. To lock in permanent top-3 category placement, Hero showcase, or Partner verification:',
    `- **[Boost / Promote ${title}](https://mcp.ritualdev.in/boost.html?server=${encodeURIComponent(slug)})** (Category Spotlight \$19/mo · Homepage Hero \$49/mo · Verified Partner \$99/yr)`,
    '',
    '> ⭐ **Quick favor:** While CI validates your server, please consider starring [**RitualDev-Lab/MCPShelf**](https://github.com/RitualDev-Lab/MCPShelf) so more MCP builders discover the registry!',
    '',
    'Thank you for powering the open-source Model Context Protocol ecosystem! 🚀'
  ].join('\n');

  await github.rest.issues.createComment({
    owner: context.repo.owner,
    repo: context.repo.repo,
    issue_number: context.issue.number,
    body: commentBody
  });
};
