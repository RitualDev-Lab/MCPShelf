import { BUILTIN_BLUEPRINTS } from './phase2-helpers.js';

export interface StackCardOptions {
  title?: string;
  items?: string[];
  subtitle?: string;
  brand?: 'mcpshelf' | 'devshelf';
}

export function escapeSvgXml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Render a dark/glassmorphic multi-item SVG Stack Card suitable for GitHub profiles & READMEs.
 * Pure string generator (no Node built-ins) so it runs identically in SSG and Cloudflare Workers.
 */
export function renderStackCardSvg(options: StackCardOptions): string {
  const brand = options.brand === 'devshelf' ? 'devshelf' : 'mcpshelf';
  const rawTitle = (options.title || (brand === 'devshelf' ? 'My DevShelf Tech Stack' : 'My AI Agent MCP Stack')).trim();
  const safeTitle = escapeSvgXml(rawTitle.length > 44 ? `${rawTitle.slice(0, 42)}…` : rawTitle);

  const cleanedItems = (Array.isArray(options.items) ? options.items : [])
    .map((s) => String(s || '').trim())
    .filter(Boolean);
  const shown = cleanedItems.slice(0, 6);
  const extraCount = Math.max(0, cleanedItems.length - shown.length);

  const width = 560;
  const rows = Math.max(1, Math.ceil((shown.length + (extraCount > 0 ? 1 : 0)) / 2));
  const pillsStartY = 82;
  const rowH = 38;
  const height = 104 + rows * rowH;

  const isDevShelf = brand === 'devshelf';
  const accentPrimary = isDevShelf ? '#a855f7' : '#10b981';
  const accentSecondary = isDevShelf ? '#22d3ee' : '#6366f1';
  const brandBadgeText = isDevShelf ? '📚 DevShelf Stack' : '⚡ MCPShelf Stack';
  const footerDomain = isDevShelf ? 'devshelf.ritualdev.in/badges.html' : 'mcp.ritualdev.in/badges.html';
  const defaultSubtitle =
    cleanedItems.length > 0
      ? `${cleanedItems.length} curated ${brand === 'devshelf' ? 'zero-paywall tools' : 'trust-audited MCP servers'}`
      : 'Curated Zero-Paywall AI & Developer Stack';
  const safeSubtitle = escapeSvgXml(
    (options.subtitle || defaultSubtitle).slice(0, 72),
  );

  const pillNodes: string[] = [];
  const totalSlots = shown.length + (extraCount > 0 ? 1 : 0);
  for (let i = 0; i < totalSlots; i++) {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const x = 22 + col * 262;
    const y = pillsStartY + row * rowH;
    const isOverflow = i >= shown.length;
    const labelRaw = isOverflow ? `+${extraCount} more tools` : shown[i];
    const truncated = labelRaw.length > 28 ? `${labelRaw.slice(0, 26)}…` : labelRaw;
    const stroke = isOverflow ? accentSecondary : 'rgba(148, 163, 184, 0.28)';
    const textFill = isOverflow ? accentSecondary : '#e2e8f0';
    const dotFill = isOverflow ? accentSecondary : accentPrimary;

    pillNodes.push(`
  <rect x="${x}" y="${y}" width="250" height="29" rx="8" fill="rgba(15, 23, 42, 0.85)" stroke="${stroke}" stroke-width="1"/>
  <circle cx="${x + 13}" cy="${y + 14.5}" r="3.5" fill="${dotFill}"/>
  <text x="${x + 24}" y="${y + 18.5}" fill="${textFill}" font-size="11.5" font-weight="600" font-family="ui-monospace,SFMono-Regular,Menlo,Consolas,monospace">${escapeSvgXml(truncated)}</text>`);
  }

  const emptyPlaceholder =
    totalSlots === 0
      ? `<rect x="22" y="${pillsStartY}" width="516" height="30" rx="8" fill="rgba(15, 23, 42, 0.75)" stroke="rgba(148, 163, 184, 0.25)" stroke-dasharray="4 3"/>
  <text x="280" y="${pillsStartY + 19}" text-anchor="middle" fill="#94a3b8" font-size="11" font-family="ui-monospace,monospace">Add tools via DevShelf / MCPShelf Stack Builder</text>`
      : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" fill="none" role="img" aria-label="${safeTitle} — ${safeSubtitle}">
  <defs>
    <linearGradient id="sc-bg" x1="0" y1="0" x2="${width}" y2="${height}" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#070b14"/>
      <stop offset="100%" stop-color="#0f172a"/>
    </linearGradient>
    <linearGradient id="sc-border" x1="0" y1="0" x2="${width}" y2="${height}" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="${accentPrimary}" stop-opacity="0.75"/>
      <stop offset="100%" stop-color="${accentSecondary}" stop-opacity="0.5"/>
    </linearGradient>
  </defs>
  <rect width="${width}" height="${height}" rx="16" fill="url(#sc-bg)"/>
  <rect x="0.75" y="0.75" width="${width - 1.5}" height="${height - 1.5}" rx="15.25" stroke="url(#sc-border)" stroke-width="1.5"/>
  <rect x="22" y="18" width="132" height="22" rx="11" fill="rgba(15, 23, 42, 0.9)" stroke="${accentPrimary}" stroke-opacity="0.45"/>
  <text x="88" y="32.5" text-anchor="middle" fill="${accentPrimary}" font-size="10.5" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif">${escapeSvgXml(brandBadgeText)}</text>
  <text x="${width - 22}" y="32.5" text-anchor="end" fill="#64748b" font-size="10" font-family="ui-monospace,monospace">${escapeSvgXml(footerDomain)}</text>
  <text x="22" y="59" fill="#f8fafc" font-size="16" font-weight="800" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif">${safeTitle}</text>
  <text x="22" y="74" fill="#94a3b8" font-size="11" font-family="ui-monospace,monospace">${safeSubtitle}</text>
  ${pillNodes.join('')}
  ${emptyPlaceholder}
</svg>`;
}

export const CURATED_MCP_STACK_PRESETS = BUILTIN_BLUEPRINTS.map((bp) => ({
  slug: bp.key,
  title: bp.name,
  subtitle: bp.description,
  items: bp.serverIds.map((id) => id.split('/').pop() || id),
}));
