import fs from 'node:fs';
import path from 'node:path';
import { loadMergedCatalog } from './community-dropins.js';
import { scanSecurityRisks, estimateCompactedTokens } from './security-scanner.js';
import { synthesizeCapabilitiesForServer } from './introspect-server.js';
import { CURATED_MCP_STACK_PRESETS, renderStackCardSvg } from './stack-card.js';

export { CURATED_MCP_STACK_PRESETS, renderStackCardSvg };

export function escapeXml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function slugify(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase();
}

export function generateVerifiedBadgeSvg(serverTitle = '', score?: number): string {
  const leftWidth = 84;
  const rightText = score !== undefined ? `★ ${score.toFixed(1)}/10` : '✓ Verified';
  const rightWidth = score !== undefined ? 82 : 76;
  const totalWidth = leftWidth + rightWidth;
  const rightCenterX = leftWidth + (rightWidth / 2);
  const safeText = escapeXml(rightText);
  const safeTitle = escapeXml(serverTitle || 'MCP Server');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="24" viewBox="0 0 ${totalWidth} 24" role="img" aria-label="MCPShelf Verified: ${safeTitle} (${safeText})">
  <defs>
    <clipPath id="mcpshelf-verified-clip">
      <rect width="${totalWidth}" height="24" rx="5" fill="#fff"/>
    </clipPath>
    <linearGradient id="verified-grad" x1="0" y1="0" x2="0" y2="100%">
      <stop offset="0%" stop-color="#10b981"/>
      <stop offset="100%" stop-color="#059669"/>
    </linearGradient>
  </defs>
  <g clip-path="url(#mcpshelf-verified-clip)">
    <rect width="${leftWidth}" height="24" fill="#0b0f19"/>
    <rect x="${leftWidth}" width="${rightWidth}" height="24" fill="url(#verified-grad)"/>
    <rect width="${totalWidth}" height="24" fill="none" stroke="rgba(16, 185, 129, 0.45)" stroke-width="1.5"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif" font-size="11" font-weight="700">
    <text x="42" y="16.5" fill="#e2e8f0" letter-spacing="-0.2px">⚡ MCPShelf</text>
    <text x="${rightCenterX}" y="16.5" fill="#ffffff" letter-spacing="-0.1px">${safeText}</text>
  </g>
</svg>`;
}

export function generateTrustScoreBadgeSvg(score: number, riskTier = 'Low'): string {
  const leftWidth = 94;
  const rightText = `${score.toFixed(1)}/10`;
  const rightWidth = 56;
  const totalWidth = leftWidth + rightWidth;
  const rightCenterX = leftWidth + (rightWidth / 2);

  let gradStart = '#10b981';
  let gradEnd = '#059669';
  let borderColor = 'rgba(16, 185, 129, 0.45)';

  if (score < 6 || riskTier === 'High') {
    gradStart = '#f43f5e';
    gradEnd = '#e11d48';
    borderColor = 'rgba(244, 63, 94, 0.45)';
  } else if (score < 8 || riskTier === 'Moderate') {
    gradStart = '#f59e0b';
    gradEnd = '#d97706';
    borderColor = 'rgba(245, 158, 11, 0.45)';
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="24" viewBox="0 0 ${totalWidth} 24" role="img" aria-label="MCPShelf Trust Score: ${score}/10 (${escapeXml(riskTier)} Risk)">
  <defs>
    <clipPath id="mcpshelf-trust-clip">
      <rect width="${totalWidth}" height="24" rx="5" fill="#fff"/>
    </clipPath>
    <linearGradient id="trust-grad-${score.toFixed(0)}" x1="0" y1="0" x2="0" y2="100%">
      <stop offset="0%" stop-color="${gradStart}"/>
      <stop offset="100%" stop-color="${gradEnd}"/>
    </linearGradient>
  </defs>
  <g clip-path="url(#mcpshelf-trust-clip)">
    <rect width="${leftWidth}" height="24" fill="#0b0f19"/>
    <rect x="${leftWidth}" width="${rightWidth}" height="24" fill="url(#trust-grad-${score.toFixed(0)})"/>
    <rect width="${totalWidth}" height="24" fill="none" stroke="${borderColor}" stroke-width="1.5"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif" font-size="11" font-weight="700">
    <text x="47" y="16.5" fill="#e2e8f0" letter-spacing="-0.2px">🛡️ Trust Score</text>
    <text x="${rightCenterX}" y="16.5" fill="#ffffff" letter-spacing="-0.1px">${rightText}</text>
  </g>
</svg>`;
}

