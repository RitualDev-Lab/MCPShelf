/**
 * Cloudflare Worker for Unified REST API Gateway (MCPShelf & DevShelf)
 *
 * Deploy with: npx wrangler deploy
 * Serves live edge endpoints at:
 * - GET  /api/v1/health | /healthz
 * - GET  /api/v1/servers | /api/v1/servers/:id
 * - GET  /api/v1/tools   | /api/v1/tools/:id
 * - GET  /api/v1/sponsors | /api/v1/boosts
 * - POST /api/v1/boosts/checkout
 * - POST /api/v1/webhooks/dodo | /webhooks/dodo
 * - POST /api/v1/submit | /api/v1/mcpshelf/submit | /api/v1/devshelf/submit
 * - POST /api/v1/analytics/event
 * - GET  /api/v1/analytics/summary
 */

import catalogJson from '../data/catalog.json' with { type: 'json' };
import devshelfToolsJson from '../data/devshelf-tools.json' with { type: 'json' };
import sponsorsJson from '../data/sponsors.json' with { type: 'json' };
import { calculateTrustScore } from '../scripts/trust-score.js';
import { renderStackCardSvg } from '../scripts/stack-card.js';

export interface WorkerKVNamespace {
  get(key: string, type?: 'text'): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

export interface WorkerD1PreparedStatement {
  bind(...values: unknown[]): WorkerD1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  run(): Promise<{ success: boolean }>;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
}

export interface WorkerD1Database {
  prepare(query: string): WorkerD1PreparedStatement;
}

export interface Env {
  DB?: WorkerD1Database;
  SUBMISSIONS_KV?: WorkerKVNamespace;
  SPONSORS_KV?: WorkerKVNamespace;
  ANALYTICS_KV?: WorkerKVNamespace;
  RATE_LIMIT_KV?: WorkerKVNamespace;
  DODO_WEBHOOK_SECRET?: string;
  MCPSHELF_API_KEYS?: string;
  MCPSHELF_ADMIN_KEY?: string;
  MCPSHELF_API_AUTH_REQUIRED?: string;
  MCPSHELF_TURNSTILE_SECRET?: string;
  TURNSTILE_VERIFY_URL?: string;
  MCPSHELF_ALLOWED_ORIGINS?: string;
  MCPSHELF_MAX_BODY_BYTES?: string;
  MCPSHELF_RATE_LIMIT_MAX?: string;
  MCPSHELF_RATE_LIMIT_WINDOW_MS?: string;
  GITHUB_TOKEN?: string;
}

const APPLE_PAY_DOMAIN_ASSOCIATION =
  '7b2276657273696f6e223a312c227073704964223a2243373135454146313845454544444535453039333135433836343534323530313846374442423431324242324631363943323132314246363830363541323339222c22637265617465644f6e223a313736373137303631313131357d';

type BoostTier = 'spotlight' | 'hero' | 'partner';
type GatewayRole = 'admin' | 'security_auditor' | 'developer';

interface BoostEntry {
  serverId: string;
  tier: BoostTier;
  badge: string;
  customCallout: string;
  startedAt: string;
  expiresAt: string;
  verifiedStatus: string;
}

interface SponsorsData {
  boostTiers: Record<string, unknown>;
  activeBoosts: BoostEntry[];
}

interface AnalyticsRecord {
  serverId: string;
  title: string;
  pageviews: number;
  outboundClicks: number;
  installCopies: number;
  badgeCopies?: number;
  claimClicks?: number;
  badgeReferrals?: number;
  lastEventAt: string;
}

interface AnalyticsState {
  servers: Record<string, AnalyticsRecord>;
  recentEvents: Array<{
    event: 'pageview' | 'outbound_click' | 'install_copy' | 'badge_copy' | 'claim_click';
    serverId: string;
    title?: string;
    targetUrl?: string;
    sourcePath?: string;
    referrer?: string;
    timestamp: string;
  }>;
  updatedAt: string;
}

const DODO_PRODUCTS: Record<BoostTier, { productId: string; name: string; priceUSD: number; url: string }> = {
  spotlight: {
    productId: 'pdt_0NpjONLXnMYR9e2SUlYJt',
    name: 'Category Spotlight',
    priceUSD: 19,
    url: 'https://checkout.dodopayments.com/buy/pdt_0NpjONLXnMYR9e2SUlYJt',
  },
  hero: {
    productId: 'pdt_0NpjONNytUpW7gzjoDlYW',
    name: 'Homepage Hero Boost',
    priceUSD: 49,
    url: 'https://checkout.dodopayments.com/buy/pdt_0NpjONNytUpW7gzjoDlYW',
  },
  partner: {
    productId: 'pdt_0NrFSmrXT8zU2u5BKGJ7y',
    name: 'Enterprise Verified Partner',
    priceUSD: 99,
    url: 'https://checkout.dodopayments.com/buy/pdt_0NrFSmrXT8zU2u5BKGJ7y',
  },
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
  enterprise_partner: 'partner',
};

const DEFAULT_BADGES: Record<BoostTier, string> = {
  spotlight: 'Promoted',
  hero: 'Featured Hero',
  partner: 'Verified Partner',
};

/**
 * Phase 5: a boost renders only while unexpired. Missing/unparseable
 * expiry fails closed (treated as expired) so a corrupt timestamp can
 * never make a paid placement render forever.
 */
function isBoostActive(boost: { expiresAt?: unknown }, nowMs: number = Date.now()): boolean {
  const expiresAt = Date.parse(String(boost?.expiresAt ?? ''));
  return Number.isFinite(expiresAt) && expiresAt > nowMs;
}

const DEFAULT_ALLOWED_ORIGINS = new Set([
  'https://mcp.ritualdev.in',
  'https://ritualdev.in',
  'https://www.ritualdev.in',
]);

const MAX_EVENT_CACHE = 5000;
const ANALYTICS_EVENTS = new Set([
  'pageview',
  'outbound_click',
  'install_copy',
  'badge_copy',
  'claim_click',
]);
const BADGE_REFERRAL_HOSTS = new Set([
  'github.com',
  'gist.github.com',
  'gitlab.com',
  'raw.githubusercontent.com',
]);

function isBadgeReferralSource(referrer?: string, sourcePath?: string): boolean {
  if (referrer) {
    try {
      const parsed = new URL(referrer.includes('://') ? referrer : `https://${referrer}`);
      const host = parsed.hostname.toLowerCase();
      if (
        BADGE_REFERRAL_HOSTS.has(host) ||
        host.endsWith('.github.com') ||
        host.endsWith('.gitlab.com')
      ) {
        return true;
      }
    } catch {
      // ignore malformed referrer
    }
  }
  if (sourcePath) {
    try {
      const parsedSource = new URL(sourcePath, 'https://mcp.ritualdev.in');
      const refParam = parsedSource.searchParams.get('ref')?.toLowerCase();
      const utmSource = parsedSource.searchParams.get('utm_source')?.toLowerCase();
      if (refParam === 'badge' || utmSource === 'github') {
        return true;
      }
    } catch {
      // ignore malformed path
    }
  }
  return false;
}
const encoder = new TextEncoder();

class BodyTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`Request body exceeds limit of ${maxBytes} bytes`);
  }
}

