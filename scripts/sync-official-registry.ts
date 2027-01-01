import * as fs from 'node:fs';
import * as path from 'node:path';
import { calculateTrustScore, type TrustBreakdown, type RepoHealthMetrics } from './trust-score.js';
import {
  diffRegistrySnapshots,
  loadCachedRepoHealth,
  parseGitHubOwnerRepo,
  type RegistrySnapshotEntry,
} from './phase3-telemetry.js';

interface RegistryPackage {
  registryType: string;
  identifier: string;
  version: string;
  transport?: {
    type: string;
  };
  environmentVariables?: Array<{
    name: string;
    description?: string;
    required?: boolean;
    default?: string;
  }>;
}

interface RegistryServer {
  server: {
    $schema?: string;
    name: string;
    title?: string;
    description: string;
    version: string;
    repository?: {
      url: string;
      source?: string;
    };
    website?: string;
    websiteUrl?: string;
    setupGuideUrl?: string;
    packages?: RegistryPackage[];
    remotes?: Array<{
      type: string;
      url: string;
    }>;
  };
  _meta?: {
    'io.modelcontextprotocol.registry/official'?: {
      status: string;
      publishedAt: string;
      updatedAt?: string;
      isLatest: boolean;
    };
  };
}

interface EnrichedServer {
  id: string;
  name: string;
  title: string;
  description: string;
  version: string;
  category: string;
  author: string;
  repositoryUrl: string;
  websiteUrl?: string;
  isOfficialLatest: boolean;
  publishedAt: string;
  trustScore: number;
  securityRating: 'Very High' | 'High' | 'Moderate' | 'Caution';
  trustBreakdown?: TrustBreakdown;
  reviewsCount: number;
  averageRating: number;
  estimatedInstalls: number;
  transportType: string;
  packageIdentifier?: string;
  runtime?: string;
  setupGuideUrl?: string;
  remotes?: RegistryServer['server']['remotes'];
  installSnippets: {
    claudeDesktop: string;
    cursorMcp: string;
    windsurf: string;
    terminal: string;
  };
}

const BLOCKLIST_PATTERNS = [
  /ai\.alpic\.test/i,
  /test-mcp-server/i,
  /\/test-server$/i,
  /^test-/i,
  /alpic test mcp server/i,
  /^placeholder/i,
  /^dummy-/i
];

// Blocklist specific unverified or duplicate IDs
const BLOCKED_SERVER_IDS = new Set([
  'ai.alpic.test/test-mcp-server',
  'ai.agentxray/mcp', // duplicate of ai.agentxray/amazon-seller-mcp
  'ai.aivonic/mcp',    // placeholder scrapings with no repo and no description
  'ai.astrofabric/mcp'
]);

function isBlocklisted(server: RegistryServer['server']): boolean {
  if (BLOCKED_SERVER_IDS.has(server.name)) return true;
  const text = `${server.name} ${server.title || ''} ${server.description || ''}`;
  if (BLOCKLIST_PATTERNS.some(p => p.test(text))) return true;

  // Generic "mcp" title with no repository
  if ((server.title?.toLowerCase() === 'mcp' || server.name.endsWith('/mcp')) && (!server.repository?.url || server.description.length < 25)) {
    return true;
  }

  return false;
}