export function generateProtocolBadgeSvg(): string {
  const leftWidth = 62;
  const rightWidth = 106;
  const totalWidth = leftWidth + rightWidth;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="24" viewBox="0 0 ${totalWidth} 24" role="img" aria-label="Model Context Protocol Ready">
  <defs>
    <clipPath id="mcpshelf-proto-clip">
      <rect width="${totalWidth}" height="24" rx="5" fill="#fff"/>
    </clipPath>
    <linearGradient id="proto-grad" x1="0" y1="0" x2="0" y2="100%">
      <stop offset="0%" stop-color="#6366f1"/>
      <stop offset="100%" stop-color="#4f46e5"/>
    </linearGradient>
  </defs>
  <g clip-path="url(#mcpshelf-proto-clip)">
    <rect width="${leftWidth}" height="24" fill="#0b0f19"/>
    <rect x="${leftWidth}" width="${rightWidth}" height="24" fill="url(#proto-grad)"/>
    <rect width="${totalWidth}" height="24" fill="none" stroke="rgba(99, 102, 241, 0.45)" stroke-width="1.5"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif" font-size="11" font-weight="700">
    <text x="31" y="16.5" fill="#e2e8f0">⚡ MCP</text>
    <text x="115" y="16.5" fill="#ffffff">Protocol Ready</text>
  </g>
</svg>`;
}

export function generateZeroLeakBadgeSvg(): string {
  const leftWidth = 88;
  const rightWidth = 96;
  const totalWidth = leftWidth + rightWidth;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="24" viewBox="0 0 ${totalWidth} 24" role="img" aria-label="Zero-Leak Audited MCP Server">
  <defs>
    <clipPath id="mcpshelf-zl-clip">
      <rect width="${totalWidth}" height="24" rx="5" fill="#fff"/>
    </clipPath>
    <linearGradient id="zl-grad" x1="0" y1="0" x2="0" y2="100%">
      <stop offset="0%" stop-color="#10b981"/>
      <stop offset="100%" stop-color="#047857"/>
    </linearGradient>
  </defs>
  <g clip-path="url(#mcpshelf-zl-clip)">
    <rect width="${leftWidth}" height="24" fill="#0b0f19"/>
    <rect x="${leftWidth}" width="${rightWidth}" height="24" fill="url(#zl-grad)"/>
    <rect width="${totalWidth}" height="24" fill="none" stroke="rgba(16, 185, 129, 0.45)" stroke-width="1.5"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif" font-size="11" font-weight="700">
    <text x="44" y="16.5" fill="#e2e8f0">🔒 Zero-Leak</text>
    <text x="136" y="16.5" fill="#ffffff">Audited Protocol</text>
  </g>
</svg>`;
}

export function generateMcpReadyBadgeSvg(): string {
  const leftWidth = 62;
  const rightWidth = 146;
  const totalWidth = leftWidth + rightWidth;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="24" viewBox="0 0 ${totalWidth} 24" role="img" aria-label="Claude and Cursor MCP Compatible">
  <defs>
    <clipPath id="mcpshelf-ready-clip">
      <rect width="${totalWidth}" height="24" rx="5" fill="#fff"/>
    </clipPath>
    <linearGradient id="ready-grad" x1="0" y1="0" x2="0" y2="100%">
      <stop offset="0%" stop-color="#8b5cf6"/>
      <stop offset="100%" stop-color="#6d28d9"/>
    </linearGradient>
  </defs>
  <g clip-path="url(#mcpshelf-ready-clip)">
    <rect width="${leftWidth}" height="24" fill="#0b0f19"/>
    <rect x="${leftWidth}" width="${rightWidth}" height="24" fill="url(#ready-grad)"/>
    <rect width="${totalWidth}" height="24" fill="none" stroke="rgba(139, 92, 246, 0.45)" stroke-width="1.5"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif" font-size="11" font-weight="700">
    <text x="31" y="16.5" fill="#e2e8f0">⚡ MCP</text>
    <text x="135" y="16.5" fill="#ffffff">Claude &amp; Cursor Ready</text>
  </g>
</svg>`;
}

export function generateTokenFootprintBadgeSvg(tokens: number, compactedTokens?: number): string {
  const safeRaw = Number.isFinite(tokens) && tokens > 0 ? Math.round(tokens) : 140;
  const safeCompact =
    typeof compactedTokens === 'number' && Number.isFinite(compactedTokens)
      ? Math.round(compactedTokens)
      : estimateCompactedTokens(safeRaw);
  const leftWidth = 78;
  const rightText = `~${safeRaw} (${safeCompact} SkillPrism)`;
  const rightWidth = Math.max(122, rightText.length * 7 + 16);
  const totalWidth = leftWidth + rightWidth;
  const rightCenterX = leftWidth + rightWidth / 2;
  const safeText = escapeXml(rightText);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="24" viewBox="0 0 ${totalWidth} 24" role="img" aria-label="Context Footprint: ${safeText} tokens">
  <title>Context Footprint: ${safeText} tokens</title>
  <defs>
    <linearGradient id="tokens-grad" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#0891b2"/>
      <stop offset="100%" stop-color="#06b6d4"/>
    </linearGradient>
    <clipPath id="mcpshelf-tokens-clip">
      <rect width="${totalWidth}" height="24" rx="5"/>
    </clipPath>
  </defs>
  <g clip-path="url(#mcpshelf-tokens-clip)">
    <rect width="${leftWidth}" height="24" fill="#0b0f19"/>
    <rect x="${leftWidth}" width="${rightWidth}" height="24" fill="url(#tokens-grad)"/>
    <rect width="${totalWidth}" height="24" fill="none" stroke="rgba(6, 182, 212, 0.45)" stroke-width="1.5"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif" font-size="11" font-weight="700">
    <text x="${leftWidth / 2}" y="16.5" fill="#e2e8f0">🪙 Tokens</text>
    <text x="${rightCenterX}" y="16.5" fill="#ffffff">${safeText}</text>
  </g>
</svg>`;
}

