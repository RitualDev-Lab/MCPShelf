import { scanSecurityRisks, estimateCompactedTokens } from './security-scanner.js';
import { BUILTIN_BLUEPRINTS } from './phase2-helpers.js';
import { calculateMaintenanceGrade } from './trust-score.js';
import {
  buildBrokenServerFlagUrl,
  loadCachedRepoHealth,
  loadRegistryDriftAlerts,
  parseGitHubOwnerRepo,
} from './phase3-telemetry.js';
import { synthesizeCapabilitiesForServer } from './introspect-server.js';
import { publishRegistryAndSync } from './sync-to-devshelf.js';
import { generateAllBadges } from './generate-badges.js';
import { CURATED_MCP_STACK_PRESETS } from './stack-card.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateDigestFiles } from './generate-digest.js';
import { writeMcpOutboundTrackerFile } from './analytics.js';
import { loadMergedCatalog } from './community-dropins.js';
import { filterActiveBoosts } from './boost-expiry.js';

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
  reviewsCount: number;
  averageRating: number;
  estimatedInstalls: number;
  transportType: string;
  packageIdentifier?: string;
  runtime?: 'npx' | 'uvx' | 'docker' | 'python' | 'binary' | 'remote' | 'source';
  envVars?: Array<{ name: string; required: boolean; description?: string }>;
  safetyFlags?: any;
  safetyBadges?: string[];
  riskTier?: 'Low' | 'Moderate' | 'Elevated' | 'High';
  sandboxScore?: number;
  sandboxTier?: 'Zero-Leak Verified' | 'Safe-for-Agents' | 'Sandbox Caution';
  sandboxChecks?: any;
  tokenFootprint?: any;
  compactedTokenFootprint?: number;
  maintenanceGrade?: string;
  busFactorScore?: number;
  commitVelocity?: number;
  openClosedIssueRatio?: number;
  contributorCount?: number;
  githubStars?: number | null;
  stars?: number | null;
  pushedAt?: string;
  lastCommit?: string;
  driftAlerts?: any[];
  capabilities?: any;
  installSnippets: {
    claudeDesktop: string;
    cursorMcp: string;
    windsurf: string;
    terminal: string;
  };
}

interface BoostInfo {
  serverId: string;
  tier: string;
  badge: string;
  customCallout: string;
  startedAt: string;
  expiresAt: string;
  verifiedStatus: string;
}