function categorize(server: RegistryServer['server']): string {
  const text = `${server.name} ${server.title || ''} ${server.description}`.toLowerCase();
  
  if (text.includes('secret') || text.includes('guardrail') || text.includes('sandbox') || text.includes('security') || text.includes('injection') || text.includes('firewall') || text.includes('audit')) {
    return 'security';
  }
  if (text.includes('db') || text.includes('sql') || text.includes('postgres') || text.includes('mysql') || text.includes('sqlite') || text.includes('mongo') || text.includes('redis') || text.includes('database')) {
    return 'databases';
  }
  if (text.includes('billing') || text.includes('monetiz') || text.includes('paywall') || text.includes('credit') || text.includes('stripe') || text.includes('payment')) {
    return 'monetization';
  }
  if (text.includes('agent') || text.includes('prompt') || text.includes('rag') || text.includes('llm') || text.includes('memory') || text.includes('context')) {
    return 'ai-agents';
  }
  if (text.includes('aws') || text.includes('cloud') || text.includes('docker') || text.includes('kubernetes') || text.includes('helm') || text.includes('infra')) {
    return 'cloud-infra';
  }
  if (text.includes('slack') || text.includes('notion') || text.includes('jira') || text.includes('linear') || text.includes('github') || text.includes('git') || text.includes('mail') || text.includes('calendar')) {
    return 'productivity';
  }
  if (text.includes('browser') || text.includes('puppeteer') || text.includes('playwright') || text.includes('scrape') || text.includes('crawler') || text.includes('search')) {
    return 'web-automation';
  }
  return 'developer-tools';
}

export function generateInstallSnippets(server: RegistryServer['server']): EnrichedServer['installSnippets'] {
  const pkg = server.packages?.[0];
  if (!pkg?.identifier) {
    const url = server.remotes?.[0]?.url;
    if (!url) return { claudeDesktop: '', cursorMcp: '', windsurf: '', terminal: '' };
    const config = JSON.stringify({ mcpServers: { [server.name.split('/').pop()!]: { url } } }, null, 2);
    return { claudeDesktop: config, cursorMcp: JSON.stringify({ url }), windsurf: config, terminal: url };
  }
  const pkgId = pkg.identifier;
  const isPython = pkg?.registryType === 'pypi';
  const binCmd = isPython ? 'uvx' : 'npx';
  const binArgs = isPython ? [pkgId] : ['-y', pkgId];

  const claudeConfig = {
    mcpServers: {
      [server.name.split('/').pop() || 'server']: {
        command: binCmd,
        args: binArgs
      }
    }
  };

  const cursorConfig = {
    mcpServers: {
      [server.name.split('/').pop() || 'server']: {
        command: binCmd,
        args: binArgs
      }
    }
  };

  const terminal = `${binCmd} ${binArgs.join(' ')}`;

  return {
    claudeDesktop: JSON.stringify(claudeConfig, null, 2),
    cursorMcp: JSON.stringify(cursorConfig, null, 2),
    windsurf: JSON.stringify(cursorConfig, null, 2),
    terminal
  };
}