export function generateSandboxBadgeSvg(sandboxScore: number, sandboxTier = 'Safe-for-Agents'): string {
  const safeScore = Number.isFinite(sandboxScore) ? Math.round(sandboxScore * 10) / 10 : 8.5;
  const tierLabel = sandboxTier || 'Safe-for-Agents';
  let startColor = '#0284c7';
  let endColor = '#0ea5e9';
  let borderColor = 'rgba(14, 165, 233, 0.45)';
  if (tierLabel === 'Zero-Leak Verified') {
    startColor = '#059669';
    endColor = '#10b981';
    borderColor = 'rgba(16, 185, 129, 0.45)';
  } else if (tierLabel === 'Sandbox Caution') {
    startColor = '#d97706';
    endColor = '#f59e0b';
    borderColor = 'rgba(245, 158, 11, 0.45)';
  }

  const leftWidth = 84;
  const rightText = `${tierLabel} ${safeScore.toFixed(1)}`;
  const rightWidth = Math.max(128, rightText.length * 7 + 16);
  const totalWidth = leftWidth + rightWidth;
  const rightCenterX = leftWidth + rightWidth / 2;
  const safeText = escapeXml(rightText);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="24" viewBox="0 0 ${totalWidth} 24" role="img" aria-label="Agent Sandbox: ${safeText}/10">
  <title>Agent Sandbox: ${safeText}/10</title>
  <defs>
    <linearGradient id="sandbox-grad" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="${startColor}"/>
      <stop offset="100%" stop-color="${endColor}"/>
    </linearGradient>
    <clipPath id="mcpshelf-sandbox-clip">
      <rect width="${totalWidth}" height="24" rx="5"/>
    </clipPath>
  </defs>
  <g clip-path="url(#mcpshelf-sandbox-clip)">
    <rect width="${leftWidth}" height="24" fill="#0b0f19"/>
    <rect x="${leftWidth}" width="${rightWidth}" height="24" fill="url(#sandbox-grad)"/>
    <rect width="${totalWidth}" height="24" fill="none" stroke="${borderColor}" stroke-width="1.5"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif" font-size="11" font-weight="700">
    <text x="${leftWidth / 2}" y="16.5" fill="#e2e8f0">🔒 Sandbox</text>
    <text x="${rightCenterX}" y="16.5" fill="#ffffff">${safeText}</text>
  </g>
</svg>`;
}

export function generateAllBadges(): { count: number; outDir: string } {
  const dataDir = path.resolve(process.cwd(), 'data');
  const catalogPath = path.join(dataDir, 'catalog.json');
  if (!fs.existsSync(catalogPath)) {
    throw new Error(`Catalog not found at ${catalogPath}`);
  }

  const catalog = loadMergedCatalog(dataDir);
  const badgesDir = path.resolve(process.cwd(), 'site', 'api', 'v1', 'badges');
  const verifiedDir = path.join(badgesDir, 'verified');
  const trustDir = path.join(badgesDir, 'trust');
  const tokensDir = path.join(badgesDir, 'tokens');
  const sandboxDir = path.join(badgesDir, 'sandbox');
  const stacksDir = path.join(badgesDir, 'stacks');

  fs.mkdirSync(verifiedDir, { recursive: true });
  fs.mkdirSync(trustDir, { recursive: true });
  fs.mkdirSync(tokensDir, { recursive: true });
  fs.mkdirSync(sandboxDir, { recursive: true });
  fs.mkdirSync(stacksDir, { recursive: true });

  // 1. Generic Badges
  fs.writeFileSync(path.join(badgesDir, 'verified.svg'), generateVerifiedBadgeSvg());
  fs.writeFileSync(path.join(badgesDir, 'trust-score.svg'), generateTrustScoreBadgeSvg(9.5, 'Low'));
  fs.writeFileSync(path.join(badgesDir, 'protocol.svg'), generateProtocolBadgeSvg());
  fs.writeFileSync(path.join(badgesDir, 'zero-leak.svg'), generateZeroLeakBadgeSvg());
  fs.writeFileSync(path.join(badgesDir, 'mcp-ready.svg'), generateMcpReadyBadgeSvg());

  let count = 5;

  // 1b. Curated Profile Stack Cards
  for (const preset of CURATED_MCP_STACK_PRESETS) {
    const svg = renderStackCardSvg({
      title: preset.title,
      items: preset.items,
      subtitle: preset.subtitle,
      brand: 'mcpshelf',
    });
    fs.writeFileSync(path.join(stacksDir, `${preset.slug}.svg`), svg);
    count += 1;
  }
  fs.writeFileSync(
    path.join(stacksDir, 'custom.svg'),
    renderStackCardSvg({
      title: 'Production AI Agent Stack',
      items: ['agentshield', 'skillprism', 'dbshield', 'mockforge'],
      subtitle: '4 trust-audited MCP servers • mcp.ritualdev.in',
      brand: 'mcpshelf',
    }),
  );
  count += 1;

  // 2. Per-Server Badges
  for (const server of catalog) {
    const slug = slugify(server.id);
    const score = typeof server.trustScore === 'number' ? server.trustScore : 8.0;
    const sec = scanSecurityRisks(server);
    const riskTier = server.riskTier || (score >= 8 ? 'Low' : (score >= 6 ? 'Moderate' : 'High'));
    const isRemoteOnlyServer = Boolean(
      Array.isArray(server.remotes) &&
        server.remotes.length > 0 &&
        (server.runtime === 'remote' || !(server.packages?.length > 0)),
    );
    const caps = server.capabilities?.tools?.length > 0
      ? server.capabilities
      : isRemoteOnlyServer
        ? { tools: [], prompts: [], resources: [] }
        : synthesizeCapabilitiesForServer(server);
    const rawTokens = typeof server.tokenFootprint === 'number'
      ? server.tokenFootprint
      : (server.tokenFootprint?.totalTokensEstimated || caps.tokenFootprint || 140);
    const compactedTokens = estimateCompactedTokens(rawTokens);
    const sandboxScore = typeof server.sandboxScore === 'number' ? server.sandboxScore : sec.sandboxScore;
    const sandboxTier = server.sandboxTier || sec.sandboxTier;

    const verifiedSvg = generateVerifiedBadgeSvg(server.title || server.name, score);
    const trustSvg = generateTrustScoreBadgeSvg(score, riskTier);
    const tokensSvg = generateTokenFootprintBadgeSvg(rawTokens, compactedTokens);
    const sandboxSvg = generateSandboxBadgeSvg(sandboxScore, sandboxTier);

    fs.writeFileSync(path.join(verifiedDir, `${slug}.svg`), verifiedSvg);
    fs.writeFileSync(path.join(trustDir, `${slug}.svg`), trustSvg);
    fs.writeFileSync(path.join(tokensDir, `${slug}.svg`), tokensSvg);
    fs.writeFileSync(path.join(sandboxDir, `${slug}.svg`), sandboxSvg);
    count += 4;
  }

  console.log(`🏷️ [Badges] Generated ${count} dynamic SVG badges in site/api/v1/badges/`);
  return { count, outDir: badgesDir };
}

// Direct execution
if (import.meta.url.endsWith(process.argv[1]) || process.argv[1]?.includes('generate-badges')) {
  generateAllBadges();
}
