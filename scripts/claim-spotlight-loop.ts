import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { getMcpAnalyticsSummary, type ServerAnalyticsRecord } from './analytics.js';
import { loadMergedCatalog } from './community-dropins.js';
import { SPONSORS_FILE, type SponsorsData } from './dodo-webhook.js';
import { slugify } from './generate-badges.js';
import {
  buildMcpFounderOutreach,
  grantMcpFreeTrialBoost,
  pruneExpiredMcpTrialBoosts,
  type TrialBoostEntry,
} from './spotlight-trial.js';
import { RuntimeFileStateStore, type RegistryStateStore } from './state-store.js';

export interface ParsedClaimIssue {
  serverIdOrUrl: string;
  requestedUpdates: string;
  badgeRepoUrl?: string;
}

export interface CatalogServerSummary {
  id: string;
  title?: string;
  name?: string;
  trustScore?: number;
  repositoryUrl?: string;
  websiteUrl?: string;
}

function extractFormSection(body: string, headingPattern: RegExp): string {
  const lines = body.split(/\r?\n/);
  let capturing = false;
  const collected: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^###\s+/.test(trimmed)) {
      if (capturing) break;
      if (headingPattern.test(trimmed)) {
        capturing = true;
      }
      continue;
    }
    if (capturing) {
      collected.push(line);
    }
  }

  const raw = collected.join('\n').trim();
  if (!raw || /^_No response_$/i.test(raw)) return '';
  return raw;
}

export function parseClaimIssueBody(issueBody: string): ParsedClaimIssue {
  const serverIdOrUrl = extractFormSection(
    issueBody,
    /Listed Server Identifier or URL/i,
  );
  const requestedUpdates = extractFormSection(
    issueBody,
    /Metadata \/ Install Snippet Updates/i,
  );
  const badgeRepoUrl = extractFormSection(
    issueBody,
    /Maintainer Proof \/ README Trust Badge URL/i,
  );

  return {
    serverIdOrUrl,
    requestedUpdates,
    badgeRepoUrl: badgeRepoUrl || undefined,
  };
}

export function resolveServerFromCatalog<T extends CatalogServerSummary>(
  catalog: T[],
  serverIdOrUrl: string,
): T | undefined {
  const query = serverIdOrUrl.trim().replace(/\/$/, '');
  if (!query) return undefined;

  const lower = query.toLowerCase();
  const urlSlugMatch = lower.match(/\/servers\/([^/.]+?)(?:\.html)?$/i);
  const targetSlug = urlSlugMatch?.[1] ? urlSlugMatch[1].toLowerCase() : undefined;

  return catalog.find((entry) => {
    const entryId = String(entry.id || '').toLowerCase();
    const entrySlug = slugify(String(entry.id || ''));
    const entryRepo = String(entry.repositoryUrl || '').trim().replace(/\/$/, '').toLowerCase();
    const entryName = String(entry.name || entry.title || '').trim().toLowerCase();
    if (entryId === lower || entrySlug === lower) return true;
    if (targetSlug && entrySlug === targetSlug) return true;
    if (entryRepo && entryRepo === lower) return true;
    if (entryName && entryName === lower) return true;
    return false;
  });
}

export interface ClaimActivationResult {
  matched: boolean;
  granted: boolean;
  reason?: string;
  serverId: string;
  serverTitle: string;
  slug: string;
  verifiedBadgeMarkdown: string;
  trustBadgeMarkdown: string;
  shareXUrl: string;
  shareLinkedInUrl: string;
  commentMarkdown: string;
  boost?: TrialBoostEntry;
}

