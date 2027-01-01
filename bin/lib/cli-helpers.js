import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Read package version dynamically from package.json.
 */
export function getPackageVersion(pkgPath = path.join(__dirname, '..', '..', 'package.json')) {
  try {
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
      if (pkg?.version) return String(pkg.version);
    }
  } catch {
    // ignore read/parse error
  }
  return '0.0.0';
}

/**
 * Load base catalog merged with community drop-in manifests.
 */
export function loadCatalog(dataDir = path.join(__dirname, '..', '..', 'data')) {
  try {
    const catalogPath = path.join(dataDir, 'catalog.json');
    const catalog = fs.existsSync(catalogPath)
      ? JSON.parse(fs.readFileSync(catalogPath, 'utf-8'))
      : [];
    const communityDir = path.join(dataDir, 'community');
    if (fs.existsSync(communityDir)) {
      const files = fs.readdirSync(communityDir).filter((f) => f.endsWith('.json')).sort();
      for (const file of files) {
        try {
          const dropin = JSON.parse(fs.readFileSync(path.join(communityDir, file), 'utf-8'));
          const id = String(dropin.id || dropin.name || '').trim();
          if (!id || !dropin.title) continue;
          const exists = catalog.some((s) => String(s.id || '').toLowerCase() === id.toLowerCase());
          if (!exists) {
            const remotes = dropin.remotes ?? dropin.serverJson?.remotes;
            const remoteOnly = Array.isArray(remotes) && remotes.length > 0 &&
              !dropin.packageIdentifier && !dropin.serverJson?.packages?.length && !dropin.installCommand;
            const sourceOnly = !remoteOnly && !dropin.packageIdentifier && !dropin.serverJson?.packages?.[0]?.identifier &&
              !dropin.installCommand && !dropin.installSnippets?.terminal;
            catalog.push({
              ...(sourceOnly ? { runtime: 'source', setupGuideUrl: dropin.setupGuideUrl || dropin.websiteUrl ||
                dropin.serverJson?.websiteUrl || dropin.repositoryUrl || dropin.serverJson?.repository?.url } : {}),
              ...(remoteOnly ? { runtime: 'remote', remotes } : {}),
              id,
              name: id,
              title: dropin.title,
              description: dropin.description || '',
              category: dropin.category || 'developer-tools',
              author: dropin.author || 'Community',
              repositoryUrl: dropin.repositoryUrl || '',
              trustScore: typeof dropin.trustScore === 'number' ? dropin.trustScore : 7.5,
              installSnippets: dropin.installSnippets || (dropin.installCommand ? { terminal: dropin.installCommand } : {}),
            });
          }
        } catch {
          // ignore malformed dropin
        }
      }
    }
    return catalog;
  } catch {
    return [];
  }
}

/**
 * Convert a server ID into the canonical website slug.
 */
export function slugifyServerId(id) {
  return String(id || '').replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase();
}

export function getServerPageUrl(server) {
  return `https://mcp.ritualdev.in/servers/${slugifyServerId(server.id)}.html`;
}

export function getCollectionShareUrl(servers) {
  const slugs = servers.map((s) => slugifyServerId(s.id)).filter(Boolean);
  return `https://mcp.ritualdev.in/#collection=${slugs.join(',')}`;
}

export function getInstallCta(server) {
  if (server.runtime === 'source') return server.setupGuideUrl || server.repositoryUrl || 'Manual setup required';
  return `npx -y @ritualdev-lab/mcpshelf install ${slugifyServerId(server.id)}`;
}

export function getRecommendationLabel(trustScore) {
  const score = Number(trustScore) || 0;
  if (score >= 8.0) return 'VERIFIED SAFE';
  if (score >= 6.0) return 'REVIEW PERMISSIONS';
  return 'UNVERIFIED / CAUTION';
}

/**
 * Resolve a server by exact ID, URL slug, short suffix, package identifier, or title substring.
 */
export function findServer(catalog, query) {
  const needle = String(query || '').trim().toLowerCase();
  if (!needle) return undefined;
  return (
    catalog.find((s) => String(s.id || '').toLowerCase() === needle) ||
    catalog.find((s) => slugifyServerId(s.id) === needle) ||
    catalog.find((s) => String(s.id || '').toLowerCase().endsWith(`/${needle}`)) ||
    catalog.find((s) => String(s.packageIdentifier || '').toLowerCase() === needle) ||
    catalog.find((s) => String(s.id || '').toLowerCase().includes(needle)) ||
    catalog.find((s) => String(s.title || '').toLowerCase().includes(needle))
  );
}

function escapeMarkdownCell(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ')
    .trim();
}

function normalizeServerSummary(s) {
  const slug = slugifyServerId(s.id);
  const tb = s.trustBreakdown || {};
  const trustScore = typeof s.trustScore === 'number' ? s.trustScore : 0;
  return {
    id: s.id,
    slug,
    title: s.title || s.name || s.id,
    category: s.category || 'developer-tools',
    trustScore,
    securityRating: s.securityRating || 'Unrated',
    recommendation: getRecommendationLabel(trustScore),
    trustBreakdown: {
      codeProvenance: tb.codeProvenance ?? 2.0,
      packageVerification: tb.packageVerification ?? 1.5,
      permissionSandboxing: tb.permissionSandboxing ?? 1.5,
      documentationCompliance: tb.documentationCompliance ?? 1.0,
      securityAudit: tb.securityAudit ?? 2.0,
    },
    transportType: s.transportType || 'stdio',
    packageIdentifier: s.packageIdentifier || 'None',
    repositoryUrl: s.repositoryUrl || '',
    serverUrl: getServerPageUrl(s),
    installCommand: s.installSnippets?.terminal || (s.packageIdentifier ? `npx -y ${s.packageIdentifier}` : getInstallCta(s)),
    cliInstallCommand: getInstallCta(s),
  };
}

