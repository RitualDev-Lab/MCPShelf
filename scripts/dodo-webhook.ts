/**
 * Automated Dodo Payments Webhook Engine for MCPShelf Self-Serve Monetization
 *
 * Automatically fulfills creator sponsorships and placement boosts upon checkout:
 * - Listens for Dodo Payments webhooks: payment.succeeded, subscription.active,
 *   subscription.renewed, subscription.cancelled, payment.refunded.
 * - Enforces HMAC-SHA256 signature verification with fail-closed behavior.
 * - Prevents webhook replay attacks with in-memory & timestamp deduplication.
 * - Atomically persists active server boosts to data/sponsors.json.
 * - Automatically refreshes static marketplace cache and rankings.
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RegistryStateStore, createConfiguredRegistryStateStore } from './state-store.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const SPONSORS_FILE = path.resolve(__dirname, '..', 'data', 'sponsors.json');
export const CATALOG_FILE = path.resolve(__dirname, '..', 'data', 'catalog.json');

export type BoostTier = 'spotlight' | 'hero' | 'partner';

export interface BoostEntry {
  serverId: string;
  tier: BoostTier;
  badge: string;
  customCallout: string;
  startedAt: string;
  expiresAt: string;
  verifiedStatus: string;
}

export interface BoostTierConfig {
  name: string;
  priceUSD: number;
  badge: string;
  searchMultiplier: number;
  perks: string[];
}

export interface SponsorsData {
  boostTiers: Record<BoostTier, BoostTierConfig>;
  activeBoosts: BoostEntry[];
}

export interface DodoWebhookPayload {
  id?: string;
  event_id?: string;
  type?: string;
  event_type?: string;
  data?: {
    payment_id?: string;
    subscription_id?: string;
    product_id?: string;
    status?: string;
    amount?: number;
    currency?: string;
    next_billing_date?: string;
    customer?: {
      customer_id?: string;
      email?: string;
      name?: string;
      metadata?: Record<string, any>;
    };
    metadata?: {
      serverId?: string;
      server_id?: string;
      id?: string;
      tier?: BoostTier;
      customCallout?: string;
      callout?: string;
      badge?: string;
      durationMonths?: number | string;
      [key: string]: any;
    };
  };
}

export interface WebhookResult {
  success: boolean;
  statusCode: number;
  event?: string;
  serverId?: string;
  tier?: BoostTier;
  expiresAt?: string;
  error?: string;
  message?: string;
}

export const DODO_PRODUCTS: Record<BoostTier, { productId: string; name: string; priceUSD: number; url: string }> = {
  spotlight: {
    productId: 'pdt_0NpjONLXnMYR9e2SUlYJt',
    name: 'Category Spotlight',
    priceUSD: 19,
    url: 'https://checkout.dodopayments.com/buy/pdt_0NpjONLXnMYR9e2SUlYJt'
  },
  hero: {
    productId: 'pdt_0NpjONNytUpW7gzjoDlYW',
    name: 'Homepage Hero Boost',
    priceUSD: 49,
    url: 'https://checkout.dodopayments.com/buy/pdt_0NpjONNytUpW7gzjoDlYW'
  },
  partner: {
    productId: 'pdt_0NrFSmrXT8zU2u5BKGJ7y',
    name: 'Enterprise Verified Partner',
    priceUSD: 99,
    url: 'https://checkout.dodopayments.com/buy/pdt_0NrFSmrXT8zU2u5BKGJ7y'
  }
};

const PRODUCT_TIER_MAP: Record<string, BoostTier> = {
  pdt_0NpjONLXnMYR9e2SUlYJt: 'spotlight',
  pdt_0NpjONNytUpW7gzjoDlYW: 'hero',
  pdt_0NrFSmrXT8zU2u5BKGJ7y: 'partner',
  pdt_0NpjONIua0Ls6HXoumIta: 'partner',
  pdt_0NrFWlIkkreo5fOBIJWxI: 'partner',
  pdt_spotlight_mcp: 'spotlight',
  pdt_hero_mcp: 'hero',
  pdt_partner_mcp: 'partner',
  spotlight: 'spotlight',
  hero: 'hero',
  partner: 'partner',
  partner_annual: 'partner',
  'partner-annual': 'partner',
  enterprise_partner: 'partner'
};

export function normalizeBoostTier(rawTier?: unknown, productId?: string): BoostTier {
  const normalized = typeof rawTier === 'string' ? rawTier.toLowerCase().trim() : '';
  if (normalized === 'spotlight' || normalized === 'hero' || normalized === 'partner') {
    return normalized;
  }
  if (normalized && PRODUCT_TIER_MAP[normalized]) {
    return PRODUCT_TIER_MAP[normalized];
  }
  if (productId && PRODUCT_TIER_MAP[productId]) {
    return PRODUCT_TIER_MAP[productId];
  }
  return 'spotlight';
}

export function normalizeWebhookMetadata(data: DodoWebhookPayload['data']): {
  serverId?: string;
  tier: BoostTier;
} {
  const safeData = (data || {}) as Record<string, any>;
  const meta = (safeData.metadata || {}) as Record<string, any>;
  const customerMeta = (safeData.customer?.metadata || {}) as Record<string, any>;

  const serverIdRaw =
    meta.serverId ||
    meta.server_id ||
    meta.metadata_serverId ||
    meta.id ||
    safeData.metadata_serverId ||
    customerMeta.serverId ||
    customerMeta.server_id ||
    customerMeta.metadata_serverId;

  const serverId = typeof serverIdRaw === 'string' ? serverIdRaw.trim() : undefined;
  const rawTier = meta.tier || meta.metadata_tier || safeData.metadata_tier || customerMeta.tier || customerMeta.metadata_tier;
  const tier = normalizeBoostTier(rawTier, typeof safeData.product_id === 'string' ? safeData.product_id : undefined);

  return { serverId: serverId || undefined, tier };
}

const DEFAULT_BADGES: Record<BoostTier, string> = {
  spotlight: 'Promoted',
  hero: 'Featured Hero',
  partner: 'Verified Partner'
};

export class DodoWebhookProcessor {
  private processedEvents: Set<string> = new Set();
  private static readonly MAX_EVENT_CACHE = 5000;
  private sponsorsPath: string;
  private hasExplicitSponsorsPath: boolean;
  private catalogPath: string;
  private webhookSecret?: string;
  private stateStore?: RegistryStateStore;

  constructor(options?: {
    sponsorsPath?: string;
    catalogPath?: string;
    webhookSecret?: string;
    stateStore?: RegistryStateStore;
  }) {
    this.hasExplicitSponsorsPath = Boolean(options?.sponsorsPath);
    this.sponsorsPath = options?.sponsorsPath || SPONSORS_FILE;
    this.catalogPath = options?.catalogPath || CATALOG_FILE;
    this.stateStore =
      options?.stateStore ??
      (this.hasExplicitSponsorsPath
        ? undefined
        : createConfiguredRegistryStateStore({ seedPaths: { sponsors: SPONSORS_FILE } }));
    this.webhookSecret =
      options?.webhookSecret ||
      process.env.DODO_WEBHOOK_SECRET ||
      process.env.DODO_PAYMENTS_WEBHOOK_KEY;
  }

  /**
   * Verify cryptographic HMAC-SHA256 signature from Dodo Payments.
   * Fails closed: Rejects requests if secret or signature is missing.
   */
  public verifySignature(
    rawBody: string,
    signatureHeader: string | undefined,
    overrideSecret?: string,
    headers?: Record<string, string | undefined>
  ): { valid: boolean; error?: string } {
    const secret = overrideSecret || this.webhookSecret;

    // 1. Fail-closed: Must have secret configured
    if (!secret) {
      return {
        valid: false,
        error: 'Dodo webhook secret is not configured; refusing to process unverified webhook (fail closed).'
      };
    }

    if (!signatureHeader) {
      return {
        valid: false,
        error: 'Missing webhook signature header'
      };
    }

    const trimmedSig = signatureHeader.trim();
    const webhookId = headers?.['webhook-id']?.trim();
    const webhookTimestampRaw = headers?.['webhook-timestamp']?.trim();

    // Standard Webhooks format: "v1,<base64>" (space-delimited list) with webhook-id + webhook-timestamp
    if (trimmedSig.includes('v1,') && !trimmedSig.includes('t=')) {
      const tsNum = webhookTimestampRaw ? parseInt(webhookTimestampRaw, 10) : NaN;
      if (!webhookId || !webhookTimestampRaw || isNaN(tsNum)) {
        return {
          valid: false,
          error: 'Missing webhook-id or webhook-timestamp header for Standard Webhooks verification'
        };
      }

      const now = Math.floor(Date.now() / 1000);
      if (Math.abs(now - tsNum) > 300) {
        return {
          valid: false,
          error: 'Webhook timestamp tolerance exceeded (replay protection)'
        };
      }

      const keyBytes = secret.startsWith('whsec_') && /^[A-Za-z0-9+/=]+$/.test(secret.slice(6))
        ? Buffer.from(secret.slice(6), 'base64')
        : Buffer.from(secret, 'utf-8');
      const signedContent = `${webhookId}.${webhookTimestampRaw}.${rawBody}`;
      const expectedB64 = crypto.createHmac('sha256', keyBytes).update(signedContent).digest('base64');
      const expectedBuf = Buffer.from(expectedB64, 'utf-8');

      const candidates = trimmedSig.split(/\s+/);
      for (const candidate of candidates) {
        if (!candidate.startsWith('v1,')) continue;
        const providedBuf = Buffer.from(candidate.slice(3), 'utf-8');
        if (providedBuf.length === expectedBuf.length && crypto.timingSafeEqual(providedBuf, expectedBuf)) {
          return { valid: true };
        }
      }

      return {
        valid: false,
        error: 'Invalid Dodo Payments signature'
      };
    }

    let signatureToCompare = trimmedSig;
    let timestamp: number | null = null;
    let timestampToken: string | null = null;

    // Check if header follows "t=...,v1=..." format
    if (trimmedSig.includes('v1=') && trimmedSig.includes('t=')) {
      const parts = trimmedSig.split(',');
      for (const part of parts) {
        const eqIdx = part.indexOf('=');
        if (eqIdx === -1) continue;
        const k = part.slice(0, eqIdx).trim();
        const v = part.slice(eqIdx + 1).trim();
        if (k === 't') {
          timestampToken = v;
          timestamp = parseInt(v, 10);
        }
        if (k === 'v1') signatureToCompare = v;
      }

      if (timestamp !== null && !isNaN(timestamp)) {
        const now = Math.floor(Date.now() / 1000);
        const tolerance = 300; // 5-minute replay tolerance
        if (Math.abs(now - timestamp) > tolerance) {
          return {
            valid: false,
            error: 'Webhook timestamp tolerance exceeded (replay protection)'
          };
        }
      }
    } else {
      signatureToCompare = trimmedSig.replace(/^sha256=/, '').trim();
    }

    try {
      const sigBuf = Buffer.from(signatureToCompare, 'hex');
      const candidates = [rawBody];
      if (timestampToken) {
        candidates.push(`${timestampToken}.${rawBody}`);
      }

      const matched = candidates.some((signedBody) => {
        const computedHex = crypto.createHmac('sha256', secret).update(signedBody).digest('hex');
        const compBuf = Buffer.from(computedHex, 'hex');
        return sigBuf.length === compBuf.length && crypto.timingSafeEqual(sigBuf, compBuf);
      });

      if (!matched) {
        return {
          valid: false,
          error: 'Invalid Dodo Payments signature'
        };
      }
    } catch (err: any) {
      return {
        valid: false,
        error: `Signature evaluation error: ${err.message}`
      };
    }

    return { valid: true };
  }

  /**
   * Deduplicate events to prevent replay attacks (persisted via stateStore when configured)
   */
  private async recordEvent(eventId: string): Promise<boolean> {
    if (this.processedEvents.has(eventId)) {
      return false; // Already processed
    }

    if (this.stateStore) {
      const stored = await this.stateStore.getJson<{ events?: string[] }>('dodo_processed_events', {
        events: []
      });
      const persistedList = Array.isArray(stored?.events) ? stored.events : [];
      for (const id of persistedList) {
        if (!this.processedEvents.has(id)) {
          this.processedEvents.add(id);
        }
      }
      if (this.processedEvents.has(eventId)) {
        return false;
      }
    }

    if (this.processedEvents.size >= DodoWebhookProcessor.MAX_EVENT_CACHE) {
      const first = this.processedEvents.values().next().value;
      if (first !== undefined) {
        this.processedEvents.delete(first);
      }
    }

    this.processedEvents.add(eventId);

    if (this.stateStore) {
      const events = Array.from(this.processedEvents).slice(-DodoWebhookProcessor.MAX_EVENT_CACHE);
      await this.stateStore.setJson('dodo_processed_events', {
        events,
        updatedAt: new Date().toISOString()
      });
    }

    return true;
  }

  /**
   * Undo a replay record (Phase 5). Used when an event is recorded before
   * metadata validation and then rejected (e.g. missing serverId), so a
   * redelivery with corrected metadata can still fulfill instead of being
   * rejected as a replay.
   */
  private async forgetEvent(eventId: string): Promise<void> {
    this.processedEvents.delete(eventId);
    if (this.stateStore) {
      const stored = await this.stateStore.getJson<{ events?: string[] }>('dodo_processed_events', {
        events: []
      });
      const events = (Array.isArray(stored?.events) ? stored.events : []).filter((id) => id !== eventId);
      await this.stateStore.setJson('dodo_processed_events', {
        events,
        updatedAt: new Date().toISOString()
      });
    }
  }

  /**
   * Load current sponsors data from disk
   */
  public loadSponsors(): SponsorsData {
    if (fs.existsSync(this.sponsorsPath)) {
      try {
        return JSON.parse(fs.readFileSync(this.sponsorsPath, 'utf-8'));
      } catch (err) {
        console.error(`[DodoWebhook] Error parsing sponsors.json:`, err);
      }
    }
    return {
      boostTiers: {
        spotlight: {
          name: 'Category Spotlight',
          priceUSD: 19,
          badge: 'Promoted',
          searchMultiplier: 2.0,
          perks: []
        },
        hero: {
          name: 'Homepage Hero Boost',
          priceUSD: 49,
          badge: 'Featured Hero',
          searchMultiplier: 4.0,
          perks: []
        },
        partner: {
          name: 'Enterprise Verified Partner',
          priceUSD: 99,
          badge: 'Verified Partner',
          searchMultiplier: 5.0,
          perks: []
        }
      },
      activeBoosts: []
    };
  }

  /**
   * Atomically write sponsors data to avoid corruption on concurrent requests
   */
  public saveSponsorsAtomically(data: SponsorsData): void {
    const dir = path.dirname(this.sponsorsPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpFile = `${this.sponsorsPath}.${Date.now()}.${Math.random().toString(36).substring(2, 7)}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), 'utf-8');
    fs.renameSync(tmpFile, this.sponsorsPath);
  }

  public async loadSponsorsAsync(): Promise<SponsorsData> {
    if (this.stateStore) {
      return this.stateStore.getJson<SponsorsData>('sponsors', this.loadSponsors());
    }
    return this.loadSponsors();
  }

  public async saveSponsorsAsync(data: SponsorsData): Promise<void> {
    if (this.stateStore) {
      await this.stateStore.setJson('sponsors', data);
      return;
    }
    this.saveSponsorsAtomically(data);
  }

  /**
   * Process incoming Dodo webhook
   */
  public async handleWebhook(
    rawBody: string,
    signatureHeader?: string,
    options?: { skipSignature?: boolean; headers?: Record<string, string | undefined> }
  ): Promise<WebhookResult> {
    // 1. Signature Verification
    if (!options?.skipSignature) {
      const sigCheck = this.verifySignature(rawBody, signatureHeader, undefined, options?.headers);
      if (!sigCheck.valid) {
        const isMissingSecret = sigCheck.error?.includes('not configured');
        return {
          success: false,
          statusCode: isMissingSecret ? 500 : 401,
          error: sigCheck.error
        };
      }
    }

    // 2. Parse JSON payload
    let payload: DodoWebhookPayload;
    try {
      payload = JSON.parse(rawBody);
    } catch (err: any) {
      return {
        success: false,
        statusCode: 400,
        error: `Invalid JSON payload: ${err.message}`
      };
    }

    const eventType = payload.type || payload.event_type || 'unknown';
    const data = payload.data || {};

    // 3. Replay Protection
    const eventId =
      payload.id ||
      payload.event_id ||
      options?.headers?.['webhook-id']?.trim() ||
      data.payment_id ||
      data.subscription_id;

    if (eventId) {
      const isNew = await this.recordEvent(eventId);
      if (!isNew) {
        return {
          success: false,
          statusCode: 409,
          event: eventType,
          error: `Duplicate webhook event detected: ${eventId} (replay rejected)`
        };
      }
    }

    // 4. Extract Server ID & Tier (normalized across metadata.serverId and metadata_serverId)
    const meta = data.metadata || {};
    const { serverId, tier } = normalizeWebhookMetadata(data);

    if (!serverId) {
      // Phase 5: un-record the event so a redelivery with corrected
      // metadata can still fulfill (see forgetEvent).
      if (eventId) {
        await this.forgetEvent(eventId);
      }
      return {
        success: false,
        statusCode: 422,
        event: eventType,
        error: 'Missing required "serverId" in checkout metadata'
      };
    }

    // 5. Handle Event Types
    const sponsors = await this.loadSponsorsAsync();

    if (eventType === 'payment.succeeded' || eventType === 'subscription.active' || eventType === 'subscription.renewed') {
      const durationMonths = meta.durationMonths ? Math.max(1, Number(meta.durationMonths)) : 1;
      
      let expiresAt: string;
      if (data.next_billing_date) {
        expiresAt = new Date(data.next_billing_date).toISOString();
      } else {
        const now = Date.now();
        const durationMs = durationMonths * 30 * 24 * 60 * 60 * 1000;
        expiresAt = new Date(now + durationMs).toISOString();
      }

      const badge = meta.badge || DEFAULT_BADGES[tier];
      const customCallout =
        meta.customCallout ||
        meta.callout ||
        `${badge} on MCPShelf Marketplace`;
      // Phase 5: payment buys placement, not an audit. New boosts start as
      // 'pending-review'; 'audit-passed' requires a real review.
      const verifiedStatus = 'pending-review';

      // Check if server is already in activeBoosts
      const existingIdx = sponsors.activeBoosts.findIndex(b => b.serverId.toLowerCase() === serverId.toLowerCase());

      if (existingIdx >= 0) {
        const existing = sponsors.activeBoosts[existingIdx];
        // If extending or upgrading
        const currentExp = new Date(existing.expiresAt).getTime();
        const newExp = new Date(expiresAt).getTime();
        existing.expiresAt = new Date(Math.max(currentExp, newExp)).toISOString();
        existing.tier = tier;
        existing.badge = badge;
        if (customCallout) existing.customCallout = customCallout;
        // Keep an existing 'audit-passed'; never grant it on renewal.
        if (!existing.verifiedStatus) {
          existing.verifiedStatus = verifiedStatus;
        }
        sponsors.activeBoosts[existingIdx] = existing;
      } else {
        sponsors.activeBoosts.push({
          serverId,
          tier,
          badge,
          customCallout,
          startedAt: new Date().toISOString(),
          expiresAt,
          verifiedStatus
        });
      }

      // Persist through configured StateStore (or explicit test file path)
      await this.saveSponsorsAsync(sponsors);

      return {
        success: true,
        statusCode: 200,
        event: eventType,
        serverId,
        tier,
        expiresAt,
        message: `Successfully fulfilled ${tier} boost for server "${serverId}" until ${expiresAt}`
      };
    }

    if (
      eventType === 'subscription.cancelled' ||
      eventType === 'subscription.expired' ||
      eventType === 'refund.succeeded' ||
      eventType === 'payment.refunded'
    ) {
      const initialCount = sponsors.activeBoosts.length;
      // Remove boost or set expiration to now
      sponsors.activeBoosts = sponsors.activeBoosts.filter(b => b.serverId.toLowerCase() !== serverId.toLowerCase());

      if (sponsors.activeBoosts.length !== initialCount) {
        await this.saveSponsorsAsync(sponsors);
      }

      return {
        success: true,
        statusCode: 200,
        event: eventType,
        serverId,
        message: `Boost deactivated for server "${serverId}" due to ${eventType}`
      };
    }

    // Default: unhandled event acknowledged
    return {
      success: true,
      statusCode: 200,
      event: eventType,
      message: `Event "${eventType}" acknowledged without state modification`
    };
  }
}