/**
 * Security headers applied to every response (audit fix, 2026-12-11).
 * mcp.ritualdev.in previously graded C (55/100) in web-sec-auditor:
 * missing CSP, X-Frame-Options, X-Content-Type-Options, Referrer-Policy,
 * Permissions-Policy, and HSTS without includeSubDomains.
 */
export const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com " +
    "https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
    "font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: https:; " +
    "connect-src 'self' https: https://cloudflareinsights.com; frame-ancestors 'self'; " +
    "frame-src 'self' https://challenges.cloudflare.com; base-uri 'self'; form-action 'self'",
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
  'X-Frame-Options': 'SAMEORIGIN',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'X-Permitted-Cross-Domain-Policies': 'none',
};

export function withSecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(key)) headers.set(key, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function jsonResponse(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

function normalizeBoostTier(rawTier?: unknown, productId?: string): BoostTier {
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

function tokenizeQuery(q: string): string[] {
  return q
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function matchesAllTokens(haystack: string, tokens: string[]): boolean {
  if (tokens.length === 0) return true;
  const lower = haystack.toLowerCase();
  return tokens.every((tok) => lower.includes(tok));
}

function sanitizeServerId(raw: unknown): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._/-]/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 140);
}

function sanitizeHttpUrl(raw: unknown, allowEditorSchemes = false): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  try {
    const u = new URL(raw.trim().slice(0, 500));
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      return u.toString();
    }
    if (allowEditorSchemes && (u.protocol === 'cursor:' || u.protocol === 'vscode:')) {
      return u.toString();
    }
  } catch {
    // ignore invalid URL
  }
  return undefined;
}