interface Category {
  id: string;
  name: string;
  icon: string;
  description: string;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function getCapabilities(server: any): Array<{ icon: string; label: string }> {
  const caps: Array<{ icon: string; label: string }> = [];
  const text = `${server.title || ''} ${server.description || ''} ${server.category || ''} ${server.id || ''}`.toLowerCase();

  if (text.includes('database') || text.includes('sql') || text.includes('storage') || text.includes('postgres') || text.includes('mongo') || text.includes('sqlite') || text.includes('redis') || text.includes('db') || server.category === 'databases') {
    caps.push({ icon: '🗄️', label: 'Database' });
  }
  if (text.includes('file') || text.includes('filesystem') || text.includes('dir') || text.includes('ast') || text.includes('code') || text.includes('git') || text.includes('repo')) {
    caps.push({ icon: '📁', label: 'Filesystem' });
  }
  if (text.includes('web') || text.includes('http') || text.includes('browser') || text.includes('scrape') || text.includes('api') || text.includes('network') || text.includes('fetch') || text.includes('url') || server.category === 'web-automation') {
    caps.push({ icon: '🌐', label: 'Network' });
  }
  if (text.includes('exec') || text.includes('process') || text.includes('terminal') || text.includes('shell') || text.includes('command') || text.includes('docker') || text.includes('cli')) {
    caps.push({ icon: '⚙️', label: 'Process' });
  }
  if (server.trustScore >= 9.0) {
    caps.push({ icon: '🔒', label: 'Sandboxed' });
  }
  return caps;
}

export function resolveTokenFootprint(server: any, fallback = 140): number {
  if (!server) return fallback;
  const direct = server.tokenFootprint;
  if (typeof direct === 'number' && Number.isFinite(direct)) {
    return direct;
  }
  if (direct && typeof direct.totalTokensEstimated === 'number' && Number.isFinite(direct.totalTokensEstimated)) {
    return direct.totalTokensEstimated;
  }
  const nested = server.capabilities?.tokenFootprint;
  if (typeof nested === 'number' && Number.isFinite(nested)) {
    return nested;
  }
  if (nested && typeof nested.totalTokensEstimated === 'number' && Number.isFinite(nested.totalTokensEstimated)) {
    return nested.totalTokensEstimated;
  }
  return fallback;
}

function slugify(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase();
}

async function main() {
  console.log('🏗️ [MCPShelf SSG] Building static web platform for mcp.ritualdev.in...');

  const dataDir = path.resolve(process.cwd(), 'data');
  const siteDir = path.resolve(process.cwd(), 'site');
  const serversDir = path.join(siteDir, 'servers');

  if (!fs.existsSync(serversDir)) {
    fs.mkdirSync(serversDir, { recursive: true });
  }

  // Load catalog (including 5-line community drop-ins), categories, sponsors
  const catalog: EnrichedServer[] = loadMergedCatalog<EnrichedServer>(dataDir);
  const categories: Category[] = JSON.parse(fs.readFileSync(path.join(dataDir, 'categories.json'), 'utf-8'));
  const sponsorsData = JSON.parse(fs.readFileSync(path.join(dataDir, 'sponsors.json'), 'utf-8'));
  // Phase 5: expired boosts never render (homepage, catalog, sponsors.json).
  const activeBoosts: BoostInfo[] = filterActiveBoosts(sponsorsData.activeBoosts || []);

  // Write CNAME
  fs.writeFileSync(path.join(siteDir, 'CNAME'), 'mcp.ritualdev.in\n');
  console.log('  🌐 Wrote site/CNAME (mcp.ritualdev.in)');

  // Write site/data.json
  const boostMap = new Map<string, BoostInfo>();
  for (const b of activeBoosts) {
    boostMap.set(b.serverId, b);
  }

  const repoHealthCache = loadCachedRepoHealth(dataDir);
  const driftAlertsMap = loadRegistryDriftAlerts(dataDir);

  const enrichedCatalog = catalog.map(s => {
    const sec = scanSecurityRisks(s);
    const isRemoteOnlyServer = Boolean(
      Array.isArray((s as any).remotes) &&
        (s as any).remotes.length > 0 &&
        ((s as any).runtime === 'remote' || !((s as any).packages?.length > 0)),
    );
    const caps = (s as any).capabilities && (s as any).capabilities.tools?.length > 0
      ? (s as any).capabilities
      : isRemoteOnlyServer
        ? { tools: [], prompts: [], resources: [], tokenFootprint: 140 }
        : synthesizeCapabilitiesForServer(s);

    const tokenFootprint = resolveTokenFootprint({ ...s, capabilities: caps }, caps.tokenFootprint || 140);
    const compactedTokenFootprint = estimateCompactedTokens(tokenFootprint);
    const gh = parseGitHubOwnerRepo(s.repositoryUrl);
    const repoKey = gh ? `${gh.owner}/${gh.repo}`.toLowerCase() : '';
    const cachedHealth = repoKey ? repoHealthCache[repoKey] : undefined;
    const telemetry = calculateMaintenanceGrade(cachedHealth, {
      fallbackDate: s.publishedAt,
      isFirstParty: s.name?.startsWith('io.github.RitualDev-Lab/'),
      hasRepo: Boolean(s.repositoryUrl),
    });
    const driftAlerts = driftAlertsMap[s.id] || [];

    return {
      ...s,
      runtime: sec.runtime,
      transportType: sec.transportType,
      envVars: sec.envVars,
      safetyFlags: sec.safetyFlags,
      safetyBadges: sec.safetyBadges,
      riskTier: sec.riskTier,
      sandboxScore: sec.sandboxScore,
      sandboxTier: sec.sandboxTier,
      sandboxChecks: sec.sandboxChecks,
      capabilities: caps,
      tokenFootprint,
      compactedTokenFootprint,
      maintenanceGrade: telemetry.maintenanceGrade,
      busFactorScore: telemetry.busFactorScore,
      commitVelocity: telemetry.commitVelocity,
      openClosedIssueRatio: telemetry.openClosedIssueRatio,
      contributorCount: telemetry.contributorCount,
      githubStars: telemetry.stars,
      stars: telemetry.stars,
      pushedAt: telemetry.pushedAt,
      lastCommit: telemetry.pushedAt,
      driftAlerts,
      boost: boostMap.get(s.id) || null
    };
  });

  fs.writeFileSync(path.join(siteDir, 'data.json'), JSON.stringify(enrichedCatalog));
  console.log(`  💾 Wrote site/data.json (${enrichedCatalog.length} servers)`);

  // Build Homepage (index.html)
  const indexHtml = generateIndexHtml(enrichedCatalog, categories, activeBoosts);
  fs.writeFileSync(path.join(siteDir, 'index.html'), indexHtml);
  console.log('  📄 Built site/index.html');

  // Write static api/v1/sponsors.json for boost.html zero-cloud display
  const apiV1Dir = path.join(siteDir, 'api', 'v1');
  fs.mkdirSync(apiV1Dir, { recursive: true });
  fs.writeFileSync(
    path.join(apiV1Dir, 'sponsors.json'),
    JSON.stringify({ boostTiers: sponsorsData.boostTiers, activeBoosts }, null, 2)
  );
  console.log('  💳 Wrote site/api/v1/sponsors.json');

  // Build Boost Page (boost.html)
  const boostHtml = generateBoostHtml(categories, sponsorsData.boostTiers);
  fs.writeFileSync(path.join(siteDir, 'boost.html'), boostHtml);
  console.log('  🚀 Built site/boost.html');

  // Build Submit Page (submit.html)
  const submitHtml = generateSubmitHtml(categories);
  fs.writeFileSync(path.join(siteDir, 'submit.html'), submitHtml);
  console.log('  ✍️ Built site/submit.html');

  // Build Canonical Q&A Recipe Pages (site/recipes/*.html)
  buildMcpRecipePages(siteDir);

  // Build Server Detail Pages
  let pageCount = 0;
  for (const server of enrichedCatalog) {
    const slug = slugify(server.id);
    const detailHtml = generateServerDetailHtml(server, categories, enrichedCatalog);
    fs.writeFileSync(path.join(serversDir, `${slug}.html`), detailHtml);
    pageCount++;
  }
  console.log(`  📑 Built ${pageCount} individual server detail pages in site/servers/*.html`);

  // Build Weekly AI Agent Digest & RSS/JSON Feeds
  generateDigestFiles();

  // Generate Embeddable SVG Badges
  generateAllBadges();

  // Generate Badges & GitHub Profile Stack Cards Studio page
  fs.writeFileSync(path.join(siteDir, 'badges.html'), generateBadgesHtml(enrichedCatalog));
  console.log('  🏷️ Built site/badges.html with GitHub Profile Stack Cards & Action snippets');

  // Write Privacy-Safe Outbound Click & Install Telemetry Script
  writeMcpOutboundTrackerFile(siteDir);

  // Publish static versioned registry v1 endpoints and cross-sync DevShelf
  await publishRegistryAndSync();

  console.log('✅ [MCPShelf SSG] Build complete!');
}

function sortTrendingServers(servers: any[]): any[] {
  return [...servers].sort((a, b) => {
    const boostWeightA = a.boost?.tier === 'hero' ? 3 : a.boost?.tier === 'spotlight' ? 2 : 0;
    const boostWeightB = b.boost?.tier === 'hero' ? 3 : b.boost?.tier === 'spotlight' ? 2 : 0;
    if (boostWeightA !== boostWeightB) return boostWeightB - boostWeightA;
    return b.trustScore - a.trustScore;
  });
}

function generateIndexHtml(catalog: any[], categories: Category[], activeBoosts: BoostInfo[]): string {
  const heroBoosts = catalog.filter(c => c.boost?.tier === 'hero' || c.boost?.tier === 'spotlight');
  const initialTrending = sortTrendingServers(catalog);
  const initialSlice = initialTrending.slice(0, 24);

  // Category counts
  const categoryCounts: Record<string, number> = { all: catalog.length };
  for (const c of categories) {
    categoryCounts[c.id] = catalog.filter(s => s.category?.toLowerCase() === c.id.toLowerCase()).length;
  }

  return `<!DOCTYPE html>
<html lang="en" class="dark bg-[#07090e] text-slate-100" style="background-color: #07090e !important; color: #f1f5f9 !important;">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>MCPShelf - Next-Gen Model Context Protocol (MCP) Registry & AI Agent Stack Builder</title>
  <meta name="description" content="The world's most advanced Model Context Protocol directory. Instant full-text fuzzy search, security trust ratings, and 1-click multi-server stack builder for Claude Desktop, Cursor, Windsurf, and Zed.">
  <link rel="canonical" href="https://mcp.ritualdev.in/">
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="alternate icon" type="image/x-icon" href="/favicon.ico">
  <link rel="apple-touch-icon" href="/favicon.png">

  <!-- Feeds -->
  <link rel="alternate" type="application/rss+xml" title="MCPShelf - Weekly AI Agent Digest (RSS)" href="https://mcp.ritualdev.in/feed.xml">
  <link rel="alternate" type="application/json" title="MCPShelf - Weekly AI Agent Digest (JSON Feed)" href="https://mcp.ritualdev.in/feed.json">

  <!-- OpenGraph / Social Meta Tags -->
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="MCPShelf">
  <meta property="og:locale" content="en_US">
  <meta property="og:url" content="https://mcp.ritualdev.in/">
  <meta property="og:title" content="MCPShelf - Next-Gen Model Context Protocol (MCP) Registry & Stack Builder">
  <meta property="og:description" content="Instant multi-field search, cryptographic security ratings, and 1-click bundle export for Claude Desktop, Cursor, Windsurf, and Zed.">
  <meta property="og:image" content="https://mcp.ritualdev.in/og/default.png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="MCPShelf Model Context Protocol Registry and Stack Builder">

  <!-- Twitter / X Cards -->
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:site" content="@ritualdev">
  <meta name="twitter:creator" content="@ritualdev">
  <meta name="twitter:title" content="MCPShelf - Next-Gen Model Context Protocol (MCP) Registry & Stack Builder">
  <meta name="twitter:description" content="Instant search, security ratings, and multi-server config export for Claude, Cursor, and Zed.">
  <meta name="twitter:image" content="https://mcp.ritualdev.in/og/default.png">
  <meta name="twitter:image:alt" content="MCPShelf Model Context Protocol Registry and Stack Builder">

  <!-- Advanced SEO, GEO & AEO Meta Tags -->
  <meta name="keywords" content="model context protocol, mcp, mcp servers, mcp registry, mcp directory, claude desktop tools, cursor ide mcp, windsurf ai, zed mcp, ai agent stack builder, ritualdev lab">
  <meta name="author" content="RitualDev Lab">
  <meta name="robots" content="index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1">
  <meta name="googlebot" content="index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1">
  <meta name="bingbot" content="index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1">
  <meta name="geo.region" content="GLOBAL">
  <meta name="geo.placename" content="Global">
  <meta name="target" content="all">
  <meta name="audience" content="all">
  <meta name="coverage" content="Worldwide">
  <meta name="distribution" content="Global">
  <meta name="rating" content="Safe For Kids">
  <meta name="theme-color" content="#07090e">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
  <meta name="format-detection" content="telephone=no">

  <!-- Machine Discovery Standards -->
  <link rel="alternate" type="text/markdown" title="LLMs.txt Standard Manifest" href="https://mcp.ritualdev.in/llms.txt">
  <link rel="alternate" type="text/plain" title="LLMs Full Catalog Context" href="https://mcp.ritualdev.in/llms-full.txt">
  <link rel="ai-plugin" type="application/json" href="https://mcp.ritualdev.in/.well-known/ai-plugin.json">

  <!-- JSON-LD: WebSite with Google Sitelinks SearchBox -->
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "name": "MCPShelf",
    "alternateName": ["MCP Shelf", "RitualDev MCPShelf", "Model Context Protocol Registry & Stack Builder"],
    "url": "https://mcp.ritualdev.in/",
    "description": "Next-Gen Model Context Protocol (MCP) Registry, AI Agent Stack Builder & Directory.",
    "potentialAction": {
      "@type": "SearchAction",
      "target": {
        "@type": "EntryPoint",
        "urlTemplate": "https://mcp.ritualdev.in/?q={search_term_string}"
      },
      "query-input": "required name=search_term_string"
    }
  }
  </script>

  <!-- JSON-LD: Organization -->
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "Organization",
    "name": "RitualDev Lab",
    "url": "https://ritualdev.in",
    "logo": "https://mcp.ritualdev.in/favicon.png",
    "sameAs": [
      "https://github.com/RitualDev-Lab",
      "https://x.com/ritualdev",
      "https://mcp.ritualdev.in"
    ]
  }
  </script>

  <!-- JSON-LD: DataCatalog -->
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "DataCatalog",
    "name": "Model Context Protocol Server Directory",
    "description": "Curated, security-audited catalog of 400+ Model Context Protocol (MCP) servers for Claude Desktop, Cursor, and Windsurf.",
    "url": "https://mcp.ritualdev.in/",
    "publisher": {
      "@type": "Organization",
      "name": "RitualDev Lab"
    }
  }
  </script>

  <!-- JSON-LD: FAQPage for AEO (Answer Engine Optimization) & Google Rich Snippets -->
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    "mainEntity": [
      {
        "@type": "Question",
        "name": "What is MCPShelf?",
        "acceptedAnswer": {
          "@type": "Answer",
          "text": "MCPShelf is the open Model Context Protocol (MCP) registry and AI Agent Stack Builder. It indexes 400+ verified MCP servers with cryptographic security ratings, multi-token fuzzy search, and 1-click bundle export for Claude Desktop, Cursor IDE, Windsurf AI, and Zed."
        }
      },
      {
        "@type": "Question",
        "name": "How do I install an MCP server into Claude Desktop?",
        "acceptedAnswer": {
          "@type": "Answer",
          "text": "Open Claude Desktop, navigate to Settings > Developer > Edit Config to access your claude_desktop_config.json file. Click 'Install' on any server on MCPShelf, copy the generated JSON block into your mcpServers object, and restart Claude Desktop."
        }
      },
      {
        "@type": "Question",
        "name": "What is the MCPShelf AI Agent Stack Builder?",
        "acceptedAnswer": {
          "@type": "Answer",
          "text": "The AI Agent Stack Builder allows you to select multiple MCP servers into a bundle cart and export a single, merged JSON configuration file or chained terminal script for Claude Desktop, Cursor, Windsurf, or Zed."
        }
      },
      {
        "@type": "Question",
        "name": "How are MCP servers audited and security scored?",
        "acceptedAnswer": {
          "@type": "Answer",
          "text": "Every server is scored on a 0.0 to 10.0 Trust Score scale using automated JSON schema validation, static code analysis, permission scope auditing (such as filesystem and network access), community reviews, and transport sandboxing."
        }
      },
      {
        "@type": "Question",
        "name": "Can I use MCPShelf offline or via the command line?",
        "acceptedAnswer": {
          "@type": "Answer",
          "text": "Yes. Run 'npx @ritualdev-lab/mcpshelf explore' to launch the interactive TUI (Terminal User Interface) to browse, search, and configure MCP servers directly in your terminal."
        }
      },
      {
        "@type": "Question",
        "name": "How can developers submit new MCP servers to MCPShelf?",
        "acceptedAnswer": {
          "@type": "Answer",
          "text": "Developers can submit new open-source MCP servers via the web submission portal at https://mcp.ritualdev.in/submit.html or via the automated REST API endpoint POST /api/v1/submit."
        }
      }
    ]
  }
  </script>

  <link rel="stylesheet" href="/css/tailwind.min.css">
  <style>
    html, body {
      background-color: #07090e !important;
      background: #07090e !important;
      color: #f1f5f9 !important;
    }
    .ambient-glow {
      background-color: #07090e !important;
      background-image: 
        radial-gradient(ellipse 70% 35% at 50% -5%, rgba(99, 102, 241, 0.16), transparent 70%),
        radial-gradient(circle at 10% 25%, rgba(6, 182, 212, 0.05), transparent 45%) !important;
    }
    .grid-mesh {
      background-size: 44px 44px;
      background-image: 
        linear-gradient(to right, rgba(255, 255, 255, 0.02) 1px, transparent 1px),
        linear-gradient(to bottom, rgba(255, 255, 255, 0.02) 1px, transparent 1px);
      mask-image: radial-gradient(ellipse 80% 50% at 50% 15%, #000 35%, transparent 80%);
      -webkit-mask-image: radial-gradient(ellipse 80% 50% at 50% 15%, #000 35%, transparent 80%);
    }
    .glass-card {
      background: #0c101a;
      border: 1px solid rgba(255, 255, 255, 0.07);
      box-shadow: inset 0 1px 0 0 rgba(255, 255, 255, 0.06);
      transition: all 0.25s cubic-bezier(0.16, 1, 0.3, 1);
    }
    .glass-card:hover {
      border-color: rgba(99, 102, 241, 0.35);
      transform: translateY(-2px);
      box-shadow: 0 16px 36px -12px rgba(0, 0, 0, 0.7), inset 0 1px 0 0 rgba(255, 255, 255, 0.12);
    }
    .glass-pill {
      background: rgba(12, 16, 26, 0.85);
      backdrop-filter: blur(14px);
      border: 1px solid rgba(255, 255, 255, 0.08);
      box-shadow: inset 0 1px 0 0 rgba(255, 255, 255, 0.05);
    }
    .mark-highlight {
      background: rgba(99, 102, 241, 0.25);
      color: #c7d2fe;
      padding: 0 2px;
      border-radius: 3px;
      font-weight: 600;
    }
    /* Flow animation for topology wire */
    @keyframes pulseWire {
      0% { stroke-dashoffset: 40; }
      100% { stroke-dashoffset: 0; }
    }
    .anim-wire {
      stroke-dasharray: 4, 4;
      animation: pulseWire 2s linear infinite;
    }
    /* Custom Scrollbar */
    ::-webkit-scrollbar { width: 7px; height: 7px; }
    ::-webkit-scrollbar-track { background: #07090e; }
    ::-webkit-scrollbar-thumb { background: #1b2336; border-radius: 4px; }
    ::-webkit-scrollbar-thumb:hover { background: #334155; }
  </style>
</head>
<body class="min-h-screen font-sans antialiased bg-[#07090e] text-slate-100 ambient-glow selection:bg-brand-500 selection:text-white" style="background-color: #07090e !important; color: #f1f5f9 !important;">
  <div class="fixed inset-0 grid-mesh pointer-events-none z-0"></div>

  <!-- Sticky Cyber Header -->
  <header class="border-b border-white/[0.06] bg-dark-950/85 backdrop-blur-md sticky top-0 z-40 transition-all">
    <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between relative z-10">
      <div class="flex items-center space-x-3">
        <a href="/" class="flex items-center space-x-2.5 group">
          <div class="w-8 h-8 rounded-xl bg-gradient-to-tr from-indigo-600 to-indigo-400 flex items-center justify-center text-white shadow-lg shadow-indigo-500/20 group-hover:scale-105 transition-transform">
            ⚡
          </div>
          <span class="font-extrabold text-xl tracking-tight text-white">MCP<span class="text-indigo-400">Shelf</span></span>
        </a>
        <span class="hidden lg:inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-500/10 text-indigo-300 border border-indigo-500/20">
          <span class="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse"></span>
          v1.3 Verified Ecosystem
        </span>
      </div>

      <div class="flex items-center space-x-2 sm:space-x-3">
        <a href="/digest.html" class="hidden sm:inline-flex items-center space-x-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-white/[0.04] hover:bg-white/[0.08] text-slate-300 border border-white/[0.08] hover:text-white transition">
          <span>📰 Digest</span>
        </a>
        <a href="/recipes/" class="hidden sm:inline-flex items-center space-x-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-white/[0.04] hover:bg-white/[0.08] text-slate-300 border border-white/[0.08] hover:text-white transition">
          <span>📘 Recipes</span>
        </a>
          <span>📰</span>
          <span>Weekly Digest</span>
        </a>
        <a href="/badges.html" class="hidden md:inline-flex items-center space-x-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-white/[0.04] hover:bg-white/[0.08] text-emerald-300 border border-emerald-500/25 hover:text-white transition">
          <span>🪪</span>
          <span>Stack Cards</span>
        </a>
        <a href="/boost.html" class="inline-flex items-center space-x-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 border border-amber-500/25 transition">
          <span>🚀</span>
          <span>Boost</span>
        </a>
        <button onclick="openCompareModal()" id="navCompareBtn" class="inline-flex items-center space-x-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 border border-amber-500/25 transition">
          <span>⚖️</span>
          <span>Compare (<span id="navCompareCount">0</span>)</span>
        </button>
        <button onclick="openBundleModal()" id="navStackBtn" class="inline-flex items-center space-x-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-300 border border-indigo-500/30 transition">
          <span>🎒</span>
          <span>Stack (<span id="navStackCount">0</span>)</span>
        </button>
        <a href="#ecosystem" class="hidden md:inline-flex items-center space-x-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-300 border border-indigo-500/25 transition">
          <span>📦</span>
          <span>NPX • Pip • MCP</span>
        </a>
        <a href="/submit.html" class="inline-flex items-center px-3.5 py-1.5 text-xs font-bold rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white transition shadow-lg shadow-indigo-600/20">
          + Submit MCP
        </a>
        <a href="https://github.com/RitualDev-Lab/MCPShelf" target="_blank" class="p-1.5 text-slate-400 hover:text-white transition" title="GitHub" aria-label="MCPShelf on GitHub">
          <svg class="h-5 w-5" fill="currentColor" viewBox="0 0 24 24"><path fill-rule="evenodd" d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z" clip-rule="evenodd"/></svg>
        </a>
      </div>
    </div>
  </header>

  <!-- Hero Section with Executive Graphic & Distinct Visual Polish -->
  <section class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-12 pb-6 text-center relative z-10">
    <div class="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-xs font-semibold bg-indigo-500/10 text-indigo-300 border border-indigo-500/20 mb-5 shadow-sm">
      <span class="text-indigo-400">✦</span>
      <span>Universal Model Context Protocol (MCP) Ecosystem</span>
      <span class="text-slate-400">•</span>
      <span class="text-slate-400">Daily Sync</span>
    </div>
    
    <h1 class="text-4xl sm:text-6xl md:text-7xl font-extrabold tracking-tight text-[#f8fafc] mb-5 leading-[1.1] drop-shadow-[0_2px_24px_rgba(99,102,241,0.2)]">
      The Open Registry for <br class="hidden sm:inline">
      <span class="text-transparent bg-clip-text bg-gradient-to-r from-white via-indigo-100 to-indigo-400">Autonomous AI Agent Tools</span>
    </h1>
    
    <p class="max-w-2xl mx-auto text-sm sm:text-base text-slate-400 mb-8 leading-relaxed">
      Instant multi-field fuzzy search, cryptographic security ratings, and 1-click multi-server stack generation for <strong>Claude Desktop</strong>, <strong>Cursor</strong>, <strong>Windsurf</strong>, and <strong>Zed</strong>.
    </p>

    <!-- Key Metrics Ribbon -->
    <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 max-w-4xl mx-auto mb-10">
      <div class="glass-card rounded-2xl p-3.5 text-center">
        <div class="text-xl sm:text-2xl font-extrabold text-white flex items-center justify-center gap-1.5">
          <span class="text-indigo-400">●</span> ${catalog.length}+
        </div>
        <div class="text-[11px] text-slate-400 font-medium">Verified MCP Servers</div>
      </div>
      <div class="glass-card rounded-2xl p-3.5 text-center">
        <div class="text-xl sm:text-2xl font-extrabold text-emerald-400 flex items-center justify-center gap-1.5">
          <span>🛡️</span> 5-Factor
        </div>
        <div class="text-[11px] text-slate-400 font-medium">Trust Score Audited</div>
      </div>
      <div class="glass-card rounded-2xl p-3.5 text-center">
        <div class="text-xl sm:text-2xl font-extrabold text-indigo-300 flex items-center justify-center gap-1.5">
          <span>⚡</span> 6 Clients
        </div>
        <div class="text-[11px] text-slate-400 font-medium">Claude, Cursor, Zed, VS Code</div>
      </div>
      <div class="glass-card rounded-2xl p-3.5 text-center">
        <div class="text-xl sm:text-2xl font-extrabold text-cyan-400 flex items-center justify-center gap-1.5">
          <span>🎒</span> Multi-Stack
        </div>
        <div class="text-[11px] text-slate-400 font-medium">Bundle Config Builder</div>
      </div>
    </div>

    <!-- Multi-Ecosystem Quickstart Command Center -->
    <div class="max-w-3xl mx-auto mb-10">
      <div class="glass-card rounded-2xl p-2.5 sm:p-3 border border-indigo-500/25 shadow-2xl bg-[#0c101a]/95 backdrop-blur text-left">
        <!-- Tabs & Badges -->
        <div class="flex items-center justify-between border-b border-white/[0.06] pb-2.5 mb-3 px-1">
          <div class="flex items-center space-x-1.5 sm:space-x-2">
            <button type="button" onclick="switchEcoTab('npx')" id="ecoTab-npx" class="px-3 py-1.5 text-xs font-semibold rounded-lg bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 transition flex items-center gap-1.5">
              <span>⚡</span> <span>NPX (Terminal TUI)</span>
            </button>
            <button type="button" onclick="switchEcoTab('pip')" id="ecoTab-pip" class="px-3 py-1.5 text-xs font-semibold rounded-lg bg-white/[0.03] text-slate-400 hover:text-white border border-transparent transition flex items-center gap-1.5">
              <span>🐍</span> <span>PIP (Python SDK)</span>
            </button>
            <button type="button" onclick="switchEcoTab('mcp')" id="ecoTab-mcp" class="px-3 py-1.5 text-xs font-semibold rounded-lg bg-white/[0.03] text-slate-400 hover:text-white border border-transparent transition flex items-center gap-1.5">
              <span>🤖</span> <span>Connect MCP Server</span>
            </button>
          </div>
          <span class="text-[11px] font-mono text-indigo-400 font-semibold hidden sm:inline" id="ecoTabBadge">npm: @ritualdev-lab/mcpshelf</span>
        </div>

        <!-- Code Snippet Display -->
        <div class="flex items-center justify-between bg-black/60 rounded-xl px-4 py-3 border border-white/[0.06] font-mono text-xs sm:text-sm">
          <div class="flex items-center gap-2 sm:gap-3 overflow-x-auto text-slate-200">
            <span class="text-indigo-400 select-none font-bold" id="ecoPromptChar">$</span>
            <span id="ecoCommandSnippet" class="text-indigo-200 font-semibold tracking-wide">npx @ritualdev-lab/mcpshelf explore</span>
          </div>
          <button type="button" onclick="copyEcoCommand()" class="ml-3 px-3.5 py-1.5 text-xs font-sans font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white transition flex items-center gap-1.5 shrink-0 shadow-md shadow-indigo-600/20 active:scale-95">
            <span id="ecoCopyIcon">📋</span>
            <span id="ecoCopyText">Copy</span>
          </button>
        </div>
        <div class="mt-2.5 px-2 text-[11px] text-slate-400 flex items-center justify-between flex-wrap gap-2" id="ecoTabSubtext">
          <span>✨ Launches the interactive keyboard-driven Terminal Explorer without installing.</span>
          <a href="#ecosystem" class="text-indigo-400 hover:text-indigo-300 font-semibold flex items-center gap-1">View SDK Docs &rarr;</a>
        </div>
      </div>
    </div>

    <!-- Interactive MCP Agent Topology Graphic (Hologram Visualizer) -->
    <div class="max-w-4xl mx-auto mb-12 glass-card rounded-3xl p-5 sm:p-7 text-left relative overflow-hidden border border-white/10 shadow-2xl">
      <!-- Graphic Window Top Bar -->
      <div class="flex items-center justify-between pb-4 mb-5 border-b border-white/[0.06] text-xs">
        <div class="flex items-center space-x-2">
          <span class="w-3 h-3 rounded-full bg-red-500/80 inline-block"></span>
          <span class="w-3 h-3 rounded-full bg-amber-500/80 inline-block"></span>
          <span class="w-3 h-3 rounded-full bg-emerald-500/80 inline-block"></span>
          <span class="ml-2 font-mono text-slate-400 text-[11px] hidden sm:inline">mcpshelf://agent-mesh/topology</span>
        </div>
        <div class="flex items-center gap-3 text-[11px] font-mono text-slate-400">
          <span class="flex items-center gap-1.5"><span class="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span> Stdio IPC Active</span>
          <span class="text-slate-400 hidden md:inline">|</span>
          <span class="text-indigo-400 font-semibold hidden md:inline">&lt;0.5ms Omnisearch Latency</span>
        </div>
      </div>

      <!-- 3-Column Topology Mesh Grid -->
      <div class="grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-6 items-center relative">
        <!-- Node 1: AI Clients (Agent Hosts) -->
        <div class="space-y-2.5">
          <div class="text-[11px] font-mono uppercase tracking-wider text-slate-400 font-semibold mb-1 flex items-center gap-1.5">
            <span>💻</span> AI Host Clients
          </div>
          <div class="p-3 rounded-xl bg-slate-900/90 border border-white/[0.06] hover:border-indigo-500/40 transition flex items-center justify-between group">
            <div class="flex items-center gap-2.5">
              <span class="text-base text-amber-400">✦</span>
              <div>
                <div class="text-xs font-bold text-white group-hover:text-indigo-300 transition">Claude Desktop</div>
                <div class="text-[10px] text-slate-400 font-mono">claude_desktop_config.json</div>
              </div>
            </div>
            <span class="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-mono">Ready</span>
          </div>
          <div class="p-3 rounded-xl bg-slate-900/90 border border-white/[0.06] hover:border-cyan-500/40 transition flex items-center justify-between group">
            <div class="flex items-center gap-2.5">
              <span class="text-base text-cyan-400">⚡</span>
              <div>
                <div class="text-xs font-bold text-white group-hover:text-cyan-300 transition">Cursor IDE</div>
                <div class="text-[10px] text-slate-400 font-mono">~/.cursor/mcp.json</div>
              </div>
            </div>
            <span class="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-mono">Ready</span>
          </div>
          <div class="p-3 rounded-xl bg-slate-900/90 border border-white/[0.06] hover:border-teal-500/40 transition flex items-center justify-between group">
            <div class="flex items-center gap-2.5">
              <span class="text-base text-teal-400">🌊</span>
              <div>
                <div class="text-xs font-bold text-white group-hover:text-teal-300 transition">Windsurf / Zed</div>
                <div class="text-[10px] text-slate-400 font-mono">stdio subprocess</div>
              </div>
            </div>
            <span class="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-mono">Ready</span>
          </div>
        </div>

        <!-- Node 2: Central MCPShelf Orchestrator Hub -->
        <div class="p-5 rounded-2xl bg-gradient-to-b from-indigo-950/40 to-slate-900/90 border-2 border-indigo-500/30 text-center relative shadow-xl shadow-indigo-950/50">
          <div class="w-12 h-12 rounded-2xl bg-indigo-600/20 border border-indigo-500/40 mx-auto mb-3 flex items-center justify-center text-2xl text-indigo-400 shadow-inner">
            ⚡
          </div>
          <div class="text-sm font-extrabold text-white mb-0.5">MCPShelf Core Bridge</div>
          <div class="text-[10px] font-mono text-indigo-300 mb-3">Multi-Server Stack Orchestrator</div>
          <div class="flex flex-col gap-1.5 text-[10px] font-mono text-slate-400 bg-black/40 p-2.5 rounded-xl border border-white/[0.04]">
            <div class="flex items-center justify-between text-slate-300">
              <span>Standard:</span> <strong class="text-emerald-400">JSON-RPC 2.0</strong>
            </div>
            <div class="flex items-center justify-between text-slate-300">
              <span>Trust Engine:</span> <strong class="text-indigo-300">0.0 - 10.0 Rating</strong>
            </div>
            <div class="flex items-center justify-between text-slate-300">
              <span>Stack Merging:</span> <strong class="text-cyan-400">1-Click Universal</strong>
            </div>
          </div>
        </div>

        <!-- Node 3: Live MCP Capability Matrix (Tools, DB, Sandbox) -->
        <div class="space-y-2.5">
          <div class="text-[11px] font-mono uppercase tracking-wider text-slate-400 font-semibold mb-1 flex items-center gap-1.5">
            <span>🛡️</span> Production Capabilities
          </div>
          <div class="p-3 rounded-xl bg-slate-900/90 border border-white/[0.06] hover:border-indigo-500/40 transition flex items-center justify-between">
            <div class="flex items-center gap-2.5">
              <span class="text-base">🗄️</span>
              <div>
                <div class="text-xs font-bold text-white">Database & Storage</div>
                <div class="text-[10px] text-slate-400">PostgreSQL, SQLite, Vector DB</div>
              </div>
            </div>
            <span class="text-[10px] font-mono text-slate-400">34 tools</span>
          </div>
          <div class="p-3 rounded-xl bg-slate-900/90 border border-white/[0.06] hover:border-emerald-500/40 transition flex items-center justify-between">
            <div class="flex items-center gap-2.5">
              <span class="text-base">🛡️</span>
              <div>
                <div class="text-xs font-bold text-white">Security & Guardrails</div>
                <div class="text-[10px] text-slate-400">DBShield, Prompt Defense, Sandboxes</div>
              </div>
            </div>
            <span class="text-[10px] font-mono text-slate-400">18 tools</span>
          </div>
          <div class="p-3 rounded-xl bg-slate-900/90 border border-white/[0.06] hover:border-cyan-500/40 transition flex items-center justify-between">
            <div class="flex items-center gap-2.5">
              <span class="text-base">🌐</span>
              <div>
                <div class="text-xs font-bold text-white">Browser & Scraping</div>
                <div class="text-[10px] text-slate-400">Puppeteer, Playwright, DOM Agents</div>
              </div>
            </div>
            <span class="text-[10px] font-mono text-slate-400">42 tools</span>
          </div>
        </div>
      </div>
    </div>

    <!-- OmniSearch Control Box -->
    <div class="max-w-3xl mx-auto relative mb-6">
      <div class="relative flex items-center">
        <div class="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none text-slate-400">
          <svg class="h-5 w-5 text-indigo-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/>
          </svg>
        </div>
        <label for="searchInput" class="sr-only">Search MCP servers</label>
        <input
          type="text"
          id="searchInput"
          aria-label="Search MCP servers"
          placeholder="Search ${catalog.length}+ servers by keyword, title, tag, or author (e.g. postgres, secret, dodo, github, puppeteer)..."
          class="w-full pl-12 pr-28 py-4 bg-slate-900/90 border-2 border-slate-700/80 hover:border-slate-600 focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/20 rounded-2xl text-white placeholder-slate-400 text-sm sm:text-base shadow-2xl transition-all duration-200 outline-none"
        />
        <!-- Clear Button & Keyboard Badge -->
        <div class="absolute inset-y-0 right-0 pr-3.5 flex items-center space-x-2">
          <button id="searchClearBtn" onclick="clearSearch()" aria-label="Clear search" class="hidden text-slate-400 hover:text-white p-1 rounded-full hover:bg-slate-800 transition">
            ✕
          </button>
          <kbd class="hidden sm:inline-flex items-center px-2 py-1 text-[11px] font-mono text-slate-400 bg-slate-800/80 rounded-lg border border-slate-700 shadow-inner">
            / or ⌘K
          </kbd>
        </div>
      </div>
    </div>

    <!-- Category Filter Pills with Dynamic Counts -->
    <div class="flex flex-wrap items-center justify-center gap-2 max-w-5xl mx-auto mb-4" id="categoryFilters">
      <button onclick="filterCategory('all')" data-cat="all" class="cat-pill active px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-indigo-600 text-white shadow-lg shadow-indigo-600/20 transition-all">
        🌐 All Categories (<span id="cat-count-all">${catalog.length}</span>)
      </button>
      ${categories.map(cat => `
        <button onclick="filterCategory('${cat.id}')" data-cat="${cat.id}" class="cat-pill px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-slate-900/80 hover:bg-slate-800 text-slate-300 border border-slate-800 hover:border-slate-700 transition-all flex items-center gap-1.5">
          <span>${cat.icon}</span>
          <span>${cat.name}</span>
          <span class="text-[10px] text-slate-400 px-1.5 py-0.2 rounded-full bg-slate-800/80" id="cat-count-${cat.id}">${categoryCounts[cat.id] || 0}</span>
        </button>
      `).join('')}
    </div>

    <!-- Secondary Filter & Controls Toolbar -->
    <div class="max-w-5xl mx-auto flex flex-wrap items-center justify-between gap-3 pt-3 pb-2 text-xs text-slate-400 border-t border-slate-800/60">
      
      <!-- Left Filters: Client & Security -->
      <div class="flex flex-wrap items-center gap-2">
        <span class="text-slate-400 font-semibold text-[11px]">Client:</span>
        <button onclick="filterClient('all')" data-client="all" class="client-pill active px-2.5 py-1 rounded-lg bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">All</button>
        <button onclick="filterClient('claude')" data-client="claude" class="client-pill px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-400 border border-slate-800">Claude</button>
        <button onclick="filterClient('cursor')" data-client="cursor" class="client-pill px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-400 border border-slate-800">Cursor</button>
        <button onclick="filterClient('windsurf')" data-client="windsurf" class="client-pill px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-400 border border-slate-800">Windsurf</button>
        <button onclick="filterClient('zed')" data-client="zed" class="client-pill px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-400 border border-slate-800">Zed</button>
        
        <span class="text-slate-400 font-semibold text-[11px] ml-2">Trust:</span>
        <button onclick="filterSecurity('all')" data-sec="all" class="sec-pill active px-2.5 py-1 rounded-lg bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">All</button>
        <button onclick="filterSecurity('gold')" data-sec="gold" class="sec-pill px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-400 border border-slate-800">🛡️ 9.5+ Gold</button>
      </div>

      <!-- Right Sort & View Controls -->
      <div class="flex items-center gap-3">
        <div class="flex items-center gap-1.5">
          <label for="sortSelect" class="text-slate-400 text-[11px]">Sort:</label>
          <select id="sortSelect" aria-label="Sort MCP servers" onchange="triggerFilter()" class="bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1 text-xs text-slate-200 focus:outline-none focus:border-emerald-500">
            <option value="trending">🔥 Promoted & Trending</option>
            <option value="trust">🛡️ Highest Trust Score</option>
            <option value="installs">📈 Most Installs</option>
            <option value="rating">⭐ Top Rated</option>
            <option value="alphabetical">🔤 Alphabetical (A-Z)</option>
          </select>
        </div>

        <!-- View Switcher -->
        <div class="flex items-center bg-slate-900 rounded-lg border border-slate-800 p-0.5">
          <button onclick="setViewMode('grid')" id="viewGridBtn" class="p-1 rounded text-emerald-400 bg-slate-800" title="Grid View" aria-label="Grid View">
            <svg class="w-4 h-4" fill="currentColor" viewBox="0 0 20 20"><path d="M5 3a2 2 0 00-2 2v2a2 2 0 002 2h2a2 2 0 002-2V5a2 2 0 00-2-2H5zM5 11a2 2 0 00-2 2v2a2 2 0 002 2h2a2 2 0 002-2v-2a2 2 0 00-2-2H5zM11 5a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V5zM11 13a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z"/></svg>
          </button>
          <button onclick="setViewMode('table')" id="viewTableBtn" class="p-1 rounded text-slate-400 hover:text-white" title="Table View" aria-label="Table View">
            <svg class="w-4 h-4" fill="currentColor" viewBox="0 0 20 20"><path fill-rule="evenodd" d="M3 4a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zm0 4a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zm0 4a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zm0 4a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1z" clip-rule="evenodd"/></svg>
          </button>
        </div>
      </div>
    </div>
  </section>

  <!-- Filter Summary Bar -->
  <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 mb-6 flex items-center justify-between">
    <div class="flex items-center gap-2">
      <h2 class="text-sm font-bold text-white" id="filterSummaryTitle">All Verified Servers</h2>
      <span id="resultCount" class="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
        ${catalog.length} servers
      </span>
    </div>
    <button onclick="resetAllFilters()" id="resetFiltersBtn" class="hidden text-xs text-amber-400 hover:text-amber-300 font-semibold transition">
      ✕ Reset All Filters
    </button>
  </div>

  <!-- Cards Grid Container -->
  <main class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pb-28">
    <div id="cardsGrid" class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
      ${initialSlice.map(server => {
        const slug = slugify(server.id);
        const boost = server.boost;
        const caps = getCapabilities(server);

        return `
          <div class="server-card glass-card rounded-2xl p-5 hover:border-emerald-500/40 transition-all flex flex-col justify-between relative group"
               id="card-${escapeHtml(server.id)}"
               data-id="${escapeHtml(server.id)}"
               data-title="${escapeHtml(server.title.toLowerCase())}"
               data-desc="${escapeHtml((server.description || '').toLowerCase())}"
               data-cat="${server.category}"
               data-author="${escapeHtml((server.author || '').toLowerCase())}"
               data-pkg="${escapeHtml((server.packageIdentifier || '').toLowerCase())}"
               data-trust="${server.trustScore}"
               data-installs="${server.estimatedInstalls}"
               data-rating="${server.averageRating}"
               data-boost="${boost ? boost.tier : 'none'}">
            
            <div>
              <!-- Card Header -->
              <div class="flex items-center justify-between mb-3 gap-2">
                <span class="text-[11px] font-semibold text-emerald-400 px-2.5 py-0.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20 truncate">
                  ${server.category}
                </span>

                <div class="flex items-center gap-1.5 shrink-0">
                  ${boost ? `
                    <span class="px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-amber-500 text-black shadow">
                      ⭐ ${escapeHtml(boost.badge || 'Featured')}
                    </span>
                  ` : ''}
                  <span class="text-xs font-bold ${server.trustScore >= 9.0 ? 'text-emerald-400 bg-emerald-500/10 border-emerald-500/25' : 'text-amber-300 bg-amber-500/10 border-amber-500/25'} px-2 py-0.5 rounded-lg border flex items-center gap-1">
                    🛡️ ${server.trustScore}/10
                  </span>
                </div>
              </div>

              <!-- Title & Verified Mark -->
              <h3 class="text-base font-bold text-white mb-1.5 flex items-center gap-1.5 group-hover:text-emerald-400 transition-colors">
                <a href="/servers/${slug}.html" class="line-clamp-1">${escapeHtml(server.title)}</a>
                ${server.name?.startsWith('io.github.RitualDev-Lab/') ? '<span title="RitualDev Lab Verified" class="text-emerald-400 text-xs">✓</span>' : ''}
              </h3>

              <!-- Description -->
              <p class="text-xs text-slate-400 mb-3.5 line-clamp-2 leading-relaxed card-desc">
                ${escapeHtml(server.description)}
              </p>

              <!-- Standardized Transport, Runtime, Security & Context Footprint Badges -->
              <div class="flex flex-wrap items-center gap-1.5 mb-3">
                <span class="text-[10px] font-mono px-2 py-0.5 rounded bg-indigo-500/10 border border-indigo-500/25 text-indigo-300 flex items-center gap-1" title="Transport Type">
                  ⚡ ${server.transportType || 'stdio'}
                </span>
                <span class="text-[10px] font-mono px-2 py-0.5 rounded bg-purple-500/10 border border-purple-500/25 text-purple-300 flex items-center gap-1" title="Runtime Requirement">
                  📦 ${server.runtime || 'npx'}
                </span>
                <span class="text-[10px] font-mono px-2 py-0.5 rounded ${server.riskTier === 'High' ? 'bg-red-500/10 border-red-500/30 text-red-400' : server.riskTier === 'Elevated' ? 'bg-amber-500/10 border-amber-500/30 text-amber-300' : 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'} flex items-center gap-1" title="Security & Sandbox Privilege Risk Tier">
                  🛡️ ${server.riskTier || 'Low'}
                </span>
                <span class="text-[10px] font-mono px-2 py-0.5 rounded ${server.sandboxTier === 'Zero-Leak Verified' ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300' : server.sandboxTier === 'Safe-for-Agents' ? 'bg-sky-500/15 border-sky-500/30 text-sky-300' : 'bg-amber-500/10 border-amber-500/30 text-amber-300'} border flex items-center gap-1" title="Agent Sandbox Score: ${server.sandboxScore ?? 8.5}/10">
                  🔒 ${server.sandboxTier || 'Safe-for-Agents'} (${server.sandboxScore ?? 8.5})
                </span>
                <span class="text-[10px] font-mono px-2 py-0.5 rounded bg-cyan-500/10 border border-cyan-500/25 text-cyan-300 flex items-center gap-1" title="Estimated Context Token Footprint (~${server.compactedTokenFootprint || estimateCompactedTokens(resolveTokenFootprint(server, 120))} with SkillPrism)">
                  🪙 ~${resolveTokenFootprint(server, 120)} tok (${server.compactedTokenFootprint || estimateCompactedTokens(resolveTokenFootprint(server, 120))} SkillPrism)
                </span>
                <span class="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-400" title="Required Environment Variables">
                  ${server.envVars && server.envVars.length > 0 ? `🔑 ${server.envVars.length} Key${server.envVars.length > 1 ? 's' : ''}` : '🛡️ 0 Keys'}
                </span>
                <span class="text-[10px] font-mono px-2 py-0.5 rounded ${(server.maintenanceGrade === 'A' || server.maintenanceGrade === 'B') ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300' : server.maintenanceGrade === 'C' ? 'bg-amber-500/10 border-amber-500/25 text-amber-300' : 'bg-rose-500/10 border-rose-500/30 text-rose-300'} border" title="Maintenance Grade ${server.maintenanceGrade || 'B'} • Bus Factor ${server.busFactorScore ?? 6}/10">
                  🩺 Grade ${escapeHtml(server.maintenanceGrade || 'B')}
                </span>
                ${server.driftAlerts && server.driftAlerts.length > 0 ? `<span class="text-[10px] font-mono px-2 py-0.5 rounded bg-rose-500/15 border border-rose-500/35 text-rose-300" title="${escapeHtml(server.driftAlerts[0].summary)}">⚠️ Drift</span>` : ''}
              </div>

              <!-- Capability Matrix Tags -->
              <div class="flex flex-wrap gap-1.5 mb-4">
                ${caps.map(c => `
                  <span class="text-[10px] font-medium px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-300 flex items-center gap-1">
                    <span>${c.icon}</span>
                    <span>${c.label}</span>
                  </span>
                `).join('')}
              </div>
            </div>

            <!-- Card Action Footer -->
            <div class="pt-3.5 border-t border-slate-800/80">
              <div class="text-[11px] text-slate-400 flex items-center justify-between mb-3">
                <span class="flex items-center gap-1">★ ${server.averageRating} <span class="text-slate-400">(${server.reviewsCount})</span></span>
                <span class="text-slate-400 font-medium">${server.estimatedInstalls.toLocaleString()} installs</span>
                <span class="font-mono text-[10px] text-slate-400">${server.capabilities?.tools?.length ?? 2} tools</span>
              </div>

              <div class="flex items-center gap-1.5">
                ${server.runtime === 'source' ? '' : `
                <button onclick="openInstallModal('${escapeHtml(server.id)}')" class="flex-1 py-1.5 px-2 text-xs font-semibold rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white transition shadow-md shadow-indigo-600/20 flex items-center justify-center gap-1" title="1-Click Client Configuration">
                  <span>⚡</span>
                  <span>Install</span>
                </button>
                `}
                <button onclick="openSchemaDrawer('${escapeHtml(server.id)}')" class="py-1.5 px-2 text-xs font-semibold rounded-xl bg-slate-800 hover:bg-slate-700 text-emerald-300 border border-slate-700 transition flex items-center gap-1" title="Inspect Exposed Tools, Prompts & Parameters">
                  <span>🛠️</span>
                  <span>Schema</span>
                </button>
                ${server.runtime === 'source' ? '' : `
                <button onclick="toggleStack('${escapeHtml(server.id)}')" id="stack-btn-${escapeHtml(server.id)}" class="stack-btn py-1.5 px-2 text-xs font-semibold rounded-xl bg-white/[0.04] hover:bg-white/[0.08] text-slate-300 border border-white/[0.08] hover:text-white transition flex items-center gap-1" title="Add to Multi-Server Stack">
                  <span>+</span>
                  <span>Stack</span>
                </button>
                `}
                <button onclick="toggleCompare('${escapeHtml(server.id)}')" id="compare-btn-${escapeHtml(server.id)}" class="compare-btn p-1.5 rounded-xl bg-white/[0.04] hover:bg-amber-500/20 text-slate-400 hover:text-amber-300 border border-white/[0.08] transition" title="Compare Side-by-Side (2-4 servers)" aria-label="Compare ${escapeHtml(server.title)}">
                  ⚖️
                </button>
                ${server.runtime === 'source' ? '' : `
                <button onclick="quickCopyTerminal('${escapeHtml(server.installSnippets?.terminal || `npx -y ${server.packageIdentifier || server.id}`)}', event)" class="p-1.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] text-slate-400 hover:text-white border border-white/[0.08] transition" title="Copy Direct Terminal Run Command" aria-label="Copy command for ${escapeHtml(server.title)}">
                  📋
                </button>
                `}
                <a href="${escapeHtml(buildBrokenServerFlagUrl({ id: server.id, title: server.title, slug }))}" target="_blank" rel="noopener noreferrer" class="p-1.5 rounded-xl bg-white/[0.04] hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 border border-white/[0.08] transition" title="Flag Issue / Drift" aria-label="Flag ${escapeHtml(server.title)}">
                  🚩
                </a>
                <a href="/servers/${slug}.html" class="p-1.5 text-xs text-slate-400 hover:text-indigo-400 rounded-lg hover:bg-white/[0.04] transition" title="View Full Documentation" aria-label="View documentation for ${escapeHtml(server.title)}">
                  &rarr;
                </a>
              </div>
            </div>

          </div>
        `;
      }).join('')}
    </div>

    <!-- Progressive Pagination & Infinite Scroll Bar -->
    <div id="loadMoreContainer" class="mt-12 text-center max-w-md mx-auto">
      <div class="flex items-center justify-between text-xs text-slate-400 mb-2">
        <span id="paginationSummary">Showing ${initialSlice.length} of ${catalog.length} servers</span>
        <span class="text-indigo-400 font-medium flex items-center gap-1">
          <span class="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse"></span>
          Scroll down for more
        </span>
      </div>
      <div class="w-full bg-slate-800/80 rounded-full h-1.5 overflow-hidden mb-5">
        <div id="paginationProgress" class="bg-gradient-to-r from-indigo-500 to-indigo-400 h-1.5 rounded-full w-full transition-transform duration-300" style="transform: scaleX(${(initialSlice.length / Math.max(1, catalog.length)).toFixed(4)}); transform-origin: left;"></div>
      </div>
      <button onclick="loadMoreServers()" id="loadMoreBtn" class="px-6 py-2.5 rounded-xl text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-700/80 hover:border-slate-600 transition shadow flex items-center justify-center gap-2 mx-auto group">
        <span>Load More Servers</span>
        <span class="group-hover:translate-y-0.5 transition-transform">↓</span>
      </button>
    </div>

    <!-- Empty State -->
    <div id="emptyState" class="hidden text-center py-20 glass-card rounded-3xl max-w-xl mx-auto my-12 border-slate-800">
      <span class="text-4xl block mb-3">🔍</span>
      <h3 class="text-xl font-bold text-white mb-2">No MCP Servers Found</h3>
      <p class="text-xs text-slate-400 mb-6 max-w-md mx-auto">
        No tools matched your active search query and filters. Try broader keywords or explore popular tags below.
      </p>
      <div class="flex flex-wrap justify-center gap-2 mb-6">
        <button onclick="quickSearch('security')" class="px-2.5 py-1 rounded-lg text-xs bg-slate-800 text-emerald-400 border border-slate-700">#security</button>
        <button onclick="quickSearch('postgres')" class="px-2.5 py-1 rounded-lg text-xs bg-slate-800 text-emerald-400 border border-slate-700">#postgres</button>
        <button onclick="quickSearch('github')" class="px-2.5 py-1 rounded-lg text-xs bg-slate-800 text-emerald-400 border border-slate-700">#github</button>
        <button onclick="quickSearch('puppeteer')" class="px-2.5 py-1 rounded-lg text-xs bg-slate-800 text-emerald-400 border border-slate-700">#puppeteer</button>
        <button onclick="quickSearch('dodo')" class="px-2.5 py-1 rounded-lg text-xs bg-slate-800 text-emerald-400 border border-slate-700">#dodo</button>
        <button onclick="quickSearch('docker')" class="px-2.5 py-1 rounded-lg text-xs bg-slate-800 text-emerald-400 border border-slate-700">#docker</button>
      </div>
      <a href="/submit.html" class="inline-flex items-center px-4 py-2 rounded-xl text-xs font-bold bg-emerald-500 text-black hover:bg-emerald-400 transition">
        + Submit this MCP Server
      </a>
    </div>

    <!-- ========================================================================= -->
    <!-- GEO & AEO: Universal MCP Client Compatibility Matrix                      -->
    <!-- ========================================================================= -->
    <section class="mt-24 mb-16 pt-12 border-t border-slate-800/80" id="compatibility">
      <div class="text-center max-w-3xl mx-auto mb-10">
        <span class="text-xs font-bold text-emerald-400 uppercase tracking-widest px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 mb-3 inline-block">
          Universal Compatibility
        </span>
        <h2 class="text-2xl sm:text-3xl font-extrabold text-white tracking-tight mt-2 mb-3">
          Universal MCP Client Compatibility Matrix
        </h2>
        <p class="text-sm text-slate-400 leading-relaxed">
          Model Context Protocol (MCP) servers indexed on MCPShelf integrate seamlessly across all premier AI developer environments and terminal workflows.
        </p>
      </div>

      <div class="overflow-x-auto glass-card rounded-2xl border-slate-800">
        <table class="w-full text-left text-xs text-slate-300">
          <thead class="bg-slate-900/80 text-slate-400 uppercase font-mono text-[11px] border-b border-slate-800">
            <tr>
              <th class="px-6 py-4 font-bold text-white">AI Developer Client</th>
              <th class="px-6 py-4 font-bold text-white">Transport Protocols</th>
              <th class="px-6 py-4 font-bold text-white">Configuration Path</th>
              <th class="px-6 py-4 font-bold text-white">Multi-Server Bundles</th>
              <th class="px-6 py-4 font-bold text-white">MCPShelf 1-Click Install</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-800/60 font-sans">
            <tr class="hover:bg-slate-800/30 transition">
              <td class="px-6 py-4 font-bold text-white flex items-center gap-2">
                <span class="text-amber-400 text-base">✦</span>
                <span>Claude Desktop (Anthropic)</span>
              </td>
              <td class="px-6 py-4 font-mono text-emerald-400">stdio / local IPC</td>
              <td class="px-6 py-4 font-mono text-slate-400">claude_desktop_config.json</td>
              <td class="px-6 py-4 text-emerald-400 font-semibold">✓ Supported natively</td>
              <td class="px-6 py-4"><span class="px-2.5 py-1 rounded-lg bg-emerald-500/10 text-emerald-400 border border-emerald-500/25 font-bold">1-Click JSON</span></td>
            </tr>
            <tr class="hover:bg-slate-800/30 transition">
              <td class="px-6 py-4 font-bold text-white flex items-center gap-2">
                <span class="text-cyan-400 text-base">⚡</span>
                <span>Cursor IDE (Anysphere)</span>
              </td>
              <td class="px-6 py-4 font-mono text-emerald-400">stdio / command / SSE</td>
              <td class="px-6 py-4 font-mono text-slate-400">~/.cursor/mcp.json</td>
              <td class="px-6 py-4 text-emerald-400 font-semibold">✓ Supported natively</td>
              <td class="px-6 py-4"><span class="px-2.5 py-1 rounded-lg bg-emerald-500/10 text-emerald-400 border border-emerald-500/25 font-bold">1-Click JSON</span></td>
            </tr>
            <tr class="hover:bg-slate-800/30 transition">
              <td class="px-6 py-4 font-bold text-white flex items-center gap-2">
                <span class="text-teal-400 text-base">🌊</span>
                <span>Windsurf AI (Codeium)</span>
              </td>
              <td class="px-6 py-4 font-mono text-emerald-400">stdio / CLI process</td>
              <td class="px-6 py-4 font-mono text-slate-400">mcp_config.json</td>
              <td class="px-6 py-4 text-emerald-400 font-semibold">✓ Supported natively</td>
              <td class="px-6 py-4"><span class="px-2.5 py-1 rounded-lg bg-emerald-500/10 text-emerald-400 border border-emerald-500/25 font-bold">1-Click JSON</span></td>
            </tr>
            <tr class="hover:bg-slate-800/30 transition">
              <td class="px-6 py-4 font-bold text-white flex items-center gap-2">
                <span class="text-purple-400 text-base">▲</span>
                <span>Zed Editor (Zed Industries)</span>
              </td>
              <td class="px-6 py-4 font-mono text-emerald-400">stdio (context_servers)</td>
              <td class="px-6 py-4 font-mono text-slate-400">~/.config/zed/settings.json</td>
              <td class="px-6 py-4 text-emerald-400 font-semibold">✓ Supported natively</td>
              <td class="px-6 py-4"><span class="px-2.5 py-1 rounded-lg bg-emerald-500/10 text-emerald-400 border border-emerald-500/25 font-bold">1-Click JSON</span></td>
            </tr>
            <tr class="hover:bg-slate-800/30 transition">
              <td class="px-6 py-4 font-bold text-white flex items-center gap-2">
                <span class="text-emerald-400 text-base">&gt;_</span>
                <span>Terminal TUI (MCPShelf CLI)</span>
              </td>
              <td class="px-6 py-4 font-mono text-emerald-400">stdio / direct npx</td>
              <td class="px-6 py-4 font-mono text-slate-400">Interactive Keyboard TUI</td>
              <td class="px-6 py-4 text-emerald-400 font-semibold">✓ Chained execution</td>
              <td class="px-6 py-4"><span class="px-2.5 py-1 rounded-lg bg-emerald-500/10 text-emerald-400 border border-emerald-500/25 font-bold">npx mcpshelf</span></td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- ========================================================================= -->
    <!-- GEO & Authority: What is Model Context Protocol (MCP)?                    -->
    <!-- ========================================================================= -->
    <section class="mb-16 py-12 px-6 sm:px-10 glass-card rounded-3xl border-slate-800" id="architecture">
      <div class="max-w-4xl mx-auto">
        <span class="text-xs font-bold text-emerald-400 uppercase tracking-widest px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 mb-3 inline-block">
          Architectural Guide & Standards
        </span>
        <h2 class="text-2xl sm:text-3xl font-extrabold text-white tracking-tight mt-2 mb-4">
          What is Model Context Protocol (MCP)? The Universal AI Tooling Standard
        </h2>
        <p class="text-sm text-slate-300 leading-relaxed mb-6">
          The <strong class="text-white">Model Context Protocol (MCP)</strong> is an open protocol open-sourced by Anthropic that standardizes how Artificial Intelligence applications securely connect to external tools, databases, APIs, and file systems. Prior to MCP, every AI agent framework required custom, ad-hoc integrations. MCP establishes a universal, client-agnostic standard using JSON-RPC 2.0 messages over standard input/output (<code class="text-emerald-400 font-mono">stdio</code>) or Server-Sent Events (<code class="text-emerald-400 font-mono">SSE</code>).
        </p>

        <div class="grid grid-cols-1 md:grid-cols-3 gap-6 my-8">
          <div class="p-5 rounded-2xl bg-dark-900/80 border border-slate-800/80">
            <div class="text-2xl mb-2">🛠️</div>
            <h3 class="text-sm font-bold text-white mb-2">1. Executable Tools</h3>
            <p class="text-xs text-slate-400 leading-relaxed">
              Model-callable functions with strict JSON schema definitions for running SQL queries, creating GitHub PRs, automating browsers, or sending Slack notifications.
            </p>
          </div>
          <div class="p-5 rounded-2xl bg-dark-900/80 border border-slate-800/80">
            <div class="text-2xl mb-2">📄</div>
            <h3 class="text-sm font-bold text-white mb-2">2. Contextual Resources</h3>
            <p class="text-xs text-slate-400 leading-relaxed">
              File-like read interfaces providing real-time data, database schema inspections, live logs, or external documentation directly into the model's active context window.
            </p>
          </div>
          <div class="p-5 rounded-2xl bg-dark-900/80 border border-slate-800/80">
            <div class="text-2xl mb-2">💡</div>
            <h3 class="text-sm font-bold text-white mb-2">3. Pre-Engineered Prompts</h3>
            <p class="text-xs text-slate-400 leading-relaxed">
              Standardized prompt templates and system directives created by tool authors to guide the LLM's multi-step decision-making and tool chaining reliably.
            </p>
          </div>
        </div>

        <div class="p-6 rounded-2xl bg-emerald-500/5 border border-emerald-500/20">
          <h3 class="text-sm font-bold text-emerald-400 mb-2 flex items-center gap-2">
            <span>🛡️</span>
            <span>How MCPShelf's 0-10 Trust Score Security Rating Works</span>
          </h3>
          <p class="text-xs text-slate-300 leading-relaxed">
            Every server indexed on MCPShelf undergoes automated validation against official MCP specifications. Our pipeline audits npm/PyPI package integrity, checks static AST dependencies, inspects permission declarations (such as filesystem write vs read-only, socket networking, or arbitrary process execution), and incorporates community reviews to assign a cryptographic 0.0 to 10.0 Trust Score.
          </p>
        </div>
      </div>
    </section>

    <!-- ========================================================================= -->
    <!-- DEVELOPER ECOSYSTEM: NPX, PIP & METAPROTOCOL MCP SERVER                   -->
    <!-- ========================================================================= -->
    <section class="mb-16 py-12 px-6 sm:px-10 glass-card rounded-3xl border-white/10 relative overflow-hidden" id="ecosystem">
      <div class="max-w-6xl mx-auto">
        <div class="text-center mb-12">
          <span class="text-xs font-bold text-indigo-400 uppercase tracking-widest px-3 py-1 rounded-full bg-indigo-500/10 border border-indigo-500/20 mb-3 inline-block">
            Official Packages & Runtime Tooling
          </span>
          <h2 class="text-2xl sm:text-4xl font-extrabold text-white tracking-tight mt-2 mb-3">
            Built for Terminal-First Hackers, Python Agents & Stdio MCP Hosts
          </h2>
          <p class="text-sm sm:text-base text-slate-400 max-w-2xl mx-auto leading-relaxed">
            Query, audit, and install across ${catalog.length}+ Model Context Protocol servers and 634+ DevShelf tools using our official package ecosystem.
          </p>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-3 gap-6">
          <!-- Card 1: NPX Terminal TUI -->
          <div class="glass-card rounded-2xl p-6 border-white/[0.08] hover:border-indigo-500/40 transition flex flex-col justify-between">
            <div>
              <div class="flex items-center justify-between mb-4">
                <span class="w-10 h-10 rounded-xl bg-indigo-500/10 border border-indigo-500/25 flex items-center justify-center text-xl">
                  ⚡
                </span>
                <span class="text-[11px] font-mono px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                  npm v1.3.0
                </span>
              </div>
              <h3 class="text-lg font-bold text-white mb-2">Interactive Terminal TUI</h3>
              <p class="text-xs text-slate-400 leading-relaxed mb-4">
                Full-featured terminal browser. Navigate with arrow keys, filter by 8 categories, view trust scores, and copy 1-click JSON configurations directly inside your shell.
              </p>
            </div>
            <div>
              <div class="bg-black/70 rounded-xl p-3 border border-white/[0.06] font-mono text-xs text-slate-300 mb-3 overflow-x-auto">
                <div class="text-slate-400 mb-1"># Zero-install interactive explorer</div>
                <div class="text-indigo-300 font-semibold">npx @ritualdev-lab/mcpshelf explore</div>
              </div>
              <div class="flex items-center justify-between pt-2 border-t border-white/[0.06]">
                <a href="https://www.npmjs.com/package/@ritualdev-lab/mcpshelf" target="_blank" class="text-xs text-slate-400 hover:text-white transition flex items-center gap-1 font-mono">
                  npmjs.com &rarr;
                </a>
                <button type="button" onclick="navigator.clipboard.writeText('npx @ritualdev-lab/mcpshelf explore'); showToast('Copied NPX command!');" class="text-xs text-indigo-400 hover:text-indigo-300 font-semibold">
                  Copy Snippet
                </button>
              </div>
            </div>
          </div>

          <!-- Card 2: Python SDK & CLI -->
          <div class="glass-card rounded-2xl p-6 border-white/[0.08] hover:border-cyan-500/40 transition flex flex-col justify-between">
            <div>
              <div class="flex items-center justify-between mb-4">
                <span class="w-10 h-10 rounded-xl bg-cyan-500/10 border border-cyan-500/25 flex items-center justify-center text-xl">
                  🐍
                </span>
                <span class="text-[11px] font-mono px-2 py-0.5 rounded bg-cyan-500/10 text-cyan-400 border border-cyan-500/20">
                  PyPI v1.3.0
                </span>
              </div>
              <h3 class="text-lg font-bold text-white mb-2">Python SDK & CLI</h3>
              <p class="text-xs text-slate-400 leading-relaxed mb-4">
                Programmatic Python client for LangChain, AutoGen, CrewAI, and autonomous AI agents. Search, filter, and verify trust scores directly in Python code.
              </p>
            </div>
            <div>
              <div class="bg-black/70 rounded-xl p-3 border border-white/[0.06] font-mono text-xs text-slate-300 mb-3 overflow-x-auto">
                <div class="text-slate-400 mb-1"># Install from PyPI</div>
                <div class="text-cyan-300 font-semibold mb-1">pip install mcpshelf</div>
                <div class="text-slate-400">mcpshelf search database</div>
              </div>
              <div class="flex items-center justify-between pt-2 border-t border-white/[0.06]">
                <a href="https://pypi.org/project/mcpshelf/" target="_blank" class="text-xs text-slate-400 hover:text-white transition flex items-center gap-1 font-mono">
                  pypi.org &rarr;
                </a>
                <button type="button" onclick="navigator.clipboard.writeText('pip install mcpshelf'); showToast('Copied PIP command!');" class="text-xs text-cyan-400 hover:text-cyan-300 font-semibold">
                  Copy Snippet
                </button>
              </div>
            </div>
          </div>

          <!-- Card 3: Metaprotocol MCP Server -->
          <div class="glass-card rounded-2xl p-6 border-white/[0.08] hover:border-purple-500/40 transition flex flex-col justify-between">
            <div>
              <div class="flex items-center justify-between mb-4">
                <span class="w-10 h-10 rounded-xl bg-purple-500/10 border border-purple-500/25 flex items-center justify-center text-xl">
                  🤖
                </span>
                <span class="text-[11px] font-mono px-2 py-0.5 rounded bg-purple-500/10 text-purple-400 border border-purple-500/20">
                  Stdio Server
                </span>
              </div>
              <h3 class="text-lg font-bold text-white mb-2">MCPShelf Metaprotocol Server</h3>
              <p class="text-xs text-slate-400 leading-relaxed mb-4">
                Connect MCPShelf itself into Claude Desktop, Cursor, Windsurf, or Zed. Gives your AI assistant 5 tools to dynamically discover, audit, and configure new tools during runtime.
              </p>
            </div>
            <div>
              <div class="bg-black/70 rounded-xl p-3 border border-white/[0.06] font-mono text-xs text-slate-300 mb-3 overflow-x-auto">
                <pre class="text-purple-300 font-semibold text-[11px]">"mcpshelf": {
  "command": "npx",
  "args": ["-y", "@ritualdev-lab/mcpshelf", "mcp"]
}</pre>
              </div>
              <div class="flex items-center justify-between pt-2 border-t border-white/[0.06]">
                <a href="/servers/io-github-ritualdev-lab-mcpshelf.html" class="text-xs text-slate-400 hover:text-white transition flex items-center gap-1 font-mono">
                  Server Details &rarr;
                </a>
                <button type="button" onclick="copyMcpServerConfig()" class="text-xs text-purple-400 hover:text-purple-300 font-semibold">
                  Copy Config JSON
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- ========================================================================= -->
    <!-- AEO: Interactive Frequently Asked Questions (FAQ) Accordion               -->
    <!-- ========================================================================= -->
    <section class="mb-20 py-12 px-6 sm:px-10 glass-card rounded-3xl border-slate-800" id="faq">
      <div class="max-w-4xl mx-auto">
        <div class="text-center mb-10">
          <span class="text-xs font-bold text-emerald-400 uppercase tracking-widest px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 mb-3 inline-block">
            Frequently Asked Questions
          </span>
          <h2 class="text-2xl sm:text-3xl font-extrabold text-white tracking-tight mt-2 mb-3">
            Everything You Need to Know About MCPShelf
          </h2>
          <p class="text-sm text-slate-400 leading-relaxed">
            Quick answers for AI engineers, developers, and autonomous agent builders.
          </p>
        </div>

        <div class="space-y-4">
          <details class="group p-5 rounded-2xl bg-dark-900/70 border border-slate-800 hover:border-emerald-500/40 transition">
            <summary class="flex justify-between items-center cursor-pointer font-bold text-sm sm:text-base text-white list-none">
              <span>What is MCPShelf and how does it differ from other registries?</span>
              <span class="text-emerald-400 transition-transform group-open:rotate-180 text-lg">▾</span>
            </summary>
            <div class="mt-3 text-xs sm:text-sm text-slate-300 leading-relaxed border-t border-slate-800/80 pt-3">
              MCPShelf is the open, community-curated Model Context Protocol registry and AI Agent Stack Builder. Unlike basic directories, MCPShelf provides full-text multi-token OmniSearch (<0.5ms debounce), independent 0-10 Trust Score security audits, capability matrix tagging, an interactive terminal TUI (<code class="text-emerald-400 font-mono">npx @ritualdev-lab/mcpshelf explore</code>), and a multi-server bundle cart that exports merged configuration files for Claude Desktop, Cursor, Windsurf, and Zed in one click.
            </div>
          </details>

          <details class="group p-5 rounded-2xl bg-dark-900/70 border border-slate-800 hover:border-emerald-500/40 transition">
            <summary class="flex justify-between items-center cursor-pointer font-bold text-sm sm:text-base text-white list-none">
              <span>How do I install an MCP server into Claude Desktop?</span>
              <span class="text-emerald-400 transition-transform group-open:rotate-180 text-lg">▾</span>
            </summary>
            <div class="mt-3 text-xs sm:text-sm text-slate-300 leading-relaxed border-t border-slate-800/80 pt-3">
              Open Claude Desktop, navigate to <strong>Settings &gt; Developer &gt; Edit Config</strong> to open your <code class="text-emerald-400 font-mono">claude_desktop_config.json</code> file. On MCPShelf, click <strong>"Install"</strong> on any server card, copy the generated JSON block into your <code class="text-emerald-400 font-mono">mcpServers</code> object, save the file, and restart Claude Desktop. The new tools will appear instantly with a hammer icon in your chat window.
            </div>
          </details>

          <details class="group p-5 rounded-2xl bg-dark-900/70 border border-slate-800 hover:border-emerald-500/40 transition">
            <summary class="flex justify-between items-center cursor-pointer font-bold text-sm sm:text-base text-white list-none">
              <span>What is the MCPShelf AI Agent Stack Builder?</span>
              <span class="text-emerald-400 transition-transform group-open:rotate-180 text-lg">▾</span>
            </summary>
            <div class="mt-3 text-xs sm:text-sm text-slate-300 leading-relaxed border-t border-slate-800/80 pt-3">
              The AI Agent Stack Builder is a shopping-cart-like workflow tool. Click <strong>"+ Stack"</strong> on multiple servers (for example, PostgreSQL + GitHub + Slack + Puppeteer). MCPShelf dynamically merges them into a single configuration block for Claude Desktop, Cursor, Windsurf, or Zed, and provides a shareable URL (<code class="text-emerald-400 font-mono">?stack=...</code>) so your entire engineering team can run the exact same agent tooling stack.
            </div>
          </details>

          <details class="group p-5 rounded-2xl bg-dark-900/70 border border-slate-800 hover:border-emerald-500/40 transition">
            <summary class="flex justify-between items-center cursor-pointer font-bold text-sm sm:text-base text-white list-none">
              <span>How are MCP servers audited and security scored?</span>
              <span class="text-emerald-400 transition-transform group-open:rotate-180 text-lg">▾</span>
            </summary>
            <div class="mt-3 text-xs sm:text-sm text-slate-300 leading-relaxed border-t border-slate-800/80 pt-3">
              Every server is evaluated on a 0.0 to 10.0 Trust Score scale using automated JSON schema validation, static code analysis, permission scope auditing (such as filesystem read/write, network sockets, or subprocess spawning), community reviews, and transport sandboxing. Servers rated 9.5+ earn the Gold Security Shield badge.
            </div>
          </details>

          <details class="group p-5 rounded-2xl bg-dark-900/70 border border-slate-800 hover:border-emerald-500/40 transition">
            <summary class="flex justify-between items-center cursor-pointer font-bold text-sm sm:text-base text-white list-none">
              <span>Can I browse and configure MCP servers from the terminal?</span>
              <span class="text-emerald-400 transition-transform group-open:rotate-180 text-lg">▾</span>
            </summary>
            <div class="mt-3 text-xs sm:text-sm text-slate-300 leading-relaxed border-t border-slate-800/80 pt-3">
              Yes! Run <code class="text-emerald-400 font-mono font-bold">npx @ritualdev-lab/mcpshelf explore</code> in any terminal. This launches an interactive, keyboard-driven Terminal User Interface (TUI) allowing you to search, filter by category, and copy client-ready JSON snippets without ever opening a web browser.
            </div>
          </details>

          <details class="group p-5 rounded-2xl bg-dark-900/70 border border-slate-800 hover:border-emerald-500/40 transition">
            <summary class="flex justify-between items-center cursor-pointer font-bold text-sm sm:text-base text-white list-none">
              <span>How can developers submit their own MCP server to MCPShelf?</span>
              <span class="text-emerald-400 transition-transform group-open:rotate-180 text-lg">▾</span>
            </summary>
            <div class="mt-3 text-xs sm:text-sm text-slate-300 leading-relaxed border-t border-slate-800/80 pt-3">
              Developers can submit open-source MCP servers via our web portal at <a href="/submit.html" class="text-emerald-400 underline font-semibold">mcp.ritualdev.in/submit.html</a> or programmatically via the automated REST API endpoint <code class="text-emerald-400 font-mono">POST /api/v1/submit</code>. Submissions undergo automated schema validation and initial security scoring upon receipt.
            </div>
          </details>
        </div>
      </div>
    </section>
  </main>

  <!-- Floating Multi-Server Stack Builder Drawer -->
  <div id="stackDrawer" class="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 bg-slate-900/95 border-2 border-emerald-500/50 rounded-2xl shadow-2xl px-6 py-4 backdrop-blur-2xl flex items-center gap-6 transition-all duration-300 translate-y-32 opacity-0 pointer-events-none max-w-3xl w-[92vw]">
    <div class="flex items-center gap-3 overflow-hidden">
      <span class="text-2xl animate-bounce">🎒</span>
      <div>
        <div class="text-xs font-bold text-white flex items-center gap-2">
          <span>My AI Agent Tool Stack</span>
          <span id="stackCountBadge" class="px-2 py-0.5 rounded-full bg-emerald-500 text-black text-[10px] font-extrabold shadow">0 tools</span>
        </div>
        <div id="stackPreviewNames" class="text-[11px] text-slate-400 truncate max-w-xs sm:max-w-md"></div>
      </div>
    </div>
    <div class="flex items-center gap-2 shrink-0 ml-auto">
      <button onclick="openBundleModal()" class="px-4 py-2 rounded-xl text-xs font-bold bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 text-black transition shadow-lg shadow-emerald-500/20 flex items-center gap-1.5">
        <span>⚡</span>
        <span>Export Config Bundle</span>
      </button>
      <button onclick="clearStack()" class="p-2 text-slate-400 hover:text-white text-xs font-bold rounded-lg hover:bg-slate-800 transition" title="Clear Stack">✕</button>
    </div>
  </div>

  <!-- Multi-Server Bundle Export Modal -->
  <div id="bundleModal" class="fixed inset-0 z-50 hidden bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
    <div class="glass-card max-w-3xl w-full rounded-3xl p-6 sm:p-8 border-slate-700 shadow-2xl relative max-h-[92vh] overflow-y-auto">
      <button onclick="closeBundleModal()" class="absolute top-5 right-5 text-slate-400 hover:text-white text-xl font-bold">&times;</button>
      <div class="flex items-center gap-2 text-xs font-bold text-emerald-400 uppercase tracking-wider mb-1">
        <span>🎒</span> Multi-Server Stack Blueprint Exporter
      </div>
      <h3 class="text-2xl font-bold text-white mb-2">Unified AI Agent Stack Blueprint</h3>
      <p class="text-xs text-slate-400 mb-3">
        Save named blueprints locally, share via URL, preview the architecture diagram, and export all <span id="bundleToolCount" class="text-emerald-400 font-bold">0</span> selected MCP servers.
      </p>

      <!-- Named Blueprint Controls & Pre-Built Templates -->
      <div class="mb-4 p-3 rounded-2xl bg-slate-900/90 border border-slate-800 space-y-2.5 text-xs">
        <div class="flex flex-wrap items-center gap-2">
          <input type="text" id="bundleStackName" placeholder="Stack Blueprint Name (e.g. Indie AI Stack)" class="flex-1 min-w-[180px] bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-emerald-500" oninput="onStackNameInput()" />
          <button onclick="saveCurrentBlueprint()" class="px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 font-semibold transition">💾 Save Blueprint</button>
          <select id="savedBlueprintsSelect" onchange="loadSavedBlueprint(this.value)" class="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-emerald-500">
            <option value="">Saved Blueprints (0)</option>
          </select>
        </div>
        <div class="flex flex-wrap items-center gap-1.5">
          <span class="text-[11px] font-mono text-slate-400 mr-1">⚡ Templates:</span>
          ${BUILTIN_BLUEPRINTS.map(bp => `<button type="button" onclick="applyBuiltinBlueprint('${escapeHtml(bp.key)}')" class="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-slate-700 text-[11px] font-medium transition">${escapeHtml(bp.name)}</button>`).join('')}
        </div>
      </div>

      <!-- Context Token Footprint Estimator Meter -->
      <div class="mb-4 p-3 rounded-2xl bg-slate-900/90 border border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div class="flex items-center gap-2.5">
          <span class="text-xl">🪙</span>
          <div>
            <div class="flex items-center gap-2">
              <span class="text-slate-300 font-semibold">Context Footprint:</span>
              <strong id="bundleTokenCount" class="text-emerald-400 font-mono text-sm">0 tokens</strong>
              <span id="bundleTokenPercent" class="text-[11px] text-slate-400 font-mono">(~0.0% of 200k)</span>
            </div>
            <p class="text-[11px] text-slate-400">Live token overhead loaded into your LLM context window each conversation turn</p>
          </div>
        </div>
        <span id="bundleTokenBadge" class="px-2.5 py-1 rounded-lg text-xs font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
          Safe Context (&lt; 2k)
        </span>
      </div>

      <!-- Environment Variables Auto-Prompt Form -->
      <div id="bundleEnvVarsContainer" class="mb-4 p-4 rounded-2xl bg-slate-900/90 border border-slate-800 hidden">
        <div class="flex items-center justify-between mb-2 pb-2 border-b border-slate-800">
          <span class="text-xs font-bold text-amber-300 flex items-center gap-1.5">
            <span>🔑</span> Required Environment Variables
          </span>
          <span class="text-[11px] text-slate-400">Values replace placeholders in real-time</span>
        </div>
        <div id="bundleEnvFields" class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs mt-2"></div>
      </div>

      <!-- Client Tabs -->
      <div class="flex border-b border-slate-700 mb-4 text-xs font-semibold overflow-x-auto gap-2 pb-1">
        <button onclick="switchBundleTab('cursor')" id="btab-cursor" class="btab-btn active px-3.5 py-2 border-b-2 border-brand-500 text-brand-400 whitespace-nowrap">Cursor (.cursor/mcp.json)</button>
        <button onclick="switchBundleTab('claude')" id="btab-claude" class="btab-btn px-3.5 py-2 text-slate-400 hover:text-white whitespace-nowrap">Claude Desktop</button>
        <button onclick="switchBundleTab('windsurf')" id="btab-windsurf" class="btab-btn px-3.5 py-2 text-slate-400 hover:text-white whitespace-nowrap">Windsurf</button>
        <button onclick="switchBundleTab('cline')" id="btab-cline" class="btab-btn px-3.5 py-2 text-slate-400 hover:text-white whitespace-nowrap">Cline (VS Code)</button>
        <button onclick="switchBundleTab('zed')" id="btab-zed" class="btab-btn px-3.5 py-2 text-slate-400 hover:text-white whitespace-nowrap">Zed Editor</button>
        <button onclick="switchBundleTab('vscode')" id="btab-vscode" class="btab-btn px-3.5 py-2 text-slate-400 hover:text-white whitespace-nowrap">Generic VS Code</button>
        <button onclick="switchBundleTab('terminal')" id="btab-terminal" class="btab-btn px-3.5 py-2 text-slate-400 hover:text-white whitespace-nowrap">Chained CLI</button>
        <button onclick="switchBundleTab('diagram')" id="btab-diagram" class="btab-btn px-3.5 py-2 text-cyan-300 hover:text-white whitespace-nowrap">🏗️ Architecture &amp; Mermaid</button>
      </div>

      <!-- Interactive SVG Architecture Diagram Container -->
      <div id="bundleDiagramContainer" class="hidden mb-4"></div>

      <!-- Config Code Box -->
      <div class="relative mb-4">
        <pre id="bundleCode" class="bg-dark-950 border border-slate-800 rounded-2xl p-4 text-xs text-emerald-300 font-mono overflow-x-auto max-h-72"></pre>
        <button onclick="copyBundleSnippet()" id="bundleCopyBtn" class="absolute top-3 right-3 px-3 py-1.5 text-xs font-bold rounded-lg bg-emerald-500 hover:bg-emerald-400 text-black transition shadow">
          Copy All
        </button>
      </div>

      <!-- Embeddable GitHub Profile Stack Card -->
      <div class="mb-4 p-3.5 rounded-2xl bg-slate-900/90 border border-indigo-500/30 space-y-2.5">
        <div class="flex items-center justify-between flex-wrap gap-2">
          <span class="text-xs font-bold text-indigo-300 flex items-center gap-1.5">
            <span>🪪</span> Embeddable GitHub Profile Stack Card
          </span>
          <button type="button" onclick="copyBundleStackCardMarkdown()" class="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-bold transition">
            📋 Copy Profile Card Markdown
          </button>
        </div>
        <div class="overflow-x-auto rounded-xl bg-slate-950 p-2 border border-slate-800">
          <img id="bundleStackCardImg" src="/api/v1/badges/stacks/custom.svg" alt="MCPShelf Stack Card Preview" class="max-w-full h-auto rounded-lg" />
        </div>
        <code id="bundleStackCardMd" class="block text-[10px] font-mono text-emerald-300 bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 overflow-x-auto select-all">[![AI Agent Stack](https://mcp.ritualdev.in/api/v1/badges/stacks/custom.svg)](https://mcp.ritualdev.in)</code>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-3 text-xs pt-2 border-t border-slate-800">
        <span id="bundleTabPath" class="text-slate-400 text-[11px] font-mono">File: .cursor/mcp.json</span>
        <div class="flex flex-wrap items-center gap-2">
          <a id="bundleDeepLinkBtn" href="#" class="px-3 py-1.5 rounded-lg bg-cyan-600/20 hover:bg-cyan-600/30 text-cyan-300 border border-cyan-500/30 font-semibold transition flex items-center gap-1.5">
            <span>⚡</span>
            <span>1-Click Install Deep Link</span>
          </a>
          <button onclick="downloadBundleJson()" class="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 font-semibold transition">
            💾 Download .json
          </button>
          <button onclick="copyShareStackUrl()" class="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-emerald-400 border border-emerald-500/30 font-semibold transition">
            🔗 Share Stack
          </button>
        </div>
      </div>
    </div>
  </div>

  <!-- Side-by-Side Server Comparison Matrix Modal -->
  <div id="compareModal" class="fixed inset-0 z-50 hidden bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
    <div class="glass-card max-w-6xl w-full rounded-3xl p-6 sm:p-8 border-slate-700 shadow-2xl relative max-h-[92vh] overflow-y-auto">
      <button onclick="closeCompareModal()" class="absolute top-5 right-5 text-slate-400 hover:text-white text-xl font-bold">&times;</button>
      <div class="flex items-center gap-2 text-xs font-bold text-amber-400 uppercase tracking-wider mb-1">
        <span>⚖️</span> Side-by-Side Server Matrix
      </div>
      <h3 class="text-2xl font-bold text-white mb-2">Compare 2–4 MCP Servers</h3>
      <p class="text-xs text-slate-400 mb-4">Compare trust posture, SkillPrism compacted context cost, runtime, transport, env requirements, and activity signals side-by-side.</p>
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 mb-5 text-xs">
        <select id="compareSelect0" onchange="renderCompareMatrix()" class="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-slate-200"></select>
        <select id="compareSelect1" onchange="renderCompareMatrix()" class="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-slate-200"></select>
        <select id="compareSelect2" onchange="renderCompareMatrix()" class="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-slate-200"></select>
        <select id="compareSelect3" onchange="renderCompareMatrix()" class="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-slate-200"></select>
      </div>
      <div id="compareMatrixContainer" class="overflow-x-auto"></div>
    </div>
  </div>

  <!-- Tool & Prompt Schema Explorer Drawer -->
  <div id="schemaDrawer" class="fixed inset-0 z-50 hidden bg-black/75 backdrop-blur-sm flex justify-end">
    <div class="w-full sm:w-[580px] md:w-[680px] bg-[#0c101a] border-l border-slate-800 h-full flex flex-col shadow-2xl p-6 overflow-y-auto">
      <!-- Drawer Header -->
      <div class="flex items-start justify-between pb-4 border-b border-slate-800 mb-4">
        <div>
          <div class="flex flex-wrap items-center gap-2 mb-2">
            <span id="drawerCategory" class="text-[11px] font-bold px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/25 text-emerald-400">Category</span>
            <span id="drawerTrust" class="text-[11px] font-bold px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300">🛡️ 9/10</span>
            <span id="drawerRisk" class="text-[11px] font-bold px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300">Low Risk</span>
            <span id="drawerTokens" class="text-[11px] font-mono px-2 py-0.5 rounded bg-cyan-500/10 border border-cyan-500/25 text-cyan-300">🪙 ~140 tokens</span>
          </div>
          <h3 id="drawerTitle" class="text-xl font-bold text-white mb-1">Server Name</h3>
          <p id="drawerDesc" class="text-xs text-slate-400 leading-relaxed">Server description</p>
        </div>
        <button onclick="closeSchemaDrawer()" class="p-2 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition text-xl font-bold">&times;</button>
      </div>

      <!-- Drawer Tabs -->
      <div class="flex border-b border-slate-800 text-xs font-semibold mb-4 space-x-2 pb-1">
        <button onclick="switchDrawerTab('tools')" id="dtab-tools" class="dtab-btn px-3 py-2 border-b-2 border-emerald-400 text-emerald-400">🛠️ Tools (<span id="drawerToolsCount">0</span>)</button>
        <button onclick="switchDrawerTab('prompts')" id="dtab-prompts" class="dtab-btn px-3 py-2 border-b-2 border-transparent text-slate-400 hover:text-white">💬 Prompts (<span id="drawerPromptsCount">0</span>)</button>
        <button onclick="switchDrawerTab('resources')" id="dtab-resources" class="dtab-btn px-3 py-2 border-b-2 border-transparent text-slate-400 hover:text-white">📁 Resources (<span id="drawerResourcesCount">0</span>)</button>
        <button onclick="switchDrawerTab('raw')" id="dtab-raw" class="dtab-btn px-3 py-2 border-b-2 border-transparent text-slate-400 hover:text-white">📄 Raw Schema</button>
      </div>

      <!-- Drawer Content Panes -->
      <div id="drawerToolsPane" class="flex-1 space-y-4 overflow-y-auto"></div>
      <div id="drawerPromptsPane" class="flex-1 space-y-3 overflow-y-auto hidden"></div>
      <div id="drawerResourcesPane" class="flex-1 space-y-3 overflow-y-auto hidden"></div>
      <div id="drawerRawPane" class="flex-1 overflow-y-auto hidden">
        <pre id="drawerRawCode" class="bg-slate-950 p-4 rounded-xl border border-slate-800 text-xs text-emerald-300 font-mono overflow-x-auto"></pre>
      </div>

      <!-- Drawer Footer Actions -->
      <div class="pt-4 mt-4 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div class="flex items-center gap-2">
          <button id="drawerStackBtn" class="px-3 py-2 text-xs font-bold rounded-xl bg-white/[0.04] hover:bg-white/[0.08] text-slate-300 border border-white/[0.08] transition flex items-center gap-1.5">
            <span>+</span> <span>Add to Stack</span>
          </button>
          <button id="drawerInstallBtn" class="px-3 py-2 text-xs font-bold rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white transition flex items-center gap-1.5">
            <span>⚡</span> <span>Install Snippet</span>
          </button>
        </div>
        <div class="flex items-center gap-1.5">
          <a id="drawerCursorDeepLink" href="#" class="px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-slate-700 transition" title="1-Click Open in Cursor">
            ⚡ Cursor
          </a>
          <a id="drawerVsCodeDeepLink" href="#" class="px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-slate-800 hover:bg-slate-700 text-purple-300 border border-slate-700 transition" title="1-Click Open in VS Code / Cline">
            ⚡ VS Code
          </a>
        </div>
      </div>
    </div>
  </div>

  <!-- Standard 1-Click Install Modal -->
  <div id="installModal" class="fixed inset-0 z-50 hidden bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
    <div class="glass-card max-w-xl w-full rounded-3xl p-6 border-slate-700 shadow-2xl relative">
      <button onclick="closeInstallModal()" class="absolute top-4 right-4 text-slate-400 hover:text-white text-lg">&times;</button>
      <div class="flex items-start justify-between mb-3">
        <div>
          <h3 id="modalTitle" class="text-xl font-bold text-white mb-0.5">Install MCP Server</h3>
          <p id="modalSubtitle" class="text-xs text-slate-400">Choose your AI client to copy configuration or deep link directly</p>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          <a id="installCursorDeepLink" href="#" class="px-2.5 py-1 text-xs font-bold rounded-lg bg-cyan-600/20 text-cyan-300 border border-cyan-500/30 hover:bg-cyan-600/30 transition flex items-center gap-1">
            ⚡ Cursor
          </a>
          <a id="installVsCodeDeepLink" href="#" class="px-2.5 py-1 text-xs font-bold rounded-lg bg-purple-600/20 text-purple-300 border border-purple-500/30 hover:bg-purple-600/30 transition flex items-center gap-1">
            ⚡ VS Code
          </a>
        </div>
      </div>

      <!-- Client Tabs -->
      <div class="flex border-b border-slate-700 mb-4 text-xs font-semibold overflow-x-auto">
        <button onclick="switchTab('claude')" id="tab-claude" class="tab-btn active px-4 py-2 border-b-2 border-brand-500 text-brand-400">Claude Desktop</button>
        <button onclick="switchTab('cursor')" id="tab-cursor" class="tab-btn px-4 py-2 text-slate-400 hover:text-white">Cursor</button>
        <button onclick="switchTab('windsurf')" id="tab-windsurf" class="tab-btn px-4 py-2 text-slate-400 hover:text-white">Windsurf</button>
        <button onclick="switchTab('zed')" id="tab-zed" class="tab-btn px-4 py-2 text-slate-400 hover:text-white">Zed</button>
        <button onclick="switchTab('vscode')" id="tab-vscode" class="tab-btn px-4 py-2 text-slate-400 hover:text-white">VS Code</button>
        <button onclick="switchTab('terminal')" id="tab-terminal" class="tab-btn px-4 py-2 text-slate-400 hover:text-white">CLI</button>
      </div>

      <!-- Config Code Box -->
      <div class="relative mb-4">
        <pre id="modalCode" class="bg-dark-950 border border-slate-800 rounded-xl p-4 text-xs text-emerald-300 font-mono overflow-x-auto max-h-60"></pre>
        <button onclick="copySnippet()" id="copyBtn" class="absolute top-2.5 right-2.5 px-3 py-1 text-xs font-semibold rounded bg-emerald-500 hover:bg-emerald-400 text-black transition">
          Copy
        </button>
      </div>

      <div class="text-[11px] text-slate-400 flex items-center justify-between">
        <span id="tabPath">File: claude_desktop_config.json</span>
        <a id="modalDocsLink" href="#" target="_blank" class="text-brand-400 hover:underline">View Repository &rarr;</a>
      </div>
    </div>
  </div>

  <!-- Floating Back to Top Button -->
  <button id="backToTopBtn" onclick="scrollToTop()" class="fixed bottom-6 right-6 z-40 px-4 py-2.5 rounded-full glass-pill text-xs font-semibold text-slate-300 hover:text-white hover:border-indigo-500/50 hover:shadow-[0_0_25px_rgba(99,102,241,0.25)] transition-all duration-300 translate-y-24 opacity-0 pointer-events-none flex items-center gap-2 group shadow-2xl">
    <span class="w-5 h-5 rounded-full bg-indigo-500/20 text-indigo-400 flex items-center justify-center text-xs group-hover:-translate-y-0.5 transition-transform font-bold">↑</span>
    <span>Back to Top</span>
    <span id="scrollProgress" class="text-[10px] font-mono text-slate-400 px-1.5 py-0.5 rounded bg-black/40">0%</span>
  </button>

  <!-- Footer -->
  <footer class="border-t border-slate-800 bg-dark-950 py-12 text-center text-xs text-slate-400">
    <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-4">
      <p>&copy; 2026 MCPShelf. Open-source under Apache-2.0. Built with ⚡ by <a href="https://ritualdev.in" class="text-indigo-300 underline hover:text-indigo-200">RitualDev Lab</a>.</p>
      <div class="flex flex-wrap items-center justify-center gap-x-5 gap-y-2">
        <a href="#compatibility" class="hover:text-emerald-400">Compatibility Matrix</a>
        <a href="#faq" class="hover:text-emerald-400">FAQ</a>
        <a href="/digest.html" class="hover:text-slate-300">Weekly Digest</a>
        <a href="/feed.xml" class="hover:text-slate-300">RSS 2.0 Feed</a>
        <a href="/feed.json" class="hover:text-slate-300">JSON Feed 1.1</a>
        <a href="/sitemap.xml" class="hover:text-slate-300">Sitemap</a>
        <a href="/llms.txt" class="hover:text-slate-300">llms.txt</a>
        <a href="/llms-full.txt" class="hover:text-slate-300">llms-full.txt</a>
        <a href="/boost.html" class="hover:text-slate-300">Promote Server</a>
        <a href="/submit.html" class="hover:text-slate-300">Submit Registry</a>
        <a href="https://github.com/RitualDev-Lab/MCPShelf" target="_blank" class="hover:text-slate-300">GitHub</a>
        <a href="https://github.com/sponsors/RitualDev-Lab" target="_blank" class="hover:text-pink-300">Sponsor</a>
        <iframe src="https://github.com/sponsors/RitualDev-Lab/button" title="Sponsor RitualDev-Lab" height="32" width="114" style="border: 0; border-radius: 6px;"></iframe>
      </div>
    </div>
  </footer>

  <!-- Embedded In-Memory Catalog for Instant Search -->
  <script>
    let CATALOG = ${JSON.stringify(initialSlice)};
    let catalogLoaded = false;
    let catalogLoadPromise = null;
    let activeCategory = 'all';
    let activeClient = 'all';
    let activeSecurity = 'all';
    let currentViewMode = 'grid';
    let currentServer = null;
    let currentTab = 'claude';
    let currentBundleTab = 'claude';
    const selectedStack = new Set();
    let currentStackName = 'Custom Agent Stack';
    const selectedCompare = [];
    const BUILTIN_BLUEPRINTS_DATA = ${JSON.stringify(BUILTIN_BLUEPRINTS)};
    const BLUEPRINTS_STORAGE_KEY = 'mcpshelf_saved_blueprints';
    let currentFilteredList = CATALOG;
    let displayLimit = 24;
    const PAGE_SIZE = 24;
    const cardCache = new Map();

    async function ensureFullCatalog() {
      if (catalogLoaded) return CATALOG;
      if (!catalogLoadPromise) {
        catalogLoadPromise = fetch('/data.json')
          .then(res => (res.ok ? res.json() : []))
          .then(data => {
            if (Array.isArray(data) && data.length > 0) {
              data.sort((a, b) => {
                const boostWeightA = a.boost?.tier === 'hero' ? 3 : a.boost?.tier === 'spotlight' ? 2 : 0;
                const boostWeightB = b.boost?.tier === 'hero' ? 3 : b.boost?.tier === 'spotlight' ? 2 : 0;
                if (boostWeightA !== boostWeightB) return boostWeightB - boostWeightA;
                return b.trustScore - a.trustScore;
              });
              CATALOG = data;
              catalogLoaded = true;
              if (
                !searchInput.value.trim() &&
                activeCategory === 'all' &&
                activeClient === 'all' &&
                activeSecurity === 'all' &&
                document.getElementById('sortSelect').value === 'trending'
              ) {
                currentFilteredList = CATALOG;
              }
            }
            return CATALOG;
          })
          .catch(() => CATALOG);
      }
      return catalogLoadPromise;
    }

    // DOM Elements
    const searchInput = document.getElementById('searchInput');
    const searchClearBtn = document.getElementById('searchClearBtn');
    const cardsGrid = document.getElementById('cardsGrid');
    const emptyState = document.getElementById('emptyState');
    const resultCount = document.getElementById('resultCount');
    const resetFiltersBtn = document.getElementById('resetFiltersBtn');
    const stackDrawer = document.getElementById('stackDrawer');
    const stackCountBadge = document.getElementById('stackCountBadge');
    const stackPreviewNames = document.getElementById('stackPreviewNames');
    const navStackCount = document.getElementById('navStackCount');

    // Debounce search
    let searchDebounceTimer = null;
    searchInput.addEventListener('input', () => {
      searchClearBtn.classList.toggle('hidden', !searchInput.value);
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = setTimeout(() => {
        triggerFilter();
      }, 30);
    });

    window.addEventListener('keydown', (e) => {
      if ((e.key === '/' || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k')) && document.activeElement !== searchInput) {
        e.preventDefault();
        searchInput.focus();
        searchInput.select();
      }
      if (e.key === 'Escape') {
        if (!document.getElementById('installModal').classList.contains('hidden')) {
          closeInstallModal();
        } else if (!document.getElementById('bundleModal').classList.contains('hidden')) {
          closeBundleModal();
        } else if (searchInput.value) {
          clearSearch();
        }
      }
    });

    function clearSearch() {
      searchInput.value = '';
      searchClearBtn.classList.add('hidden');
      triggerFilter();
      searchInput.focus();
    }

    function quickSearch(tag) {
      searchInput.value = tag;
      searchClearBtn.classList.remove('hidden');
      triggerFilter();
    }

    function filterCategory(cat) {
      activeCategory = cat;
      document.querySelectorAll('.cat-pill').forEach(b => {
        const isMatch = b.dataset.cat === cat;
        b.classList.toggle('active', isMatch);
        b.classList.toggle('bg-brand-500', isMatch);
        b.classList.toggle('text-black', isMatch);
        b.classList.toggle('bg-slate-900/80', !isMatch);
        b.classList.toggle('text-slate-300', !isMatch);
      });
      triggerFilter();
    }

    function filterClient(client) {
      activeClient = client;
      document.querySelectorAll('.client-pill').forEach(b => {
        const isMatch = b.dataset.client === client;
        b.classList.toggle('active', isMatch);
        b.classList.toggle('bg-emerald-500/10', isMatch);
        b.classList.toggle('text-emerald-400', isMatch);
        b.classList.toggle('border-emerald-500/30', isMatch);
        b.classList.toggle('bg-slate-900', !isMatch);
        b.classList.toggle('text-slate-400', !isMatch);
        b.classList.toggle('border-slate-800', !isMatch);
      });
      triggerFilter();
    }

    function filterSecurity(sec) {
      activeSecurity = sec;
      document.querySelectorAll('.sec-pill').forEach(b => {
        const isMatch = b.dataset.sec === sec;
        b.classList.toggle('active', isMatch);
        b.classList.toggle('bg-emerald-500/10', isMatch);
        b.classList.toggle('text-emerald-400', isMatch);
        b.classList.toggle('border-emerald-500/30', isMatch);
        b.classList.toggle('bg-slate-900', !isMatch);
        b.classList.toggle('text-slate-400', !isMatch);
        b.classList.toggle('border-slate-800', !isMatch);
      });
      triggerFilter();
    }

    function setViewMode(mode) {
      currentViewMode = mode;
      const gridBtn = document.getElementById('viewGridBtn');
      const tableBtn = document.getElementById('viewTableBtn');

      if (mode === 'grid') {
        gridBtn.className = 'p-1 rounded text-emerald-400 bg-slate-800';
        tableBtn.className = 'p-1 rounded text-slate-400 hover:text-white';
        cardsGrid.className = 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5';
      } else {
        tableBtn.className = 'p-1 rounded text-emerald-400 bg-slate-800';
        gridBtn.className = 'p-1 rounded text-slate-400 hover:text-white';
        cardsGrid.className = 'grid grid-cols-1 gap-3';
      }
    }

    function resetAllFilters() {
      searchInput.value = '';
      searchClearBtn.classList.add('hidden');
      activeCategory = 'all';
      activeClient = 'all';
      activeSecurity = 'all';
      document.getElementById('sortSelect').value = 'trending';

      document.querySelectorAll('.cat-pill').forEach(b => {
        const isAll = b.dataset.cat === 'all';
        b.classList.toggle('active', isAll);
        b.classList.toggle('bg-brand-500', isAll);
        b.classList.toggle('text-black', isAll);
        b.classList.toggle('bg-slate-900/80', !isAll);
        b.classList.toggle('text-slate-300', !isAll);
      });

      filterClient('all');
      filterSecurity('all');
    }

    // Comprehensive Multi-Field Search & Filter Engine
    async function triggerFilter(resetPaging = true) {
      await ensureFullCatalog();
      if (resetPaging) {
        displayLimit = PAGE_SIZE;
      }
      const q = searchInput.value.toLowerCase().trim();
      const sort = document.getElementById('sortSelect').value;
      const tokens = q ? q.split(/\\s+/).filter(Boolean) : [];

      const isFiltered = q || activeCategory !== 'all' || activeClient !== 'all' || activeSecurity !== 'all';
      resetFiltersBtn.classList.toggle('hidden', !isFiltered);

      // Filter catalog
      let visibleServers = CATALOG.filter(server => {
        // Category check
        if (activeCategory !== 'all' && server.category?.toLowerCase() !== activeCategory.toLowerCase()) {
          return false;
        }

        // Security check
        if (activeSecurity === 'gold' && server.trustScore < 9.5) {
          return false;
        }

        // Client check
        if (activeClient !== 'all') {
          if (activeClient === 'zed' && !server.packageIdentifier && !server.id) return false;
        }

        // Full-Text Token search
        if (tokens.length > 0) {
          const searchable = \`\${server.title || ''} \${server.id || ''} \${server.description || ''} \${server.category || ''} \${server.packageIdentifier || ''} \${server.author || ''}\`.toLowerCase();
          for (const t of tokens) {
            if (!searchable.includes(t)) return false;
          }
        }

        return true;
      });

      // Sorting
      visibleServers.sort((a, b) => {
        if (sort === 'trending') {
          const boostWeightA = a.boost?.tier === 'hero' ? 3 : a.boost?.tier === 'spotlight' ? 2 : 0;
          const boostWeightB = b.boost?.tier === 'hero' ? 3 : b.boost?.tier === 'spotlight' ? 2 : 0;
          if (boostWeightA !== boostWeightB) return boostWeightB - boostWeightA;
          return b.trustScore - a.trustScore;
        }
        if (sort === 'trust') return b.trustScore - a.trustScore;
        if (sort === 'installs') return (b.estimatedInstalls || 0) - (a.estimatedInstalls || 0);
        if (sort === 'rating') return (b.averageRating || 0) - (a.averageRating || 0);
        if (sort === 'alphabetical') return a.title.localeCompare(b.title);
        return 0;
      });

      // Update Category Dynamic Counts
      const counts = { all: visibleServers.length };
      visibleServers.forEach(s => {
        const cat = s.category?.toLowerCase();
        counts[cat] = (counts[cat] || 0) + 1;
      });

      document.querySelectorAll('.cat-pill').forEach(b => {
        const c = b.dataset.cat;
        const span = document.getElementById('cat-count-' + c);
        if (span) span.textContent = counts[c] || 0;
      });

      currentFilteredList = visibleServers;
      renderVisibleSlice();
    }

    function slugifyClient(id) {
      return String(id || '').replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase();
    }

    function getClientCapabilities(server) {
      const caps = [];
      const text = ((server.title || '') + ' ' + (server.description || '') + ' ' + (server.category || '') + ' ' + (server.id || '')).toLowerCase();
      if (text.includes('database') || text.includes('sql') || text.includes('storage') || text.includes('postgres') || text.includes('mongo') || text.includes('sqlite') || text.includes('redis') || text.includes('db') || server.category === 'databases') {
        caps.push({ icon: '🗄️', label: 'Database' });
      }
      if (text.includes('file') || text.includes('filesystem') || text.includes('dir') || text.includes('ast') || text.includes('code') || text.includes('git') || text.includes('repo')) {
        caps.push({ icon: '📁', label: 'Filesystem' });
      }
      if (text.includes('web') || text.includes('http') || text.includes('browser') || text.includes('scrape') || text.includes('api') || text.includes('network') || text.includes('fetch') || text.includes('url') || server.category === 'web-automation') {
        caps.push({ icon: '🌐', label: 'Network' });
      }
      if (text.includes('exec') || text.includes('process') || text.includes('terminal') || text.includes('shell') || text.includes('command') || text.includes('docker') || text.includes('cli')) {
        caps.push({ icon: '⚙️', label: 'Process' });
      }
      if (server.trustScore >= 9.0) {
        caps.push({ icon: '🔒', label: 'Sandboxed' });
      }
      return caps;
    }

    function resolveClientTokenFootprint(server) {
      if (!server) return 120;
      const direct = server.tokenFootprint;
      if (typeof direct === 'number' && Number.isFinite(direct)) return direct;
      if (direct && typeof direct.totalTokensEstimated === 'number' && Number.isFinite(direct.totalTokensEstimated)) return direct.totalTokensEstimated;
      const nested = server.capabilities && server.capabilities.tokenFootprint;
      if (typeof nested === 'number' && Number.isFinite(nested)) return nested;
      if (nested && typeof nested.totalTokensEstimated === 'number' && Number.isFinite(nested.totalTokensEstimated)) return nested.totalTokensEstimated;
      return 120;
    }

    function createServerCardElement(server) {
      const slug = slugifyClient(server.id);
      const boost = server.boost;
      const caps = getClientCapabilities(server);
      const tokens = resolveClientTokenFootprint(server);
      const compactedTokens = server.compactedTokenFootprint || Math.max(20, Math.round(tokens * 0.35));
      const sandboxScore = typeof server.sandboxScore === 'number' ? server.sandboxScore : 8.5;
      const sandboxTier = server.sandboxTier || 'Safe-for-Agents';
      const sandboxClass = sandboxTier === 'Zero-Leak Verified'
        ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
        : sandboxTier === 'Safe-for-Agents'
          ? 'bg-sky-500/15 border-sky-500/30 text-sky-300'
          : 'bg-amber-500/10 border-amber-500/30 text-amber-300';
      const safeId = escapeHtml(server.id);
      const safeTitle = escapeHtml(server.title);
      const isRitual = server.name && server.name.startsWith('io.github.RitualDev-Lab/');
      const trustClass = server.trustScore >= 9.0 ? 'text-emerald-400 bg-emerald-500/10 border-emerald-500/25' : 'text-amber-300 bg-amber-500/10 border-amber-500/25';
      const riskClass = server.riskTier === 'High' ? 'bg-red-500/10 border-red-500/30 text-red-400' : server.riskTier === 'Elevated' ? 'bg-amber-500/10 border-amber-500/30 text-amber-300' : 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300';
      const envCount = server.envVars && server.envVars.length > 0 ? server.envVars.length : 0;
      const envLabel = envCount > 0 ? ('🔑 ' + envCount + ' Key' + (envCount > 1 ? 's' : '')) : '🛡️ 0 Keys';
      const toolCount = (server.capabilities && server.capabilities.tools && server.capabilities.tools.length) ?? 2;
      const mGrade = server.maintenanceGrade || 'B';
      const mClass = (mGrade === 'A' || mGrade === 'B')
        ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'
        : (mGrade === 'C' ? 'bg-amber-500/10 border-amber-500/25 text-amber-300' : 'bg-rose-500/10 border-rose-500/30 text-rose-300');
      const flagUrl = 'https://github.com/RitualDev-Lab/MCPShelf/issues/new?template=03_report_broken_server.yml&server_id=' + encodeURIComponent(server.id) + '&title=' + encodeURIComponent('[Broken / Audit]: ' + (server.title || server.id));
      const hasDrift = Array.isArray(server.driftAlerts) && server.driftAlerts.length > 0;
      const terminalCmd = (server.installSnippets && server.installSnippets.terminal) || ('npx -y ' + (server.packageIdentifier || server.id));
      const inStack = selectedStack.has(server.id);

      const el = document.createElement('div');
      el.className = 'server-card glass-card rounded-2xl p-5 hover:border-emerald-500/40 transition-all flex flex-col justify-between relative group';
      el.id = 'card-' + server.id;
      el.dataset.id = server.id;
      el.dataset.title = String(server.title || '').toLowerCase();
      el.dataset.desc = String(server.description || '').toLowerCase();
      el.dataset.cat = server.category || '';
      el.dataset.author = String(server.author || '').toLowerCase();
      el.dataset.pkg = String(server.packageIdentifier || '').toLowerCase();
      el.dataset.trust = String(server.trustScore);
      el.dataset.installs = String(server.estimatedInstalls || 0);
      el.dataset.rating = String(server.averageRating || 0);
      el.dataset.boost = boost ? boost.tier : 'none';

      el.innerHTML =
        '<div>' +
          '<div class="flex items-center justify-between mb-3 gap-2">' +
            '<span class="text-[11px] font-semibold text-emerald-400 px-2.5 py-0.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20 truncate">' + escapeHtml(server.category) + '</span>' +
            '<div class="flex items-center gap-1.5 shrink-0">' +
              (boost ? '<span class="px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-amber-500 text-black shadow">⭐ ' + escapeHtml(boost.badge || 'Featured') + '</span>' : '') +
              '<span class="text-xs font-bold ' + trustClass + ' px-2 py-0.5 rounded-lg border flex items-center gap-1">🛡️ ' + server.trustScore + '/10</span>' +
            '</div>' +
          '</div>' +
          '<h3 class="text-base font-bold text-white mb-1.5 flex items-center gap-1.5 group-hover:text-emerald-400 transition-colors">' +
            '<a href="/servers/' + slug + '.html" class="line-clamp-1">' + safeTitle + '</a>' +
            (isRitual ? '<span title="RitualDev Lab Verified" class="text-emerald-400 text-xs">✓</span>' : '') +
          '</h3>' +
          '<p class="text-xs text-slate-400 mb-3.5 line-clamp-2 leading-relaxed card-desc">' + escapeHtml(server.description) + '</p>' +
          '<div class="flex flex-wrap items-center gap-1.5 mb-3">' +
            '<span class="text-[10px] font-mono px-2 py-0.5 rounded bg-indigo-500/10 border border-indigo-500/25 text-indigo-300 flex items-center gap-1" title="Transport Type">⚡ ' + escapeHtml(server.transportType || 'stdio') + '</span>' +
            '<span class="text-[10px] font-mono px-2 py-0.5 rounded bg-purple-500/10 border border-purple-500/25 text-purple-300 flex items-center gap-1" title="Runtime Requirement">📦 ' + escapeHtml(server.runtime || 'npx') + '</span>' +
            '<span class="text-[10px] font-mono px-2 py-0.5 rounded ' + riskClass + ' flex items-center gap-1" title="Security &amp; Sandbox Privilege Risk Tier">🛡️ ' + escapeHtml(server.riskTier || 'Low') + '</span>' +
            '<span class="text-[10px] font-mono px-2 py-0.5 rounded ' + sandboxClass + ' border flex items-center gap-1" title="Agent Sandbox Score: ' + sandboxScore + '/10">🔒 ' + escapeHtml(sandboxTier) + ' (' + sandboxScore + ')</span>' +
            '<span class="text-[10px] font-mono px-2 py-0.5 rounded bg-cyan-500/10 border border-cyan-500/25 text-cyan-300 flex items-center gap-1" title="Estimated Context Token Footprint (~' + compactedTokens + ' with SkillPrism)">🪙 ~' + tokens + ' tok (' + compactedTokens + ' SkillPrism)</span>' +
            '<span class="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-400" title="Required Environment Variables">' + envLabel + '</span>' +
            '<span class="text-[10px] font-mono px-2 py-0.5 rounded ' + mClass + ' border" title="Maintenance Grade ' + escapeHtml(mGrade) + ' · Bus Factor ' + (server.busFactorScore || 6) + '/10">🩺 Grade ' + escapeHtml(mGrade) + '</span>' +
            (hasDrift ? '<span class="text-[10px] font-mono px-2 py-0.5 rounded bg-rose-500/15 border border-rose-500/35 text-rose-300">⚠️ Drift</span>' : '') +
          '</div>' +
          '<div class="flex flex-wrap gap-1.5 mb-4">' +
            caps.map(function (c) {
              return '<span class="text-[10px] font-medium px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-300 flex items-center gap-1"><span>' + c.icon + '</span><span>' + escapeHtml(c.label) + '</span></span>';
            }).join('') +
          '</div>' +
        '</div>' +
        '<div class="pt-3.5 border-t border-slate-800/80">' +
          '<div class="text-[11px] text-slate-400 flex items-center justify-between mb-3">' +
            '<span class="flex items-center gap-1">★ ' + server.averageRating + ' <span class="text-slate-400">(' + server.reviewsCount + ')</span></span>' +
            '<span class="text-slate-400 font-medium">' + Number(server.estimatedInstalls || 0).toLocaleString() + ' installs</span>' +
            '<span class="font-mono text-[10px] text-slate-400">' + toolCount + ' tools</span>' +
          '</div>' +
          '<div class="flex items-center gap-1.5">' +
            (server.runtime === 'source' ? '' : '<button onclick="openInstallModal(&#39;' + safeId + '&#39;)" class="flex-1 py-1.5 px-2 text-xs font-semibold rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white transition shadow-md shadow-indigo-600/20 flex items-center justify-center gap-1" title="1-Click Client Configuration"><span>⚡</span><span>Install</span></button>') +
            '<button onclick="openSchemaDrawer(&#39;' + safeId + '&#39;)" class="py-1.5 px-2 text-xs font-semibold rounded-xl bg-slate-800 hover:bg-slate-700 text-emerald-300 border border-slate-700 transition flex items-center gap-1" title="Inspect Exposed Tools, Prompts &amp; Parameters"><span>🛠️</span><span>Schema</span></button>' +
            (server.runtime === 'source' ? '' : '<button onclick="toggleStack(&#39;' + safeId + '&#39;)" id="stack-btn-' + safeId + '" class="' + (inStack ? 'stack-btn py-1.5 px-2 text-xs font-semibold rounded-xl bg-emerald-500 text-black border border-emerald-400 transition flex items-center gap-1' : 'stack-btn py-1.5 px-2 text-xs font-semibold rounded-xl bg-white/[0.04] hover:bg-white/[0.08] text-slate-300 border border-white/[0.08] hover:text-white transition flex items-center gap-1') + '" title="Add to Multi-Server Stack">' + (inStack ? '<span>✓</span> <span>In Stack</span>' : '<span>+</span><span>Stack</span>') + '</button>') +
            '<button onclick="toggleCompare(&#39;' + safeId + '&#39;)" id="compare-btn-' + safeId + '" class="' + (selectedCompare.includes(server.id) ? 'compare-btn p-1.5 rounded-xl bg-amber-500 text-black border border-amber-400 transition' : 'compare-btn p-1.5 rounded-xl bg-white/[0.04] hover:bg-amber-500/20 text-slate-400 hover:text-amber-300 border border-white/[0.08] transition') + '" title="Compare Side-by-Side (2-4 servers)" aria-label="Compare ' + safeTitle + '">⚖️</button>' +
            (server.runtime === 'source' ? '' : '<button onclick="quickCopyTerminal(&#39;' + escapeHtml(terminalCmd) + '&#39;, event)" class="p-1.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] text-slate-400 hover:text-white border border-white/[0.08] transition" title="Copy Direct Terminal Run Command" aria-label="Copy command for ' + safeTitle + '">📋</button>') +
            '<a href="' + escapeHtml(flagUrl) + '" target="_blank" rel="noopener noreferrer" class="p-1.5 rounded-xl bg-white/[0.04] hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 border border-white/[0.08] transition" title="Flag Issue / Drift" aria-label="Flag ' + safeTitle + '">🚩</a>' +
            '<a href="/servers/' + slug + '.html" class="p-1.5 text-xs text-slate-400 hover:text-indigo-400 rounded-lg hover:bg-white/[0.04] transition" title="View Full Documentation" aria-label="View documentation for ' + safeTitle + '">&rarr;</a>' +
          '</div>' +
        '</div>';
      return el;
    }

    function renderVisibleSlice() {
      if (cardCache.size === 0) {
        document.querySelectorAll('.server-card').forEach(el => {
          cardCache.set(el.dataset.id, el);
        });
      }

      const slice = currentFilteredList.slice(0, displayLimit);
      const fragment = document.createDocumentFragment();
      slice.forEach(server => {
        let el = cardCache.get(server.id);
        if (!el) {
          el = createServerCardElement(server);
          cardCache.set(server.id, el);
        }
        el.style.display = 'flex';
        fragment.appendChild(el);
      });
      cardsGrid.replaceChildren(fragment);

      const showingCount = Math.min(slice.length, currentFilteredList.length);
      const totalCount = currentFilteredList.length;
      resultCount.textContent = totalCount + ' servers';

      const loadMoreContainer = document.getElementById('loadMoreContainer');
      const paginationSummary = document.getElementById('paginationSummary');
      const paginationProgress = document.getElementById('paginationProgress');

      if (loadMoreContainer) {
        loadMoreContainer.classList.toggle('hidden', slice.length >= totalCount);
        if (paginationSummary) {
          paginationSummary.textContent = 'Showing ' + showingCount + ' of ' + totalCount + ' servers';
        }
        if (paginationProgress) {
          const ratio = totalCount > 0 ? Math.min(1, showingCount / totalCount) : 1;
          paginationProgress.style.transform = 'scaleX(' + ratio.toFixed(4) + ')';
        }
      }

      emptyState.classList.toggle('hidden', totalCount > 0);
      syncUrlState();
    }

    async function loadMoreServers() {
      await ensureFullCatalog();
      if (displayLimit < currentFilteredList.length) {
        displayLimit += PAGE_SIZE;
        renderVisibleSlice();
      }
    }

    function scrollToTop() {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    // Scroll listener for Infinite Scroll and Back to Top Button
    let isAutoLoading = false;
    window.addEventListener('scroll', () => {
      const backToTopBtn = document.getElementById('backToTopBtn');
      const scrollProgress = document.getElementById('scrollProgress');
      const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
      const currentScroll = window.scrollY;

      if (backToTopBtn) {
        if (currentScroll > 320) {
          backToTopBtn.classList.remove('opacity-0', 'translate-y-24', 'pointer-events-none');
          backToTopBtn.classList.add('opacity-100', 'translate-y-0');
        } else {
          backToTopBtn.classList.add('opacity-0', 'translate-y-24', 'pointer-events-none');
          backToTopBtn.classList.remove('opacity-100', 'translate-y-0');
        }
        if (scrollProgress && maxScroll > 0) {
          const pct = Math.min(100, Math.round((currentScroll / maxScroll) * 100));
          scrollProgress.textContent = pct + '%';
        }
      }

      if (!isAutoLoading && displayLimit < currentFilteredList.length) {
        if ((window.innerHeight + window.scrollY) >= (document.body.offsetHeight - 800)) {
          isAutoLoading = true;
          loadMoreServers();
          setTimeout(() => { isAutoLoading = false; }, 150);
        }
      }
    }, { passive: true });

    function syncUrlState() {
      const params = new URLSearchParams();
      if (searchInput.value.trim()) params.set('q', searchInput.value.trim());
      if (activeCategory !== 'all') params.set('cat', activeCategory);
      if (activeClient !== 'all') params.set('client', activeClient);
      if (activeSecurity !== 'all') params.set('sec', activeSecurity);
      const sort = document.getElementById('sortSelect').value;
      if (sort !== 'trending') params.set('sort', sort);
      if (selectedStack.size > 0) params.set('stack', Array.from(selectedStack).join(','));
      if (currentStackName && currentStackName !== 'Custom Agent Stack') params.set('stackName', currentStackName);

      const newUrl = window.location.pathname + (params.toString() ? '?' + params.toString() : '');
      window.history.replaceState({}, '', newUrl);
    }

    // -------------------------------------------------------------
    // Multi-Server Stack Builder Logic
    // -------------------------------------------------------------
    function toggleStack(id) {
      const server = CATALOG.find(s => s.id === id);
      if (!server) return;

      if (server.runtime === 'source') return;
      const btn = document.getElementById('stack-btn-' + id);

      if (selectedStack.has(id)) {
        selectedStack.delete(id);
        if (btn) {
          btn.classList.remove('bg-emerald-500', 'text-black', 'border-emerald-400');
          btn.classList.add('bg-slate-800', 'text-slate-300');
          btn.innerHTML = '<span>+</span> <span>Stack</span>';
        }
        showToast('Removed ' + (server.name || server.title) + ' from Stack');
      } else {
        selectedStack.add(id);
        if (btn) {
          btn.classList.add('bg-emerald-500', 'text-black', 'border-emerald-400');
          btn.classList.remove('bg-slate-800', 'text-slate-300');
          btn.innerHTML = '<span>✓</span> <span>In Stack</span>';
        }
        showToast('Added ' + (server.name || server.title) + ' to Stack! 🎒');
      }

      updateStackUI();
      syncUrlState();
    }

    function clearStack() {
      selectedStack.forEach(id => {
        const btn = document.getElementById('stack-btn-' + id);
        if (btn) {
          btn.classList.remove('bg-emerald-500', 'text-black', 'border-emerald-400');
          btn.classList.add('bg-slate-800', 'text-slate-300');
          btn.innerHTML = '<span>+</span> <span>Stack</span>';
        }
      });
      selectedStack.clear();
      updateStackUI();
      syncUrlState();
      showToast('Cleared Agent Stack');
    }

    function updateStackUI() {
      const count = selectedStack.size;
      stackCountBadge.textContent = count + (count === 1 ? ' tool' : ' tools');
      navStackCount.textContent = count;

      if (count > 0) {
        const names = Array.from(selectedStack).map(id => {
          const s = CATALOG.find(x => x.id === id);
          return s ? (s.name || s.title.split(' ')[0]) : id;
        }).join(', ');
        stackPreviewNames.textContent = names;

        stackDrawer.classList.remove('translate-y-32', 'opacity-0', 'pointer-events-none');
        stackDrawer.classList.add('translate-y-0', 'opacity-100');
      } else {
        stackDrawer.classList.add('translate-y-32', 'opacity-0', 'pointer-events-none');
        stackDrawer.classList.remove('translate-y-0', 'opacity-100');
      }
    }

    function getSavedBlueprints() {
      try {
        const raw = localStorage.getItem(BLUEPRINTS_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
      } catch (e) {
        return [];
      }
    }

    function refreshSavedBlueprintsDropdown() {
      const sel = document.getElementById('savedBlueprintsSelect');
      if (!sel) return;
      const list = getSavedBlueprints();
      sel.innerHTML = '<option value="">Saved Blueprints (' + list.length + ')</option>' +
        list.map(function (b, idx) {
          return '<option value="' + idx + '">' + escapeHtml(b.name) + ' (' + (b.ids ? b.ids.length : 0) + ')</option>';
        }).join('');
    }

    function onStackNameInput() {
      const input = document.getElementById('bundleStackName');
      currentStackName = (input && input.value.trim()) ? input.value.trim() : 'Custom Agent Stack';
      syncUrlState();
      if (currentBundleTab === 'diagram') switchBundleTab('diagram');
    }

    function saveCurrentBlueprint() {
      if (selectedStack.size === 0) {
        showToast('Select at least 1 server before saving a blueprint!');
        return;
      }
      const input = document.getElementById('bundleStackName');
      const name = (input && input.value.trim()) ? input.value.trim() : ('Agent Stack ' + new Date().toLocaleDateString());
      currentStackName = name;
      const list = getSavedBlueprints().filter(function (b) { return b.name !== name; });
      list.unshift({ name: name, ids: Array.from(selectedStack), savedAt: new Date().toISOString() });
      try {
        localStorage.setItem(BLUEPRINTS_STORAGE_KEY, JSON.stringify(list.slice(0, 20)));
      } catch (e) {}
      refreshSavedBlueprintsDropdown();
      syncUrlState();
      showToast('Saved blueprint "' + name + '"! 💾');
    }

    function loadSavedBlueprint(idxStr) {
      if (idxStr === '') return;
      const list = getSavedBlueprints();
      const bp = list[Number(idxStr)];
      if (!bp || !Array.isArray(bp.ids)) return;
      loadBlueprintSelection(bp.name, bp.ids);
    }

    async function applyBuiltinBlueprint(key) {
      await ensureFullCatalog();
      const bp = BUILTIN_BLUEPRINTS_DATA.find(function (x) { return x.key === key; });
      if (!bp) return;
      loadBlueprintSelection(bp.name, bp.serverIds);
    }

    function loadBlueprintSelection(name, ids) {
      selectedStack.forEach(function (id) {
        const b = document.getElementById('stack-btn-' + id);
        if (b) {
          b.classList.remove('bg-emerald-500', 'text-black', 'border-emerald-400');
          b.classList.add('bg-white/[0.04]', 'text-slate-300');
          b.innerHTML = '<span>+</span> <span>Stack</span>';
        }
      });
      selectedStack.clear();
      currentStackName = name || 'Custom Agent Stack';
      const nameInput = document.getElementById('bundleStackName');
      if (nameInput) nameInput.value = currentStackName;
      (ids || []).forEach(function (id) {
        const match = CATALOG.find(function (s) { return s.id === id || s.id.toLowerCase().includes(id.toLowerCase()); });
        if (match) {
          selectedStack.add(match.id);
          const btn = document.getElementById('stack-btn-' + match.id);
          if (btn) {
            btn.classList.add('bg-emerald-500', 'text-black', 'border-emerald-400');
            btn.classList.remove('bg-white/[0.04]', 'text-slate-300');
            btn.innerHTML = '<span>✓</span> <span>In Stack</span>';
          }
        }
      });
      updateStackUI();
      syncUrlState();
      document.getElementById('bundleToolCount').textContent = selectedStack.size;
      switchBundleTab(currentBundleTab || 'claude');
      showToast('Loaded "' + currentStackName + '" blueprint! 🏗️');
    }

    function buildClientStackDiagramSvg(name, tools) {
      const safeName = escapeHtml(name || 'Custom Agent Stack');
      const shown = tools.slice(0, 6);
      const rowH = 52;
      const h = Math.max(190, 72 + shown.length * rowH);
      const midY = Math.round(h / 2);
      const nodes = shown.map(function (s, idx) {
        const y = 52 + idx * rowH;
        const lineY = y + 18;
        const tok = resolveClientTokenFootprint(s);
        const tier = s.sandboxTier || 'Safe-for-Agents';
        const score = typeof s.sandboxScore === 'number' ? s.sandboxScore : 8.5;
        const stroke = tier === 'Zero-Leak Verified' ? '#10b981' : (tier === 'Safe-for-Agents' ? '#38bdf8' : '#f59e0b');
        const label = escapeHtml(String(s.title || s.id).slice(0, 26));
        const meta = escapeHtml((s.runtime || 'npx') + ' • ' + (s.transportType || 'stdio') + ' • ' + tier + ' (' + score + ') • ~' + tok + ' tok');
        return '<path d="M 358 ' + midY + ' C 392 ' + midY + ', 392 ' + lineY + ', 424 ' + lineY + '" fill="none" stroke="' + stroke + '" stroke-width="1.8" stroke-opacity="0.7"/>' +
          '<rect x="424" y="' + y + '" width="236" height="38" rx="8" fill="#0f172a" stroke="' + stroke + '" stroke-width="1.4"/>' +
          '<text x="434" y="' + (y + 16) + '" fill="#f8fafc" font-size="11" font-weight="700" font-family="ui-monospace,monospace">' + label + '</text>' +
          '<text x="434" y="' + (y + 30) + '" fill="#94a3b8" font-size="9.5" font-family="ui-monospace,monospace">' + meta + '</text>';
      }).join('');
      return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 ' + h + '" class="w-full h-auto rounded-xl bg-[#070b14] border border-slate-800" role="img" aria-label="Architecture diagram">' +
        '<text x="20" y="28" fill="#34d399" font-size="12" font-weight="700" font-family="system-ui,sans-serif">🏗️ ' + safeName + '</text>' +
        '<rect x="20" y="' + (midY - 24) + '" width="136" height="48" rx="10" fill="#1e1b4b" stroke="#818cf8" stroke-width="1.5"/>' +
        '<text x="88" y="' + (midY - 3) + '" text-anchor="middle" fill="#e0e7ff" font-size="11" font-weight="700" font-family="system-ui,sans-serif">IDE / Agent Host</text>' +
        '<text x="88" y="' + (midY + 13) + '" text-anchor="middle" fill="#a5b4fc" font-size="9.5" font-family="ui-monospace,monospace">Claude • Cursor • Zed</text>' +
        '<line x1="156" y1="' + midY + '" x2="206" y2="' + midY + '" stroke="#818cf8" stroke-width="2"/>' +
        '<rect x="206" y="' + (midY - 26) + '" width="152" height="52" rx="10" fill="#064e3b" stroke="#10b981" stroke-width="1.5"/>' +
        '<text x="282" y="' + (midY - 4) + '" text-anchor="middle" fill="#ecfdf5" font-size="11" font-weight="700" font-family="system-ui,sans-serif">SkillPrism + Sandbox</text>' +
        '<text x="282" y="' + (midY + 13) + '" text-anchor="middle" fill="#6ee7b7" font-size="9.5" font-family="ui-monospace,monospace">~65% Token Compaction</text>' +
        nodes + '</svg>';
    }

    function openBundleModal() {
      refreshSavedBlueprintsDropdown();
      const nameInput = document.getElementById('bundleStackName');
      if (nameInput && !nameInput.value.trim()) nameInput.value = currentStackName;
      document.getElementById('bundleToolCount').textContent = selectedStack.size;
      switchBundleTab(currentBundleTab || 'claude');
      document.getElementById('bundleModal').classList.remove('hidden');
    }

    function closeBundleModal() {
      document.getElementById('bundleModal').classList.add('hidden');
    }

    function switchBundleTab(tab) {
      currentBundleTab = tab;
      document.querySelectorAll('.btab-btn').forEach(b => {
        b.classList.remove('border-b-2', 'border-brand-500', 'text-brand-400');
        b.classList.add('text-slate-400');
      });
      document.getElementById('btab-' + tab).classList.add('border-b-2', 'border-brand-500', 'text-brand-400');
      document.getElementById('btab-' + tab).classList.remove('text-slate-400');

      const codeBox = document.getElementById('bundleCode');
      const pathBox = document.getElementById('bundleTabPath');
      const diagramBox = document.getElementById('bundleDiagramContainer');

      const tools = Array.from(selectedStack).map(id => CATALOG.find(s => s.id === id)).filter(s => s && s.runtime !== 'source');
      if (diagramBox) {
        diagramBox.classList.toggle('hidden', tab !== 'diagram');
      }

      const totalTokens = tools.reduce((sum, s) => sum + resolveClientTokenFootprint(s), 0);
      const compactedTokens = tools.length > 0 ? Math.max(20 * tools.length, Math.round(totalTokens * 0.35)) : 0;
      const cardImgEl = document.getElementById('bundleStackCardImg');
      const cardMdEl = document.getElementById('bundleStackCardMd');
      const stackIdsCsv = tools.map(s => s.id).join(',');
      const dynamicCardUrl = 'https://mcp.ritualdev.in/api/v1/stack-card.svg?title=' + encodeURIComponent(currentStackName || 'Custom Agent Stack') + (stackIdsCsv ? '&items=' + encodeURIComponent(stackIdsCsv) : '&items=agentshield,skillprism');
      const localCardPreview = tools.length === 0 ? '/api/v1/badges/stacks/custom.svg' : dynamicCardUrl;
      const shareTargetUrl = 'https://mcp.ritualdev.in/?stackName=' + encodeURIComponent(currentStackName || 'Custom Agent Stack') + (stackIdsCsv ? '&stack=' + encodeURIComponent(stackIdsCsv) : '');
      if (cardImgEl) cardImgEl.src = localCardPreview;
      if (cardMdEl) cardMdEl.textContent = '[![' + (currentStackName || 'AI Agent Stack') + '](' + dynamicCardUrl + ')](' + shareTargetUrl + ')';
      const tokenPct = ((totalTokens / 200000) * 100).toFixed(1);
      const tokenCountEl = document.getElementById('bundleTokenCount');
      const tokenPctEl = document.getElementById('bundleTokenPercent');
      const tokenBadgeEl = document.getElementById('bundleTokenBadge');
      if (tokenCountEl) {
        tokenCountEl.textContent = totalTokens.toLocaleString() + ' tokens (~' + compactedTokens.toLocaleString() + ' w/ SkillPrism)';
      }
      if (tokenPctEl) {
        tokenPctEl.textContent = '(~' + tokenPct + '% of 200k)';
      }
      if (tokenBadgeEl) {
        if (totalTokens >= 8000) {
          tokenBadgeEl.textContent = 'Heavy Context (' + (totalTokens / 1000).toFixed(1) + 'k)';
          tokenBadgeEl.className = 'px-2.5 py-1 rounded-lg text-xs font-bold bg-rose-500/20 text-rose-300 border border-rose-500/30';
        } else if (totalTokens >= 2000) {
          tokenBadgeEl.textContent = 'Moderate Context (< 8k)';
          tokenBadgeEl.className = 'px-2.5 py-1 rounded-lg text-xs font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30';
        } else {
          tokenBadgeEl.textContent = 'Safe Context (< 2k)';
          tokenBadgeEl.className = 'px-2.5 py-1 rounded-lg text-xs font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30';
        }
      }

      if (tab === 'claude' || tab === 'cursor' || tab === 'windsurf') {
        const mcpServers = {};
        tools.forEach(s => {
          const key = (s.name || s.id.split('/').pop() || 'server').toLowerCase().replace(/[^a-z0-9_-]/g, '-');
          mcpServers[key] = {
            command: "npx",
            args: ["-y", s.packageIdentifier || s.id]
          };
        });

        const fullJson = JSON.stringify({ mcpServers }, null, 2);
        codeBox.textContent = fullJson;

        if (tab === 'claude') pathBox.textContent = 'Paste into: claude_desktop_config.json';
        if (tab === 'cursor') pathBox.textContent = 'Paste into: ~/.cursor/mcp.json';
        if (tab === 'windsurf') pathBox.textContent = 'Paste into: ~/.codeium/windsurf/mcp_config.json';
      } else if (tab === 'zed') {
        const context_servers = {};
        tools.forEach(s => {
          const key = (s.name || s.id.split('/').pop() || 'server').toLowerCase().replace(/[^a-z0-9_-]/g, '-');
          context_servers[key] = {
            command: {
              env: {},
              path: "npx",
              args: ["-y", s.packageIdentifier || s.id]
            }
          };
        });
        codeBox.textContent = JSON.stringify({ context_servers }, null, 2);
        pathBox.textContent = 'Paste into: ~/.config/zed/settings.json';
      } else if (tab === 'vscode') {
        const mcpServers = {};
        tools.forEach(s => {
          const key = (s.name || s.id.split('/').pop() || 'server').toLowerCase().replace(/[^a-z0-9_-]/g, '-');
          mcpServers[key] = {
            command: "npx",
            args: ["-y", s.packageIdentifier || s.id]
          };
        });
        codeBox.textContent = JSON.stringify({ mcpServers }, null, 2);
        pathBox.textContent = 'Paste into: ~/.vscode/mcpSettings.json';
      } else if (tab === 'diagram') {
        const shareParams = new URLSearchParams();
        if (currentStackName && currentStackName !== 'Custom Agent Stack') shareParams.set('stackName', currentStackName);
        if (selectedStack.size > 0) shareParams.set('stack', Array.from(selectedStack).join(','));
        const shareUrl = window.location.origin + '/?' + shareParams.toString();
        if (diagramBox) {
          diagramBox.innerHTML = buildClientStackDiagramSvg(currentStackName, tools);
        }
        const bt = String.fromCharCode(96);
        const fence = bt + bt + bt;
        const mLines = [
          fence + 'mermaid',
          'flowchart LR',
          '  Host["IDE / AI Agent Host"] --> Router["SkillPrism Context Compaction & Sandbox Gate"]'
        ];
        const tableRows = [];
        tools.forEach(function (s, idx) {
          const tok = resolveClientTokenFootprint(s);
          const comp = s.compactedTokenFootprint || Math.max(20, Math.round(tok * 0.35));
          const tier = s.sandboxTier || 'Safe-for-Agents';
          const score = typeof s.sandboxScore === 'number' ? s.sandboxScore : 8.5;
          mLines.push('  Router --> MCP' + (idx + 1) + '["' + String(s.title || s.id).replace(/"/g, "'") + ' (' + (s.runtime || 'npx') + ' | ' + tier + ')"]');
          tableRows.push('| ' + (s.title || s.id) + ' | ' + s.trustScore + '/10 | ' + tier + ' (' + score + ') | ~' + tok + ' (' + comp + ' SkillPrism) | ' + bt + (s.runtime || 'npx') + bt + ' / ' + bt + (s.transportType || 'stdio') + bt + ' |');
        });
        mLines.push(fence);
        codeBox.textContent = [
          '### 🏗️ ' + currentStackName,
          '',
          mLines.join('\\n'),
          '',
          '| MCP Server | Trust | Sandbox Tier | Context Overhead | Runtime / Transport |',
          '| :--- | :---: | :--- | :---: | :---: |',
          ...tableRows,
          '',
          '> 🔗 Shareable Blueprint: [' + shareUrl + '](' + shareUrl + ')'
        ].join('\\n');
        pathBox.textContent = 'Mermaid + Markdown Architecture Export';
      } else {
        const cmd = tools.map(s => \`npx -y \${s.packageIdentifier || s.id}\`).join(' & ');
        codeBox.textContent = cmd;
        pathBox.textContent = 'Run concurrently or in separate terminals';
      }
    }

    function copyShareStackUrl() {
      const params = new URLSearchParams();
      if (currentStackName && currentStackName !== 'Custom Agent Stack') params.set('stackName', currentStackName);
      if (selectedStack.size > 0) params.set('stack', Array.from(selectedStack).join(','));
      const url = window.location.origin + '/?' + params.toString();
      navigator.clipboard.writeText(url).then(() => {
        showToast('Copied shareable Blueprint URL to clipboard!');
      });
    }

    function copyBundleStackCardMarkdown() {
      const mdEl = document.getElementById('bundleStackCardMd');
      if (!mdEl || !mdEl.textContent) return;
      navigator.clipboard.writeText(mdEl.textContent).then(() => {
        showToast('Copied GitHub Profile Stack Card Markdown! 🪪');
      });
    }

    // -------------------------------------------------------------
    // Side-by-Side 2-4 Server Comparison Matrix
    // -------------------------------------------------------------
    function toggleCompare(id) {
      const idx = selectedCompare.indexOf(id);
      if (idx >= 0) {
        selectedCompare.splice(idx, 1);
        showToast('Removed from server comparison');
      } else {
        if (selectedCompare.length >= 4) {
          showToast('Maximum 4 servers can be compared at once!');
          return;
        }
        selectedCompare.push(id);
        showToast('Added to Compare (' + selectedCompare.length + '/4) ⚖️');
      }
      const badge = document.getElementById('navCompareCount');
      if (badge) badge.textContent = String(selectedCompare.length);
      const btn = document.getElementById('compare-btn-' + id);
      if (btn) {
        const active = selectedCompare.includes(id);
        btn.className = active
          ? 'compare-btn p-1.5 rounded-xl bg-amber-500 text-black border border-amber-400 transition'
          : 'compare-btn p-1.5 rounded-xl bg-white/[0.04] hover:bg-amber-500/20 text-slate-400 hover:text-amber-300 border border-white/[0.08] transition';
      }
    }

    async function openCompareModal() {
      await ensureFullCatalog();
      const sorted = [...CATALOG].sort((a, b) => (b.trustScore - a.trustScore) || a.title.localeCompare(b.title));
      const ids = [0, 1, 2, 3].map(function (idx) { return 'compareSelect' + idx; });
      const opts = sorted.map(function (s) {
        return '<option value="' + escapeHtml(s.id) + '">' + escapeHtml(s.title) + ' (★ ' + s.trustScore + ')</option>';
      }).join('');
      ids.forEach(function (elId, slot) {
        const sel = document.getElementById(elId);
        if (!sel) return;
        sel.innerHTML = (slot >= 2 ? '<option value="">(Optional - Slot ' + (slot + 1) + ')</option>' : '') + opts;
        if (selectedCompare[slot]) {
          sel.value = selectedCompare[slot];
        } else if (slot < 2 && sorted[slot]) {
          sel.value = sorted[slot].id;
        } else {
          sel.value = '';
        }
      });
      renderCompareMatrix();
      document.getElementById('compareModal').classList.remove('hidden');
    }

    function closeCompareModal() {
      document.getElementById('compareModal').classList.add('hidden');
    }

    function renderCompareMatrix() {
      const container = document.getElementById('compareMatrixContainer');
      if (!container) return;
      const chosenIds = [0, 1, 2, 3].map(function (i) {
        const el = document.getElementById('compareSelect' + i);
        return el ? el.value : '';
      }).filter(Boolean);
      const servers = chosenIds.map(function (id) { return CATALOG.find(function (s) { return s.id === id; }); }).filter(Boolean);
      if (servers.length === 0) {
        container.innerHTML = '<div class="p-6 text-center text-xs text-slate-400">Select at least 2 MCP servers to compare.</div>';
        return;
      }

      function metricRow(label, renderCell) {
        return '<tr class="border-t border-slate-800/80">' +
          '<th class="p-3 text-left text-[11px] font-mono uppercase tracking-wider text-slate-400 bg-slate-950/70 w-44">' + label + '</th>' +
          servers.map(function (s) { return '<td class="p-3 text-xs text-slate-200 align-top">' + renderCell(s) + '</td>'; }).join('') +
        '</tr>';
      }

      container.innerHTML = '<table class="w-full border border-slate-800 rounded-2xl overflow-hidden bg-slate-950/40">' +
        '<thead class="bg-slate-950">' +
          '<tr>' +
            '<th class="p-3 text-left text-[11px] font-mono text-slate-400 uppercase">Metric</th>' +
            servers.map(function (s) {
              return '<th class="p-3 text-left text-sm font-bold text-white">' +
                '<a href="/servers/' + slugifyClient(s.id) + '.html" class="hover:text-emerald-400 transition">' + escapeHtml(s.title) + '</a>' +
                '<div class="text-[10px] font-mono text-slate-400 font-normal mt-0.5">' + escapeHtml(s.category) + '</div>' +
              '</th>';
            }).join('') +
          '</tr>' +
        '</thead>' +
        '<tbody>' +
          metricRow('Trust Score', function (s) { return '<span class="font-bold text-emerald-400">★ ' + s.trustScore + '/10</span> (' + escapeHtml(s.securityRating || 'High') + ')'; }) +
          metricRow('Risk &amp; Sandbox', function (s) {
            const tier = s.sandboxTier || 'Safe-for-Agents';
            const score = typeof s.sandboxScore === 'number' ? s.sandboxScore : 8.5;
            return '<span class="font-mono font-bold">' + escapeHtml(s.riskTier || 'Low') + ' Risk</span> · 🔒 ' + escapeHtml(tier) + ' (' + score + ')';
          }) +
          metricRow('Token Overhead', function (s) {
            const rawTok = resolveClientTokenFootprint(s);
            const comp = s.compactedTokenFootprint || Math.max(20, Math.round(rawTok * 0.35));
            return '<span class="text-cyan-300 font-mono">~' + rawTok + ' raw</span> → <span class="text-emerald-400 font-mono font-bold">' + comp + ' SkillPrism</span>';
          }) +
          metricRow('Runtime', function (s) { return '<code class="px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-purple-300">' + escapeHtml(s.runtime || 'npx') + '</code>'; }) +
          metricRow('Transport', function (s) { return '<code class="px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-indigo-300">' + escapeHtml(s.transportType || 'stdio') + '</code>'; }) +
          metricRow('Env Keys', function (s) {
            const envs = Array.isArray(s.envVars) ? s.envVars : [];
            if (envs.length === 0) return '<span class="text-emerald-400 font-mono">0 Keys Required</span>';
            return '<span class="text-amber-300 font-mono">' + envs.length + ' (' + envs.map(function (e) { return escapeHtml(e.name); }).slice(0, 3).join(', ') + ')</span>';
          }) +
          metricRow('GitHub Stars / Installs', function (s) {
            const stars = typeof s.githubStars === 'number' ? s.githubStars : (typeof s.stars === 'number' ? s.stars : null);
            return stars !== null ? ('<span class="text-amber-300 font-mono">★ ' + stars.toLocaleString() + '</span>') : ('<span class="font-mono">' + Number(s.estimatedInstalls || 0).toLocaleString() + ' installs</span>');
          }) +
          metricRow('Maintenance &amp; Bus Factor', function (s) {
            const g = s.maintenanceGrade || 'B';
            const bf = s.busFactorScore || 6;
            const contribs = s.contributorCount || 2;
            const vel = s.commitVelocity || 4;
            return '<span class="font-mono font-bold text-emerald-300">Grade ' + escapeHtml(g) + '</span> · <span class="text-slate-300 text-[11px]">Bus ' + bf + '/10 • ' + contribs + ' contrib • ' + vel + '/mo</span>';
          }) +
          metricRow('Registry Drift', function (s) {
            const alerts = Array.isArray(s.driftAlerts) ? s.driftAlerts : [];
            return alerts.length > 0
              ? ('<span class="text-rose-300 font-mono">⚠️ ' + alerts.length + ' Drift Alert' + (alerts.length > 1 ? 's' : '') + '</span>')
              : '<span class="text-emerald-400 font-mono">✓ Clean</span>';
          }) +
          metricRow('Last Commit / Synced', function (s) {
            const d = (s.lastCommit || s.publishedAt || '').slice(0, 10) || 'Verified';
            return '<span class="font-mono text-slate-300">' + escapeHtml(d) + '</span>';
          }) +
          metricRow('Actions', function (s) {
            if (s.runtime === 'source') return 'Manual setup';
            const safeS = escapeHtml(s.id);
            return '<div class="flex flex-wrap gap-1.5">' +
              '<button onclick="toggleStack(&#39;' + safeS + '&#39;)" class="px-2.5 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/30 font-semibold">+ Stack</button>' +
              '<button onclick="closeCompareModal(); openInstallModal(&#39;' + safeS + '&#39;)" class="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold">⚡ Install</button>' +
            '</div>';
          }) +
        '</tbody>' +
      '</table>';
    }

    function copyBundleSnippet() {
      const text = document.getElementById('bundleCode').textContent;
      navigator.clipboard.writeText(text).then(() => {
        const btn = document.getElementById('bundleCopyBtn');
        const orig = btn.textContent;
        btn.textContent = 'Copied!';
        btn.classList.add('bg-white', 'text-black');
        showToast('Copied unified ' + currentBundleTab.toUpperCase() + ' bundle config! ✨');
        setTimeout(() => {
          btn.textContent = orig;
          btn.classList.remove('bg-white', 'text-black');
        }, 1800);
      });
    }

    function downloadBundleJson() {
      const text = document.getElementById('bundleCode').textContent;
      const blob = new Blob([text], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = \`mcpshelf-\${currentBundleTab}-bundle.json\`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast('Downloaded ' + a.download);
    }

    function copyShareStackUrl() {
      const url = window.location.origin + '/?stack=' + Array.from(selectedStack).join(',');
      navigator.clipboard.writeText(url).then(() => {
        showToast('Copied shareable Stack Link to clipboard!');
      });
    }

    // -------------------------------------------------------------
    // Single Modal Install & Quick Copy
    // -------------------------------------------------------------
    // -------------------------------------------------------------
    // Schema Explorer Drawer
    // -------------------------------------------------------------
    function escapeHtml(str) {
      if (!str) return '';
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
    }

    let currentDrawerServer = null;

    function openSchemaDrawer(id) {
      const s = CATALOG.find(x => x.id === id);
      if (!s) return;
      currentDrawerServer = s;

      document.getElementById('drawerTitle').textContent = s.title;
      document.getElementById('drawerDesc').textContent = s.description;
      document.getElementById('drawerCategory').textContent = s.category;
      document.getElementById('drawerTrust').textContent = '🛡️ ' + s.trustScore + '/10';

      const riskEl = document.getElementById('drawerRisk');
      if (riskEl) {
        riskEl.textContent = (s.riskTier || 'Low') + ' Risk';
        riskEl.className = 'text-[11px] font-bold px-2 py-0.5 rounded border ' + (
          s.riskTier === 'High' || s.riskTier === 'Elevated'
            ? 'text-rose-400 bg-rose-500/10 border-rose-500/25'
            : (s.riskTier === 'Moderate'
              ? 'text-amber-300 bg-amber-500/10 border-amber-500/25'
              : 'text-emerald-400 bg-emerald-500/10 border-emerald-500/25')
        );
      }

      const rawFootprint = s.tokenFootprint !== undefined && s.tokenFootprint !== null
        ? s.tokenFootprint
        : (s.capabilities && s.capabilities.tokenFootprint);
      const totalTokens = typeof rawFootprint === 'number' && Number.isFinite(rawFootprint)
        ? rawFootprint
        : ((rawFootprint && typeof rawFootprint.totalTokensEstimated === 'number' && Number.isFinite(rawFootprint.totalTokensEstimated))
          ? rawFootprint.totalTokensEstimated
          : 140);
      const tokEl = document.getElementById('drawerTokens');
      if (tokEl) tokEl.textContent = '🪙 ~' + totalTokens + ' tokens';

      const tools = (s.capabilities && s.capabilities.tools) || [];
      const prompts = (s.capabilities && s.capabilities.prompts) || [];
      const resources = (s.capabilities && s.capabilities.resources) || [];

      document.getElementById('drawerToolsCount').textContent = tools.length;
      document.getElementById('drawerPromptsCount').textContent = prompts.length;
      document.getElementById('drawerResourcesCount').textContent = resources.length;

      // Render Tools Pane
      const toolsPane = document.getElementById('drawerToolsPane');
      if (tools.length > 0) {
        toolsPane.innerHTML = tools.map(t => {
          const params = (t.inputSchema && t.inputSchema.properties) ? Object.keys(t.inputSchema.properties) : [];
          return '<div class="p-4 rounded-xl bg-slate-900/80 border border-slate-800 text-xs">' +
            '<div class="flex items-center justify-between mb-1">' +
              '<span class="font-mono font-bold text-emerald-400">' + escapeHtml(t.name) + '</span>' +
              '<span class="text-[10px] text-slate-400 font-mono">tool</span>' +
            '</div>' +
            '<p class="text-slate-300 text-xs mb-3 leading-relaxed">' + escapeHtml(t.description || 'No description provided') + '</p>' +
            (params.length > 0 ? (
              '<div class="bg-slate-950 rounded-lg p-2.5 border border-slate-800/80 text-[11px]">' +
                '<span class="text-slate-400 font-mono block mb-1">Parameters:</span>' +
                '<div class="flex flex-wrap gap-1.5">' +
                  params.map(p => {
                    const isReq = t.inputSchema.required && t.inputSchema.required.includes(p);
                    const pType = (t.inputSchema.properties[p] && t.inputSchema.properties[p].type) || 'string';
                    return '<span class="font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">' +
                      escapeHtml(p) + (isReq ? '<span class="text-rose-400">*</span>' : '') + ': <span class="text-indigo-300">' + escapeHtml(pType) + '</span>' +
                    '</span>';
                  }).join('') +
                '</div>' +
              '</div>'
            ) : '<span class="text-[11px] text-slate-400 font-mono">No input parameters required</span>') +
          '</div>';
        }).join('');
      } else {
        toolsPane.innerHTML = '<div class="p-4 rounded-xl bg-slate-900/40 border border-slate-800/60 text-xs text-slate-400">No static tools discovered. Capabilities expand dynamically upon server initialization.</div>';
      }

      // Render Prompts Pane
      const promptsPane = document.getElementById('drawerPromptsPane');
      if (prompts.length > 0) {
        promptsPane.innerHTML = prompts.map(pr => {
          return '<div class="p-4 rounded-xl bg-slate-900/80 border border-slate-800 text-xs">' +
            '<span class="font-mono font-bold text-indigo-400 block mb-1">' + escapeHtml(pr.name) + '</span>' +
            '<p class="text-slate-300 text-xs leading-relaxed">' + escapeHtml(pr.description || 'MCP Prompt template') + '</p>' +
          '</div>';
        }).join('');
      } else {
        promptsPane.innerHTML = '<div class="p-4 rounded-xl bg-slate-900/40 border border-slate-800/60 text-xs text-slate-400">No prompt templates registered for this server.</div>';
      }

      // Render Resources Pane
      const resourcesPane = document.getElementById('drawerResourcesPane');
      if (resources.length > 0) {
        resourcesPane.innerHTML = resources.map(res => {
          return '<div class="p-4 rounded-xl bg-slate-900/80 border border-slate-800 text-xs">' +
            '<span class="font-mono font-bold text-cyan-400 block mb-1">' + escapeHtml(res.name || res.uri) + '</span>' +
            '<span class="text-[10px] font-mono text-slate-400 block mb-1">' + escapeHtml(res.uri) + '</span>' +
            '<p class="text-slate-300 text-xs">' + escapeHtml(res.description || '') + '</p>' +
          '</div>';
        }).join('');
      } else {
        resourcesPane.innerHTML = '<div class="p-4 rounded-xl bg-slate-900/40 border border-slate-800/60 text-xs text-slate-400">No direct static MCP resources registered.</div>';
      }

      // Render Raw JSON Code
      document.getElementById('drawerRawCode').textContent = JSON.stringify(s.capabilities || { tools, prompts, resources }, null, 2);

      // Setup Stack button in Drawer
      const inStack = selectedStack.has(s.id);
      const stackBtn = document.getElementById('drawerStackBtn');
      if (stackBtn) {
        stackBtn.innerHTML = inStack ? '<span>✓</span> <span>In Stack</span>' : '<span>+</span> <span>Add to Stack</span>';
        stackBtn.className = 'px-3 py-2 text-xs font-bold rounded-xl transition flex items-center gap-1.5 ' + (inStack ? 'bg-emerald-500 text-black border border-emerald-400' : 'bg-white/[0.04] hover:bg-white/[0.08] text-slate-300 border border-white/[0.08]');
        stackBtn.onclick = () => {
          toggleStack(s.id);
          const nowInStack = selectedStack.has(s.id);
          stackBtn.innerHTML = nowInStack ? '<span>✓</span> <span>In Stack</span>' : '<span>+</span> <span>Add to Stack</span>';
          stackBtn.className = 'px-3 py-2 text-xs font-bold rounded-xl transition flex items-center gap-1.5 ' + (nowInStack ? 'bg-emerald-500 text-black border border-emerald-400' : 'bg-white/[0.04] hover:bg-white/[0.08] text-slate-300 border border-white/[0.08]');
        };
      }

      // Setup Install Modal button in Drawer
      const installBtn = document.getElementById('drawerInstallBtn');
      if (installBtn) {
        installBtn.onclick = () => {
          closeSchemaDrawer();
          openInstallModal(s.id);
        };
      }

      // Deep Links
      const shortName = (s.name || s.id.split('/').pop() || 'mcp-server').toLowerCase().replace(/[^a-z0-9_-]/g, '-');
      const cursorConfig = JSON.stringify({ command: s.runtime || 'npx', args: (s.runtime || 'npx') === 'npx' ? ['-y', s.packageIdentifier || s.id] : [s.packageIdentifier || s.id] });
      const vscodeConfig = JSON.stringify({ mcpServers: { [shortName]: { command: s.runtime || 'npx', args: (s.runtime || 'npx') === 'npx' ? ['-y', s.packageIdentifier || s.id] : [s.packageIdentifier || s.id] } } });

      const cLink = document.getElementById('drawerCursorDeepLink');
      if (cLink) cLink.href = 'cursor://anysphere.cursor-deeplink/mcp/install?name=' + encodeURIComponent(shortName) + '&config=' + encodeURIComponent(cursorConfig);
      const vLink = document.getElementById('drawerVsCodeDeepLink');
      if (vLink) vLink.href = 'vscode:mcp/install?name=' + encodeURIComponent(shortName) + '&config=' + encodeURIComponent(vscodeConfig);

      switchDrawerTab('tools');
      document.getElementById('schemaDrawer').classList.remove('hidden');
    }

    function closeSchemaDrawer() {
      document.getElementById('schemaDrawer').classList.add('hidden');
    }

    function switchDrawerTab(tab) {
      document.querySelectorAll('.dtab-btn').forEach(b => {
        b.classList.remove('border-emerald-400', 'text-emerald-400');
        b.classList.add('border-transparent', 'text-slate-400');
      });
      const activeBtn = document.getElementById('dtab-' + tab);
      if (activeBtn) {
        activeBtn.classList.add('border-emerald-400', 'text-emerald-400');
        activeBtn.classList.remove('border-transparent', 'text-slate-400');
      }

      document.getElementById('drawerToolsPane').classList.toggle('hidden', tab !== 'tools');
      document.getElementById('drawerPromptsPane').classList.toggle('hidden', tab !== 'prompts');
      document.getElementById('drawerResourcesPane').classList.toggle('hidden', tab !== 'resources');
      document.getElementById('drawerRawPane').classList.toggle('hidden', tab !== 'raw');
    }

    function openInstallModal(id) {
      const s = CATALOG.find(x => x.id === id);
      if (!s) return;
      if (s.runtime === 'source') return;
      currentServer = s;
      document.getElementById('modalTitle').textContent = s.title;
      document.getElementById('modalDocsLink').href = s.repositoryUrl || '#';
      switchTab('claude');
      document.getElementById('installModal').classList.remove('hidden');
    }

    function closeInstallModal() {
      document.getElementById('installModal').classList.add('hidden');
    }

    function switchTab(tab) {
      currentTab = tab;
      document.querySelectorAll('.tab-btn').forEach(b => {
        b.classList.remove('border-b-2', 'border-brand-500', 'text-brand-400');
        b.classList.add('text-slate-400');
      });
      document.getElementById('tab-' + tab).classList.add('border-b-2', 'border-brand-500', 'text-brand-400');
      document.getElementById('tab-' + tab).classList.remove('text-slate-400');

      const codeBox = document.getElementById('modalCode');
      const pathBox = document.getElementById('tabPath');

      if (!currentServer) return;
      if (tab === 'claude') {
        codeBox.textContent = currentServer.installSnippets.claudeDesktop;
        pathBox.textContent = 'File: claude_desktop_config.json';
      } else if (tab === 'cursor') {
        codeBox.textContent = currentServer.installSnippets.cursorMcp;
        pathBox.textContent = 'File: ~/.cursor/mcp.json';
      } else if (tab === 'windsurf') {
        codeBox.textContent = currentServer.installSnippets.windsurf;
        pathBox.textContent = 'File: ~/.codeium/windsurf/mcp_config.json';
      } else if (tab === 'zed') {
        const sid = (currentServer.name || currentServer.id.split('/').pop() || 'mcp').toLowerCase().replace(/[^a-z0-9_-]/g, '-');
        const zedObj = {
          "context_servers": {
            [sid]: {
              "command": {
                "env": {},
                "path": "npx",
                "args": ["-y", currentServer.packageIdentifier || currentServer.id]
              }
            }
          }
        };
        codeBox.textContent = JSON.stringify(zedObj, null, 2);
        pathBox.textContent = 'File: ~/.config/zed/settings.json';
      } else if (tab === 'vscode') {
        const sid = (currentServer.name || currentServer.id.split('/').pop() || 'mcp').toLowerCase().replace(/[^a-z0-9_-]/g, '-');
        const vsObj = {
          "mcpServers": {
            [sid]: {
              "command": "npx",
              "args": ["-y", currentServer.packageIdentifier || currentServer.id]
            }
          }
        };
        codeBox.textContent = JSON.stringify(vsObj, null, 2);
        pathBox.textContent = 'File: ~/.vscode/mcpSettings.json';
      } else {
        codeBox.textContent = currentServer.installSnippets.terminal || \`npx -y \${currentServer.packageIdentifier || currentServer.id}\`;
        pathBox.textContent = 'Run directly in your terminal prompt';
      }
    }

    function copySnippet() {
      const text = document.getElementById('modalCode').textContent;
      navigator.clipboard.writeText(text).then(() => {
        const btn = document.getElementById('copyBtn');
        btn.textContent = 'Copied!';
        btn.classList.add('bg-brand-500', 'text-black');
        showToast('Copied ' + currentTab.toUpperCase() + ' snippet to clipboard!');
        setTimeout(() => {
          btn.textContent = 'Copy';
          btn.classList.remove('bg-brand-500', 'text-black');
        }, 1800);
      });
    }

    function quickCopyTerminal(cmd, event) {
      if (event) event.stopPropagation();
      navigator.clipboard.writeText(cmd).then(() => {
        showToast('Copied CLI run command!');
      });
    }

    function copyCliExplore() {
      navigator.clipboard.writeText('npx @ritualdev-lab/mcpshelf explore').then(() => {
        showToast('Copied "npx @ritualdev-lab/mcpshelf explore" to clipboard!');
      });
    }

    const ECO_COMMANDS = {
      npx: {
        prompt: '$',
        snippet: 'npx @ritualdev-lab/mcpshelf explore',
        copyValue: 'npx @ritualdev-lab/mcpshelf explore',
        badge: 'npm: @ritualdev-lab/mcpshelf v1.3.0',
        subtext: '✨ Launches the interactive keyboard-driven Terminal Explorer without installing.'
      },
      pip: {
        prompt: '$',
        snippet: 'pip install mcpshelf',
        copyValue: 'pip install mcpshelf',
        badge: 'PyPI: mcpshelf v1.3.0',
        subtext: '🐍 Official Python SDK & CLI for LangChain, AutoGen, and CrewAI agents.'
      },
      mcp: {
        prompt: 'JSON',
        snippet: 'npx -y @ritualdev-lab/mcpshelf mcp',
        copyValue: '{\\n  "mcpServers": {\\n    "mcpshelf": {\\n      "command": "npx",\\n      "args": ["-y", "@ritualdev-lab/mcpshelf", "mcp"]\\n    }\\n  }\\n}',
        badge: 'Metaprotocol Stdio Server',
        subtext: '🤖 Connect directly into Claude Desktop or Cursor for autonomous MCP discovery.'
      }
    };
    let currentEcoTab = 'npx';
    function switchEcoTab(tab) {
      currentEcoTab = tab;
      ['npx', 'pip', 'mcp'].forEach(t => {
        const btn = document.getElementById('ecoTab-' + t);
        if (btn) {
          if (t === tab) {
            btn.className = 'px-3 py-1.5 text-xs font-semibold rounded-lg bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 transition flex items-center gap-1.5';
          } else {
            btn.className = 'px-3 py-1.5 text-xs font-semibold rounded-lg bg-white/[0.03] text-slate-400 hover:text-white border border-transparent transition flex items-center gap-1.5';
          }
        }
      });
      const data = ECO_COMMANDS[tab];
      if (data) {
        const promptEl = document.getElementById('ecoPromptChar');
        const snipEl = document.getElementById('ecoCommandSnippet');
        const badgeEl = document.getElementById('ecoTabBadge');
        const subtextEl = document.getElementById('ecoTabSubtext');
        if (promptEl) promptEl.textContent = data.prompt;
        if (snipEl) snipEl.textContent = data.snippet;
        if (badgeEl) badgeEl.textContent = data.badge;
        if (subtextEl && subtextEl.firstElementChild) subtextEl.firstElementChild.textContent = data.subtext;
      }
    }
    function copyEcoCommand() {
      const data = ECO_COMMANDS[currentEcoTab];
      const textToCopy = data.copyValue;
      navigator.clipboard.writeText(textToCopy).then(() => {
        const copyText = document.getElementById('ecoCopyText');
        const copyIcon = document.getElementById('ecoCopyIcon');
        if (copyText) copyText.textContent = 'Copied!';
        if (copyIcon) copyIcon.textContent = '✓';
        setTimeout(() => {
          if (copyText) copyText.textContent = 'Copy';
          if (copyIcon) copyIcon.textContent = '📋';
        }, 2000);
        showToast('Copied ' + currentEcoTab.toUpperCase() + ' command to clipboard!');
      });
    }
    function copyMcpServerConfig() {
      const config = '{\\n  "mcpServers": {\\n    "mcpshelf": {\\n      "command": "npx",\\n      "args": ["-y", "@ritualdev-lab/mcpshelf", "mcp"]\\n    }\\n  }\\n}';
      navigator.clipboard.writeText(config).then(() => {
        showToast('Copied Claude / Cursor MCP Server config!');
      });
    }

    function showToast(msg) {
      let toast = document.getElementById('toastNotification');
      if (!toast) {
        toast = document.createElement('div');
        toast.id = 'toastNotification';
        toast.className = 'fixed bottom-5 right-5 z-50 bg-emerald-500 text-black px-4 py-2.5 rounded-2xl font-bold text-xs shadow-2xl flex items-center gap-2 transition-all duration-300 opacity-0 translate-y-4';
        document.body.appendChild(toast);
      }
      toast.textContent = '';
      const iconSpan = document.createElement('span');
      iconSpan.textContent = '⚡ ';
      const msgSpan = document.createElement('span');
      msgSpan.textContent = String(msg || '');
      toast.appendChild(iconSpan);
      toast.appendChild(msgSpan);
      toast.classList.remove('opacity-0', 'translate-y-4');
      setTimeout(() => {
        toast.classList.add('opacity-0', 'translate-y-4');
      }, 2500);
    }

    // Restore URL State upon initial load
    window.addEventListener('DOMContentLoaded', async () => {
      document.querySelectorAll('.server-card').forEach(el => {
        cardCache.set(el.dataset.id, el);
      });

      const urlParams = new URLSearchParams(window.location.search);
      const q = urlParams.get('q');
      const cat = urlParams.get('cat');
      const client = urlParams.get('client');
      const sec = urlParams.get('sec');
      const sort = urlParams.get('sort');
      const stack = urlParams.get('stack');
      const stackName = urlParams.get('stackName');
      if (stackName) {
        currentStackName = stackName;
        const nameInput = document.getElementById('bundleStackName');
        if (nameInput) nameInput.value = stackName;
      }

      if (q || cat || client || sec || sort || stack) {
        await ensureFullCatalog();
      } else {
        searchInput.addEventListener('focus', () => { ensureFullCatalog(); }, { once: true });
        if ('requestIdleCallback' in window) {
          requestIdleCallback(() => { ensureFullCatalog(); }, { timeout: 2000 });
        } else {
          setTimeout(() => { ensureFullCatalog(); }, 1000);
        }
      }

      if (q) {
        searchInput.value = q;
        searchClearBtn.classList.remove('hidden');
      }
      if (cat) filterCategory(cat);
      if (client) filterClient(client);
      if (sec) filterSecurity(sec);
      if (sort) document.getElementById('sortSelect').value = sort;

      if (stack) {
        stack.split(',').filter(Boolean).forEach(id => {
          const s = CATALOG.find(x => x.id === id || x.id.toLowerCase().includes(id.toLowerCase()));
          if (s) {
            selectedStack.add(s.id);
            const btn = document.getElementById('stack-btn-' + s.id);
            if (btn) {
              btn.classList.add('bg-emerald-500', 'text-black', 'border-emerald-400');
              btn.classList.remove('bg-slate-800', 'text-slate-300');
              btn.innerHTML = '<span>✓</span> <span>In Stack</span>';
            }
          }
        });
        updateStackUI();
      }

      if (q || sort || (stack && !cat && !client && !sec)) {
        await triggerFilter(true);
      }
    });
  </script>
  <script src="outbound-tracker.js" defer></script>
</body>
</html>`;
}

function generateBoostHtml(categories: Category[], boostTiers: any): string {
  return `<!DOCTYPE html>
<html lang="en" class="dark bg-[#07090e] text-slate-100" style="background-color: #07090e !important; color: #f1f5f9 !important;">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Boost Your MCP Server - MCPShelf Marketplace</title>
  <meta name="description" content="Promote your Model Context Protocol (MCP) server to 10,000+ AI developers using Claude Desktop, Cursor, and Windsurf. Self-serve boosting via Dodo Payments & Stripe.">
  <link rel="canonical" href="https://mcp.ritualdev.in/boost.html">
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="alternate icon" type="image/x-icon" href="/favicon.ico">
  <link rel="apple-touch-icon" href="/favicon.png">

  <!-- Feeds -->
  <link rel="alternate" type="application/rss+xml" title="MCPShelf - Weekly AI Agent Digest (RSS)" href="https://mcp.ritualdev.in/feed.xml">
  <link rel="alternate" type="application/json" title="MCPShelf - Weekly AI Agent Digest (JSON Feed)" href="https://mcp.ritualdev.in/feed.json">

  <!-- OpenGraph / Social Meta Tags -->
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="MCPShelf">
  <meta property="og:locale" content="en_US">
  <meta property="og:url" content="https://mcp.ritualdev.in/boost.html">
  <meta property="og:title" content="Boost Your MCP Server - MCPShelf Marketplace">
  <meta property="og:description" content="Promote your Model Context Protocol (MCP) server to 10,000+ AI developers using Claude Desktop, Cursor, and Windsurf.">
  <meta property="og:image" content="https://mcp.ritualdev.in/og/boost.png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="Boost Your MCP Server - MCPShelf Marketplace">

  <!-- Twitter / X Cards -->
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:site" content="@ritualdev">
  <meta name="twitter:creator" content="@ritualdev">
  <meta name="twitter:title" content="Boost Your MCP Server - MCPShelf Marketplace">
  <meta name="twitter:description" content="Promote your Model Context Protocol (MCP) server with self-serve boosting.">
  <meta name="twitter:image" content="https://mcp.ritualdev.in/og/boost.png">
  <meta name="twitter:image:alt" content="Boost Your MCP Server - MCPShelf Marketplace">

  <!-- SEO, GEO & AEO Meta Directives -->
  <meta name="robots" content="index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1">
  <meta name="googlebot" content="index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1">
  <meta name="geo.region" content="GLOBAL">
  <meta name="geo.placename" content="Global">
  <meta name="theme-color" content="#07090e">
  <link rel="alternate" type="text/markdown" title="LLMs.txt Standard Manifest" href="https://mcp.ritualdev.in/llms.txt">
  <link rel="ai-plugin" type="application/json" href="https://mcp.ritualdev.in/.well-known/ai-plugin.json">

  <!-- JSON-LD: WebPage & BreadcrumbList -->
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "WebPage",
    "name": "Boost Your MCP Server - MCPShelf Marketplace",
    "description": "Self-serve developer boosting and sponsorship tiers for Model Context Protocol (MCP) server creators.",
    "url": "https://mcp.ritualdev.in/boost.html",
    "publisher": {
      "@type": "Organization",
      "name": "MCPShelf"
    },
    "breadcrumb": {
      "@type": "BreadcrumbList",
      "itemListElement": [
        {
          "@type": "ListItem",
          "position": 1,
          "name": "MCPShelf",
          "item": "https://mcp.ritualdev.in/"
        },
        {
          "@type": "ListItem",
          "position": 2,
          "name": "Boost Server",
          "item": "https://mcp.ritualdev.in/boost.html"
        }
      ]
    }
  }
  </script>
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "Product",
    "name": "MCPShelf Server Boosting & Sponsored Placements",
    "description": "Self-serve promotion tiers for Model Context Protocol creators to reach 10,000+ AI developers.",
    "brand": {
      "@type": "Brand",
      "name": "MCPShelf"
    },
    "offers": {
      "@type": "AggregateOffer",
      "priceCurrency": "USD",
      "lowPrice": "19",
      "highPrice": "99",
      "offerCount": "3"
    }
  }
  </script>
  <link rel="stylesheet" href="/css/tailwind.min.css">
  <style>
    html, body {
      background-color: #07090e !important;
      background: #07090e !important;
      color: #f1f5f9 !important;
    }
  </style>
</head>
<body class="bg-[#07090e] text-slate-100 min-h-screen font-sans antialiased selection:bg-amber-400 selection:text-black" style="background-color: #07090e !important; color: #f1f5f9 !important;">
  <header class="border-b border-white/[0.06] bg-[#07090e]/85 backdrop-blur sticky top-0 z-50">
    <div class="max-w-7xl mx-auto px-4 h-16 flex items-center justify-between">
      <a href="/" class="flex items-center space-x-2">
        <span class="text-2xl">⚡</span>
        <span class="font-extrabold text-xl tracking-tight text-white">MCP<span class="text-emerald-400">Shelf</span></span>
      </a>
      <div class="flex items-center space-x-4">
        <a href="/digest.html" class="text-xs font-semibold text-emerald-400 hover:text-emerald-300 transition">📰 Weekly Digest</a>
        <a href="/" class="text-xs font-semibold text-slate-400 hover:text-white transition">&larr; Back to Marketplace</a>
      </div>
    </div>
  </header>

  <main class="max-w-5xl mx-auto px-4 py-16 text-center">
    <!-- Success Banner -->
    <div id="successBanner" class="hidden max-w-2xl mx-auto mb-8 p-4 rounded-xl bg-emerald-950/60 border border-emerald-500/40 text-emerald-300 text-sm flex items-center justify-between">
      <div class="flex items-center space-x-3">
        <span class="text-2xl">🎉</span>
        <div class="text-left">
          <p class="font-bold">Boost Checkout Completed!</p>
          <p class="text-xs text-emerald-400/80">Your Dodo Payments receipt has been issued and your boost activates automatically via webhook (usually within a minute). If it has not appeared after a few minutes, forward your receipt to <code>security@ritualdev.in</code> with your Server ID and we will activate it manually.</p>
        </div>
      </div>
      <button onclick="document.getElementById('successBanner').classList.add('hidden')" class="text-emerald-400 hover:text-white text-xs px-2 py-1">✕</button>
    </div>

    <div class="inline-flex items-center px-3 py-1 rounded-full text-xs font-semibold bg-amber-500/10 text-amber-400 border border-amber-500/20 mb-4">
      🚀 Self-Serve Creator Monetization & Placement
    </div>
    <h1 class="text-4xl sm:text-5xl font-extrabold text-white mb-4">
      Boost Your MCP Server to <span class="text-transparent bg-clip-text bg-gradient-to-r from-amber-400 to-orange-400">Thousands of AI Engineers</span>
    </h1>
    <p class="max-w-2xl mx-auto text-base text-slate-400 mb-8">
      Get your tools into the hands of developers actively building with Claude Desktop, Cursor, and autonomous agents. Transparent sponsored ranking powered by Dodo Payments that complies with all security audits.
    </p>

    <!-- Step 1: Target Server Selector -->
    <div class="max-w-xl mx-auto mb-12 p-6 rounded-2xl bg-slate-900/90 border border-slate-800 text-left shadow-2xl relative">
      <div class="flex items-center space-x-2 mb-3">
        <span class="flex items-center justify-center w-6 h-6 rounded-full bg-amber-500/20 text-amber-400 font-bold text-xs">1</span>
        <h2 class="text-sm font-bold uppercase tracking-wider text-slate-200">Select MCP Server to Boost</h2>
      </div>
      <div class="space-y-4">
        <div>
          <label for="serverInput" class="block text-xs font-medium text-slate-400 mb-1">Server Identifier or Name *</label>
          <input type="text" id="serverInput" list="serversList" placeholder="e.g. io.github.RitualDev-Lab/mcpshelf or search by name" class="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-slate-100 text-xs focus:outline-none focus:border-amber-400 transition" />
          <datalist id="serversList"></datalist>
          <p id="serverError" class="hidden text-xs text-rose-400 mt-1 font-semibold">Please select or enter an MCP server ID first.</p>
        </div>
        <div>
          <label for="emailInput" class="block text-xs font-medium text-slate-400 mb-1">Creator / Billing Email (optional)</label>
          <input type="email" id="emailInput" placeholder="founder@yourorg.com (for invoices & receipt)" class="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-slate-100 text-xs focus:outline-none focus:border-amber-400 transition" />
        </div>
      </div>
    </div>

    <div class="flex items-center justify-center space-x-2 mb-6">
      <span class="flex items-center justify-center w-6 h-6 rounded-full bg-amber-500/20 text-amber-400 font-bold text-xs">2</span>
      <h2 class="text-sm font-bold uppercase tracking-wider text-slate-200">Choose Sponsorship Tier</h2>
    </div>

    <!-- Pricing / Boost Tiers -->
    <div class="grid grid-cols-1 md:grid-cols-3 gap-8 text-left mb-16">
      
      <!-- Tier 1: Spotlight -->
      <div class="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 flex flex-col justify-between hover:border-slate-700 transition shadow-xl">
        <div>
          <span class="text-xs font-bold uppercase tracking-wider text-amber-400">Starter Boost</span>
          <h3 class="text-2xl font-bold text-white mt-1 mb-2">${boostTiers.spotlight.name}</h3>
          <div class="flex items-baseline gap-1 mb-4">
            <span class="text-4xl font-extrabold text-white">$19</span>
            <span class="text-xs text-slate-400">/ month</span>
          </div>
          <ul class="text-xs text-slate-300 space-y-2.5 mb-6">
            ${boostTiers.spotlight.perks.map((p: string) => `<li class="flex items-start gap-2"><span class="text-emerald-400">✓</span><span>${p}</span></li>`).join('')}
          </ul>
        </div>
        <button type="button" data-boost-tier="spotlight" onclick="handleBoostCheckout('spotlight', 'pdt_0NpjONLXnMYR9e2SUlYJt', this)" class="w-full py-2.5 rounded-xl font-bold text-xs text-center bg-slate-800 hover:bg-slate-700 text-white border border-slate-700 transition cursor-pointer">
          Activate Spotlight ($19)
        </button>
      </div>

      <!-- Tier 2: Hero (Highlighted) -->
      <div class="bg-slate-900 border-2 border-amber-500/80 rounded-2xl p-6 flex flex-col justify-between shadow-2xl relative">
        <span class="absolute -top-3 left-1/2 -translate-x-1/2 px-3 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-amber-500 text-black shadow">
          Most Popular
        </span>
        <div>
          <span class="text-xs font-bold uppercase tracking-wider text-amber-400">Maximum Reach</span>
          <h3 class="text-2xl font-bold text-white mt-1 mb-2">${boostTiers.hero.name}</h3>
          <div class="flex items-baseline gap-1 mb-4">
            <span class="text-4xl font-extrabold text-white">$49</span>
            <span class="text-xs text-slate-400">/ month</span>
          </div>
          <ul class="text-xs text-slate-300 space-y-2.5 mb-6">
            ${boostTiers.hero.perks.map((p: string) => `<li class="flex items-start gap-2"><span class="text-amber-400">✓</span><span>${p}</span></li>`).join('')}
          </ul>
        </div>
        <button type="button" data-boost-tier="hero" onclick="handleBoostCheckout('hero', 'pdt_0NpjONNytUpW7gzjoDlYW', this)" class="w-full py-2.5 rounded-xl font-bold text-xs text-center bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-black transition shadow-lg cursor-pointer">
          Claim Homepage Hero ($49)
        </button>
      </div>

      <!-- Tier 3: Partner -->
      <div class="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 flex flex-col justify-between hover:border-slate-700 transition shadow-xl">
        <div>
          <span class="text-xs font-bold uppercase tracking-wider text-purple-400">Enterprise</span>
          <h3 class="text-2xl font-bold text-white mt-1 mb-2">${boostTiers.partner.name}</h3>
          <div class="flex items-baseline gap-1 mb-4">
            <span class="text-4xl font-extrabold text-white">$99</span>
            <span class="text-xs text-slate-400">/ month</span>
          </div>
          <ul class="text-xs text-slate-300 space-y-2.5 mb-6">
            ${boostTiers.partner.perks.map((p: string) => `<li class="flex items-start gap-2"><span class="text-purple-400">✓</span><span>${p}</span></li>`).join('')}
          </ul>
        </div>
        <button type="button" data-boost-tier="partner" onclick="handleBoostCheckout('partner', 'pdt_0NrFSmrXT8zU2u5BKGJ7y', this)" class="w-full py-2.5 rounded-xl font-bold text-xs text-center bg-slate-800 hover:bg-slate-700 text-white border border-slate-700 transition cursor-pointer">
          Partner Activation ($99)
        </button>
      </div>

    </div>

    <!-- Live Sponsored Servers Showcase -->
    <div class="max-w-4xl mx-auto mb-16 text-left">
      <h3 class="text-lg font-bold text-white mb-2 flex items-center gap-2">
        <span>✨</span> Current Live Sponsored & Promoted Servers
      </h3>
      <p class="text-xs text-slate-400 mb-6">Real-time status of servers currently enjoying boosted visibility on MCPShelf:</p>
      <div id="liveSponsorsContainer" class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <!-- Rendered dynamically -->
      </div>
    </div>

    <!-- Creator Monetization Flywheel Callout -->
    <div class="max-w-3xl mx-auto mb-8 p-5 rounded-2xl bg-slate-900/80 border border-emerald-500/30 text-left flex flex-col sm:flex-row sm:items-center justify-between gap-4">
      <div>
        <div class="text-xs font-bold uppercase tracking-wider text-emerald-400 mb-1">Monetize Your Own MCP Server</div>
        <p class="text-xs text-slate-300">Add per-call Dodo Payments / Stripe paywalls in 3 lines using <code class="text-emerald-300">@ritualdev-lab/mcp-monetize</code> or scaffold via <code class="text-emerald-300">npx @ritualdev-lab/mcp-builder-kit init --monetize dodo</code>.</p>
      </div>
      <a href="https://github.com/RitualDev-Lab/mcp-monetize" target="_blank" rel="noopener noreferrer" class="shrink-0 px-4 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 text-xs font-bold transition">
        Explore mcp-monetize &rarr;
      </a>
    </div>

    <!-- GitHub Sponsors Embed -->
    <div class="max-w-3xl mx-auto my-8 p-6 rounded-2xl bg-slate-900/80 border border-pink-500/30 text-left space-y-4">
      <div class="flex flex-col sm:flex-row items-center justify-between gap-3 border-b border-slate-800 pb-4">
        <div>
          <div class="text-xs font-bold uppercase tracking-wider text-pink-400 mb-1">Open-Source Sponsorship</div>
          <p class="text-xs text-slate-300">Support MCPShelf via GitHub Sponsors, <a href="https://checkout.dodopayments.com/buy/pdt_0NpjONGugY5QkrFDUaPva" target="_blank" rel="noopener noreferrer" class="text-purple-300 underline">Dodo Payments</a>, or <a href="https://ritualdev.in/donate" target="_blank" rel="noopener noreferrer" class="text-emerald-300 underline">ritualdev.in/donate</a>.</p>
        </div>
        <iframe src="https://github.com/sponsors/RitualDev-Lab/button" title="Sponsor RitualDev-Lab" height="32" width="114" style="border: 0; border-radius: 6px;"></iframe>
      </div>
      <div class="flex justify-center overflow-hidden">
        <iframe src="https://github.com/sponsors/RitualDev-Lab/card" title="Sponsor RitualDev-Lab" height="225" width="600" style="border: 0; max-width: 100%;"></iframe>
      </div>
    </div>

    <!-- Assurance -->
    <div class="max-w-2xl mx-auto p-4 rounded-xl bg-slate-900/50 border border-slate-800 text-xs text-slate-400">
      🛡️ <strong>Zero Hidden Bias Policy</strong>: Promoted servers are clearly labeled with visible "Promoted" badges and <code>rel="sponsored"</code> HTML tags. Boosting never alters trust scores or security audit results. Powered by Dodo Payments (Card, UPI, Apple Pay) — email <a href="mailto:hello@ritualdev.in" class="text-amber-300 underline">hello@ritualdev.in</a> with your Server ID for custom invoicing.
    </div>
  </main>

  <script>
    const params = new URLSearchParams(window.location.search);
    if (params.get('success') === 'true') {
      document.getElementById('successBanner').classList.remove('hidden');
    }
    const requestedServer = (params.get('server') || '').trim();
    if (requestedServer) {
      const input = document.getElementById('serverInput');
      if (input) input.value = requestedServer;
    }
    const requestedTier = (params.get('tier') || '').trim().toLowerCase();
    if (requestedTier) {
      const btn = document.querySelector(\`[data-boost-tier="\${CSS.escape(requestedTier)}"]\`);
      if (btn && btn.parentElement) {
        btn.parentElement.classList.add('ring-2', 'ring-emerald-400');
      }
    }

    fetch('/data.json')
      .then(r => r.json())
      .then(data => {
        const servers = Array.isArray(data) ? data : (data.servers || []);
        const list = document.getElementById('serversList');
        const input = document.getElementById('serverInput');
        const slugLower = requestedServer.toLowerCase();
        servers.forEach(s => {
          const opt = document.createElement('option');
          opt.value = s.id;
          opt.label = s.title ? \`\${s.title} (\${s.id})\` : s.id;
          list.appendChild(opt);
          if (requestedServer && input) {
            const sSlug = String(s.id || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
            if (sSlug === slugLower) input.value = s.id;
          }
        });
      })
      .catch(() => {});

    fetch('/api/v1/sponsors.json')
      .then(r => r.json())
      .then(data => {
        const container = document.getElementById('liveSponsorsContainer');
        if (!container || !data.activeBoosts) return;
        container.innerHTML = data.activeBoosts.map(b => \`
          <div class="p-4 rounded-xl bg-slate-900/70 border border-slate-800 flex items-start justify-between">
            <div>
              <div class="flex items-center gap-2 mb-1">
                <span class="text-xs font-bold text-white font-mono">\${b.serverId}</span>
                <span class="px-2 py-0.5 rounded text-[10px] font-bold \${
                  b.tier === 'hero' ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30' :
                  b.tier === 'partner' ? 'bg-purple-500/20 text-purple-300 border border-purple-500/30' :
                  'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                }">\${b.badge || b.tier.toUpperCase()}</span>
              </div>
              <p class="text-[11px] text-slate-400">\${b.customCallout || 'Active MCPShelf Sponsorship'}</p>
            </div>
            <span class="text-[10px] text-slate-400 font-mono whitespace-nowrap ml-2">Exp: \${new Date(b.expiresAt).toLocaleDateString()}</span>
          </div>
        \`).join('');
      })
      .catch(() => {});

    async function handleBoostCheckout(tier, productId, btn) {
      const serverInput = document.getElementById('serverInput');
      const emailInput = document.getElementById('emailInput');
      const errorMsg = document.getElementById('serverError');

      const serverId = serverInput ? serverInput.value.trim() : '';
      if (!serverId) {
        if (errorMsg) errorMsg.classList.remove('hidden');
        if (serverInput) {
          serverInput.focus();
          serverInput.classList.add('border-rose-500');
        }
        return;
      }
      if (errorMsg) errorMsg.classList.add('hidden');
      if (serverInput) serverInput.classList.remove('border-rose-500');

      const origLabel = btn ? btn.textContent : '';
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Redirecting to Dodo Checkout...';
      }

      const email = emailInput ? emailInput.value.trim().toLowerCase() : '';
      const redirectUrl = window.location.origin + '/boost.html?success=true&server=' + encodeURIComponent(serverId);
      const apiBase = window.MCPSHELF_API_BASE || (window.location.hostname === 'mcp.ritualdev.in' ? 'https://api.ritualdev.in' : '');

      if (apiBase || window.location.protocol.startsWith('http')) {
        try {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 2500);
          const res = await fetch(apiBase + '/api/v1/boosts/checkout', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: ctrl.signal,
            body: JSON.stringify({
              serverId: serverId.slice(0, 120),
              tier,
              ...(email ? { email } : {}),
              returnUrl: redirectUrl,
            }),
          });
          clearTimeout(timer);
          if (res.ok) {
            const session = await res.json();
            if (session && session.checkoutUrl) {
              const target = new URL(session.checkoutUrl);
              if (target.protocol === 'https:' && target.hostname === 'checkout.dodopayments.com') {
                window.location.href = target.toString();
                return;
              }
            }
          }
        } catch (e) {}
      }

      const q = new URLSearchParams();
      q.set('quantity', '1');
      q.set('product_type', 'digital');
      q.set('shipping_required', 'false');
      q.set('metadata.serverId', serverId.slice(0, 120));
      q.set('metadata.tier', tier);
      if (email) {
        q.set('email', email);
        q.set('customer_email', email);
      }
      q.set('return_url', redirectUrl);
      if (btn && origLabel) {
        setTimeout(() => { btn.disabled = false; btn.textContent = origLabel; }, 4000);
      }
      window.location.href = \`https://checkout.dodopayments.com/buy/\${productId}?\${q.toString()}\`;
    }
  </script>
  <script src="outbound-tracker.js" defer></script>
</body>
</html>`;
}

export function generateSubmitHtml(categories: Category[]): string {
  return `<!DOCTYPE html>
<html lang="en" class="dark bg-[#07090e] text-slate-100" style="background-color: #07090e !important; color: #f1f5f9 !important;">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Submit MCP Server - MCPShelf Registry</title>
  <meta name="description" content="Submit your open-source Model Context Protocol (MCP) server to MCPShelf for automated security scoring, schema verification, and global directory indexing.">
  <link rel="canonical" href="https://mcp.ritualdev.in/submit.html">
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="alternate icon" type="image/x-icon" href="/favicon.ico">
  <link rel="apple-touch-icon" href="/favicon.png">

  <!-- Feeds -->
  <link rel="alternate" type="application/rss+xml" title="MCPShelf - Weekly AI Agent Digest (RSS)" href="https://mcp.ritualdev.in/feed.xml">
  <link rel="alternate" type="application/json" title="MCPShelf - Weekly AI Agent Digest (JSON Feed)" href="https://mcp.ritualdev.in/feed.json">

  <!-- OpenGraph / Social Meta Tags -->
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="MCPShelf">
  <meta property="og:locale" content="en_US">
  <meta property="og:url" content="https://mcp.ritualdev.in/submit.html">
  <meta property="og:title" content="Submit MCP Server - MCPShelf Registry">
  <meta property="og:description" content="Register your Model Context Protocol server. Automated security audit & official registry synchronization.">
  <meta property="og:image" content="https://mcp.ritualdev.in/og/submit.png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="Submit MCP Server - MCPShelf Registry">

  <!-- Twitter / X Cards -->
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:site" content="@ritualdev">
  <meta name="twitter:creator" content="@ritualdev">
  <meta name="twitter:title" content="Submit MCP Server - MCPShelf Registry">
  <meta name="twitter:description" content="Register your Model Context Protocol server on MCPShelf.">
  <meta name="twitter:image" content="https://mcp.ritualdev.in/og/submit.png">
  <meta name="twitter:image:alt" content="Submit MCP Server - MCPShelf Registry">

  <!-- SEO, GEO & AEO Meta Directives -->
  <meta name="robots" content="index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1">
  <meta name="googlebot" content="index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1">
  <meta name="geo.region" content="GLOBAL">
  <meta name="geo.placename" content="Global">
  <meta name="theme-color" content="#07090e">
  <link rel="alternate" type="text/markdown" title="LLMs.txt Standard Manifest" href="https://mcp.ritualdev.in/llms.txt">
  <link rel="ai-plugin" type="application/json" href="https://mcp.ritualdev.in/.well-known/ai-plugin.json">

  <!-- JSON-LD: WebPage & BreadcrumbList -->
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "WebPage",
    "name": "Submit an MCP Server - MCPShelf Registry",
    "description": "Register your open-source Model Context Protocol server. Automated security scoring & global directory synchronization.",
    "url": "https://mcp.ritualdev.in/submit.html",
    "publisher": {
      "@type": "Organization",
      "name": "MCPShelf"
    },
    "breadcrumb": {
      "@type": "BreadcrumbList",
      "itemListElement": [
        {
          "@type": "ListItem",
          "position": 1,
          "name": "MCPShelf",
          "item": "https://mcp.ritualdev.in/"
        },
        {
          "@type": "ListItem",
          "position": 2,
          "name": "Submit Server",
          "item": "https://mcp.ritualdev.in/submit.html"
        }
      ]
    }
  }
  </script>
  <link rel="stylesheet" href="/css/tailwind.min.css">
  <style>
    html, body {
      background-color: #07090e !important;
      background: #07090e !important;
      color: #f1f5f9 !important;
    }
  </style>
</head>
<body class="bg-[#07090e] text-slate-100 min-h-screen font-sans antialiased" style="background-color: #07090e !important; color: #f1f5f9 !important;">
  <header class="border-b border-white/[0.06] bg-[#07090e]/85 backdrop-blur sticky top-0 z-50">
    <div class="max-w-7xl mx-auto px-4 h-16 flex items-center justify-between">
      <a href="/" class="flex items-center space-x-2">
        <span class="text-2xl">⚡</span>
        <span class="font-extrabold text-xl tracking-tight text-white">MCP<span class="text-emerald-400">Shelf</span></span>
      </a>
      <div class="flex items-center space-x-4">
        <a href="/digest.html" class="text-xs font-semibold text-emerald-400 hover:text-emerald-300 transition">📰 Weekly Digest</a>
        <a href="/" class="text-xs font-semibold text-slate-400 hover:text-white transition">&larr; Back to Marketplace</a>
      </div>
    </div>
  </header>

  <main class="max-w-3xl mx-auto px-4 py-12">
    <h1 class="text-3xl font-extrabold text-white mb-2">Submit Your MCP Server</h1>
    <p class="text-sm text-slate-400 mb-8">Register your Model Context Protocol server. Submissions are synchronized with both MCPShelf and the official MCP Registry.</p>

    <div class="bg-slate-900 border border-slate-800 rounded-2xl p-6">
      <form id="submit-form" class="space-y-4" novalidate>
        <div>
          <label for="server-name" class="block text-xs font-bold text-slate-300 mb-1">Server Name (Namespace / Identifier) *</label>
          <input id="server-name" name="name" type="text" required placeholder="e.g. io.github.my-org/my-mcp-server" class="w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-lg text-sm text-white focus:outline-none focus:border-emerald-400 transition">
        </div>
        <div>
          <label for="server-title" class="block text-xs font-bold text-slate-300 mb-1">Human-Readable Title *</label>
          <input id="server-title" name="title" type="text" required placeholder="e.g. PostgreSQL Query Guardrail & Sandboxing Engine" class="w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-lg text-sm text-white focus:outline-none focus:border-emerald-400 transition">
        </div>
        <div>
          <label for="server-description" class="block text-xs font-bold text-slate-300 mb-1">Description *</label>
          <textarea id="server-description" name="description" rows="3" required placeholder="Describe what your MCP server does and which tools it exposes to AI agents..." class="w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-lg text-sm text-white focus:outline-none focus:border-emerald-400 transition"></textarea>
        </div>
        <div>
          <label for="server-repo" class="block text-xs font-bold text-slate-300 mb-1">GitHub Repository URL *</label>
          <input id="server-repo" name="repositoryUrl" type="url" required placeholder="https://github.com/my-org/my-mcp-server" class="w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-lg text-sm text-white focus:outline-none focus:border-emerald-400 transition">
        </div>
        <div>
          <label for="server-category" class="block text-xs font-bold text-slate-300 mb-1">Category *</label>
          <select id="server-category" name="category" class="w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-lg text-sm text-white focus:outline-none focus:border-emerald-400 transition">
            ${categories.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`).join('')}
          </select>
        </div>
        <div>
          <label for="server-install" class="block text-xs font-bold text-slate-300 mb-1">Install Command (optional &mdash; npx / uvx / docker)</label>
          <input id="server-install" name="installCommand" type="text" placeholder="e.g. npx -y @my-org/my-mcp-server or uvx my-mcp-server" class="w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-lg text-sm text-white focus:outline-none focus:border-emerald-400 transition">
        </div>
        <div>
          <label for="server-manifest" class="block text-xs font-bold text-slate-300 mb-1">server.json Manifest (optional JSON)</label>
          <textarea id="server-manifest" name="serverJson" rows="6" placeholder="Paste your official server.json here..." class="w-full px-3 py-2 bg-slate-950 font-mono border border-slate-700 rounded-lg text-xs text-emerald-400 focus:outline-none focus:border-emerald-400 transition"></textarea>
        </div>
        <div id="submit-status" class="hidden rounded-xl p-4 text-xs" role="status" aria-live="polite"></div>
        <button id="submit-btn" type="submit" class="w-full py-2.5 rounded-xl font-bold text-xs bg-emerald-500 hover:bg-emerald-400 text-black transition cursor-pointer">
          Submit MCP Server &rarr;
        </button>
      </form>
    </div>
  </main>

  <script>
    (function () {
      const form = document.getElementById('submit-form');
      const statusEl = document.getElementById('submit-status');
      const submitBtn = document.getElementById('submit-btn');

      const ISSUE_CATEGORY_MAP = {
        'security': 'Security & Privacy',
        'ai-agents': 'AI Agents & Orchestration',
        'databases': 'Databases & Cache',
        'developer-tools': 'Developer Tools & Utilities',
        'monetization': 'Monetization & Billing',
        'cloud-infra': 'Cloud Infrastructure & DevOps',
        'productivity': 'Productivity & Automation',
        'web-automation': 'Web Automation & Scraping'
      };

      function showStatus(kind, titleText, detailText, issueUrl) {
        statusEl.classList.remove('hidden');
        statusEl.innerHTML = '';

        const palette = kind === 'success'
          ? 'bg-emerald-950/60 border border-emerald-500/40 text-emerald-300'
          : (kind === 'fallback'
            ? 'bg-amber-950/60 border border-amber-500/40 text-amber-200'
            : 'bg-rose-950/60 border border-rose-500/40 text-rose-300');
        statusEl.className = 'rounded-xl p-4 text-xs space-y-2 ' + palette;

        const heading = document.createElement('p');
        heading.className = 'font-bold';
        heading.textContent = titleText;
        statusEl.appendChild(heading);

        if (detailText) {
          const detail = document.createElement('p');
          detail.className = 'opacity-90 leading-relaxed';
          detail.textContent = detailText;
          statusEl.appendChild(detail);
        }

        if (issueUrl) {
          const link = document.createElement('a');
          link.id = 'submit-issue-link';
          link.href = issueUrl;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.className = 'inline-flex items-center gap-1.5 mt-1 px-3.5 py-2 rounded-lg font-bold bg-amber-400 hover:bg-amber-300 text-black transition';
          link.textContent = 'Open Pre-filled GitHub Submission Issue →';
          statusEl.appendChild(link);
        }
      }

      function buildGitHubIssueUrl(fields) {
        const params = new URLSearchParams();
        params.set('template', 'mcp_server_submission.yml');
        params.set('labels', 'submission,triage');
        params.set('title', '[Submission]: ' + fields.name);
        params.set('server_id', fields.name);
        params.set('title_field', fields.title);
        params.set('description', fields.title ? (fields.title + '\\n\\n' + fields.description) : fields.description);
        params.set('category', ISSUE_CATEGORY_MAP[fields.category] || 'Developer Tools & Utilities');
        params.set('repository', fields.repositoryUrl);
        if (fields.installCommand) {
          params.set('install_command', fields.installCommand);
        }
        if (fields.manifestRaw) {
          params.set('server_json', fields.manifestRaw);
        }
        return 'https://github.com/RitualDev-Lab/MCPShelf/issues/new?' + params.toString();
      }

      form.addEventListener('submit', async function (e) {
        e.preventDefault();

        const name = document.getElementById('server-name').value.trim();
        const title = document.getElementById('server-title').value.trim();
        const description = document.getElementById('server-description').value.trim();
        const repositoryUrl = document.getElementById('server-repo').value.trim();
        const category = document.getElementById('server-category').value;
        const installCommand = (document.getElementById('server-install')?.value || '').trim();
        const manifestRaw = document.getElementById('server-manifest').value.trim();

        if (!name || name.length < 2) {
          showStatus('error', 'Validation Error', 'Please enter a valid Server Name / Identifier (e.g. io.github.my-org/my-mcp-server).');
          document.getElementById('server-name').focus();
          return;
        }
        if (!title) {
          showStatus('error', 'Validation Error', 'Please provide a human-readable title for your MCP server.');
          document.getElementById('server-title').focus();
          return;
        }
        if (!description || description.length < 10) {
          showStatus('error', 'Validation Error', 'Please provide a description of at least 10 characters explaining what your MCP server does.');
          document.getElementById('server-description').focus();
          return;
        }

        let parsedRepoUrl = null;
        try {
          parsedRepoUrl = new URL(repositoryUrl);
        } catch {
          parsedRepoUrl = null;
        }
        if (!parsedRepoUrl || (parsedRepoUrl.protocol !== 'https:' && parsedRepoUrl.protocol !== 'http:')) {
          showStatus('error', 'Validation Error', 'Please enter a valid HTTP or HTTPS GitHub repository URL.');
          document.getElementById('server-repo').focus();
          return;
        }

        let parsedManifest = null;
        if (manifestRaw) {
          try {
            parsedManifest = JSON.parse(manifestRaw);
            if (!parsedManifest || typeof parsedManifest !== 'object' || Array.isArray(parsedManifest)) {
              throw new Error('Manifest must be a JSON object.');
            }
          } catch (err) {
            showStatus('error', 'Invalid server.json Manifest', 'JSON parse error: ' + err.message);
            document.getElementById('server-manifest').focus();
            return;
          }
        }

        const packageIdentifier = (parsedManifest && Array.isArray(parsedManifest.packages) && parsedManifest.packages[0] && parsedManifest.packages[0].identifier)
          ? parsedManifest.packages[0].identifier
          : (name.startsWith('@') ? name : undefined);

        submitBtn.disabled = true;
        submitBtn.textContent = 'Submitting...';
        statusEl.classList.add('hidden');

        try {
          const apiBase = window.MCPSHELF_API_BASE || (window.location.hostname === 'mcp.ritualdev.in' ? 'https://api.ritualdev.in' : '');
          const res = await fetch(apiBase + '/api/v1/submit', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              target: 'mcpshelf',
              item: {
                name,
                title,
                description,
                repositoryUrl,
                category,
                ...(packageIdentifier ? { packageIdentifier } : {}),
                ...(installCommand ? { installCommand } : {}),
                ...(parsedManifest ? { serverJson: parsedManifest } : {})
              }
            })
          });

          let data = null;
          try {
            data = await res.json();
          } catch {
            data = null;
          }

          if (res.ok && data && data.success) {
            showStatus(
              'success',
              '✅ Submission Queued (' + data.submissionId + ')',
              (data.message || 'Your MCP server has been queued for automated CI verification.') + (data.trustScore !== undefined ? ' Initial Trust Score: ' + data.trustScore + '/10.' : '')
            );
            form.reset();
          } else if (data && data.error) {
            showStatus('error', 'Submission Rejected', data.error);
          } else {
            const issueUrl = buildGitHubIssueUrl({ name, title, description, repositoryUrl, category, installCommand, manifestRaw });
            showStatus(
              'fallback',
              'Static Hosting Detected — Complete via GitHub Issue',
              'The live /api/v1/submit endpoint is not active on static Pages hosting (HTTP ' + res.status + '). Click below to open a pre-filled GitHub Issue that triggers our automated PR bot.',
              issueUrl
            );
          }
        } catch (err) {
          const issueUrl = buildGitHubIssueUrl({ name, title, description, repositoryUrl, category, installCommand, manifestRaw });
          showStatus(
            'fallback',
            'API Unreachable — Complete via GitHub Issue',
            'Could not reach /api/v1/submit (' + (err && err.message ? err.message : 'network error') + '). You can still submit immediately via our pre-filled GitHub Issue pipeline:',
            issueUrl
          );
        } finally {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Submit MCP Server →';
        }
      });
    })();
  </script>
