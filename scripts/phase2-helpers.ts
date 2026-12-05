export interface StackBlueprint {
  key: string;
  name: string;
  description: string;
  serverIds: string[];
}

export const BUILTIN_BLUEPRINTS: StackBlueprint[] = [
  {
    key: 'zero-cost-indie',
    name: 'Zero-Cost Indie AI Stack',
    description: 'Zero-leak secret defense, SkillPrism token compaction, and relational mock data',
    serverIds: [
      'io.github.RitualDev-Lab/agentshield',
      'io.github.RitualDev-Lab/skillprism',
      'io.github.RitualDev-Lab/mockforge',
    ],
  },
  {
    key: 'offline-sandbox',
    name: 'Offline Local AI Sandbox',
    description: 'Air-gapped SQL dry-run firewall and kernel-level runtime sandboxing',
    serverIds: [
      'io.github.RitualDev-Lab/dbshield',
      'io.github.RitualDev-Lab/agentshield',
    ],
  },
  {
    key: 'appsec-suite',
    name: 'AppSec & Code Audit Stack',
    description: 'AST vulnerability scanning, contract review, and secret interception',
    serverIds: [
      'io.github.RitualDev-Lab/agentshield',
      'io.github.RitualDev-Lab/web-sec-auditor',
      'io.github.RitualDev-Lab/fineprint',
    ],
  },
];