/**
 * Build structured comparison payload + copy-pasteable GFM Markdown table.
 */
export function buildComparisonReport(servers) {
  const normalized = servers.map(normalizeServerSummary);
  const topPick = [...normalized].sort((a, b) => b.trustScore - a.trustScore)[0];
  const shareUrl = getCollectionShareUrl(servers);
  const nextStep = getInstallCta(topPick);

  const headerCols = normalized.map((s) => `[**${escapeMarkdownCell(s.title)}**](${s.serverUrl})`);
  const dividerCols = normalized.map(() => ':---:');
  const row = (label, fn) => `| **${label}** | ${normalized.map((s) => escapeMarkdownCell(fn(s))).join(' | ')} |`;

  const lines = [
    '### ⚡ MCPShelf Trust Score Comparison',
    '',
    `| Metric | ${headerCols.join(' | ')} |`,
    `| :--- | ${dividerCols.join(' | ')} |`,
    row('Identifier', (s) => `\`${s.id}\``),
    row('Trust Score', (s) => `**${s.trustScore}/10** (${s.securityRating})`),
    row('Code Provenance', (s) => `${s.trustBreakdown.codeProvenance} / 2.5`),
    row('Package Verification', (s) => `${s.trustBreakdown.packageVerification} / 2.0`),
    row('Permission Sandboxing', (s) => `${s.trustBreakdown.permissionSandboxing} / 2.0`),
    row('Docs & Schema', (s) => `${s.trustBreakdown.documentationCompliance} / 1.5`),
    row('Security Audit', (s) => `${s.trustBreakdown.securityAudit} / 2.0`),
    row('Category', (s) => s.category),
    row('Transport / Package', (s) => `\`${s.transportType}\` · \`${s.packageIdentifier}\``),
    row('Recommendation', (s) => s.recommendation),
    row('Install CLI', (s) => `\`${s.cliInstallCommand}\``),
    '',
    `🔗 **Shareable Comparison:** ${shareUrl}`,
    '⚡ **Next Step (Install Top Pick):**',
    '```bash',
    nextStep,
    '```',
  ];

  return {
    servers: normalized,
    topPick: topPick.id,
    shareUrl,
    nextStep,
    markdown: lines.join('\n'),
  };
}

/**
 * Build copy-pasteable GFM Markdown report for `audit`.
 */
export function buildAuditReport(server) {
  const s = normalizeServerSummary(server);
  const lines = [
    `### 🛡️ MCPShelf Security Audit: ${escapeMarkdownCell(s.title)}`,
    '',
    '| Audit Factor | Score |',
    '| :--- | :---: |',
    `| **Overall Trust Score** | **${s.trustScore}/10** (${escapeMarkdownCell(s.securityRating)}) |`,
    `| **Code Provenance** | ${s.trustBreakdown.codeProvenance} / 2.5 |`,
    `| **Package Verification** | ${s.trustBreakdown.packageVerification} / 2.0 |`,
    `| **Permission Sandboxing** | ${s.trustBreakdown.permissionSandboxing} / 2.0 |`,
    `| **Docs & Schema** | ${s.trustBreakdown.documentationCompliance} / 1.5 |`,
    `| **Automated Security Scan** | ${s.trustBreakdown.securityAudit} / 2.0 |`,
    `| **Transport / Package** | \`${escapeMarkdownCell(s.transportType)}\` · \`${escapeMarkdownCell(s.packageIdentifier)}\` |`,
    `| **Recommendation** | **${s.recommendation}** |`,
    '',
    `🔗 **Server Audit Page:** ${s.serverUrl}`,
    `⚡ **Next Step:** \`${s.cliInstallCommand}\``,
  ];

  return {
    ...s,
    shareUrl: s.serverUrl,
    nextStep: s.cliInstallCommand,
    markdown: lines.join('\n'),
  };
}

/**
 * Build copy-pasteable GFM Markdown report + collection link for `search`.
 */
export function buildSearchReport(query, matches) {
  const shown = matches.slice(0, 10);
  const normalized = shown.map(normalizeServerSummary);
  const shareUrl = shown.length > 0 ? getCollectionShareUrl(shown) : 'https://mcp.ritualdev.in';
  const nextStep = normalized.length > 0 ? normalized[0].cliInstallCommand : null;

  const lines = [
    `### 🔍 MCPShelf Search Results for "${escapeMarkdownCell(query)}" (${matches.length} matched)`,
    '',
  ];

  if (normalized.length === 0) {
    lines.push('_No matching MCP servers found._');
  } else {
    lines.push('| Server | Trust Score | Category | Install |');
    lines.push('| :--- | :---: | :--- | :--- |');
    for (const s of normalized) {
      lines.push(
        `| [**${escapeMarkdownCell(s.title)}**](${s.serverUrl}) (\`${escapeMarkdownCell(s.id)}\`) | **${s.trustScore}/10** | ${escapeMarkdownCell(s.category)} | \`${escapeMarkdownCell(s.cliInstallCommand)}\` |`,
      );
    }
    lines.push('');
    lines.push(`🔗 **Shareable Collection:** ${shareUrl}`);
    if (nextStep) {
      lines.push(`⚡ **Next Step (Install Top Match):** \`${nextStep}\``);
    }
  }

  return {
    query,
    count: normalized.length,
    totalMatched: matches.length,
    shareUrl,
    nextStep,
    results: normalized,
    markdown: lines.join('\n'),
  };
}