function isAllowedOrigin(originHeader: string | null, env: Env): boolean {
  if (!originHeader) return true;
  let parsed: URL;
  try {
    parsed = new URL(originHeader);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const origin = parsed.origin.toLowerCase();
  if (DEFAULT_ALLOWED_ORIGINS.has(origin)) return true;
  if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') return true;
  if (env.MCPSHELF_ALLOWED_ORIGINS) {
    const custom = env.MCPSHELF_ALLOWED_ORIGINS.split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (custom.includes('*') || custom.includes(origin)) return true;
  }
  return false;
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function timingSafeEqualText(a: string, b: string): boolean {
  const ba = encoder.encode(a);
  const bb = encoder.encode(b);
  const maxLen = Math.max(ba.length, bb.length, 1);
  let diff = ba.length ^ bb.length;
  for (let i = 0; i < maxLen; i += 1) {
    const ca = i < ba.length ? ba[i] : 0;
    const cb = i < bb.length ? bb[i] : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

function hexToBytes(hex: string): Uint8Array | null {
  const clean = hex.trim().toLowerCase();
  if (!clean || clean.length % 2 !== 0 || !/^[0-9a-f]+$/.test(clean)) return null;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function base64ToBytes(b64: string): Uint8Array | null {
  try {
    const bin = atob(b64.trim());
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

async function importHmacKey(keyBytes: Uint8Array): Promise<CryptoKey> {
  const buf = new ArrayBuffer(keyBytes.byteLength);
  new Uint8Array(buf).set(keyBytes);
  return crypto.subtle.importKey('raw', buf, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

async function verifyDodoSignature(
  rawBody: string,
  sigHeader: string | null,
  secret: string | undefined,
  headers: Headers,
): Promise<{ valid: boolean; statusCode?: number; error?: string }> {
  if (!secret) {
    return {
      valid: false,
      statusCode: 500,
      error: 'Dodo webhook secret is not configured on Worker environment (fail closed).',
    };
  }
  if (!sigHeader) {
    return {
      valid: false,
      statusCode: 401,
      error: 'Missing webhook signature header',
    };
  }

  const trimmedSig = sigHeader.trim();
  const webhookId = headers.get('webhook-id')?.trim();
  const webhookTsRaw = headers.get('webhook-timestamp')?.trim();

  // Standard Webhooks format: "v1,<base64>" (space-separated candidates) with webhook-id & webhook-timestamp
  if (trimmedSig.includes('v1,') && !trimmedSig.includes('t=')) {
    const tsNum = webhookTsRaw ? parseInt(webhookTsRaw, 10) : NaN;
    if (!webhookId || !webhookTsRaw || isNaN(tsNum)) {
      return {
        valid: false,
        statusCode: 401,
        error: 'Missing webhook-id or webhook-timestamp header for Standard Webhooks verification',
      };
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (Math.abs(nowSec - tsNum) > 300) {
      return {
        valid: false,
        statusCode: 401,
        error: 'Webhook timestamp tolerance exceeded (replay protection)',
      };
    }

    const keyBytes =
      secret.startsWith('whsec_') && /^[A-Za-z0-9+/=]+$/.test(secret.slice(6))
        ? base64ToBytes(secret.slice(6)) ?? encoder.encode(secret)
        : encoder.encode(secret);
    const key = await importHmacKey(keyBytes);
    const signedBytes = encoder.encode(`${webhookId}.${webhookTsRaw}.${rawBody}`);
    const expectedSig = new Uint8Array(await crypto.subtle.sign('HMAC', key, signedBytes));

    for (const part of trimmedSig.split(/\s+/)) {
      if (!part.startsWith('v1,')) continue;
      const providedBytes = base64ToBytes(part.slice(3));
      if (providedBytes && timingSafeEqualBytes(providedBytes, expectedSig)) {
        return { valid: true };
      }
    }
    return { valid: false, statusCode: 401, error: 'Invalid Dodo Payments signature' };
  }

  // Stripe/Dodo "t=...,v1=..." or raw hex / "sha256=<hex>"
  let sigHex = trimmedSig;
  let timestamp: number | null = null;
  let timestampToken: string | null = null;

  if (trimmedSig.includes('v1=') && trimmedSig.includes('t=')) {
    for (const part of trimmedSig.split(',')) {
      const eqIdx = part.indexOf('=');
      if (eqIdx === -1) continue;
      const k = part.slice(0, eqIdx).trim();
      const v = part.slice(eqIdx + 1).trim();
      if (k === 't') {
        timestampToken = v;
        timestamp = parseInt(v, 10);
      }
      if (k === 'v1') sigHex = v;
    }
    if (timestamp !== null && !isNaN(timestamp)) {
      const nowSec = Math.floor(Date.now() / 1000);
      if (Math.abs(nowSec - timestamp) > 300) {
        return {
          valid: false,
          statusCode: 401,
          error: 'Webhook timestamp tolerance exceeded (replay protection)',
        };
      }
    }
  } else {
    sigHex = trimmedSig.replace(/^sha256=/, '').trim();
  }

  const sigBytes = hexToBytes(sigHex);
  if (!sigBytes) {
    return { valid: false, statusCode: 401, error: 'Invalid Dodo Payments signature' };
  }

  const key = await importHmacKey(encoder.encode(secret));
  const candidates = [rawBody];
  if (timestampToken) {
    candidates.push(`${timestampToken}.${rawBody}`);
  }

  for (const candidate of candidates) {
    const expected = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(candidate)));
    if (timingSafeEqualBytes(sigBytes, expected)) {
      return { valid: true };
    }
  }

  return { valid: false, statusCode: 401, error: 'Invalid Dodo Payments signature' };
}

async function readBodyWithCap(request: Request, maxBytes: number): Promise<string> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new BodyTooLargeError(maxBytes);
  }
  const raw = await request.text();
  if (encoder.encode(raw).byteLength > maxBytes) {
    throw new BodyTooLargeError(maxBytes);
  }
  return raw;
}

interface ParsedApiKey {
  key: string;
  roles: GatewayRole[];
}

function normalizeRoles(raw: unknown): GatewayRole[] {
  const arr = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const roles = new Set<GatewayRole>();
  for (const r of arr) {
    const lower = String(r).trim().toLowerCase();
    if (lower === 'admin' || lower === 'owner') roles.add('admin');
    else if (lower === 'security_auditor' || lower === 'auditor' || lower === 'secops') roles.add('security_auditor');
    else if (lower === 'developer' || lower === 'dev' || lower === 'submitter') roles.add('developer');
  }
  return roles.size > 0 ? Array.from(roles) : ['developer'];
}

function parseApiKeys(env: Env): ParsedApiKey[] {
  const keys: ParsedApiKey[] = [];
  if (env.MCPSHELF_ADMIN_KEY) {
    keys.push({ key: env.MCPSHELF_ADMIN_KEY, roles: ['admin'] });
  }
  if (env.MCPSHELF_API_KEYS) {
    try {
      const parsed = JSON.parse(env.MCPSHELF_API_KEYS);
      if (Array.isArray(parsed)) {
        for (const e of parsed) {
          if (e && typeof e.key === 'string') {
            keys.push({ key: e.key, roles: normalizeRoles(e.roles) });
          }
        }
        return keys;
      }
    } catch {
      for (const pair of env.MCPSHELF_API_KEYS.split(',')) {
        const trimmed = pair.trim();
        if (!trimmed) continue;
        const [k, role] = trimmed.split(':');
        if (k) keys.push({ key: k.trim(), roles: normalizeRoles(role || 'developer') });
      }
    }
  }
  return keys;
}

function authenticateRequest(
  request: Request,
  env: Env,
): { configured: boolean; authenticated: boolean; roles: GatewayRole[]; error?: string } {
  const keys = parseApiKeys(env);
  const required = env.MCPSHELF_API_AUTH_REQUIRED === 'true' || keys.length > 0;
  const authHeader = request.headers.get('authorization') || '';
  const bearer = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
  const xApiKey = (request.headers.get('x-api-key') || '').trim();
  const credential = bearer || xApiKey;

  if (!credential) {
    if (!required) {
      return { configured: false, authenticated: true, roles: ['admin', 'developer', 'security_auditor'] };
    }
    return {
      configured: true,
      authenticated: false,
      roles: [],
      error: 'Missing Authorization Bearer token or x-api-key',
    };
  }

  for (const entry of keys) {
    if (entry.key && timingSafeEqualText(credential, entry.key)) {
      return { configured: true, authenticated: true, roles: entry.roles };
    }
  }

  return { configured: true, authenticated: false, roles: [], error: 'Invalid API key or bearer token' };
}

async function verifyTurnstileToken(token: string, clientIp: string, env: Env): Promise<boolean> {
  if (!env.MCPSHELF_TURNSTILE_SECRET || !token) return false;
  const endpoint = env.TURNSTILE_VERIFY_URL || 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        secret: env.MCPSHELF_TURNSTILE_SECRET,
        response: token,
        remoteip: clientIp,
      }),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { success?: boolean };
    return data.success === true;
  } catch {
    return false;
  }
}

export function createWorkerHandler() {
  const memoryStore = new Map<string, string>();
  const rateBuckets = new Map<string, { count: number; resetAt: number }>();
  let d1Initialized = false;

  async function ensureD1Schema(db: WorkerD1Database): Promise<void> {
    if (d1Initialized) return;
    await db
      .prepare(
        'CREATE TABLE IF NOT EXISTS registry_state (state_key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)',
      )
      .run();
    d1Initialized = true;
  }

  async function getStateJson<T>(env: Env, kv: WorkerKVNamespace | undefined, key: string, fallback: T): Promise<T> {
    if (env.DB) {
      await ensureD1Schema(env.DB);
      const row = await env.DB.prepare('SELECT value_json FROM registry_state WHERE state_key = ? LIMIT 1')
        .bind(key)
        .first<{ value_json?: string }>();
      if (row?.value_json) {
        return JSON.parse(row.value_json) as T;
      }
    }
    if (kv) {
      const raw = await kv.get(key, 'text');
      if (raw) {
        return JSON.parse(raw) as T;
      }
    }
    const mem = memoryStore.get(key);
    if (mem) {
      return JSON.parse(mem) as T;
    }
    return fallback;
  }

  async function setStateJson<T>(env: Env, kv: WorkerKVNamespace | undefined, key: string, value: T): Promise<void> {
    const serialized = JSON.stringify(value);
    memoryStore.set(key, serialized);
    if (env.DB) {
      await ensureD1Schema(env.DB);
      await env.DB.prepare(
        'INSERT INTO registry_state (state_key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(state_key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at',
      )
        .bind(key, serialized, new Date().toISOString())
        .run();
    }
    if (kv) {
      await kv.put(key, serialized);
    }
  }

  async function checkRateLimit(
    request: Request,
    env: Env,
  ): Promise<{ allowed: boolean; limit: number; remaining: number; retryAfterSeconds: number }> {
    const maxRequests = Number(env.MCPSHELF_RATE_LIMIT_MAX || 120);
    const windowMs = Number(env.MCPSHELF_RATE_LIMIT_WINDOW_MS || 60_000);
    if (maxRequests <= 0) {
      return { allowed: true, limit: 0, remaining: 0, retryAfterSeconds: 0 };
    }
    const clientIp =
      request.headers.get('cf-connecting-ip') ||
      request.headers.get('x-forwarded-for')?.split(',')[0].trim() ||
      'local';
    const now = Date.now();
    const kvKey = `rl:${clientIp}`;
    let bucket = rateBuckets.get(clientIp);
    if (!bucket && env.RATE_LIMIT_KV) {
      const raw = await env.RATE_LIMIT_KV.get(kvKey, 'text');
      if (raw) {
        try {
          bucket = JSON.parse(raw) as { count: number; resetAt: number };
        } catch {
          bucket = undefined;
        }
      }
    }

    if (!bucket || bucket.resetAt <= now) {
      if (rateBuckets.size > 10_000) {
        for (const [k, v] of rateBuckets.entries()) {
          if (v.resetAt <= now) rateBuckets.delete(k);
        }
      }
      const fresh = { count: 1, resetAt: now + windowMs };
      rateBuckets.set(clientIp, fresh);
      if (env.RATE_LIMIT_KV) {
        await env.RATE_LIMIT_KV.put(kvKey, JSON.stringify(fresh), {
          expirationTtl: Math.max(60, Math.ceil(windowMs / 1000)),
        });
      }
      return {
        allowed: true,
        limit: maxRequests,
        remaining: Math.max(0, maxRequests - 1),
        retryAfterSeconds: Math.ceil(windowMs / 1000),
      };
    }

    bucket.count += 1;
    rateBuckets.set(clientIp, bucket);
    if (env.RATE_LIMIT_KV) {
      await env.RATE_LIMIT_KV.put(kvKey, JSON.stringify(bucket), {
        expirationTtl: Math.max(60, Math.ceil((bucket.resetAt - now) / 1000)),
      });
    }
    return {
      allowed: bucket.count <= maxRequests,
      limit: maxRequests,
      remaining: Math.max(0, maxRequests - bucket.count),
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
    };
  }

  return {
    async fetch(request: Request, env: Env = {}): Promise<Response> {
      const url = new URL(request.url);
      const pathname = url.pathname;
      const maxBodyBytes = Number(env.MCPSHELF_MAX_BODY_BYTES || 64 * 1024);

      if (pathname === '/.well-known/apple-developer-merchantid-domain-association' && request.method === 'GET') {
        return new Response(APPLE_PAY_DOMAIN_ASSOCIATION, {
          status: 200,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
          },
        });
      }

      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
            'Access-Control-Allow-Headers':
              'Content-Type, Authorization, x-api-key, x-csrf-token, cf-turnstile-response, x-request-id, traceparent',
          },
        });
      }

      const rl = await checkRateLimit(request, env);
      const rlHeaders: Record<string, string> =
        rl.limit > 0
          ? {
              'X-RateLimit-Limit': String(rl.limit),
              'X-RateLimit-Remaining': String(rl.remaining),
            }
          : {};

      if (!rl.allowed) {
        return jsonResponse(
          { success: false, error: 'Too many requests. Rate limit exceeded.' },
          429,
          { ...rlHeaders, 'Retry-After': String(rl.retryAfterSeconds) },
        );
      }

      const serversCatalog = catalogJson as Array<Record<string, any>>;
      const devToolsCatalog = devshelfToolsJson as Array<Record<string, any>>;

      // 1. Health & Registry Stats
      if ((pathname === '/api/v1/health' || pathname === '/healthz') && request.method === 'GET') {
        const stateBackend = env.DB
          ? 'cloudflare-d1'
          : env.SPONSORS_KV || env.SUBMISSIONS_KV || env.ANALYTICS_KV
            ? 'cloudflare-kv'
            : 'memory';
        return jsonResponse(
          {
            status: 'healthy',
            edgeColo: (request as any).cf?.colo || 'global',
            service: 'MCPShelf & DevShelf Edge REST Gateway',
            version: '1.3.0',
            stateBackend,
            platforms: ['mcpshelf', 'devshelf'],
            stats: {
              mcpServers: serversCatalog.length,
              devTools: devToolsCatalog.length,
            },
            endpoints: {
              mcpServers: 'GET /api/v1/servers',
              mcpServerDetail: 'GET /api/v1/servers/:id',
              devTools: 'GET /api/v1/tools',
              devToolDetail: 'GET /api/v1/tools/:id',
              sponsors: 'GET /api/v1/sponsors',
              boostCheckout: 'POST /api/v1/boosts/checkout',
              dodoWebhook: 'POST /api/v1/webhooks/dodo',
              analyticsEvent: 'POST /api/v1/analytics/event',
              analyticsSummary: 'GET /api/v1/analytics/summary',
              submit: 'POST /api/v1/submit',
              stackCardSvg: 'GET /api/v1/stack-card.svg?title=...&items=...',
            },
          },
          200,
          rlHeaders,
        );
      }

      // 1b. Dynamic Embeddable GitHub Stack Card SVG (GET /api/v1/stack-card.svg?title=...&items=...)
      if (pathname === '/api/v1/stack-card.svg' && request.method === 'GET') {
        const platformParam = (url.searchParams.get('platform') || 'mcpshelf').toLowerCase().trim();
        const brand = platformParam === 'devshelf' ? 'devshelf' : 'mcpshelf';
        const titleParam = (url.searchParams.get('title') || '').trim().slice(0, 60);
        const subtitleParam = (url.searchParams.get('subtitle') || '').trim().slice(0, 80);
        const itemsRaw = url.searchParams.get('items') || '';
        const rawTokens = itemsRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 12);
        const resolvedItems = rawTokens.map((entry) => {
          const lower = entry.toLowerCase();
          if (brand === 'devshelf') {
            const matchedTool = devToolsCatalog.find(
              (t) =>
                String(t.id || '').toLowerCase() === lower ||
                String(t.name || '').toLowerCase() === lower,
            );
            return matchedTool ? String(matchedTool.name) : entry.slice(0, 40);
          }
          const matchedServer = serversCatalog.find(
            (s) =>
              String(s.id || '').toLowerCase() === lower ||
              String(s.name || '').toLowerCase() === lower ||
              String(s.title || '').toLowerCase() === lower,
          );
          return matchedServer ? String(matchedServer.title || matchedServer.name || entry) : entry.slice(0, 40);
        });
        const svg = renderStackCardSvg({
          title: titleParam || (brand === 'devshelf' ? 'My DevShelf Stack' : 'My AI Agent MCP Stack'),
          items: resolvedItems,
          subtitle: subtitleParam || undefined,
          brand,
        });
        return new Response(svg, {
          status: 200,
          headers: {
            'Content-Type': 'image/svg+xml; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
            'X-Content-Type-Options': 'nosniff',
            'Access-Control-Allow-Origin': '*',
            ...rlHeaders,
          },
        });
      }

      // 2. Query MCP Servers
      if (pathname === '/api/v1/servers' && request.method === 'GET') {
        const q = url.searchParams.get('q') || '';
        const tokens = tokenizeQuery(q);
        const category = (url.searchParams.get('category') || '').toLowerCase().trim();
        const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 20));
        const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);

        let filtered = serversCatalog;
        if (category && category !== 'all') {
          filtered = filtered.filter((s) => String(s.category || '').toLowerCase() === category);
        }
        if (tokens.length > 0) {
          filtered = filtered.filter((s) =>
            matchesAllTokens(
              `${s.id || ''} ${s.name || ''} ${s.title || ''} ${s.description || ''} ${s.category || ''} ${s.author || ''} ${s.packageIdentifier || ''}`,
              tokens,
            ),
          );
        }

        const paginated = filtered.slice(offset, offset + limit);
        return jsonResponse(
          {
            total: filtered.length,
            offset,
            limit,
            count: paginated.length,
            servers: paginated,
          },
          200,
          rlHeaders,
        );
      }

      // 3. Get Single MCP Server by ID
      if (pathname.startsWith('/api/v1/servers/') && request.method === 'GET') {
        const id = decodeURIComponent(pathname.replace('/api/v1/servers/', '')).toLowerCase().trim();
        const target = serversCatalog.find(
          (s) => String(s.id || '').toLowerCase() === id || String(s.id || '').toLowerCase().endsWith(`/${id}`),
        );
        if (!target) {
          return jsonResponse({ error: `MCP server not found for identifier "${id}"` }, 404, rlHeaders);
        }
        return jsonResponse(target, 200, rlHeaders);
      }

      // 4. Query Dev Tools
      if (pathname === '/api/v1/tools' && request.method === 'GET') {
        const q = url.searchParams.get('q') || '';
        const tokens = tokenizeQuery(q);
        const category = (url.searchParams.get('category') || '').toLowerCase().trim();
        const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 20));
        const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);

        let filtered = devToolsCatalog;
        if (category && category !== 'all') {
          filtered = filtered.filter(
            (t) =>
              String(t.shelfCategory || '').toLowerCase() === category ||
              String(t.category || '').toLowerCase() === category,
          );
        }
        if (tokens.length > 0) {
          filtered = filtered.filter((t) =>
            matchesAllTokens(`${t.id || ''} ${t.name || ''} ${t.description || ''} ${t.language || ''}`, tokens),
          );
        }

        const paginated = filtered.slice(offset, offset + limit);
        return jsonResponse(
          {
            total: filtered.length,
            offset,
            limit,
            count: paginated.length,
            tools: paginated,
          },
          200,
          rlHeaders,
        );
      }

      // 5. Get Single Dev Tool by ID or Name
      if (pathname.startsWith('/api/v1/tools/') && request.method === 'GET') {
        const toolId = decodeURIComponent(pathname.replace('/api/v1/tools/', '')).toLowerCase().trim();
        const target = devToolsCatalog.find(
          (t) => String(t.id || '').toLowerCase() === toolId || String(t.name || '').toLowerCase() === toolId,
        );
        if (!target) {
          return jsonResponse({ error: `DevShelf tool not found for identifier "${toolId}"` }, 404, rlHeaders);
        }
        return jsonResponse(target, 200, rlHeaders);
      }

      // 6. Sponsors & Placement Boosts
      if ((pathname === '/api/v1/sponsors' || pathname === '/api/v1/boosts') && request.method === 'GET') {
        const sponsorsData = await getStateJson<SponsorsData>(
          env,
          env.SPONSORS_KV,
          'sponsors_data',
          sponsorsJson as unknown as SponsorsData,
        );
        // Phase 5: expired boosts never render, even if still in the ledger.
        const nowMs = Date.now();
        const activeBoosts = (sponsorsData.activeBoosts || []).filter((b) => isBoostActive(b, nowMs));
        return jsonResponse({ ...sponsorsData, activeBoosts }, 200, rlHeaders);
      }

      // 7. Create Dodo Boost Checkout Session (POST /api/v1/boosts/checkout)
      if (pathname === '/api/v1/boosts/checkout' && request.method === 'POST') {
        if (!isAllowedOrigin(request.headers.get('origin'), env)) {
          return jsonResponse({ success: false, error: 'Origin not allowed' }, 403, rlHeaders);
        }

        let rawBody: string;
        try {
          rawBody = await readBodyWithCap(request, maxBodyBytes);
        } catch (err) {
          if (err instanceof BodyTooLargeError) {
            return jsonResponse({ success: false, error: err.message }, 413, rlHeaders);
          }
          return jsonResponse({ success: false, error: 'Failed to read request body' }, 400, rlHeaders);
        }

        try {
          const payload = JSON.parse(rawBody || '{}') as Record<string, any>;
          const serverId = String(payload.serverId || payload.server_id || payload.metadata_serverId || '').trim();
          const rawTier = String(payload.tier || 'spotlight').toLowerCase().trim();
          const normalizedTier =
            rawTier === 'partner_annual' || rawTier === 'partner-annual' ? 'partner' : rawTier;
          const customerEmail = String(payload.email || payload.customerEmail || '').trim().toLowerCase();
          const requestedReturnUrl = payload.returnUrl
            ? sanitizeHttpUrl(payload.returnUrl)
            : `https://mcp.ritualdev.in/boost.html?success=true&server=${encodeURIComponent(serverId)}`;

          if (!serverId) {
            return jsonResponse(
              { success: false, error: 'serverId is required to initiate a boost checkout' },
              400,
              rlHeaders,
            );
          }
          if (serverId.length > 140) {
            return jsonResponse({ success: false, error: 'serverId must be 140 characters or fewer' }, 400, rlHeaders);
          }
          if (!['spotlight', 'hero', 'partner'].includes(normalizedTier)) {
            return jsonResponse(
              { success: false, error: 'tier must be one of: spotlight, hero, partner' },
              400,
              rlHeaders,
            );
          }
          if (customerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
            return jsonResponse({ success: false, error: 'Valid customer email is required' }, 400, rlHeaders);
          }
          if (payload.returnUrl && !requestedReturnUrl) {
            return jsonResponse({ success: false, error: 'returnUrl must be a valid http/https URL' }, 400, rlHeaders);
          }

          const tier = normalizedTier as BoostTier;
          const product = DODO_PRODUCTS[tier];
          const params = new URLSearchParams({
            quantity: '1',
            product_type: 'digital',
            shipping_required: 'false',
            'metadata.serverId': serverId,
            'metadata.tier': tier,
          });
          if (customerEmail) {
            params.set('email', customerEmail);
            params.set('customer_email', customerEmail);
          }
          params.set('return_url', requestedReturnUrl!);
          const checkoutUrl = `${product.url}?${params.toString()}`;

          return jsonResponse(
            {
              success: true,
              serverId,
              tier,
              productId: product.productId,
              priceUSD: product.priceUSD,
              checkoutUrl,
              message: `Checkout session generated for ${product.name} on server "${serverId}". Redirecting to Dodo Payments.`,
            },
            200,
            rlHeaders,
          );
        } catch (err: any) {
          return jsonResponse({ success: false, error: `Invalid JSON body: ${err.message}` }, 400, rlHeaders);
        }
      }

      // 8. Automated Dodo Webhook Endpoint (POST /api/v1/webhooks/dodo or /webhooks/dodo)
      if ((pathname === '/api/v1/webhooks/dodo' || pathname === '/webhooks/dodo') && request.method === 'POST') {
        let rawBody: string;
        try {
          rawBody = await readBodyWithCap(request, 256 * 1024);
        } catch (err) {
          if (err instanceof BodyTooLargeError) {
            return jsonResponse({ success: false, error: err.message }, 413, rlHeaders);
          }
          return jsonResponse({ success: false, error: 'Failed to read webhook body' }, 400, rlHeaders);
        }

        const sigHeader =
          request.headers.get('webhook-signature') ||
          request.headers.get('x-dodo-signature') ||
          request.headers.get('signature');

        const sigCheck = await verifyDodoSignature(rawBody, sigHeader, env.DODO_WEBHOOK_SECRET, request.headers);
        if (!sigCheck.valid) {
          return jsonResponse({ success: false, error: sigCheck.error }, sigCheck.statusCode || 401, rlHeaders);
        }

        let payload: Record<string, any>;
        try {
          payload = JSON.parse(rawBody);
        } catch (err: any) {
          return jsonResponse({ success: false, error: `Invalid JSON payload: ${err.message}` }, 400, rlHeaders);
        }

        const eventType = String(payload.type || payload.event_type || 'unknown');
        const data = (payload.data || {}) as Record<string, any>;
        const webhookIdHeader = request.headers.get('webhook-id')?.trim();
        const eventId = payload.id || payload.event_id || webhookIdHeader || data.payment_id || data.subscription_id;

        if (eventId) {
          const eventIdStr = String(eventId);
          const processedState = await getStateJson<{ events: string[] }>(
            env,
            env.SPONSORS_KV,
            'dodo_processed_events',
            { events: [] },
          );
          const alreadyInKv = env.SPONSORS_KV ? await env.SPONSORS_KV.get(`webhook_event:${eventIdStr}`, 'text') : null;
          if (alreadyInKv || processedState.events.includes(eventIdStr)) {
            return jsonResponse(
              {
                success: false,
                statusCode: 409,
                event: eventType,
                error: `Duplicate webhook event detected: ${eventIdStr} (replay rejected)`,
              },
              409,
              rlHeaders,
            );
          }
          const updatedEvents = [...processedState.events, eventIdStr].slice(-MAX_EVENT_CACHE);
          await setStateJson(env, env.SPONSORS_KV, 'dodo_processed_events', {
            events: updatedEvents,
            updatedAt: new Date().toISOString(),
          });
          if (env.SPONSORS_KV) {
            await env.SPONSORS_KV.put(`webhook_event:${eventIdStr}`, new Date().toISOString(), {
              expirationTtl: 60 * 60 * 24 * 30,
            });
          }
        }

        const meta = (data.metadata || {}) as Record<string, any>;
        const customerMeta = (data.customer?.metadata || {}) as Record<string, any>;
        const serverIdRaw =
          meta.serverId ||
          meta.server_id ||
          meta.metadata_serverId ||
          meta.id ||
          data.metadata_serverId ||
          customerMeta.serverId ||
          customerMeta.server_id ||
          customerMeta.metadata_serverId;
        const serverId = typeof serverIdRaw === 'string' ? serverIdRaw.trim() : '';

        if (!serverId) {
          // Phase 5: this event was recorded for replay protection above,
          // before metadata was validated. Undo that record so a redelivery
          // with corrected metadata can still fulfill instead of being
          // rejected as a replay.
          if (eventId && env.SPONSORS_KV) {
            await env.SPONSORS_KV.delete(`webhook_event:${String(eventId)}`);
            const processedState = await getStateJson<{ events: string[] }>(
              env,
              env.SPONSORS_KV,
              'dodo_processed_events',
              { events: [] },
            );
            await setStateJson(env, env.SPONSORS_KV, 'dodo_processed_events', {
              events: (processedState.events || []).filter((e) => e !== String(eventId)),
              updatedAt: new Date().toISOString(),
            });
          }
          return jsonResponse(
            {
              success: false,
              statusCode: 422,
              event: eventType,
              error: 'Missing required "serverId" in checkout metadata',
            },
            422,
            rlHeaders,
          );
        }

        const rawTier =
          meta.tier || meta.metadata_tier || data.metadata_tier || customerMeta.tier || customerMeta.metadata_tier;
        const tier = normalizeBoostTier(rawTier, typeof data.product_id === 'string' ? data.product_id : undefined);

        const sponsors = await getStateJson<SponsorsData>(
          env,
          env.SPONSORS_KV,
          'sponsors_data',
          structuredClone(sponsorsJson) as unknown as SponsorsData,
        );
        if (!Array.isArray(sponsors.activeBoosts)) {
          sponsors.activeBoosts = [];
        }

        if (
          eventType === 'payment.succeeded' ||
          eventType === 'subscription.active' ||
          eventType === 'subscription.renewed'
        ) {
          const durationMonths = meta.durationMonths ? Math.max(1, Number(meta.durationMonths)) : 1;
          const expiresAt = data.next_billing_date
            ? new Date(data.next_billing_date).toISOString()
            : new Date(Date.now() + durationMonths * 30 * 86_400_000).toISOString();
          const badge = String(meta.badge || DEFAULT_BADGES[tier]);
          const customCallout = String(
            meta.customCallout || meta.callout || `${badge} on MCPShelf Marketplace`,
          );
          // Phase 5: payment buys placement, not an audit. New boosts start
          // as 'pending-review'; 'audit-passed' is granted only after a real
          // review flips it (spotlight-trial.ts / maintainer edit).
          const verifiedStatus = 'pending-review';

          const existingIdx = sponsors.activeBoosts.findIndex(
            (b) => b.serverId.toLowerCase() === serverId.toLowerCase(),
          );
          if (existingIdx >= 0) {
            const existing = sponsors.activeBoosts[existingIdx];
            const maxExp = Math.max(Date.parse(existing.expiresAt) || 0, Date.parse(expiresAt) || 0);
            existing.expiresAt = new Date(maxExp).toISOString();
            existing.tier = tier;
            existing.badge = badge;
            existing.customCallout = customCallout;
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
              verifiedStatus,
            });
          }

          await setStateJson(env, env.SPONSORS_KV, 'sponsors_data', sponsors);
          if (env.SPONSORS_KV) {
            await env.SPONSORS_KV.put(
              `boost:${serverId}`,
              JSON.stringify({ serverId, tier, expiresAt, eventType, updatedAt: new Date().toISOString() }),
            );
          }

          return jsonResponse(
            {
              success: true,
              statusCode: 200,
              event: eventType,
              serverId,
              tier,
              expiresAt,
              message: `Successfully fulfilled ${tier} boost for server "${serverId}" until ${expiresAt}`,
            },
            200,
            rlHeaders,
          );
        }

        if (
          eventType === 'subscription.cancelled' ||
          eventType === 'subscription.expired' ||
          eventType === 'refund.succeeded' ||
          eventType === 'payment.refunded'
        ) {
          const beforeCount = sponsors.activeBoosts.length;
          sponsors.activeBoosts = sponsors.activeBoosts.filter(
            (b) => b.serverId.toLowerCase() !== serverId.toLowerCase(),
          );
          if (sponsors.activeBoosts.length !== beforeCount) {
            await setStateJson(env, env.SPONSORS_KV, 'sponsors_data', sponsors);
          }
          return jsonResponse(
            {
              success: true,
              statusCode: 200,
              event: eventType,
              serverId,
              message: `Boost deactivated for server "${serverId}" due to ${eventType}`,
            },
            200,
            rlHeaders,
          );
        }

        return jsonResponse(
          {
            success: true,
            statusCode: 200,
            event: eventType,
            message: `Event "${eventType}" acknowledged without state modification`,
          },
          200,
          rlHeaders,
        );
      }

      // 9. Analytics Telemetry (POST /api/v1/analytics/event & GET /api/v1/analytics/summary)
      if (pathname === '/api/v1/analytics/event' && request.method === 'POST') {
        if (!isAllowedOrigin(request.headers.get('origin'), env)) {
          return jsonResponse({ success: false, error: 'Origin not allowed' }, 403, rlHeaders);
        }

        let rawBody: string;
        try {
          rawBody = await readBodyWithCap(request, Math.min(maxBodyBytes, 4096));
        } catch (err) {
          if (err instanceof BodyTooLargeError) {
            return jsonResponse({ success: false, error: err.message }, 413, rlHeaders);
          }
          return jsonResponse({ success: false, error: 'Failed to read request body' }, 400, rlHeaders);
        }

        try {
          const payload = JSON.parse(rawBody || '{}') as Record<string, unknown>;
          const event = String(payload.event || '').trim() as
            | 'pageview'
            | 'outbound_click'
            | 'install_copy'
            | 'badge_copy'
            | 'claim_click';
          if (!ANALYTICS_EVENTS.has(event)) {
            return jsonResponse(
              {
                success: false,
                error: 'event must be one of: pageview, outbound_click, install_copy, badge_copy, claim_click',
              },
              400,
              rlHeaders,
            );
          }

          const serverId = sanitizeServerId(payload.serverId || payload.slug || payload.title);
          if (!serverId) {
            return jsonResponse({ success: false, error: 'serverId (or slug/title) is required' }, 400, rlHeaders);
          }

          const nowIso = new Date().toISOString();
          const ev = {
            event,
            serverId,
            title: payload.title ? String(payload.title).trim().slice(0, 140) : undefined,
            targetUrl: sanitizeHttpUrl(payload.targetUrl, true),
            sourcePath: payload.sourcePath ? String(payload.sourcePath).trim().slice(0, 200) : undefined,
            referrer: payload.referrer ? String(payload.referrer).trim().slice(0, 240) : undefined,
            timestamp: nowIso,
          };

          const analyticsKv = env.ANALYTICS_KV || env.SUBMISSIONS_KV;
          const state = await getStateJson<AnalyticsState>(env, analyticsKv, 'outbound_analytics', {
            servers: {},
            recentEvents: [],
            updatedAt: nowIso,
          });

          const existing = state.servers[serverId] || {
            serverId,
            title: ev.title || serverId,
            pageviews: 0,
            outboundClicks: 0,
            installCopies: 0,
            badgeCopies: 0,
            claimClicks: 0,
            badgeReferrals: 0,
            lastEventAt: nowIso,
          };

          if (ev.title && existing.title === existing.serverId) {
            existing.title = ev.title;
          }
          if (ev.event === 'pageview') {
            existing.pageviews += 1;
            if (isBadgeReferralSource(ev.referrer, ev.sourcePath)) {
              existing.badgeReferrals = (existing.badgeReferrals ?? 0) + 1;
            }
          } else if (ev.event === 'outbound_click') {
            existing.outboundClicks += 1;
          } else if (ev.event === 'install_copy') {
            existing.installCopies += 1;
          } else if (ev.event === 'badge_copy') {
            existing.badgeCopies = (existing.badgeCopies ?? 0) + 1;
          } else if (ev.event === 'claim_click') {
            existing.claimClicks = (existing.claimClicks ?? 0) + 1;
          }

          existing.lastEventAt = nowIso;
          state.servers[serverId] = existing;
          state.recentEvents.unshift(ev);
          if (state.recentEvents.length > 200) {
            state.recentEvents.length = 200;
          }
          state.updatedAt = nowIso;

          await setStateJson(env, analyticsKv, 'outbound_analytics', state);
          return jsonResponse({ success: true, record: existing }, 202, rlHeaders);
        } catch (err: any) {
          return jsonResponse({ success: false, error: `Invalid JSON payload: ${err.message}` }, 400, rlHeaders);
        }
      }

      if (pathname === '/api/v1/analytics/summary' && request.method === 'GET') {
        const auth = authenticateRequest(request, env);
        if (!auth.authenticated) {
          return jsonResponse({ success: false, error: auth.error || 'Unauthorized' }, 401, rlHeaders);
        }
        if (!auth.roles.some((r) => r === 'admin' || r === 'security_auditor' || r === 'developer')) {
          return jsonResponse({ success: false, error: 'Forbidden' }, 403, rlHeaders);
        }

        const analyticsKv = env.ANALYTICS_KV || env.SUBMISSIONS_KV;
        const state = await getStateJson<AnalyticsState>(env, analyticsKv, 'outbound_analytics', {
          servers: {},
          recentEvents: [],
          updatedAt: new Date().toISOString(),
        });

        const serverIdFilter = url.searchParams.get('serverId') || url.searchParams.get('slug') || '';
        let servers = Object.values(state.servers);
        if (serverIdFilter) {
          const clean = sanitizeServerId(serverIdFilter);
          servers = servers.filter((s) => s.serverId === clean);
        }
        servers.sort((a, b) => b.outboundClicks + b.installCopies - (a.outboundClicks + a.installCopies));

        const totals = servers.reduce(
          (acc, s) => {
            acc.pageviews += s.pageviews;
            acc.outboundClicks += s.outboundClicks;
            acc.installCopies += s.installCopies;
            acc.badgeCopies += s.badgeCopies ?? 0;
            acc.claimClicks += s.claimClicks ?? 0;
            acc.badgeReferrals += s.badgeReferrals ?? 0;
            return acc;
          },
          {
            pageviews: 0,
            outboundClicks: 0,
            installCopies: 0,
            badgeCopies: 0,
            claimClicks: 0,
            badgeReferrals: 0,
            trackedServers: servers.length,
          },
        );

        return jsonResponse({ success: true, totals, servers, updatedAt: state.updatedAt }, 200, rlHeaders);
      }

      if (pathname === '/api/v1/analytics/outreach' && request.method === 'GET') {
        const auth = authenticateRequest(request, env);
        if (!auth.authenticated) {
          return jsonResponse({ success: false, error: auth.error || 'Unauthorized' }, 401, rlHeaders);
        }
        if (!auth.roles.some((r) => r === 'admin' || r === 'security_auditor')) {
          return jsonResponse({ success: false, error: 'Forbidden' }, 403, rlHeaders);
        }

        const serverIdFilter = url.searchParams.get('serverId') || url.searchParams.get('slug') || '';
        const cleanId = sanitizeServerId(serverIdFilter);
        if (!cleanId) {
          return jsonResponse({ success: false, error: 'serverId query parameter is required' }, 400, rlHeaders);
        }

        const analyticsKv = env.ANALYTICS_KV || env.SUBMISSIONS_KV;
        const state = await getStateJson<AnalyticsState>(env, analyticsKv, 'outbound_analytics', {
          servers: {},
          recentEvents: [],
          updatedAt: new Date().toISOString(),
        });
        const metrics = state.servers[cleanId] || null;
        const label = url.searchParams.get('title') || metrics?.title || cleanId;
        const outboundClicks = metrics?.outboundClicks ?? 0;
        const installCopies = metrics?.installCopies ?? 0;
        const pageviews = metrics?.pageviews ?? 0;
        const badgeReferrals = metrics?.badgeReferrals ?? 0;

        const qSpotlight = new URLSearchParams({
          quantity: '1',
          product_type: 'digital',
          shipping_required: 'false',
          'metadata.serverId': cleanId,
          'metadata.tier': 'spotlight',
          return_url: `https://mcp.ritualdev.in/boost.html?success=true&server=${encodeURIComponent(cleanId)}`,
        });
        const qPartner = new URLSearchParams({
          quantity: '1',
          product_type: 'digital',
          shipping_required: 'false',
          'metadata.serverId': cleanId,
          'metadata.tier': 'partner',
          return_url: `https://mcp.ritualdev.in/boost.html?success=true&server=${encodeURIComponent(cleanId)}`,
        });
        const spotlightCheckoutUrl = `https://checkout.dodopayments.com/buy/pdt_0NpjONLXnMYR9e2SUlYJt?${qSpotlight.toString()}`;
        const partnerAnnualCheckoutUrl = `https://checkout.dodopayments.com/buy/pdt_0NrFSmrXT8zU2u5BKGJ7y?${qPartner.toString()}`;

        return jsonResponse(
          {
            success: true,
            metrics,
            outreach: {
              subject: `${label} on MCPShelf: ${outboundClicks} clicks & ${installCopies} installs`,
              message: `Your MCPShelf listing for **${label}** drove **${outboundClicks} clicks** / **${installCopies} installs** (${pageviews} views, ${badgeReferrals} README badge referrals) during your 14-day Free Spotlight.\n\nWant to lock in the **Spotlight ($19/mo)** or **Verified Partner ($99/yr)** slot?\n- Category Spotlight ($19/mo): ${spotlightCheckoutUrl}\n- Verified Partner ($99/yr): ${partnerAnnualCheckoutUrl}`,
              spotlightCheckoutUrl,
              partnerAnnualCheckoutUrl,
            },
          },
          200,
          rlHeaders,
        );
      }

      // 10. Submissions Read (Admin / Security Auditor)
      if (pathname === '/api/v1/submissions' && request.method === 'GET') {
        const auth = authenticateRequest(request, env);
        if (!auth.authenticated) {
          return jsonResponse({ success: false, error: auth.error || 'Unauthorized' }, 401, rlHeaders);
        }
        if (!auth.roles.some((r) => r === 'admin' || r === 'security_auditor')) {
          return jsonResponse(
            { success: false, error: 'Forbidden: requires role in [admin, security_auditor]' },
            403,
            rlHeaders,
          );
        }
        const existing = await getStateJson<any[]>(env, env.SUBMISSIONS_KV, 'submissions', []);
        return jsonResponse({ count: existing.length, submissions: existing }, 200, rlHeaders);
      }

      // 11. Hardened Unified Submissions (POST /api/v1/submit)
      const isSubmit =
        (pathname === '/api/v1/submit' ||
          pathname === '/api/v1/mcpshelf/submit' ||
          pathname === '/api/v1/devshelf/submit') &&
        request.method === 'POST';

      if (isSubmit) {
        if (!isAllowedOrigin(request.headers.get('origin'), env)) {
          return jsonResponse({ success: false, error: 'Origin not allowed (CSRF protection)' }, 403, rlHeaders);
        }

        let rawBody: string;
        try {
          rawBody = await readBodyWithCap(request, maxBodyBytes);
        } catch (err) {
          if (err instanceof BodyTooLargeError) {
            return jsonResponse({ success: false, error: err.message }, 413, rlHeaders);
          }
          return jsonResponse({ success: false, error: 'Failed to read request body' }, 400, rlHeaders);
        }

        let body: Record<string, any>;
        try {
          body = JSON.parse(rawBody || '{}');
        } catch (err: any) {
          return jsonResponse({ success: false, error: `Invalid JSON body: ${err.message}` }, 400, rlHeaders);
        }

        const auth = authenticateRequest(request, env);
        const turnstileToken =
          request.headers.get('cf-turnstile-response') ||
          (typeof body.turnstileToken === 'string' ? body.turnstileToken : '');
        const clientIp =
          request.headers.get('cf-connecting-ip') ||
          request.headers.get('x-forwarded-for')?.split(',')[0].trim() ||
          'local';

        if (env.MCPSHELF_TURNSTILE_SECRET && !auth.configured) {
          const turnstileOk = await verifyTurnstileToken(turnstileToken, clientIp, env);
          if (!turnstileOk) {
            return jsonResponse(
              { success: false, error: 'Valid Turnstile verification token is required' },
              403,
              rlHeaders,
            );
          }
        } else if (auth.configured) {
          if (!auth.authenticated) {
            const turnstileOk = env.MCPSHELF_TURNSTILE_SECRET
              ? await verifyTurnstileToken(turnstileToken, clientIp, env)
              : false;
            if (!turnstileOk) {
              return jsonResponse({ success: false, error: auth.error || 'Unauthorized' }, 401, rlHeaders);
            }
          } else if (!auth.roles.some((r) => r === 'admin' || r === 'developer')) {
            return jsonResponse(
              { success: false, error: 'Forbidden: requires role in [admin, developer]' },
              403,
              rlHeaders,
            );
          }
        }

        let target = body.target;
        if (pathname === '/api/v1/mcpshelf/submit') target = 'mcpshelf';
        if (pathname === '/api/v1/devshelf/submit') target = 'devshelf';

        if (!target || !['mcpshelf', 'devshelf'].includes(target)) {
          return jsonResponse(
            { success: false, error: 'target must be either "mcpshelf" or "devshelf"' },
            400,
            rlHeaders,
          );
        }

        const item = body.item;
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          return jsonResponse({ success: false, error: 'item object is required' }, 400, rlHeaders);
        }

        const itemName = typeof item.name === 'string' ? item.name.trim() : '';
        const itemDescription = typeof item.description === 'string' ? item.description.trim() : '';
        if (!itemName || !itemDescription) {
          return jsonResponse(
            { success: false, error: 'item.name and item.description are required' },
            400,
            rlHeaders,
          );
        }
        if (itemName.length > 140 || itemDescription.length > 2000) {
          return jsonResponse(
            { success: false, error: 'item.name (<=140) or item.description (<=2000) exceeds maximum length' },
            400,
            rlHeaders,
          );
        }
        if (item.repositoryUrl && !sanitizeHttpUrl(item.repositoryUrl)) {
          return jsonResponse(
            { success: false, error: 'item.repositoryUrl must be a valid http/https URL' },
            400,
            rlHeaders,
          );
        }
        if (item.websiteUrl && !sanitizeHttpUrl(item.websiteUrl)) {
          return jsonResponse(
            { success: false, error: 'item.websiteUrl must be a valid http/https URL' },
            400,
            rlHeaders,
          );
        }
        if (item.transportType && !['stdio', 'sse', 'http'].includes(String(item.transportType))) {
          return jsonResponse(
            { success: false, error: 'item.transportType must be one of: stdio, sse, http' },
            400,
            rlHeaders,
          );
        }

        let trustScore = 9.0;
        if (target === 'mcpshelf') {
          if (!item.category) item.category = 'developer-tools';
          trustScore = calculateTrustScore({
            name: itemName,
            title: typeof item.title === 'string' ? item.title.trim() : undefined,
            description: itemDescription,
            repositoryUrl: item.repositoryUrl,
            websiteUrl: item.websiteUrl,
            packageIdentifier: typeof item.packageIdentifier === 'string' ? item.packageIdentifier.trim() : undefined,
            hasPackages: Boolean(item.packageIdentifier),
            transportType: item.transportType || 'stdio',
          }).score;
        } else if (!item.websiteUrl && !item.repositoryUrl) {
          return jsonResponse(
            { success: false, error: 'DevShelf requires websiteUrl or repositoryUrl' },
            400,
            rlHeaders,
          );
        }

        const submissionId = `sub_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
        const record = {
          id: submissionId,
          target,
          submittedAt: new Date().toISOString(),
          status: 'queued',
          trustScore,
          item: {
            ...item,
            name: itemName,
            description: itemDescription,
          },
        };

        const existing = await getStateJson<any[]>(env, env.SUBMISSIONS_KV, 'submissions', []);
        existing.push(record);
        await setStateJson(env, env.SUBMISSIONS_KV, 'submissions', existing);
        if (env.SUBMISSIONS_KV) {
          await env.SUBMISSIONS_KV.put(submissionId, JSON.stringify(record));
        }

        return jsonResponse(
          {
            success: true,
            submissionId,
            target,
            status: 'queued',
            trustScore,
            message: `Successfully validated and queued for ${target}. It will be included in the registry upon automated CI verification.`,
          },
          201,
          rlHeaders,
        );
      }

      return jsonResponse(
        {
          error: 'Route not found',
          validRoutes: [
            'GET /api/v1/health',
            'GET /api/v1/servers',
            'GET /api/v1/servers/:id',
            'GET /api/v1/tools',
            'GET /api/v1/tools/:id',
            'GET /api/v1/sponsors',
            'POST /api/v1/boosts/checkout',
            'POST /api/v1/webhooks/dodo',
            'POST /api/v1/analytics/event',
            'GET /api/v1/analytics/summary',
            'GET /api/v1/analytics/outreach',
            'GET /api/v1/stack-card.svg',
            'POST /api/v1/submit',
          ],
        },
        404,
        rlHeaders,
      );
    },
  };
}

const workerHandler = createWorkerHandler();

export default {
  async fetch(request: Request, env: Env = {}): Promise<Response> {
    const response = await workerHandler.fetch(request, env);
    return withSecurityHeaders(response);
  },
};