export async function processClaimAndActivateSpotlight(options: {
  issueBody: string;
  submitterHandle?: string;
  dataDir?: string;
  sponsorsPath?: string;
  stateStore?: RegistryStateStore;
  nowMs?: number;
}): Promise<ClaimActivationResult> {
  const dataDir = options.dataDir || path.resolve(process.cwd(), 'data');
  const parsed = parseClaimIssueBody(options.issueBody);
  const catalog = loadMergedCatalog<CatalogServerSummary>(dataDir);
  const matched = resolveServerFromCatalog(catalog, parsed.serverIdOrUrl);

  const serverId = matched?.id || parsed.serverIdOrUrl || 'mcp-server';
  const serverTitle = matched?.title || matched?.name || serverId;
  const slug = slugify(serverId);
  const serverPageUrl = `https://mcp.ritualdev.in/servers/${slug}.html`;

  const verifiedBadgeMarkdown = `[![Verified on MCPShelf](https://mcp.ritualdev.in/api/v1/badges/verified/${slug}.svg)](${serverPageUrl})`;
  const trustScoreLabel = matched?.trustScore !== undefined ? `${matched.trustScore}/10` : 'Verified';
  const trustBadgeMarkdown = `[![Trust Score: ${trustScoreLabel}](https://mcp.ritualdev.in/api/v1/badges/trust/${slug}.svg)](${serverPageUrl})`;

  const shareText = `${serverTitle} is verified on @RitualDev's MCPShelf with 1-click Cursor & Claude install and a 5-factor Security Trust Score!`;
  const shareXUrl = `https://twitter.com/intent/tweet?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(serverPageUrl)}`;
  const shareLinkedInUrl = `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(serverPageUrl)}`;

  let granted = false;
  let reason: string | undefined;
  let boost: TrialBoostEntry | undefined;

  if (matched) {
    const res = await grantMcpFreeTrialBoost({
      serverId: matched.id,
      serverTitle,
      days: 14,
      sponsorsPath: options.sponsorsPath,
      stateStore: options.stateStore,
      nowMs: options.nowMs,
    });
    granted = res.granted;
    reason = res.reason;
    boost = res.boost;
  } else {
    reason = 'Submitted identifier did not match an indexed server yet';
  }

  const greeting = options.submitterHandle ? `@${options.submitterHandle.replace(/^@/, '')}` : 'there';
  const spotlightLine = granted
    ? `🎉 **14-Day Free Category Spotlight Activated** for **${serverTitle}** (until \`${boost?.expiresAt.slice(0, 10)}\`)!`
    : matched
      ? `✅ **Verified Creator Claim Received** for **${serverTitle}** (${reason || 'listing verified'}).`
      : `🔎 Could not auto-match \`${parsed.serverIdOrUrl || '(empty)'}\` in \`data/catalog.json\`; a maintainer will review your claim shortly.`;

  const outreach = buildMcpFounderOutreach({
    serverId,
    serverTitle,
    outboundClicks: 0,
    installCopies: 0,
    maintainerHandle: options.submitterHandle,
  });
  const boostPortalUrl = `https://mcp.ritualdev.in/boost.html?server=${encodeURIComponent(serverId)}`;

  const commentMarkdown = [
    `Hey ${greeting}! 👋`,
    '',
    spotlightLine,
    '',
    `👉 **Live Server Dossier & 1-Click Installs**: ${serverPageUrl}`,
    '',
    '### 🏷️ Paste Your Verified Badges into Your README',
    'Every badge view & click sends referral traffic back to your listing and feeds **Live Click & Install Analytics**:',
    '',
    '```markdown',
    verifiedBadgeMarkdown,
    '```',
    '',
    '```markdown',
    trustBadgeMarkdown,
    '```',
    '',
    '### 🚀 Lock In Top Placement After Your 14-Day Free Trial',
    `- **[Open Boost Portal for ${serverTitle}](${boostPortalUrl})** — Category Spotlight ($19/mo), Homepage Hero ($49/mo), or Verified Partner ($99/yr)`,
    `- **[Direct Category Spotlight Checkout ($19/mo)](${outreach.spotlightCheckoutUrl})**`,
    `- **[Direct Verified Partner Checkout ($99/yr)](${outreach.partnerAnnualCheckoutUrl})**`,
    '',
    '### 📣 Instant Launch Shoutout',
    `- **[Share on X / Twitter](${shareXUrl})**`,
    `- **[Share on LinkedIn](${shareLinkedInUrl})**`,
    '',
    parsed.badgeRepoUrl
      ? `✅ Recorded maintainer README proof: ${parsed.badgeRepoUrl}`
      : '💡 Tip: Reply with your GitHub README URL once the badge is live for priority weekly digest inclusion.',
  ].join('\n');

  return {
    matched: Boolean(matched),
    granted,
    reason,
    serverId,
    serverTitle,
    slug,
    verifiedBadgeMarkdown,
    trustBadgeMarkdown,
    shareXUrl,
    shareLinkedInUrl,
    commentMarkdown,
    boost,
  };
}