</body>
</html>`;
}

export function generateServerDetailHtml(server: any, categories: Category[], catalog: any[] = []): string {
  const slug = slugify(server.id);
  const caps = getCapabilities(server);
  const related = catalog.filter((s: any) => s.category === server.category && s.id !== server.id).slice(0, 3);

  const primaryRemote = Array.isArray(server.remotes) && server.remotes.length > 0 ? server.remotes[0] : null;
  const isRemoteOnly = Boolean(
    primaryRemote &&
      (server.runtime === 'remote' || !server.packageIdentifier || String(server.packageIdentifier).startsWith('http')),
  );
  const remoteUrl = primaryRemote?.url ? String(primaryRemote.url) : '';
  const setupGuideUrl = String(server.setupGuideUrl || server.websiteUrl || '').trim();
  const shortName = (server.name || server.id.split('/').pop() || 'mcp-server').toLowerCase().replace(/[^a-z0-9_-]/g, '-');
  const pkgId = server.packageIdentifier || server.id;
  const runtimeCmd = isRemoteOnly
    ? 'remote'
    : server.runtime === 'uvx'
      ? 'uvx'
      : server.runtime === 'docker'
        ? 'docker'
        : server.runtime === 'python'
          ? 'python'
          : 'npx';
  const runtimeArgs = isRemoteOnly ? [] : runtimeCmd === 'npx' ? ['-y', pkgId] : (runtimeCmd === 'uvx' ? [pkgId] : [pkgId]);

  const defaultEnvObj: Record<string, string> = {};
  if (server.envVars && Array.isArray(server.envVars)) {
    for (const ev of server.envVars) {
      defaultEnvObj[ev.name] = '<INSERT_' + ev.name + '>';
    }
  }

  // Base client configurations
  const claudeSnippet = JSON.stringify({
    mcpServers: {
      [shortName]: {
        command: runtimeCmd,
        args: runtimeArgs,
        ...(Object.keys(defaultEnvObj).length > 0 ? { env: defaultEnvObj } : {})
      }
    }
  }, null, 2);

  const cursorSnippet = JSON.stringify({
    command: runtimeCmd,
    args: runtimeArgs,
    ...(Object.keys(defaultEnvObj).length > 0 ? { env: defaultEnvObj } : {})
  }, null, 2);

  const windsurfSnippet = JSON.stringify({
    mcpServers: {
      [shortName]: {
        command: runtimeCmd,
        args: runtimeArgs,
        ...(Object.keys(defaultEnvObj).length > 0 ? { env: defaultEnvObj } : {})
      }
    }
  }, null, 2);

  const clineSnippet = JSON.stringify({
    mcpServers: {
      [shortName]: {
        command: runtimeCmd,
        args: runtimeArgs,
        ...(Object.keys(defaultEnvObj).length > 0 ? { env: defaultEnvObj } : {})
      }
    }
  }, null, 2);

  const zedSnippet = JSON.stringify({
    context_servers: [shortName]
  }, null, 2);

  const vscodeSnippet = JSON.stringify({
    mcpServers: {
      [shortName]: {
        command: runtimeCmd,
        args: runtimeArgs,
        ...(Object.keys(defaultEnvObj).length > 0 ? { env: defaultEnvObj } : {})
      }
    }
  }, null, 2);

  const terminalSnippet = isRemoteOnly
    ? remoteUrl
    : (runtimeCmd === 'npx' ? ('npx -y ' + pkgId) : (runtimeCmd === 'uvx' ? ('uvx ' + pkgId) : (runtimeCmd + ' ' + pkgId)));

  // Creator Claim, Pre-Filled Issue/PR & Social Shoutout Links
  const serverPageUrl = `https://mcp.ritualdev.in/servers/${slug}.html`;
  const cleanRepoUrl = server.repositoryUrl ? String(server.repositoryUrl).replace(/#.*$/, '') : '';
  const claimIssueUrl =
    'https://github.com/RitualDev-Lab/MCPShelf/issues/new?template=02_claim_or_update_server.yml' +
    '&title=' + encodeURIComponent(`[Claim / Update]: ${server.title}`) +
    '&server_id=' + encodeURIComponent(server.id) +
    '&requested_updates=' + encodeURIComponent(
      `Claim maintainer ownership / update install snippet or metadata to improve Trust Score (currently ${server.trustScore}/10) and activate Free 14-Day Spotlight.`
    ) +
    (cleanRepoUrl ? '&badge_repo_url=' + encodeURIComponent(`${cleanRepoUrl}#readme`) : '');
  const dropinTemplateJson = JSON.stringify(
    {
      id: server.id,
      name: server.title,
      description: server.description,
      repo: cleanRepoUrl || server.websiteUrl || '',
      category: server.category,
      installCommand: terminalSnippet,
    },
    null,
    2,
  );
  const claimPrUrl =
    `https://github.com/RitualDev-Lab/MCPShelf/new/main/data/community?filename=${encodeURIComponent(`${slug}.json`)}&value=${encodeURIComponent(dropinTemplateJson)}`;
  const shareText = `${server.title} is listed on @RitualDev's MCPShelf with a ${server.trustScore}/10 Security Trust Score & 1-click Cursor/Claude install!`;
  const shareXUrl = `https://twitter.com/intent/tweet?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(serverPageUrl)}`;
  const shareLinkedInUrl = `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(serverPageUrl)}`;

  // 1-Click Deep Links
  const cursorDeepLink = 'cursor://anysphere.cursor-deeplink/mcp/install?name=' + encodeURIComponent(shortName) + '&config=' + encodeURIComponent(cursorSnippet);
  const vscodeDeepLink = 'vscode:mcp/install?name=' + encodeURIComponent(shortName) + '&config=' + encodeURIComponent(vscodeSnippet);

  // Risk & Badges
  const riskTier = server.riskTier || 'Low';
  const riskBadgeClass = riskTier === 'Low'
    ? 'text-emerald-400 bg-emerald-500/10 border-emerald-500/25'
    : (riskTier === 'Moderate'
      ? 'text-amber-300 bg-amber-500/10 border-amber-500/25'
      : 'text-rose-400 bg-rose-500/10 border-rose-500/25');

  const tools = server.capabilities?.tools || [];
  const prompts = server.capabilities?.prompts || [];
  const resources = server.capabilities?.resources || [];
  const totalTokens = resolveTokenFootprint(server, 140);
  const compactedTokens = server.compactedTokenFootprint || estimateCompactedTokens(totalTokens);
  const sandboxScore = typeof server.sandboxScore === 'number' ? server.sandboxScore : 8.5;
  const sandboxTier = server.sandboxTier || 'Safe-for-Agents';
  const sandboxBadgeClass = sandboxTier === 'Zero-Leak Verified'
    ? 'text-emerald-300 bg-emerald-500/15 border-emerald-500/35'
    : sandboxTier === 'Safe-for-Agents'
      ? 'text-sky-300 bg-sky-500/15 border-sky-500/30'
      : 'text-amber-300 bg-amber-500/10 border-amber-500/30';
  const mGrade = server.maintenanceGrade || 'B';
  const mBadgeClass = (mGrade === 'A' || mGrade === 'B')
    ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/25'
    : mGrade === 'C'
      ? 'text-amber-300 bg-amber-500/10 border-amber-500/25'
      : 'text-rose-300 bg-rose-500/10 border-rose-500/30';
  const busFactorScore = typeof server.busFactorScore === 'number' ? server.busFactorScore : 6;
  const commitVelocity = typeof server.commitVelocity === 'number' ? server.commitVelocity : 4;
  const contributorCount = typeof server.contributorCount === 'number' ? server.contributorCount : 2;
  const openClosedRatio = typeof server.openClosedIssueRatio === 'number' ? server.openClosedIssueRatio : 0.35;
  const driftAlerts = Array.isArray(server.driftAlerts) ? server.driftAlerts : [];
  const flagIssueUrl = buildBrokenServerFlagUrl({ id: server.id, title: server.title, slug });

  return `<!DOCTYPE html>
<html lang="en" class="dark bg-[#07090e] text-slate-100" style="background-color: #07090e !important; color: #f1f5f9 !important;">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(server.title)} - Model Context Protocol (MCP) Server Security Audit & Install</title>
  <meta name="description" content="${escapeHtml(server.description)} Install ${escapeHtml(server.title)} into Cursor, Claude Desktop, Windsurf, Cline, and Zed. Verified Trust Score: ${server.trustScore}/10. Context footprint: ~${totalTokens} tokens.">
  <link rel="canonical" href="https://mcp.ritualdev.in/servers/${slug}.html">
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="alternate icon" type="image/x-icon" href="/favicon.ico">
  <link rel="apple-touch-icon" href="/favicon.png">

  <!-- Advanced SEO & GEO Meta Tags -->
  <meta name="keywords" content="${escapeHtml(server.title)}, ${escapeHtml(server.category)}, model context protocol, mcp server, claude desktop, cursor ide, windsurf ai, cline, zed editor, ritualdev">
  <meta name="author" content="${escapeHtml(server.author)}">
  <meta name="robots" content="index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1">

  <!-- Feeds & Machine Discovery -->
  <link rel="alternate" type="application/rss+xml" title="MCPShelf - Weekly AI Agent Digest (RSS)" href="https://mcp.ritualdev.in/feed.xml">
  <link rel="alternate" type="application/json" title="MCPShelf - Weekly AI Agent Digest (JSON Feed)" href="https://mcp.ritualdev.in/feed.json">
  <link rel="alternate" type="text/markdown" title="LLMs.txt Standard Manifest" href="https://mcp.ritualdev.in/llms.txt">
  <link rel="ai-plugin" type="application/json" href="https://mcp.ritualdev.in/.well-known/ai-plugin.json">

  <!-- OpenGraph / Social Meta Tags -->
  <meta property="og:type" content="article">
  <meta property="og:site_name" content="MCPShelf">
  <meta property="og:locale" content="en_US">
  <meta property="og:url" content="https://mcp.ritualdev.in/servers/${slug}.html">
  <meta property="og:title" content="${escapeHtml(server.title)} - MCP Server">
  <meta property="og:description" content="${escapeHtml(server.description)}">
  <meta property="og:image" content="https://mcp.ritualdev.in/og/${slug}.png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="Preview of ${escapeHtml(server.title)} on MCPShelf">

  <!-- Twitter / X Cards -->
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:site" content="@ritualdev">
  <meta name="twitter:creator" content="@ritualdev">
  <meta name="twitter:title" content="${escapeHtml(server.title)} - MCP Server">
  <meta name="twitter:description" content="${escapeHtml(server.description)}">
  <meta name="twitter:image" content="https://mcp.ritualdev.in/og/${slug}.png">
  <meta name="twitter:image:alt" content="Preview of ${escapeHtml(server.title)} on MCPShelf">

  <!-- SEO, GEO & AEO Meta Directives -->
  <meta name="googlebot" content="index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1">
  <meta name="bingbot" content="index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1">
  <meta name="geo.region" content="GLOBAL">
  <meta name="geo.placename" content="Global">
  <meta name="theme-color" content="#07090e">
  <meta name="color-scheme" content="dark">

  <!-- JSON-LD: SoftwareApplication -->
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    "name": ${JSON.stringify(server.title)},
    "operatingSystem": "Cross-platform (macOS, Linux, Windows)",
    "applicationCategory": "DeveloperApplication",
    "applicationSubCategory": "AI Agent Extension",
    "description": ${JSON.stringify(server.description)},
    "softwareVersion": ${JSON.stringify(server.version || "1.0.0")},
    "url": "https://mcp.ritualdev.in/servers/${slug}.html",
    "offers": {
      "@type": "Offer",
      "price": "0",
      "priceCurrency": "USD"
    },
    "author": {
      "@type": "Person",
      "name": ${JSON.stringify(server.author || "RitualDev Community")}
    }
  }
  </script>

  <!-- JSON-LD: BreadcrumbList -->
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    "itemListElement": [
      {
        "@type": "ListItem",
        "position": 1,
        "name": "MCPShelf",
        "item": "https://mcp.ritualdev.in/"
      },
      {
        "@type": "ListItem",
        "position": 2,
        "name": ${JSON.stringify(server.category)},
        "item": ${JSON.stringify("https://mcp.ritualdev.in/?cat=" + encodeURIComponent(server.category.toLowerCase()))}
      },
      {
        "@type": "ListItem",
        "position": 3,
        "name": ${JSON.stringify(server.title)},
        "item": "https://mcp.ritualdev.in/servers/${slug}.html"
      }
    ]
  }
  </script>

  <!-- JSON-LD: FAQPage for AEO (Direct Answers for Perplexity & Google) -->
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    "mainEntity": [
      {
        "@type": "Question",
        "name": ${JSON.stringify('How do I install ' + server.title + ' in Claude Desktop?')},
        "acceptedAnswer": {
          "@type": "Answer",
          "text": ${JSON.stringify('To install ' + server.title + ' into Claude Desktop, open your claude_desktop_config.json under the mcpServers key and add:\n' + claudeSnippet)}
        }
      },
      {
        "@type": "Question",
        "name": ${JSON.stringify('How do I install ' + server.title + ' in Cursor IDE or Windsurf?')},
        "acceptedAnswer": {
          "@type": "Answer",
          "text": ${JSON.stringify(server.runtime === 'source' ? 'Follow the provider setup guide.' : 'Click the 1-Click Cursor install button or run \'' + terminalSnippet + '\' in your terminal.')}
        }
      },
      {
        "@type": "Question",
        "name": ${JSON.stringify('What is the token overhead and security rating for ' + server.title + '?')},
        "acceptedAnswer": {
          "@type": "Answer",
          "text": ${JSON.stringify(server.title + ' consumes approximately ~' + totalTokens + ' tokens in agent context memory, has a verified Trust Score of ' + server.trustScore + '/10, and is classified as ' + riskTier + ' Risk.')}
        }
      }
    ]
  }
  </script>

  <link rel="stylesheet" href="../css/tailwind.min.css">
  <style>
    html, body {
      background-color: #07090e !important;
      background: #07090e !important;
      color: #f1f5f9 !important;
    }
    .glass-card {
      background: #0c101a;
      border: 1px solid rgba(255, 255, 255, 0.07);
      box-shadow: inset 0 1px 0 0 rgba(255, 255, 255, 0.06);
    }
    .font-mono-code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
    }
  </style>
</head>
<body class="bg-[#07090e] text-slate-100 min-h-screen font-sans antialiased selection:bg-indigo-500 selection:text-white" style="background-color: #07090e !important; color: #f1f5f9 !important;">
  <header class="border-b border-white/[0.06] bg-[#07090e]/85 backdrop-blur sticky top-0 z-50">
    <div class="max-w-7xl mx-auto px-4 h-16 flex items-center justify-between">
      <a href="/" class="flex items-center space-x-2">
        <span class="text-2xl">⚡</span>
        <span class="font-extrabold text-xl tracking-tight text-white">MCP<span class="text-emerald-400">Shelf</span></span>
      </a>
      <div class="flex items-center space-x-4">
        <a href="/digest.html" class="text-xs font-semibold text-emerald-400 hover:text-emerald-300 transition">📰 Weekly Digest</a>
        <a href="/" class="text-xs font-semibold text-slate-400 hover:text-white transition">&larr; Back to Directory</a>
      </div>
    </div>
  </header>

  <main class="max-w-4xl mx-auto px-4 py-10">
    <!-- Breadcrumb Navigation -->
    <nav class="flex items-center space-x-2 text-xs text-slate-400 mb-6" aria-label="Breadcrumb">
      <a href="/" class="hover:text-emerald-400 transition">MCPShelf</a>
      <span>/</span>
      <a href="/?cat=${encodeURIComponent(server.category.toLowerCase())}" class="hover:text-emerald-400 transition">${escapeHtml(server.category)}</a>
      <span>/</span>
      <span class="text-slate-200 font-semibold truncate">${escapeHtml(server.title)}</span>
    </nav>

    <article class="glass-card rounded-2xl p-6 sm:p-8 mb-8 border-slate-800">
      <!-- Header Badge Row -->
      <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div class="flex flex-wrap items-center gap-2">
          <span class="text-xs font-bold px-3 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-emerald-400">
            ${escapeHtml(server.category)}
          </span>
          <span class="text-xs font-mono font-medium px-2.5 py-1 rounded-lg bg-slate-800 text-slate-300 border border-slate-700">
            ${server.transportType === 'sse' ? '🌐 SSE' : '⚡ stdio'}
          </span>
          <span class="text-xs font-mono font-medium px-2.5 py-1 rounded-lg bg-slate-800 text-indigo-300 border border-slate-700">
            📦 ${server.runtime || 'npx'}
          </span>
          <span class="text-xs font-mono font-medium px-2.5 py-1 rounded-lg bg-cyan-950/60 text-cyan-300 border border-cyan-800/60">
            🪙 ~${totalTokens} tok (${compactedTokens} w/ SkillPrism)
          </span>
          <span class="text-xs font-bold px-3 py-1 rounded-lg border flex items-center gap-1.5 ${sandboxBadgeClass}">
            🔒 ${escapeHtml(sandboxTier)} (${sandboxScore}/10)
          </span>
          <span class="text-xs font-mono font-bold px-2.5 py-1 rounded-lg border ${mBadgeClass}">
            🩺 Maintenance Grade ${escapeHtml(mGrade)}
          </span>
        </div>
        <div class="flex items-center gap-2">
          <span class="text-xs font-bold px-3 py-1 rounded-lg border flex items-center gap-1.5 ${riskBadgeClass}">
            🛡️ ${riskTier} Risk
          </span>
          <span class="text-xs font-bold ${server.trustScore >= 9.0 ? 'text-emerald-400 bg-emerald-500/10 border-emerald-500/25' : 'text-amber-300 bg-amber-500/10 border-amber-500/25'} px-3 py-1 rounded-lg border flex items-center gap-1.5">
            ★ ${server.trustScore}/10 (${server.securityRating})
          </span>
        </div>
      </div>

      <!-- Title & Package Identifier -->
      <h1 class="text-3xl sm:text-4xl font-extrabold text-white tracking-tight mb-2">${escapeHtml(server.title)}</h1>
      <p class="text-xs font-mono text-slate-400 mb-4">${server.id} (v${server.version})</p>
      <p class="text-sm sm:text-base text-slate-300 leading-relaxed mb-6">${escapeHtml(server.description)}</p>

      ${driftAlerts.length > 0 ? `
        <div class="mb-6 p-4 rounded-xl bg-rose-950/50 border border-rose-500/40 text-xs" id="registryDriftBanner">
          <div class="flex items-center justify-between gap-2 mb-2">
            <span class="font-bold text-rose-300 flex items-center gap-1.5">⚠️ Registry Snapshot Drift Warning</span>
            <a href="${escapeHtml(flagIssueUrl)}" target="_blank" rel="noopener noreferrer" class="text-[11px] font-mono text-rose-200 underline">🚩 Report / Verify</a>
          </div>
          <ul class="space-y-1 text-slate-200 font-mono text-[11px]">
            ${driftAlerts.map((a: any) => `<li>• [${escapeHtml(a.type)}] ${escapeHtml(a.summary)}</li>`).join('')}
          </ul>
        </div>
      ` : ''}

      <!-- Safety Badges -->
      ${server.safetyBadges && server.safetyBadges.length > 0 ? `
        <div class="flex flex-wrap gap-2 mb-6">
          ${server.safetyBadges.map((badge: string) => `
            <span class="text-[11px] font-medium px-2.5 py-1 rounded-lg bg-slate-900/90 border border-slate-800 text-slate-300 flex items-center gap-1.5">
              ${escapeHtml(badge)}
            </span>
          `).join('')}
        </div>
      ` : ''}

      <!-- Capability Matrix Tags -->
      <div class="flex flex-wrap gap-2 mb-6">
        ${caps.map((c: any) => `
          <span class="text-xs font-medium px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-slate-300 flex items-center gap-1.5">
            <span>${c.icon}</span>
            <span>${c.label}</span>
          </span>
        `).join('')}
      </div>

      <!-- Stat Cards Grid -->
      <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-3 p-4 rounded-xl bg-slate-950/60 border border-slate-800 text-xs mb-8">
        <div><span class="text-slate-400 block mb-1">Rating</span> <strong class="text-white text-sm">★ ${server.averageRating} (${server.reviewsCount})</strong></div>
        <div><span class="text-slate-400 block mb-1">Installs</span> <strong class="text-white text-sm">${server.estimatedInstalls.toLocaleString()}</strong></div>
        <div><span class="text-slate-400 block mb-1">Transport</span> <strong class="text-white text-sm font-mono uppercase">${server.transportType || 'stdio'}</strong></div>
        <div><span class="text-slate-400 block mb-1">Runtime</span> <strong class="text-white text-sm font-mono">${server.runtime || 'npx'}</strong></div>
        <div><span class="text-slate-400 block mb-1">Context Size</span> <strong class="text-cyan-400 text-sm font-mono">~${totalTokens} tok <span class="text-[10px] text-emerald-400">(${compactedTokens} SkillPrism)</span></strong></div>
        <div><span class="text-slate-400 block mb-1">Risk Tier</span> <strong class="text-sm ${riskTier === 'Low' ? 'text-emerald-400' : 'text-amber-400'}">${riskTier}</strong></div>
      </div>

      <!-- Maintenance & Bus-Factor Telemetry Panel -->
      <div class="mb-6 p-4 rounded-xl bg-slate-950/60 border border-slate-800 text-xs" id="maintenanceTelemetry">
        <div class="flex items-center justify-between mb-3">
          <span class="font-bold text-slate-200 flex items-center gap-1.5">🩺 Maintenance &amp; Bus-Factor Telemetry</span>
          <span class="font-mono font-bold px-2.5 py-0.5 rounded border ${mBadgeClass}">Grade ${escapeHtml(mGrade)} · Bus Factor ${busFactorScore}/10</span>
        </div>
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono text-[11px]">
          <div><span class="text-slate-400 block">Contributors</span><strong class="text-white">${contributorCount}</strong></div>
          <div><span class="text-slate-400 block">Commit Velocity</span><strong class="text-cyan-300">${commitVelocity} / mo</strong></div>
          <div><span class="text-slate-400 block">Open/Closed Ratio</span><strong class="text-slate-200">${openClosedRatio}</strong></div>
          <div><span class="text-slate-400 block">Last Synced Push</span><strong class="text-emerald-300">${escapeHtml(String(server.pushedAt || server.publishedAt || '').slice(0, 10) || 'Verified')}</strong></div>
        </div>
      </div>

      <!-- Multi-Factor Security Audit Breakdown -->
      <div class="mb-8 p-5 rounded-2xl bg-slate-950/70 border border-slate-800">
        <div class="flex items-center justify-between mb-4">
          <div class="flex items-center space-x-2">
            <span class="text-base">🛡️</span>
            <h2 class="text-sm font-bold text-white tracking-tight">Verified Trust Score Breakdown</h2>
          </div>
          <a href="https://github.com/RitualDev-Lab/MCPShelf/blob/main/TRUST_SCORE.md" target="_blank" class="text-[11px] font-semibold text-emerald-400 hover:text-emerald-300 transition">
            Scoring Rubric &rarr;
          </a>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs mb-3">
          <div class="p-3 rounded-xl bg-slate-900/60 border border-slate-800/80">
            <div class="flex justify-between text-slate-400 mb-1">
              <span>Code Provenance & Repo</span>
              <strong class="text-white">${server.trustBreakdown?.codeProvenance ?? 2.0} / 2.5</strong>
            </div>
            <div class="w-full bg-slate-800 h-1.5 rounded-full overflow-hidden">
              <div class="bg-emerald-400 h-1.5 rounded-full" style="width: ${((server.trustBreakdown?.codeProvenance ?? 2.0) / 2.5) * 100}%"></div>
            </div>
          </div>
          <div class="p-3 rounded-xl bg-slate-900/60 border border-slate-800/80">
            <div class="flex justify-between text-slate-400 mb-1">
              <span>Package Distribution</span>
              <strong class="text-white">${server.trustBreakdown?.packageVerification ?? 1.5} / 2.0</strong>
            </div>
            <div class="w-full bg-slate-800 h-1.5 rounded-full overflow-hidden">
              <div class="bg-emerald-400 h-1.5 rounded-full" style="width: ${((server.trustBreakdown?.packageVerification ?? 1.5) / 2.0) * 100}%"></div>
            </div>
          </div>
          <div class="p-3 rounded-xl bg-slate-900/60 border border-slate-800/80">
            <div class="flex justify-between text-slate-400 mb-1">
              <span>Permission Sandboxing</span>
              <strong class="text-white">${server.trustBreakdown?.permissionSandboxing ?? 1.5} / 2.0</strong>
            </div>
            <div class="w-full bg-slate-800 h-1.5 rounded-full overflow-hidden">
              <div class="bg-emerald-400 h-1.5 rounded-full" style="width: ${((server.trustBreakdown?.permissionSandboxing ?? 1.5) / 2.0) * 100}%"></div>
            </div>
          </div>
          <div class="p-3 rounded-xl bg-slate-900/60 border border-slate-800/80">
            <div class="flex justify-between text-slate-400 mb-1">
              <span>Documentation & Schema</span>
              <strong class="text-white">${server.trustBreakdown?.documentationCompliance ?? 1.0} / 1.5</strong>
            </div>
            <div class="w-full bg-slate-800 h-1.5 rounded-full overflow-hidden">
              <div class="bg-emerald-400 h-1.5 rounded-full" style="width: ${((server.trustBreakdown?.documentationCompliance ?? 1.0) / 1.5) * 100}%"></div>
            </div>
          </div>
        </div>
        <div class="flex items-center justify-between text-[11px] text-slate-400 pt-2 border-t border-slate-800/60">
          <span>Automated AST & Privilege Scan: <strong class="text-emerald-400">${server.trustBreakdown?.securityAudit ?? 2.0} / 2.0 pts</strong></span>
          <span class="font-mono text-slate-400">Audit Status: ${server.securityRating || 'Audited'}</span>
        </div>
      </div>

      <!-- Creator Claim, Fix Trust Score & Copy Verified Badge Loop -->
      <div id="creator-claim-box" class="mb-8 p-5 rounded-2xl bg-gradient-to-br from-emerald-950/35 via-slate-950/85 to-indigo-950/30 border border-emerald-500/30 shadow-lg shadow-emerald-950/20">
        <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div class="flex items-center space-x-2">
            <span class="text-base">🏷️</span>
            <h3 class="text-sm sm:text-base font-bold text-white tracking-tight">Are you the creator of ${escapeHtml(server.title)}? Claim / Fix Trust Score / Copy Verified Badge</h3>
          </div>
          <span class="text-[11px] font-mono text-emerald-300 bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-0.5 rounded-full">
            Free 14-Day Spotlight + Live Analytics
          </span>
        </div>
        <p class="text-xs text-slate-300 mb-4 leading-relaxed">
          Paste the <strong class="text-emerald-300">Verified on MCPShelf</strong> badge into your GitHub README or claim your listing to trigger a <strong class="text-white">Free 14-Day Category Spotlight</strong>, X/LinkedIn shoutout, and live click &amp; install analytics. Every README reader becomes a referral backlink to <code class="text-emerald-300">mcp.ritualdev.in</code>.
        </p>

        <div class="flex flex-wrap items-center gap-2.5 mb-5">
          <a href="${claimIssueUrl}" target="_blank" rel="noopener noreferrer" data-claim-action="claim_issue" data-server-id="${escapeHtml(server.id)}" class="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black transition shadow-sm">
            <span>🛡️ Claim / Fix Trust Score (${server.trustScore}/10)</span>
          </a>
          <a href="/boost.html?server=${encodeURIComponent(server.id)}" data-claim-action="boost_server" data-server-id="${escapeHtml(server.id)}" class="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-500/40 transition shadow-sm">
            <span>🚀 Promote / Boost ($19+)</span>
          </a>
          <a href="${claimPrUrl}" target="_blank" rel="noopener noreferrer" data-claim-action="dropin_pr" data-server-id="${escapeHtml(server.id)}" class="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl bg-slate-800 hover:bg-slate-700 text-white border border-slate-700 transition">
            <span>⚡ Edit 5-Line Drop-In PR</span>
          </a>
          <button type="button" onclick="copyBadgeSnippet('badge-verified-${slug}', this)" data-copy-badge="verified" data-server-id="${escapeHtml(server.id)}" class="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-200 border border-indigo-500/40 transition">
            <span>📋 Copy Verified Badge Markdown</span>
          </button>
          <a href="${shareXUrl}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1 px-3 py-2 text-xs font-semibold rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 transition">
            <span>𝕏 Share</span>
          </a>
          <a href="${shareLinkedInUrl}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1 px-3 py-2 text-xs font-semibold rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 transition">
            <span>in Share</span>
          </a>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <!-- Verified Badge -->
          <div class="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800">
            <div class="flex items-center justify-between mb-2">
              <span class="text-xs font-semibold text-slate-300">Verified on MCPShelf Badge</span>
              <img src="/api/v1/badges/verified/${slug}.svg" alt="Verified on MCPShelf" class="h-6" />
            </div>
            <div class="relative mt-2">
              <input type="text" readonly aria-label="Verified on MCPShelf badge markdown" value="[![Verified on MCPShelf](https://mcp.ritualdev.in/api/v1/badges/verified/${slug}.svg)](https://mcp.ritualdev.in/servers/${slug}.html)" id="badge-verified-${slug}" class="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-slate-400 pr-16 select-all focus:outline-none focus:border-emerald-500" />
              <button type="button" onclick="copyBadgeSnippet('badge-verified-${slug}', this)" class="absolute right-1.5 top-1.5 px-2.5 py-0.5 text-[11px] font-bold rounded bg-slate-800 hover:bg-slate-700 text-white transition">Copy</button>
            </div>
          </div>

          <!-- Trust Score Badge -->
          <div class="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800">
            <div class="flex items-center justify-between mb-2">
              <span class="text-xs font-semibold text-slate-300">Live Trust Score Badge</span>
              <img src="/api/v1/badges/trust/${slug}.svg" alt="Trust Score ${server.trustScore}/10" class="h-6" />
            </div>
            <div class="relative mt-2">
              <input type="text" readonly aria-label="Live Trust Score badge markdown" value="[![Trust Score: ${server.trustScore}/10](https://mcp.ritualdev.in/api/v1/badges/trust/${slug}.svg)](https://mcp.ritualdev.in/servers/${slug}.html)" id="badge-trust-${slug}" class="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-slate-400 pr-16 select-all focus:outline-none focus:border-emerald-500" />
              <button type="button" onclick="copyBadgeSnippet('badge-trust-${slug}', this)" class="absolute right-1.5 top-1.5 px-2.5 py-0.5 text-[11px] font-bold rounded bg-slate-800 hover:bg-slate-700 text-white transition">Copy</button>
            </div>
          </div>

          <!-- Context Token Footprint Badge -->
          <div class="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800">
            <div class="flex items-center justify-between mb-2">
              <span class="text-xs font-semibold text-slate-300">Context Token Footprint Badge</span>
              <img src="/api/v1/badges/tokens/${slug}.svg" alt="Context Footprint ~${totalTokens} tokens" class="h-6" />
            </div>
            <div class="relative mt-2">
              <input type="text" readonly aria-label="Context Token Footprint badge markdown" value="[![Context Tokens: ~${totalTokens}](https://mcp.ritualdev.in/api/v1/badges/tokens/${slug}.svg)](https://mcp.ritualdev.in/servers/${slug}.html)" id="badge-tokens-${slug}" class="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-slate-400 pr-16 select-all focus:outline-none focus:border-emerald-500" />
              <button type="button" onclick="copyBadgeSnippet('badge-tokens-${slug}', this)" class="absolute right-1.5 top-1.5 px-2.5 py-0.5 text-[11px] font-bold rounded bg-slate-800 hover:bg-slate-700 text-white transition">Copy</button>
            </div>
          </div>

          <!-- Agent Sandbox Score Badge -->
          <div class="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800">
            <div class="flex items-center justify-between mb-2">
              <span class="text-xs font-semibold text-slate-300">Agent Sandbox Score Badge</span>
              <img src="/api/v1/badges/sandbox/${slug}.svg" alt="${escapeHtml(sandboxTier)} (${sandboxScore}/10)" class="h-6" />
            </div>
            <div class="relative mt-2">
              <input type="text" readonly aria-label="Agent Sandbox Score badge markdown" value="[![Agent Sandbox: ${sandboxTier}](https://mcp.ritualdev.in/api/v1/badges/sandbox/${slug}.svg)](https://mcp.ritualdev.in/servers/${slug}.html)" id="badge-sandbox-${slug}" class="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-slate-400 pr-16 select-all focus:outline-none focus:border-emerald-500" />
              <button type="button" onclick="copyBadgeSnippet('badge-sandbox-${slug}', this)" class="absolute right-1.5 top-1.5 px-2.5 py-0.5 text-[11px] font-bold rounded bg-slate-800 hover:bg-slate-700 text-white transition">Copy</button>
            </div>
          </div>
        </div>
      </div>

      <!-- Environment Variables Setup (If required) -->
      ${server.envVars && server.envVars.length > 0 ? `
        <div class="mb-8 p-5 rounded-2xl bg-indigo-950/20 border border-indigo-500/20">
          <div class="flex items-center justify-between mb-3">
            <h3 class="text-sm font-bold text-white flex items-center gap-2">
              <span>🔑</span>
              <span>Required Environment Variables</span>
            </h3>
            <span class="text-[11px] text-indigo-400 font-mono">${server.envVars.length} keys required</span>
          </div>
          <p class="text-xs text-slate-400 mb-4">Enter your keys below to dynamically inject them into the 1-Click configurations:</p>
          <div class="space-y-3">
            ${server.envVars.map((ev: any) => `
              <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-900/80 border border-slate-800">
                <div class="min-w-0">
                  <span class="font-mono text-xs font-bold text-indigo-300 block truncate">${escapeHtml(ev.name)}</span>
                  <span class="text-[10px] text-slate-400">${escapeHtml(ev.description || (ev.required ? 'Required for server execution' : 'Optional configuration'))}</span>
                </div>
                <input
                  type="text"
                  id="env-input-${ev.name}"
                  data-env-key="${ev.name}"
                  aria-label="${escapeHtml(ev.name)}"
                  placeholder="Paste ${ev.name} value"
                  oninput="updateDetailConfigs()"
                  class="bg-slate-950 border border-slate-700 text-white rounded-lg px-3 py-1.5 text-xs font-mono focus:border-indigo-500 focus:outline-none w-full sm:w-64"
                />
              </div>
            `).join('')}
          </div>
        </div>
      ` : ''}

      <!-- Multi-Client Installation Snippets & 1-Click Deep Links -->
      ${server.runtime === 'source' ? `
        <div class="mb-8 p-5 rounded-2xl bg-slate-950/70">
          <h2>Manual setup</h2>
          No install package or remote endpoint is declared.
          ${/^https?:\/\//i.test(setupGuideUrl) ? `<a class="underline" href="${escapeHtml(setupGuideUrl)}">Setup guide</a>` : ''}
        </div>
      ` : isRemoteOnly ? `
        <div class="mb-8 p-5 rounded-2xl bg-slate-950/70 border border-slate-800">
          <div class="flex flex-wrap items-center justify-between gap-3 mb-3">
            <h2 class="text-base font-bold text-white flex items-center gap-2">
              <span>🌐</span>
              <span>Remote MCP Connection (${escapeHtml(String(primaryRemote?.type || server.transportType || 'streamable-http'))} · OAuth)</span>
            </h2>
            ${setupGuideUrl ? `
              <a href="${escapeHtml(setupGuideUrl)}" target="_blank" rel="noopener" class="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/30 transition shadow-sm">
                <span>Official Client Setup Guide &rarr;</span>
              </a>
            ` : ''}
          </div>
          <p class="text-xs text-slate-300 leading-relaxed mb-4">
            This server is hosted remotely over Streamable HTTP and authenticates via OAuth (your MCP client will prompt you to sign in to your workspace—no local <code class="text-emerald-400 font-mono">npx</code> package or personal access token is required).
          </p>
          <div class="p-3 rounded-xl bg-slate-900/80 border border-slate-800 text-xs mb-3">
            <span class="text-slate-400 block mb-1">Remote MCP Endpoint</span>
            <code class="font-mono text-emerald-300 break-all">${escapeHtml(remoteUrl)}</code>
          </div>
          ${setupGuideUrl ? `
            <div class="p-3 rounded-xl bg-slate-900/80 border border-slate-800 text-xs">
              <span class="text-slate-400 block mb-1">Client Setup Guide</span>
              <a href="${escapeHtml(setupGuideUrl)}" target="_blank" rel="noopener" class="font-mono text-cyan-300 hover:text-cyan-200 underline break-all">${escapeHtml(setupGuideUrl)}</a>
            </div>
          ` : ''}
        </div>
      ` : `
        <div class="mb-8">
          <div class="flex flex-wrap items-center justify-between gap-3 mb-3">
            <h2 class="text-base font-bold text-white flex items-center gap-2">
              <span>⚡</span>
              <span>1-Click Configuration for AI Clients</span>
            </h2>
            <div class="flex items-center gap-2">
              <a id="cursorDeepLinkBtn" href="${cursorDeepLink}" class="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/30 transition shadow-sm">
                <span>⚡ Install in Cursor</span>
              </a>
              <a id="vscodeDeepLinkBtn" href="${vscodeDeepLink}" class="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 hover:bg-indigo-500/30 transition shadow-sm">
                <span>⚡ Install in VS Code</span>
              </a>
            </div>
          </div>

          <!-- Tabs -->
          <div class="flex border-b border-slate-800 text-xs font-semibold mb-4 space-x-1 overflow-x-auto">
            <button onclick="showConfigTab('claude')" id="btn-tab-claude" class="tab-btn px-3 sm:px-4 py-2 border-b-2 border-emerald-400 text-emerald-400 whitespace-nowrap">Claude Desktop</button>
            <button onclick="showConfigTab('cursor')" id="btn-tab-cursor" class="tab-btn px-3 sm:px-4 py-2 border-b-2 border-transparent text-slate-400 hover:text-white whitespace-nowrap">Cursor</button>
            <button onclick="showConfigTab('windsurf')" id="btn-tab-windsurf" class="tab-btn px-3 sm:px-4 py-2 border-b-2 border-transparent text-slate-400 hover:text-white whitespace-nowrap">Windsurf</button>
            <button onclick="showConfigTab('cline')" id="btn-tab-cline" class="tab-btn px-3 sm:px-4 py-2 border-b-2 border-transparent text-slate-400 hover:text-white whitespace-nowrap">Cline</button>
            <button onclick="showConfigTab('zed')" id="btn-tab-zed" class="tab-btn px-3 sm:px-4 py-2 border-b-2 border-transparent text-slate-400 hover:text-white whitespace-nowrap">Zed</button>
            <button onclick="showConfigTab('vscode')" id="btn-tab-vscode" class="tab-btn px-3 sm:px-4 py-2 border-b-2 border-transparent text-slate-400 hover:text-white whitespace-nowrap">VS Code</button>
            <button onclick="showConfigTab('cli')" id="btn-tab-cli" class="tab-btn px-3 sm:px-4 py-2 border-b-2 border-transparent text-slate-400 hover:text-white whitespace-nowrap">Terminal CLI</button>
          </div>

          <div class="relative">
            <pre id="configBox" class="bg-slate-950 border border-slate-800 rounded-xl p-4 text-xs font-mono text-emerald-300 overflow-x-auto">${claudeSnippet}</pre>
            <button onclick="copyCurrentConfig()" id="detailCopyBtn" class="absolute top-3 right-3 px-3 py-1 text-xs font-bold rounded-lg bg-emerald-500 hover:bg-emerald-400 text-black transition shadow">
              Copy
            </button>
          </div>
          <p id="configHelp" class="text-[11px] text-slate-400 mt-2">Paste into <code class="text-emerald-400 font-mono">claude_desktop_config.json</code> under <code class="text-emerald-400 font-mono">mcpServers</code>.</p>
        </div>
      `}

      <!-- Introspected Exposed MCP Tools & Schema Table -->
      <div class="mb-8 p-5 rounded-2xl bg-slate-950/70 border border-slate-800">
        <div class="flex items-center justify-between mb-4">
          <div class="flex items-center space-x-2">
            <span class="text-base">🛠️</span>
            <h3 class="text-sm font-bold text-white tracking-tight">Introspected MCP Capabilities</h3>
          </div>
          <span class="text-xs font-mono text-cyan-400 bg-cyan-950/60 border border-cyan-800/60 px-2.5 py-0.5 rounded">
            ${tools.length} Tools | ${prompts.length} Prompts | ${resources.length} Resources
          </span>
        </div>

        ${tools.length > 0 ? `
          <div class="space-y-3 mb-4">
            <h4 class="text-xs font-bold text-slate-400 uppercase tracking-wider">Exposed Tools</h4>
            ${tools.map((tool: any) => {
              const paramKeys = tool.inputSchema?.properties ? Object.keys(tool.inputSchema.properties) : [];
              return `
                <div class="p-3 rounded-xl bg-slate-900/70 border border-slate-800/90 text-xs">
                  <div class="flex items-center justify-between mb-1">
                    <span class="font-mono font-bold text-emerald-400">${escapeHtml(tool.name)}</span>
                    <span class="text-[10px] text-slate-400 font-mono">tool</span>
                  </div>
                  <p class="text-slate-300 text-xs mb-2 leading-relaxed">${escapeHtml(tool.description || 'No description provided.')}</p>
                  ${paramKeys.length > 0 ? `
                    <div class="bg-slate-950/90 rounded-lg p-2 border border-slate-800/80 text-[11px]">
                      <span class="text-slate-400 font-mono block mb-1">Parameters:</span>
                      <div class="flex flex-wrap gap-1.5">
                        ${paramKeys.map((pk: string) => {
                          const isReq = tool.inputSchema?.required?.includes(pk);
                          const pType = tool.inputSchema?.properties[pk]?.type || 'string';
                          return `<span class="font-mono px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300">
                            ${escapeHtml(pk)}${isReq ? '<span class="text-rose-400">*</span>' : ''}: <span class="text-indigo-300">${escapeHtml(pType)}</span>
                          </span>`;
                        }).join('')}
                      </div>
                    </div>
                  ` : '<span class="text-[11px] text-slate-400 font-mono">No input parameters required</span>'}
                </div>
              `;
            }).join('')}
          </div>
        ` : server.runtime === 'source' ? 'No tools declared.' : isRemoteOnly ? `
          <div class="p-4 rounded-xl bg-slate-900/40 border border-slate-800/60 text-xs text-slate-400">
            Remote OAuth endpoint (<code class="text-emerald-300 font-mono">${escapeHtml(remoteUrl)}</code>). Tool schemas are discovered dynamically after signing in with your MCP client; no static fallback tool list is shown.
          </div>
        ` : `
          <div class="p-4 rounded-xl bg-slate-900/40 border border-slate-800/60 text-xs text-slate-400">
            Capability schema introspected statically or via stdio probe. Tool catalog will expand automatically upon server run.
          </div>
        `}

        <!-- Interactive JSON-RPC 2.0 Schema Payload Tester -->
        ${tools.length > 0 ? `
          <div class="mt-5 pt-5 border-t border-slate-800/80" id="jsonRpcTester">
            <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h4 class="text-xs font-bold text-indigo-300 uppercase tracking-wider flex items-center gap-1.5">
                <span>🧪</span>
                <span>Interactive JSON-RPC Schema Payload Tester</span>
              </h4>
              <span id="rpcValidationBadge" class="text-[11px] font-mono px-2.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                ✓ Schema Valid
              </span>
            </div>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div class="space-y-3 bg-slate-900/60 border border-slate-800 rounded-xl p-3.5">
                <div>
                  <label for="rpcToolSelect" class="block text-[11px] font-mono text-slate-400 mb-1">Select Tool</label>
                  <select id="rpcToolSelect" onchange="renderRpcToolForm()" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-emerald-300">
                    ${tools.map((tool: any, idx: number) => `<option value="${idx}">${escapeHtml(tool.name)}</option>`).join('')}
                  </select>
                </div>
                <div id="rpcFormFields" class="space-y-2.5 text-xs"></div>
                <div id="rpcValidationError" class="hidden text-[11px] font-mono text-rose-300 bg-rose-950/60 border border-rose-500/40 rounded-lg p-2"></div>
              </div>
              <div class="space-y-3">
                <div class="bg-slate-950 border border-slate-800 rounded-xl p-3">
                  <div class="flex items-center justify-between mb-1.5">
                    <span class="text-[11px] font-mono text-slate-400">tools/call JSON-RPC 2.0 Payload</span>
                    <button type="button" onclick="copyRpcText('rpcPayloadOutput', this)" class="px-2 py-0.5 text-[10px] font-bold rounded bg-indigo-600 hover:bg-indigo-500 text-white transition">Copy JSON</button>
                  </div>
                  <pre id="rpcPayloadOutput" class="text-[11px] font-mono text-emerald-300 overflow-x-auto max-h-44"></pre>
                </div>
                <div class="bg-slate-950 border border-slate-800 rounded-xl p-3">
                  <div class="flex items-center justify-between mb-1.5">
                    <span class="text-[11px] font-mono text-slate-400">MCP Inspector CLI Command</span>
                    <button type="button" onclick="copyRpcText('rpcInspectorCmd', this)" class="px-2 py-0.5 text-[10px] font-bold rounded bg-slate-800 hover:bg-slate-700 text-white transition">Copy CLI</button>
                  </div>
                  <pre id="rpcInspectorCmd" class="text-[11px] font-mono text-cyan-300 overflow-x-auto whitespace-pre-wrap break-all"></pre>
                </div>
              </div>
            </div>
          </div>
        ` : ''}

        <!-- Accordion for Raw JSON Schema -->
        <details class="mt-4 pt-3 border-t border-slate-800/70 group">
          <summary class="text-xs font-mono text-slate-400 hover:text-white cursor-pointer select-none flex items-center justify-between">
            <span>View Full Raw MCP Schema (JSON)</span>
            <span class="group-open:rotate-180 transition-transform">▼</span>
          </summary>
          <pre class="mt-3 p-3 rounded-xl bg-slate-950 border border-slate-800 text-[11px] font-mono text-slate-300 overflow-x-auto max-h-64">${escapeHtml(JSON.stringify(server.capabilities || { tools, prompts, resources }, null, 2))}</pre>
        </details>
      </div>

      <div class="flex flex-wrap items-center gap-3 pt-4 border-t border-slate-800">
        ${server.repositoryUrl ? `<a href="${server.repositoryUrl}" target="_blank" class="px-4 py-2 text-xs font-bold rounded-xl bg-slate-800 hover:bg-slate-700 text-white border border-slate-700 transition">View GitHub Repository &rarr;</a>` : ''}
        <a href="/boost.html" class="px-4 py-2 text-xs font-bold rounded-xl bg-amber-500/10 hover:bg-amber-500/20 text-amber-400 border border-amber-500/30 transition">🚀 Boost This Server</a>
        <a href="${claimIssueUrl}" target="_blank" rel="noopener noreferrer" class="px-4 py-2 text-xs font-bold rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 transition">🏷️ Claim / Fix Metadata</a>
        <a href="${escapeHtml(flagIssueUrl)}" target="_blank" rel="noopener noreferrer" id="flagServerDriftBtn" class="px-4 py-2 text-xs font-bold rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border border-rose-500/30 transition">🚩 Flag Issue / Drift</a>
      </div>
    </article>

    <!-- Related Servers for Deep Interlinking SEO -->
    ${related.length > 0 ? `
      <section class="mt-12">
        <h2 class="text-lg font-bold text-white mb-4">Related ${escapeHtml(server.category)} MCP Servers</h2>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
          ${related.map((r: any) => `
            <a href="/servers/${slugify(r.id)}.html" class="p-4 rounded-xl glass-card border-slate-800 hover:border-emerald-500/40 transition block group">
              <div class="flex items-center justify-between mb-2">
                <span class="text-[10px] font-bold text-emerald-400 px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/20">
                  ${r.category}
                </span>
                <span class="text-[10px] font-bold text-slate-400">🛡️ ${r.trustScore}</span>
              </div>
              <h3 class="text-sm font-bold text-white group-hover:text-emerald-400 transition mb-1 truncate">${escapeHtml(r.title)}</h3>
              <p class="text-xs text-slate-400 line-clamp-2 leading-relaxed">${escapeHtml(r.description)}</p>
            </a>
          `).join('')}
        </div>
      </section>
    ` : ''}

    <div class="mt-10 pt-6 border-t border-slate-800/80 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-400">
      <div>
        Powered by <a href="https://github.com/RitualDev-Lab" target="_blank" rel="noopener noreferrer" class="text-indigo-300 hover:underline font-semibold">RitualDev-Lab</a>
        &bull; <a href="https://github.com/RitualDev-Lab/MCPShelf" target="_blank" rel="noopener noreferrer" class="text-amber-300 hover:text-amber-200 font-semibold">⭐ Star MCPShelf on GitHub</a>
        &bull; <a href="https://checkout.dodopayments.com/buy/pdt_0NpjONGugY5QkrFDUaPva" target="_blank" rel="noopener noreferrer" class="text-pink-300 hover:text-pink-200">💖 Sponsor via Dodo</a>
      </div>
      <iframe src="https://github.com/sponsors/RitualDev-Lab/button" title="Sponsor RitualDev-Lab" height="32" width="114" style="border: 0; border-radius: 6px;"></iframe>
    </div>
  </main>

  <script>
    const serverMeta = {
      shortName: ${JSON.stringify(shortName)},
      runtimeCmd: ${JSON.stringify(runtimeCmd)},
      runtimeArgs: ${JSON.stringify(runtimeArgs)},
      pkgId: ${JSON.stringify(pkgId)},
      initialEnv: ${JSON.stringify(defaultEnvObj)},
      tools: ${JSON.stringify(tools)}
    };

    function rpcEscape(str) {
      return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
    }

    function renderRpcToolForm() {
      const sel = document.getElementById('rpcToolSelect');
      const fieldsEl = document.getElementById('rpcFormFields');
      if (!sel || !fieldsEl || !Array.isArray(serverMeta.tools) || serverMeta.tools.length === 0) return;
      const tool = serverMeta.tools[Number(sel.value) || 0] || serverMeta.tools[0];
      const props = (tool.inputSchema && tool.inputSchema.properties) ? tool.inputSchema.properties : {};
      const required = Array.isArray(tool.inputSchema && tool.inputSchema.required) ? tool.inputSchema.required : [];
      const keys = Object.keys(props);
      if (keys.length === 0) {
        fieldsEl.innerHTML = '<p class="text-[11px] text-slate-400 font-mono">No parameters required for ' + rpcEscape(tool.name) + '.</p>';
        updateRpcOutput();
        return;
      }
      fieldsEl.innerHTML = keys.map(function (k) {
        const schema = props[k] || {};
        const pType = schema.type || 'string';
        const isReq = required.indexOf(k) >= 0;
        const placeholder = schema.default !== undefined ? String(schema.default) : (pType === 'number' || pType === 'integer' ? '10' : pType === 'boolean' ? 'true' : pType === 'array' ? '[]' : pType === 'object' ? '{}' : ('sample_' + k));
        const safeKey = rpcEscape(k);
        const safeType = rpcEscape(pType);
        return '<div>' +
          '<label class="block text-[11px] font-mono text-slate-300 mb-1">' +
            safeKey + (isReq ? ' <span class="text-rose-400">*</span>' : '') + ' <span class="text-indigo-300">(' + safeType + ')</span>' +
          '</label>' +
          '<input type="text" data-rpc-param="' + safeKey + '" data-rpc-type="' + safeType + '" data-rpc-required="' + (isReq ? '1' : '0') + '" value="' + rpcEscape(placeholder) + '" oninput="updateRpcOutput()" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1 text-xs font-mono text-slate-100 focus:outline-none focus:border-emerald-500" />' +
        '</div>';
      }).join('');
      updateRpcOutput();
    }

    function updateRpcOutput() {
      const sel = document.getElementById('rpcToolSelect');
      const outEl = document.getElementById('rpcPayloadOutput');
      const cliEl = document.getElementById('rpcInspectorCmd');
      const badgeEl = document.getElementById('rpcValidationBadge');
      const errEl = document.getElementById('rpcValidationError');
      if (!sel || !outEl || !cliEl) return;
      const tool = serverMeta.tools[Number(sel.value) || 0] || serverMeta.tools[0];
      const argsObj = {};
      const errors = [];
      document.querySelectorAll('[data-rpc-param]').forEach(function (inp) {
        const k = inp.getAttribute('data-rpc-param');
        const pType = inp.getAttribute('data-rpc-type') || 'string';
        const isReq = inp.getAttribute('data-rpc-required') === '1';
        const rawVal = inp.value.trim();
        if (!rawVal) {
          if (isReq) errors.push('Missing required parameter: ' + k);
          return;
        }
        if (pType === 'number' || pType === 'integer') {
          const num = Number(rawVal);
          if (!Number.isFinite(num) || (pType === 'integer' && !Number.isInteger(num))) {
            errors.push(k + ' must be a valid ' + pType);
          } else {
            argsObj[k] = num;
          }
        } else if (pType === 'boolean') {
          if (rawVal === 'true' || rawVal === 'false') {
            argsObj[k] = rawVal === 'true';
          } else {
            errors.push(k + ' must be true or false');
          }
        } else if (pType === 'array' || pType === 'object') {
          try {
            const parsed = JSON.parse(rawVal);
            argsObj[k] = parsed;
          } catch (e) {
            errors.push(k + ' must be valid JSON (' + pType + ')');
          }
        } else {
          argsObj[k] = rawVal;
        }
      });

      const payload = {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: tool.name, arguments: argsObj }
      };
      outEl.textContent = JSON.stringify(payload, null, 2);

      const baseCmd = serverMeta.runtimeCmd + (serverMeta.runtimeArgs && serverMeta.runtimeArgs.length ? (' ' + serverMeta.runtimeArgs.join(' ')) : '');
      const argFlags = Object.keys(argsObj).map(function (k) {
        const v = typeof argsObj[k] === 'string' ? argsObj[k] : JSON.stringify(argsObj[k]);
        return '--tool-arg ' + k + '=' + JSON.stringify(v);
      }).join(' ');
      cliEl.textContent = 'npx @modelcontextprotocol/inspector --cli ' + baseCmd + ' --method tools/call --tool-name ' + tool.name + (argFlags ? (' ' + argFlags) : '');

      if (badgeEl && errEl) {
        if (errors.length > 0) {
          badgeEl.textContent = '✕ ' + errors.length + ' Validation Error' + (errors.length > 1 ? 's' : '');
          badgeEl.className = 'text-[11px] font-mono px-2.5 py-0.5 rounded bg-rose-500/20 border border-rose-500/40 text-rose-300';
          errEl.textContent = errors.join(' | ');
          errEl.classList.remove('hidden');
        } else {
          badgeEl.textContent = '✓ Schema Valid';
          badgeEl.className = 'text-[11px] font-mono px-2.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300';
          errEl.textContent = '';
          errEl.classList.add('hidden');
        }
      }
    }

    function copyRpcText(elId, btn) {
      const el = document.getElementById(elId);
      if (!el) return;
      navigator.clipboard.writeText(el.textContent).then(function () {
        const orig = btn.textContent;
        btn.textContent = 'Copied! ✓';
        setTimeout(function () { btn.textContent = orig; }, 1500);
      });
    }

    if (document.getElementById('rpcToolSelect')) {
      renderRpcToolForm();
    }

    let currentEnv = Object.assign({}, serverMeta.initialEnv);

    function generateCurrentConfigs() {
      const hasEnv = Object.keys(currentEnv).length > 0;
      const envSection = hasEnv ? { env: currentEnv } : {};

      const claude = JSON.stringify({
        mcpServers: {
          [serverMeta.shortName]: Object.assign({
            command: serverMeta.runtimeCmd,
            args: serverMeta.runtimeArgs
          }, envSection)
        }
      }, null, 2);

      const cursor = JSON.stringify(Object.assign({
        command: serverMeta.runtimeCmd,
        args: serverMeta.runtimeArgs
      }, envSection), null, 2);

      const windsurf = JSON.stringify({
        mcpServers: {
          [serverMeta.shortName]: Object.assign({
            command: serverMeta.runtimeCmd,
            args: serverMeta.runtimeArgs
          }, envSection)
        }
      }, null, 2);

      const cline = JSON.stringify({
        mcpServers: {
          [serverMeta.shortName]: Object.assign({
            command: serverMeta.runtimeCmd,
            args: serverMeta.runtimeArgs
          }, envSection)
        }
      }, null, 2);

      const zed = JSON.stringify({
        context_servers: [serverMeta.shortName]
      }, null, 2);

      const vscode = JSON.stringify({
        mcpServers: {
          [serverMeta.shortName]: Object.assign({
            command: serverMeta.runtimeCmd,
            args: serverMeta.runtimeArgs
          }, envSection)
        }
      }, null, 2);

      const cli = serverMeta.runtimeCmd === 'npx'
        ? ('npx -y ' + serverMeta.pkgId)
        : (serverMeta.runtimeCmd === 'uvx' ? ('uvx ' + serverMeta.pkgId) : (serverMeta.runtimeCmd + ' ' + serverMeta.pkgId));

      return { claude: claude, cursor: cursor, windsurf: windsurf, cline: cline, zed: zed, vscode: vscode, cli: cli };
    }

    let configs = generateCurrentConfigs();

    const helps = {
      claude: 'Paste into claude_desktop_config.json under mcpServers.',
      cursor: 'Paste into ~/.cursor/mcp.json or Cursor Settings > Features > MCP.',
      windsurf: 'Paste into ~/.codeium/windsurf/mcp_config.json under mcpServers.',
      cline: 'Paste into Cline MCP settings under mcpServers.',
      zed: 'Paste into ~/.config/zed/settings.json under context_servers.',
      vscode: 'Paste into ~/.vscode/mcpSettings.json under mcpServers.',
      cli: 'Execute directly in your terminal to start or run the server.'
    };

    let activeTab = 'claude';

    function showConfigTab(tab) {
      activeTab = tab;
      document.querySelectorAll('.tab-btn').forEach(function(b) {
        b.classList.remove('border-emerald-400', 'text-emerald-400');
        b.classList.add('border-transparent', 'text-slate-400');
      });
      const activeBtn = document.getElementById('btn-tab-' + tab);
      if (activeBtn) {
        activeBtn.classList.add('border-emerald-400', 'text-emerald-400');
        activeBtn.classList.remove('border-transparent', 'text-slate-400');
      }

      document.getElementById('configBox').textContent = configs[tab] || '';
      document.getElementById('configHelp').textContent = helps[tab] || '';
    }

    function updateDetailConfigs() {
      const inputs = document.querySelectorAll('[data-env-key]');
      inputs.forEach(function(input) {
        const key = input.getAttribute('data-env-key');
        const val = input.value.trim();
        currentEnv[key] = val || ('<INSERT_' + key + '>');
      });

      configs = generateCurrentConfigs();
      document.getElementById('configBox').textContent = configs[activeTab] || '';

      // Update deep links
      const cursorDeepLink = 'cursor://anysphere.cursor-deeplink/mcp/install?name=' + encodeURIComponent(serverMeta.shortName) + '&config=' + encodeURIComponent(configs.cursor);
      const vscodeDeepLink = 'vscode:mcp/install?name=' + encodeURIComponent(serverMeta.shortName) + '&config=' + encodeURIComponent(configs.vscode);

      const cBtn = document.getElementById('cursorDeepLinkBtn');
      if (cBtn) cBtn.href = cursorDeepLink;
      const vBtn = document.getElementById('vscodeDeepLinkBtn');
      if (vBtn) vBtn.href = vscodeDeepLink;
    }

    function copyBadgeSnippet(inputId, btn) {
      const input = document.getElementById(inputId);
      if (!input) return;
      if (window.mcpshelfTrack) {
        window.mcpshelfTrack('badge_copy', ${JSON.stringify(server.id)}, inputId, 'https://mcp.ritualdev.in/servers/${slug}.html');
      }
      navigator.clipboard.writeText(input.value).then(function() {
        const orig = btn.textContent;
        btn.textContent = 'Copied! ✓';
        btn.classList.add('bg-emerald-500', 'text-black');
        setTimeout(function() {
          btn.textContent = orig;
          btn.classList.remove('bg-emerald-500', 'text-black');
        }, 1500);
      });
    }

    function copyCurrentConfig() {
      const code = configs[activeTab] || '';
      navigator.clipboard.writeText(code).then(function() {
        const btn = document.getElementById('detailCopyBtn');
        const orig = btn.textContent;
        btn.textContent = 'Copied! ✓';
        btn.classList.add('bg-white', 'text-black');
        setTimeout(function() {
          btn.textContent = orig;
          btn.classList.remove('bg-white', 'text-black');
        }, 1500);
      });
    }
  </script>
  <script src="../outbound-tracker.js" defer></script>
</body>
</html>`;
}
const isDirectRun = Boolean(
  process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()
);

function generateBadgesHtml(catalog: EnrichedServer[]): string {
  const stackCardsHtml = CURATED_MCP_STACK_PRESETS.map((preset) => {
    const imgUrl = `https://mcp.ritualdev.in/api/v1/badges/stacks/${preset.slug}.svg`;
    const targetUrl = `https://mcp.ritualdev.in/?stackName=${encodeURIComponent(preset.title)}&stack=${encodeURIComponent(preset.items.join(','))}`;
    const md = `[![${preset.title}](${imgUrl})](${targetUrl})`;
    const inputId = `stack-md-${preset.slug}`;
    return `
      <div class="glass-card rounded-2xl p-5 border border-slate-800 space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-bold text-white">${escapeHtml(preset.title)}</h3>
            <p class="text-[11px] text-slate-400">${escapeHtml(preset.subtitle)}</p>
          </div>
          <button type="button" onclick="copyBadgeText('${inputId}', this)" class="px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-black text-xs font-bold transition shrink-0">
            📋 Copy Markdown
          </button>
        </div>
        <img src="/api/v1/badges/stacks/${preset.slug}.svg" alt="${escapeHtml(preset.title)}" class="w-full max-w-[560px] h-auto rounded-xl border border-slate-800" loading="lazy" />
        <input id="${inputId}" type="text" readonly value="${escapeHtml(md)}" aria-label="${escapeHtml(preset.title)} Markdown" class="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-[11px] font-mono text-emerald-300 select-all" />
      </div>`;
  }).join('\n');

  const actionYamlSnippet = `name: Sync to MCPShelf
on:
  release:
    types: [published]
jobs:
  mcpshelf-sync:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: RitualDev-Lab/MCPShelf@main
        with:
          manifest_path: .mcpshelf.yml`;

  return `<!DOCTYPE html>
<html lang="en" class="dark bg-[#07090e] text-slate-100">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>MCPShelf Badges &amp; Embeddable GitHub Profile Stack Cards</title>
  <meta name="description" content="Embed dark glassmorphic MCPShelf trust badges, token footprint pills, and dynamic AI Agent Stack Cards in your GitHub Profile or repository README (${catalog.length}+ verified MCP servers).">
  <link rel="canonical" href="https://mcp.ritualdev.in/badges.html">
  <link rel="stylesheet" href="/css/tailwind.min.css">
</head>
<body class="bg-[#07090e] text-slate-100 min-h-screen flex flex-col">
  <header class="border-b border-slate-800 bg-slate-900/70 backdrop-blur-md sticky top-0 z-40">
    <div class="max-w-6xl mx-auto px-4 py-4 flex items-center justify-between">
      <a href="/" class="flex items-center space-x-2 text-white font-extrabold text-lg hover:text-emerald-400 transition">
        <span>⚡ MCPShelf</span>
      </a>
      <div class="flex items-center space-x-3 text-xs font-semibold">
        <a href="/digest.html" class="text-slate-300 hover:text-white">Weekly Digest</a>
        <a href="/submit.html" class="text-indigo-300 hover:text-white">+ Submit MCP</a>
        <a href="/" class="px-3 py-1.5 rounded-lg bg-emerald-500 text-black font-bold">← Directory (${catalog.length})</a>
      </div>
    </div>
  </header>

  <main class="max-w-6xl mx-auto px-4 py-10 flex-1 w-full space-y-12">
    <section class="text-center max-w-3xl mx-auto space-y-3">
      <div class="inline-block px-3 py-1 rounded-full text-xs font-mono font-bold bg-emerald-950/70 border border-emerald-500/40 text-emerald-300">
        🪪 Creator Growth Flywheel
      </div>
      <h1 class="text-3xl sm:text-4xl font-extrabold text-white tracking-tight">
        Embeddable GitHub Profile Stack Cards &amp; MCP Badges
      </h1>
      <p class="text-sm text-slate-400">
        Showcase your verified MCP stack directly on GitHub profiles or automate listing updates with our reusable <code class="text-emerald-300">.mcpshelf.yml</code> GitHub Action.
      </p>
    </section>

    <section class="glass-card rounded-3xl p-6 sm:p-8 border border-indigo-500/30 space-y-4">
      <div class="flex items-center justify-between flex-wrap gap-2">
        <h2 class="text-lg font-bold text-white">🎨 Dynamic Custom Stack Card Builder</h2>
        <button type="button" onclick="copyBadgeText('dynStackMd', this)" class="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition">
          📋 Copy Dynamic Card Markdown
        </button>
      </div>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs font-mono">
        <div>
          <label for="dynStackTitle" class="block text-slate-400 mb-1">Stack Card Title</label>
          <input id="dynStackTitle" type="text" value="My Production AI Agent Stack" oninput="updateDynamicCard()" class="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white" />
        </div>
        <div>
          <label for="dynStackItems" class="block text-slate-400 mb-1">Comma-Separated MCP Server IDs / Names</label>
          <input id="dynStackItems" type="text" value="agentshield,skillprism,dbshield,mockforge" oninput="updateDynamicCard()" class="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white" />
        </div>
      </div>
      <img id="dynStackImg" src="/api/v1/badges/stacks/custom.svg" alt="Dynamic MCPShelf Stack Card" class="max-w-full w-[560px] h-auto rounded-xl border border-slate-800" />
      <input id="dynStackMd" type="text" readonly value="[![My Production AI Agent Stack](https://mcp.ritualdev.in/api/v1/stack-card.svg?title=My+Production+AI+Agent+Stack&amp;items=agentshield%2Cskillprism%2Cdbshield%2Cmockforge)](https://mcp.ritualdev.in)" class="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono text-emerald-300 select-all" />
    </section>

    <section class="space-y-4">
      <h2 class="text-xl font-bold text-white">📦 Curated Preset GitHub Profile Stack Cards</h2>
      <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
        ${stackCardsHtml}
      </div>
    </section>

    <section class="glass-card rounded-3xl p-6 sm:p-8 border border-emerald-500/30 space-y-4">
      <div class="flex items-center justify-between flex-wrap gap-2">
        <h2 class="text-lg font-bold text-white">🤖 Automated Sync via Reusable GitHub Action (<code class="text-emerald-300">.mcpshelf.yml</code>)</h2>
        <button type="button" onclick="copyPre('actionYamlCode', this)" class="px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-black text-xs font-bold transition">
          📋 Copy Workflow
        </button>
      </div>
      <p class="text-xs text-slate-400">Add a <code class="text-slate-200">.mcpshelf.yml</code> file to your MCP server repository root and wire <code class="text-emerald-300">RitualDev-Lab/MCPShelf@main</code> to validate manifests and keep MCPShelf synced on every release.</p>
      <pre id="actionYamlCode" class="bg-slate-950 border border-slate-800 rounded-xl p-4 text-xs font-mono text-emerald-300 overflow-x-auto">${escapeHtml(actionYamlSnippet)}</pre>
    </section>
  </main>

  <script>
    function updateDynamicCard() {
      var title = (document.getElementById('dynStackTitle').value || 'My AI Agent Stack').trim();
      var items = (document.getElementById('dynStackItems').value || '').trim();
      var url = 'https://mcp.ritualdev.in/api/v1/stack-card.svg?title=' + encodeURIComponent(title) + '&items=' + encodeURIComponent(items);
      document.getElementById('dynStackMd').value = '[![' + title + '](' + url + ')](https://mcp.ritualdev.in/?stackName=' + encodeURIComponent(title) + '&stack=' + encodeURIComponent(items) + ')';
    }
    function copyBadgeText(id, btn) {
      var el = document.getElementById(id);
      if (!el) return;
      navigator.clipboard.writeText(el.value).then(function() {
        var orig = btn.textContent;
        btn.textContent = '✓ Copied!';
        setTimeout(function() { btn.textContent = orig; }, 1600);
      });
    }
    function copyPre(id, btn) {
      var el = document.getElementById(id);
      if (!el) return;
      navigator.clipboard.writeText(el.textContent).then(function() {
        var orig = btn.textContent;
        btn.textContent = '✓ Copied!';
        setTimeout(function() { btn.textContent = orig; }, 1600);
      });
    }
  </script>
</body>
</html>`;
}

function buildMcpRecipePages(siteDir: string) {
  const recipesDir = path.join(siteDir, 'recipes');
  fs.mkdirSync(recipesDir, { recursive: true });
  const base = 'https://mcp.ritualdev.in';
  const recipes = [
    {
      slug: 'block-destructive-sql-ai-agents',
      title: 'How to Block Destructive SQL from AI Agents? — MCPShelf Recipes',
      heading: 'How to block destructive SQL from AI agents?',
      description:
        'Run @ritualdev-lab/dbshield@0.2.3 as an MCP server in front of SQLite, PostgreSQL, or MySQL to block DROP TABLE and unconstrained DELETE/UPDATE queries.',
      command: `# Zero-install MCP server (Node.js >= 20)
npx -y @ritualdev-lab/dbshield@0.2.3 --db ./app.db --safety-tier STRICT`,
      expected: `[BLOCKED] DROP TABLE / unconstrained DELETE rejected before execution`,
      config: `{
  "mcpServers": {
    "dbshield": {
      "command": "npx",
      "args": ["-y", "@ritualdev-lab/dbshield@0.2.3", "--db", "./app.db", "--safety-tier", "STRICT"]
    }
  }
}`,
      methodologyLabel: 'DBShield Threat Model & Proxy Benchmark (benchmarks/proxy_overhead_benchmark.py)',
      methodologyUrl: 'https://github.com/RitualDev-Lab/DBShield/blob/main/THREAT_MODEL.md',
    },
    {
      slug: 'audit-mcp-server-security',
      title: 'How to Audit an MCP Server & Reduce Tool Schema Bloat? — MCPShelf Recipes',
      heading: 'How to audit an MCP server and cut tool-schema token bloat?',
      description:
        'Check 5-factor security trust scores with @ritualdev-lab/mcpshelf@1.3.3 and proxy MCP schemas lazily through @ritualdev-lab/ctxguard@0.1.3.',
      command: `# 1. Audit MCP server permissions & trust score (@ritualdev-lab/mcpshelf@1.3.3)
npx -y @ritualdev-lab/mcpshelf@1.3.3 audit @modelcontextprotocol/server-postgres

# 2. Reproduce ctxguard sample token-compaction benchmark (@ritualdev-lab/ctxguard@0.1.3)
npx -y @ritualdev-lab/ctxguard@0.1.3 bench --sample`,
      expected: `Trust Score: 9.2/10 (Low Risk) | Sample compaction: tool/log payloads folded prior to context ingestion`,
      config: `{
  "mcpServers": {
    "ctxguard": {
      "command": "npx",
      "args": ["-y", "@ritualdev-lab/ctxguard@0.1.3", "mcp"]
    }
  }
}`,
      methodologyLabel: 'MCPShelf 5-Factor Trust Rubric (TRUST_SCORE.md)',
      methodologyUrl: 'https://github.com/RitualDev-Lab/MCPShelf/blob/main/TRUST_SCORE.md',
    },
  ];

  const renderPage = (opts: { title: string; description: string; canonical: string; jsonLd: object; body: string }) => `<!DOCTYPE html>
<html lang="en" class="dark bg-[#07090e] text-slate-100">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(opts.title)}</title>
  <meta name="description" content="${escapeHtml(opts.description)}">
  <link rel="canonical" href="${opts.canonical}">
  <meta name="robots" content="index, follow, max-snippet:-1">
  <link rel="stylesheet" href="/css/tailwind.min.css">
  <script type="application/ld+json">${JSON.stringify(opts.jsonLd, null, 2)}</script>
</head>
<body class="bg-[#07090e] text-slate-100 min-h-screen antialiased">
  <header class="border-b border-slate-800/80 bg-[#07090e]/90 sticky top-0 z-30">
    <div class="max-w-4xl mx-auto px-4 h-14 flex items-center justify-between">
      <a href="/" class="font-bold text-white text-sm">MCPShelf</a>
      <div class="flex items-center space-x-4 text-xs">
        <a href="/recipes/" class="text-emerald-400 font-semibold">Recipes</a>
        <a href="/digest.html" class="text-slate-300 hover:text-white">Weekly Digest</a>
        <a href="/" class="text-slate-400 hover:text-white">Registry</a>
      </div>
    </div>
  </header>
  <main class="max-w-4xl mx-auto px-4 py-12 space-y-6">${opts.body}</main>
</body>
</html>`;

  const indexCanonical = `${base}/recipes/`;
  fs.writeFileSync(
    path.join(recipesDir, 'index.html'),
    renderPage({
      title: 'MCP Security & Stack Recipes Q&A — MCPShelf',
      description:
        'Canonical, version-pinned Q&A recipes for blocking destructive AI agent SQL, auditing MCP servers, and cutting schema bloat.',
      canonical: indexCanonical,
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: 'MCPShelf Developer Recipes & Q&A',
        url: indexCanonical,
      },
      body: `
        <h1 class="text-3xl font-extrabold text-white">MCPShelf Developer Recipes &amp; Q&amp;A</h1>
        <p class="text-slate-300">Runnable, version-pinned guides for securing MCP servers and AI agent tool calls.</p>
        <div class="space-y-4">
          ${recipes
            .map(
              (r) => `<article class="p-6 rounded-2xl bg-slate-900/90 border border-slate-800">
            <h2 class="text-xl font-bold text-white mb-2"><a href="/recipes/${r.slug}.html" class="hover:text-emerald-400">${escapeHtml(r.heading)}</a></h2>
            <p class="text-sm text-slate-300">${escapeHtml(r.description)}</p>
          </article>`,
            )
            .join('\n')}
        </div>`,
    }),
  );

  for (const r of recipes) {
    const pageCanonical = `${base}/recipes/${r.slug}.html`;
    fs.writeFileSync(
      path.join(recipesDir, `${r.slug}.html`),
      renderPage({
        title: r.title,
        description: r.description,
        canonical: pageCanonical,
        jsonLd: {
          '@context': 'https://schema.org',
          '@type': 'FAQPage',
          url: pageCanonical,
          mainEntity: [
            {
              '@type': 'Question',
              name: r.heading,
              acceptedAnswer: { '@type': 'Answer', text: r.description },
            },
          ],
        },
        body: `
          <nav class="text-xs font-mono text-slate-400 flex items-center gap-2"><a href="/" class="hover:text-emerald-400">MCPShelf</a><span>/</span><a href="/recipes/" class="hover:text-emerald-400">Recipes</a><span>/</span><span class="text-emerald-300">${escapeHtml(r.heading)}</span></nav>
          <h1 class="text-3xl font-extrabold text-white">${escapeHtml(r.heading)}</h1>
          <p class="text-slate-300">${escapeHtml(r.description)}</p>
          <section class="p-6 rounded-2xl bg-slate-900/90 border border-slate-800 space-y-4">
            <h2 class="text-lg font-bold text-white">Versioned Runnable Commands</h2>
            <pre class="p-4 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-emerald-300 overflow-x-auto"><code>${escapeHtml(r.command)}</code></pre>
            <h3 class="text-sm font-bold text-slate-200">Expected Output</h3>
            <pre class="p-4 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-cyan-300 overflow-x-auto"><code>${escapeHtml(r.expected)}</code></pre>
            <h3 class="text-sm font-bold text-slate-200">Minimal Client Configuration</h3>
            <pre class="p-4 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-slate-300 overflow-x-auto"><code>${escapeHtml(r.config)}</code></pre>
            <p class="text-sm"><a href="${escapeHtml(r.methodologyUrl)}" target="_blank" rel="noopener noreferrer" class="text-emerald-400 hover:underline">${escapeHtml(r.methodologyLabel)} →</a></p>
          </section>`,
      }),
    );
  }
  console.log(`  📘 Built ${recipes.length + 1} canonical Q&A recipe pages in site/recipes/`);
}

if (isDirectRun) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
