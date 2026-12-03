import * as fs from 'node:fs';
import * as path from 'node:path';
import { DODO_PRODUCTS, SPONSORS_FILE, type BoostEntry, type SponsorsData } from './dodo-webhook.js';
import type { RegistryStateStore } from './state-store.js';

export interface TrialBoostEntry extends BoostEntry {
  trial?: boolean;
}

export async function grantMcpFreeTrialBoost(options: {
  serverId: string;
  serverTitle?: string;
  days?: number;
  sponsorsPath?: string;
  stateStore?: RegistryStateStore;
  nowMs?: number;
}): Promise<{ granted: boolean; boost?: TrialBoostEntry; reason?: string }> {
  const days = Math.max(1, Math.floor(options.days ?? 14));
  const nowMs = options.nowMs ?? Date.now();
  const sponsorsPath = options.sponsorsPath || SPONSORS_FILE;

  const fallbackSeed: SponsorsData = fs.existsSync(sponsorsPath)
    ? (JSON.parse(fs.readFileSync(sponsorsPath, 'utf-8')) as SponsorsData)
    : { boostTiers: {} as any, activeBoosts: [] };

  const sponsors: SponsorsData = options.stateStore
    ? await options.stateStore.getJson<SponsorsData>('sponsors', fallbackSeed)
    : fallbackSeed;

  const existingPaid = sponsors.activeBoosts.find(
    (b) => b.serverId === options.serverId && !(b as TrialBoostEntry).trial && Date.parse(b.expiresAt) > nowMs,
  );
  if (existingPaid) {
    return { granted: false, reason: 'Server already has an active paid boost' };
  }

  const boost: TrialBoostEntry = {
    serverId: options.serverId,
    tier: 'spotlight',
    badge: '14-Day Free Spotlight',
    customCallout: options.serverTitle
      ? `${options.serverTitle} — Newly verified on MCPShelf (14-Day Launch Spotlight)`
      : 'Newly verified on MCPShelf (14-Day Launch Spotlight)',
    startedAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + days * 86_400_000).toISOString(),
    verifiedStatus: 'trial-14d',
    trial: true,
  };

  sponsors.activeBoosts = sponsors.activeBoosts.filter((b) => b.serverId !== options.serverId);
  sponsors.activeBoosts.push(boost);

  if (options.stateStore) {
    await options.stateStore.setJson('sponsors', sponsors);
  } else {
    fs.writeFileSync(sponsorsPath, `${JSON.stringify(sponsors, null, 2)}\n`, 'utf-8');
  }

  return { granted: true, boost };
}

export async function pruneExpiredMcpTrialBoosts(options: {
  sponsorsPath?: string;
  stateStore?: RegistryStateStore;
  nowMs?: number;
} = {}): Promise<{ prunedCount: number; prunedServerIds: string[] }> {
  const nowMs = options.nowMs ?? Date.now();
  const sponsorsPath = options.sponsorsPath || SPONSORS_FILE;
  const fallbackSeed: SponsorsData = fs.existsSync(sponsorsPath)
    ? (JSON.parse(fs.readFileSync(sponsorsPath, 'utf-8')) as SponsorsData)
    : { boostTiers: {} as any, activeBoosts: [] };

  const sponsors: SponsorsData = options.stateStore
    ? await options.stateStore.getJson<SponsorsData>('sponsors', fallbackSeed)
    : fallbackSeed;

  const prunedServerIds: string[] = [];
  sponsors.activeBoosts = sponsors.activeBoosts.filter((b) => {
    const isTrial = Boolean((b as TrialBoostEntry).trial || b.verifiedStatus === 'trial-14d');
    if (isTrial && Date.parse(b.expiresAt) <= nowMs) {
      prunedServerIds.push(b.serverId);
      return false;
    }
    return true;
  });

  if (prunedServerIds.length > 0) {
    if (options.stateStore) {
      await options.stateStore.setJson('sponsors', sponsors);
    } else {
      fs.writeFileSync(sponsorsPath, `${JSON.stringify(sponsors, null, 2)}\n`, 'utf-8');
    }
  }

  return { prunedCount: prunedServerIds.length, prunedServerIds };
}

export function buildMcpFounderOutreach(input: {
  serverId: string;
  serverTitle?: string;
  outboundClicks: number;
  installCopies: number;
  pageviews?: number;
  maintainerHandle?: string;
}): {
  subject: string;
  message: string;
  spotlightCheckoutUrl: string;
  partnerAnnualCheckoutUrl: string;
} {
  const label = input.serverTitle || input.serverId;
  const views = input.pageviews ?? 0;
  const greeting = input.maintainerHandle
    ? `Hi @${input.maintainerHandle.replace(/^@/, '')},`
    : 'Hi team,';

  const qSpotlight = new URLSearchParams({
    quantity: '1',
    product_type: 'digital',
    shipping_required: 'false',
    metadata_serverId: input.serverId,
    metadata_tier: 'spotlight',
    redirect_url: `https://mcp.ritualdev.in/boost.html?success=true&server=${encodeURIComponent(input.serverId)}`,
  });

  const qPartner = new URLSearchParams({
    quantity: '1',
    product_type: 'digital',
    shipping_required: 'false',
    metadata_serverId: input.serverId,
    metadata_tier: 'partner_annual',
    redirect_url: `https://mcp.ritualdev.in/boost.html?success=true&server=${encodeURIComponent(input.serverId)}`,
  });

  const spotlightCheckoutUrl = `${DODO_PRODUCTS.spotlight.url}?${qSpotlight.toString()}`;
  const partnerAnnualCheckoutUrl = `${DODO_PRODUCTS.partner.url}?${qPartner.toString()}`;

  const subject = `${label} on MCPShelf: ${input.outboundClicks} clicks & ${input.installCopies} installs`;
  const message = [
    greeting,
    '',
    `Your MCPShelf listing for **${label}** drove **${input.outboundClicks} clicks** / **${input.installCopies} installs** (${views} views) during your 14-day Free Spotlight.`,
    '',
    `Want to lock in the **Spotlight ($19/mo)** or **Verified Partner ($99/yr)** slot?`,
    `- Category Spotlight ($19/mo): ${spotlightCheckoutUrl}`,
    `- Verified Partner ($99/yr): ${partnerAnnualCheckoutUrl}`,
  ].join('\n');

  return {
    subject,
    message,
    spotlightCheckoutUrl,
    partnerAnnualCheckoutUrl,
  };
}