function escapeXmlSafe(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export function extractComparisonRow(server: any) {
  const tokens =
    typeof server?.tokenFootprint === 'number'
      ? server.tokenFootprint
      : server?.tokenFootprint?.totalTokensEstimated || server?.capabilities?.tokenFootprint || 140;
  const compacted =
    typeof server?.compactedTokenFootprint === 'number'
      ? server.compactedTokenFootprint
      : Math.max(20, Math.round(tokens * 0.35));
  const stars =
    typeof server?.githubStars === 'number'
      ? server.githubStars
      : typeof server?.stars === 'number'
        ? server.stars
        : null;
  const lastCommit =
    typeof server?.lastCommit === 'string' && server.lastCommit
      ? server.lastCommit.slice(0, 10)
      : typeof server?.publishedAt === 'string' && server.publishedAt
        ? server.publishedAt.slice(0, 10)
        : 'Verified';

  return {
    id: String(server?.id || ''),
    title: String(server?.title || server?.name || server?.id || 'MCP Server'),
    trustScore: typeof server?.trustScore === 'number' ? server.trustScore : 8.0,
    riskTier: String(server?.riskTier || 'Low'),
    sandboxScore: typeof server?.sandboxScore === 'number' ? server.sandboxScore : 8.5,
    sandboxTier: String(server?.sandboxTier || 'Safe-for-Agents'),
    tokenFootprint: tokens,
    compactedTokenFootprint: compacted,
    runtime: String(server?.runtime || 'npx'),
    transportType: String(server?.transportType || 'stdio'),
    envCount: Array.isArray(server?.envVars) ? server.envVars.length : 0,
    envNames: Array.isArray(server?.envVars) ? server.envVars.map((e: any) => e.name) : [],
    starsDisplay:
      stars !== null
        ? `★ ${stars.toLocaleString()}`
        : `${Number(server?.estimatedInstalls || 0).toLocaleString()} est. installs`,
    lastCommit,
  };
}

export function buildStackArchitectureSvg(stackName: string, servers: any[]): string {
  const safeName = escapeXmlSafe(stackName || 'Custom Agent Stack');
  const shown = servers.slice(0, 6);
  const rowHeight = 52;
  const height = Math.max(190, 72 + shown.length * rowHeight);
  const width = 680;

  const nodes = shown
    .map((s, idx) => {
      const row = extractComparisonRow(s);
      const y = 52 + idx * rowHeight;
      const lineY = y + 18;
      const titleShort = escapeXmlSafe(
        row.title.length > 26 ? `${row.title.slice(0, 24)}…` : row.title,
      );
      const meta = escapeXmlSafe(
        `${row.runtime} • ${row.transportType} • ${row.sandboxTier} (${row.sandboxScore}) • ~${row.tokenFootprint} tok`,
      );
      const stroke =
        row.sandboxTier === 'Zero-Leak Verified'
          ? '#10b981'
          : row.sandboxTier === 'Safe-for-Agents'
            ? '#38bdf8'
            : '#f59e0b';
      return `
  <path d="M 358 ${Math.round(height / 2)} C 392 ${Math.round(height / 2)}, 392 ${lineY}, 424 ${lineY}" fill="none" stroke="${stroke}" stroke-width="1.8" stroke-opacity="0.7"/>
  <rect x="424" y="${y}" width="236" height="38" rx="8" fill="#0f172a" stroke="${stroke}" stroke-width="1.4"/>
  <text x="434" y="${y + 16}" fill="#f8fafc" font-size="11" font-weight="700" font-family="ui-monospace,monospace">${titleShort}</text>
  <text x="434" y="${y + 30}" fill="#94a3b8" font-size="9.5" font-family="ui-monospace,monospace">${meta}</text>`;
    })
    .join('\n');

  const midY = Math.round(height / 2);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" class="w-full h-auto rounded-xl bg-[#070b14] border border-slate-800" role="img" aria-label="Architecture diagram for ${safeName}">
  <text x="20" y="28" fill="#34d399" font-size="12" font-weight="700" font-family="system-ui,sans-serif">🏗️ ${safeName}</text>
  <rect x="20" y="${midY - 24}" width="136" height="48" rx="10" fill="#1e1b4b" stroke="#818cf8" stroke-width="1.5"/>
  <text x="88" y="${midY - 3}" text-anchor="middle" fill="#e0e7ff" font-size="11" font-weight="700" font-family="system-ui,sans-serif">IDE / Agent Host</text>
  <text x="88" y="${midY + 13}" text-anchor="middle" fill="#a5b4fc" font-size="9.5" font-family="ui-monospace,monospace">Claude • Cursor • Zed</text>
  <line x1="156" y1="${midY}" x2="206" y2="${midY}" stroke="#818cf8" stroke-width="2"/>
  <rect x="206" y="${midY - 26}" width="152" height="52" rx="10" fill="#064e3b" stroke="#10b981" stroke-width="1.5"/>
  <text x="282" y="${midY - 4}" text-anchor="middle" fill="#ecfdf5" font-size="11" font-weight="700" font-family="system-ui,sans-serif">SkillPrism + Sandbox</text>
  <text x="282" y="${midY + 13}" text-anchor="middle" fill="#6ee7b7" font-size="9.5" font-family="ui-monospace,monospace">~65% Token Compaction</text>
  ${nodes}
</svg>`;
}

export function buildStackMermaidMarkdown(
  stackName: string,
  servers: any[],
  shareUrl: string,
): string {
  const safeTitle = stackName || 'Custom Agent Stack';
  const mermaidLines = [
    '```mermaid',
    'flowchart LR',
    '  Host["IDE / AI Agent (Claude / Cursor / Windsurf / Zed)"] --> Router["SkillPrism Context Compaction & Sandbox Gate"]',
  ];

  const rows: string[] = [];
  servers.forEach((s, idx) => {
    const row = extractComparisonRow(s);
    const nodeId = `MCP${idx + 1}`;
    const label = `${row.title.replace(/"/g, "'")} (${row.runtime} | ${row.sandboxTier})`;
    mermaidLines.push(`  Router --> ${nodeId}["${label}"]`);
    rows.push(
      `| ${row.title} | ${row.trustScore}/10 | ${row.sandboxTier} (${row.sandboxScore}) | ~${row.tokenFootprint} (${row.compactedTokenFootprint} SkillPrism) | \`${row.runtime}\` / \`${row.transportType}\` |`,
    );
  });
  mermaidLines.push('```');

  return [
    `### 🏗️ ${safeTitle}`,
    '',
    mermaidLines.join('\n'),
    '',
    '| MCP Server | Trust | Sandbox Tier | Context Overhead | Runtime / Transport |',
    '| :--- | :---: | :--- | :---: | :---: |',
    ...rows,
    '',
    `> 🔗 Shareable Blueprint: [${shareUrl}](${shareUrl})`,
  ].join('\n');
}