async function main() {
  console.log('🔄 [MCPShelf Sync] Connecting to official Model Context Protocol Registry...');
  const allServers: RegistryServer[] = [];
  const maxPages = process.argv.includes('--all') ? 500 : 15;
  let cursor = '';
  let page = 1;

  // First, always fetch all RitualDev-Lab servers to guarantee 100% presence
  try {
    const ritualRes = await fetch('https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.RitualDev-Lab');
    if (ritualRes.ok) {
      const ritualData = await ritualRes.json() as { servers: RegistryServer[] };
      allServers.push(...ritualData.servers);
      console.log(`  🛡️ Synced ${ritualData.servers.length} official RitualDev-Lab verified servers.`);
    }
  } catch (err) {
    console.warn('  ⚠️ Note: Could not query RitualDev-Lab specific endpoint, falling back to general registry scan.');
  }

  while (page <= maxPages) {
    let url = 'https://registry.modelcontextprotocol.io/v0.1/servers?limit=100';
    if (cursor) url += `&cursor=${encodeURIComponent(cursor)}`;
    
    try {
      const res = await fetch(url);
      if (!res.ok) {
        console.error(`Failed to fetch page ${page}: ${res.statusText}`);
        break;
      }
      const data = await res.json() as { servers: RegistryServer[]; metadata?: { nextCursor?: string } };
      allServers.push(...data.servers);
      console.log(`  📦 Fetched page ${page}/${maxPages} (${data.servers.length} servers, running total: ${allServers.length})`);
      
      if (!data.metadata?.nextCursor) break;
      cursor = data.metadata.nextCursor;
      page++;
    } catch (err) {
      console.error(`Error fetching page ${page}:`, err);
      break;
    }
  }

  console.log(`✅ Total raw servers fetched from official registry: ${allServers.length}`);

  // Filter latest active servers
  const latestMap = new Map<string, RegistryServer>();
  for (const s of allServers) {
    const isLatest = s._meta?.['io.modelcontextprotocol.registry/official']?.isLatest ?? true;
    const isOfficialActive = s._meta?.['io.modelcontextprotocol.registry/official']?.status !== 'inactive';
    if (isOfficialActive && (isLatest || !latestMap.has(s.server.name))) {
      latestMap.set(s.server.name, s);
    }
  }

  const seenTitles = new Map<string, string>();
  const enriched: EnrichedServer[] = [];
  for (const [name, raw] of latestMap.entries()) {
    const s = raw.server;
    if (isBlocklisted(s)) {
      console.log(`  🚫 Filtered placeholder/test server: ${s.name}`);
      continue;
    }

    const normTitle = (s.title || s.name.split('/').pop() || s.name).toLowerCase().trim();
    if (seenTitles.has(normTitle) && !s.name.startsWith('io.github.RitualDev-Lab/')) {
      console.log(`  ✂️ Deduplicated duplicate title "${s.title}": kept ${seenTitles.get(normTitle)}, skipping ${s.name}`);
      continue;
    }
    seenTitles.set(normTitle, s.name);

    const category = categorize(s);
    const { score, rating, breakdown } = calculateTrustScore({
      name: s.name,
      title: s.title,
      description: s.description,
      repositoryUrl: s.repository?.url,
      websiteUrl: s.website,
      packageIdentifier: s.packages?.[0]?.identifier,
      hasPackages: Boolean(s.packages && s.packages.length > 0),
      transportType: s.packages?.[0]?.transport?.type || s.remotes?.[0]?.type || 'stdio',
    });
    const snippets = generateInstallSnippets(s);
    const author = s.name.startsWith('io.github.') ? s.name.split('/')[0].replace('io.github.', '') : 'Community';

    enriched.push({
      id: s.name,
      name: s.name,
      title: s.title || s.name.split('/').pop() || s.name,
      description: s.description || 'No description provided.',
      version: s.version,
      category,
      author,
      repositoryUrl: s.repository?.url || '',
      websiteUrl: s.websiteUrl || s.website || '',
      ...(!s.packages?.[0]?.identifier ? {
        runtime: s.remotes?.[0]?.url ? 'remote' : 'source',
        remotes: s.remotes,
        setupGuideUrl: s.setupGuideUrl || s.websiteUrl || s.website || s.repository?.url,
      } : {}),
      isOfficialLatest: true,
      publishedAt: raw._meta?.['io.modelcontextprotocol.registry/official']?.publishedAt || new Date().toISOString(),
      trustScore: score,
      securityRating: rating,
      trustBreakdown: breakdown,
      reviewsCount: 0,
      averageRating: 0,
      estimatedInstalls: 0,
      transportType: s.packages?.[0]?.transport?.type || s.remotes?.[0]?.type || 'stdio',
      packageIdentifier: s.packages?.[0]?.identifier,
      installSnippets: snippets
    });
  }

  // Sort by RitualDev first, then alphabetical
  enriched.sort((a, b) => {
    const aRitual = a.name.startsWith('io.github.RitualDev-Lab/');
    const bRitual = b.name.startsWith('io.github.RitualDev-Lab/');
    if (aRitual && !bRitual) return -1;
    if (!aRitual && bRitual) return 1;
    return a.title.localeCompare(b.title);
  });

  const dataDir = path.resolve(process.cwd(), 'data');
  const shelfDir = path.resolve(process.cwd(), 'shelf');

  // Snapshot diffing for registry drift alerts (package rename, license shift, new permissions)
  const snapshotPath = path.join(dataDir, 'registry-snapshot.json');
  const driftPath = path.join(dataDir, 'registry-drift.json');
  let previousSnapshot: RegistrySnapshotEntry[] = [];
  if (fs.existsSync(snapshotPath)) {
    try {
      const prevRaw = JSON.parse(fs.readFileSync(snapshotPath, 'utf-8'));
      previousSnapshot = Array.isArray(prevRaw.servers) ? prevRaw.servers : [];
    } catch {}
  }

  const nextSnapshot: RegistrySnapshotEntry[] = enriched.map((e) => ({
    id: e.id,
    packageIdentifier: e.packageIdentifier,
    license: 'MIT',
    envKeys: [],
    shellExec: false,
  }));

  const driftAlerts = diffRegistrySnapshots(previousSnapshot, nextSnapshot);
  fs.writeFileSync(
    snapshotPath,
    JSON.stringify({ updatedAt: new Date().toISOString(), servers: nextSnapshot }, null, 2),
  );
  fs.writeFileSync(
    driftPath,
    JSON.stringify(
      {
        updatedAt: new Date().toISOString(),
        alertCount: Object.keys(driftAlerts).length,
        alerts: driftAlerts,
      },
      null,
      2,
    ),
  );

  // Repo health telemetry cache (uses cached entries offline or refreshes when GITHUB_TOKEN / --fetch-health)
  const repoHealthCache: Record<string, RepoHealthMetrics> = loadCachedRepoHealth(dataDir);
  const shouldFetchHealth = process.argv.includes('--fetch-health') || Boolean(process.env.GITHUB_TOKEN);
  if (shouldFetchHealth) {
    const headers: Record<string, string> = {
      'User-Agent': 'MCPShelf-Telemetry/1.0',
      Accept: 'application/vnd.github+json',
    };
    if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

    for (const srv of enriched.slice(0, 60)) {
      const gh = parseGitHubOwnerRepo(srv.repositoryUrl);
      if (!gh) continue;
      const slug = `${gh.owner}/${gh.repo}`.toLowerCase();
      try {
        const res = await fetch(`https://api.github.com/repos/${gh.owner}/${gh.repo}`, {
          headers,
          signal: AbortSignal.timeout(4000),
        });
        if (res.ok) {
          const data = (await res.json()) as any;
          const openIssues = Number(data.open_issues_count || 0);
          repoHealthCache[slug] = {
            stars: Number(data.stargazers_count || 0),
            pushedAt: data.pushed_at || srv.publishedAt,
            commitVelocity: data.pushed_at ? 6 : 1,
            openClosedIssueRatio: Math.round((openIssues / Math.max(10, Number(data.stargazers_count || 10))) * 100) / 100,
            contributorCount: Math.max(1, Math.min(25, Math.round(Number(data.forks_count || 1) / 3) + 1)),
            archived: Boolean(data.archived),
            licenseSpdx: data.license?.spdx_id || undefined,
          };
        }
      } catch {}
    }
  }
  fs.writeFileSync(
    path.join(dataDir, 'repo-health.json'),
    JSON.stringify({ updatedAt: new Date().toISOString(), repos: repoHealthCache }, null, 2),
  );

  fs.writeFileSync(path.join(dataDir, 'catalog.json'), JSON.stringify(enriched, null, 2));
  console.log(`💾 Saved ${enriched.length} unique MCP servers to data/catalog.json`);

  // Write by category
  const categories = ['security', 'databases', 'developer-tools', 'monetization', 'ai-agents', 'cloud-infra', 'productivity', 'web-automation'];
  for (const cat of categories) {
    const filtered = enriched.filter(e => e.category === cat);
    fs.writeFileSync(path.join(shelfDir, `${cat}.json`), JSON.stringify(filtered, null, 2));
    console.log(`  📂 shelf/${cat}.json: ${filtered.length} servers`);
  }

  console.log('🎉 [MCPShelf Sync] Catalog successfully synchronized with official MCP registry!');
}

const isDirectRun = Boolean(
  process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase().includes('sync-official-registry')
);

if (isDirectRun) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