export async function runWeeklySpotlightOutreach(options: {
  dataDir?: string;
  sponsorsPath?: string;
  stateStore?: RegistryStateStore;
  remoteAnalyticsServers?: ServerAnalyticsRecord[];
  nowMs?: number;
} = {}): Promise<{
  prunedCount: number;
  prunedServerIds: string[];
  activeTrialsCount: number;
  markdownReport: string;
  reports: Array<{
    serverId: string;
    expiresAt: string;
    subject: string;
    message: string;
    spotlightCheckoutUrl: string;
    partnerAnnualCheckoutUrl: string;
  }>;
}> {
  const nowMs = options.nowMs ?? Date.now();
  const dataDir = options.dataDir || path.resolve(process.cwd(), 'data');
  const sponsorsPath = options.sponsorsPath || SPONSORS_FILE;

  const pruneResult = await pruneExpiredMcpTrialBoosts({
    sponsorsPath,
    stateStore: options.stateStore,
    nowMs,
  });

  const sponsors: SponsorsData = fs.existsSync(sponsorsPath)
    ? (JSON.parse(fs.readFileSync(sponsorsPath, 'utf-8')) as SponsorsData)
    : { boostTiers: {}, activeBoosts: [] };

  const activeTrials = (sponsors.activeBoosts || []).filter((b) => {
    const isTrial = Boolean((b as TrialBoostEntry).trial || b.verifiedStatus === 'trial-14d');
    return isTrial && Date.parse(b.expiresAt) > nowMs;
  });

  let metricsMap = new Map<string, ServerAnalyticsRecord>();
  if (options.remoteAnalyticsServers) {
    for (const s of options.remoteAnalyticsServers) {
      metricsMap.set(s.serverId.toLowerCase(), s);
    }
  } else if (options.stateStore) {
    const summary = await getMcpAnalyticsSummary(options.stateStore);
    for (const s of summary.servers) {
      metricsMap.set(s.serverId.toLowerCase(), s);
    }
  }

  const catalog = fs.existsSync(path.join(dataDir, 'catalog.json'))
    ? loadMergedCatalog<CatalogServerSummary>(dataDir)
    : [];
  const titleById = new Map<string, string>();
  for (const s of catalog) {
    titleById.set(String(s.id).toLowerCase(), String(s.title || s.name || s.id));
  }

  const reports = activeTrials.map((trial) => {
    const m = metricsMap.get(trial.serverId.toLowerCase());
    const serverTitle = m?.title || titleById.get(trial.serverId.toLowerCase()) || trial.serverId;
    const outreach = buildMcpFounderOutreach({
      serverId: trial.serverId,
      serverTitle,
      outboundClicks: m?.outboundClicks ?? 0,
      installCopies: m?.installCopies ?? 0,
      pageviews: m?.pageviews ?? 0,
    });
    return {
      serverId: trial.serverId,
      expiresAt: trial.expiresAt,
      ...outreach,
    };
  });

  const lines = [
    '# Weekly 14-Day Spotlight & Creator Outreach Report',
    '',
    `- **Expired Trials Pruned:** ${pruneResult.prunedCount}`,
    `- **Active 14-Day Trials:** ${reports.length}`,
    '',
  ];

  if (reports.length === 0) {
    lines.push('_No active 14-day trial spotlights this week._');
  } else {
    for (const r of reports) {
      lines.push(`## ${r.subject}`);
      lines.push(`- **Expires:** \`${r.expiresAt}\``);
      lines.push('');
      lines.push(r.message);
      lines.push('');
    }
  }

  return {
    prunedCount: pruneResult.prunedCount,
    prunedServerIds: pruneResult.prunedServerIds,
    activeTrialsCount: reports.length,
    markdownReport: lines.join('\n'),
    reports,
  };
}

function getArgValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  const prefix = `${flag}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
}

async function main() {
  if (process.argv.includes('--activate-server')) {
    const serverId = getArgValue('--server-id') || process.env.SERVER_ID || '';
    const serverTitle = getArgValue('--title') || process.env.SERVER_TITLE || serverId;
    if (!serverId) {
      throw new Error('--server-id is required for --activate-server');
    }
    const res = await grantMcpFreeTrialBoost({ serverId, serverTitle, days: 14 });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (process.argv.includes('--activate-claim')) {
    const issueBody = process.env.ISSUE_BODY || '';
    const submitterHandle = process.env.USER_LOGIN || '';
    const res = await processClaimAndActivateSpotlight({ issueBody, submitterHandle });
    if (process.env.GITHUB_OUTPUT) {
      const delimiter = `CLAIM_EOF_${Date.now()}`;
      fs.appendFileSync(
        process.env.GITHUB_OUTPUT,
        [
          `matched=${res.matched}`,
          `granted=${res.granted}`,
          `server_id=${res.serverId}`,
          `server_slug=${res.slug}`,
          `server_title=${res.serverTitle}`,
          `comment_body<<${delimiter}`,
          res.commentMarkdown,
          delimiter,
          '',
        ].join('\n'),
        'utf-8',
      );
    }
    console.log(JSON.stringify({ matched: res.matched, granted: res.granted, serverId: res.serverId, slug: res.slug }, null, 2));
    return;
  }

  if (process.argv.includes('--weekly-outreach')) {
    let remoteAnalyticsServers: ServerAnalyticsRecord[] | undefined;
    const summaryUrl = process.env.MCPSHELF_ANALYTICS_SUMMARY_URL || '';
    const apiToken = process.env.MCPSHELF_API_TOKEN || '';
    if (summaryUrl && apiToken) {
      try {
        const resp = await fetch(summaryUrl, {
          headers: { Authorization: `Bearer ${apiToken}` },
        });
        if (resp.ok) {
          const json = (await resp.json()) as { servers?: ServerAnalyticsRecord[] };
          if (Array.isArray(json.servers)) {
            remoteAnalyticsServers = json.servers;
          }
        }
      } catch (err) {
        console.warn('Could not fetch remote analytics summary:', (err as Error).message);
      }
    }

    const store = new RuntimeFileStateStore();
    const out = await runWeeklySpotlightOutreach({
      stateStore: store,
      remoteAnalyticsServers,
    });
    if (process.env.GITHUB_STEP_SUMMARY) {
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${out.markdownReport}\n`, 'utf-8');
    }
    console.log(out.markdownReport);
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  main().catch((err) => {
    console.error('Claim/spotlight loop failed:', err);
    process.exit(1);
  });
}
