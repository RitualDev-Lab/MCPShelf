import * as crypto from 'node:crypto';
import type * as http from 'node:http';

export type GatewayRole = 'admin' | 'security_auditor' | 'developer';

export interface ApiKeyEntry {
  key: string;
  roles: GatewayRole[];
  orgId?: string;
}

export interface AuthResult {
  authenticated: boolean;
  roles: GatewayRole[];
  orgId?: string;
  subject?: string;
  error?: string;
}

export class BodyTooLargeError extends Error {
  public readonly statusCode = 413;
  constructor(maxBytes: number) {
    super(`Request body exceeds limit of ${maxBytes} bytes`);
    this.name = 'BodyTooLargeError';
  }
}

export function normalizeRoles(raw: unknown): GatewayRole[] {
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

export class ApiGatewayAuthenticator {
  public readonly requireAuth: boolean;
  private readonly keys: ApiKeyEntry[];
  private readonly hmacSecret?: string;

  constructor(options: {
    requireAuth?: boolean;
    apiKeys?: ApiKeyEntry[];
    hmacSecret?: string;
  } = {}) {
    const parsedEnvKeys = ApiGatewayAuthenticator.parseEnvKeys();
    const merged = [...(options.apiKeys || []), ...parsedEnvKeys];
    if (process.env.MCPSHELF_ADMIN_KEY) {
      merged.push({ key: process.env.MCPSHELF_ADMIN_KEY, roles: ['admin'] });
    }
    this.keys = merged;
    this.hmacSecret = options.hmacSecret || process.env.MCPSHELF_JWT_SECRET;
    this.requireAuth =
      options.requireAuth ??
      (process.env.MCPSHELF_API_AUTH_REQUIRED === 'true' ||
        process.env.NODE_ENV === 'production' ||
        this.keys.length > 0);
  }

  private static parseEnvKeys(): ApiKeyEntry[] {
    const raw = process.env.MCPSHELF_API_KEYS;
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed
          .filter((e) => e && typeof e.key === 'string')
          .map((e) => ({ key: e.key, roles: normalizeRoles(e.roles), orgId: e.orgId }));
      }
    } catch {
      // Fallback: key:role,key2:role2
      return raw
        .split(',')
        .map((pair) => pair.trim())
        .filter(Boolean)
        .map((pair) => {
          const [key, role] = pair.split(':');
          return { key: key.trim(), roles: normalizeRoles(role || 'developer') };
        });
    }
    return [];
  }

  private static readonly COMPARE_SALT = crypto.randomBytes(16);

  private static timingSafeEquals(a: string, b: string): boolean {
    const da = crypto.scryptSync(a, ApiGatewayAuthenticator.COMPARE_SALT, 32);
    const db = crypto.scryptSync(b, ApiGatewayAuthenticator.COMPARE_SALT, 32);
    return crypto.timingSafeEqual(da, db);
  }

  public authenticate(req: http.IncomingMessage): AuthResult {
    const authHeader = req.headers.authorization;
    const xApiKey = req.headers['x-api-key'];
    const bearerJwt =
      typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')
        ? authHeader.slice(7).trim()
        : '';
    const rawCredential = bearerJwt || (typeof xApiKey === 'string' && xApiKey.trim() ? xApiKey.trim() : '');

    if (!rawCredential) {
      if (!this.requireAuth) {
        return { authenticated: true, roles: ['developer', 'admin', 'security_auditor'] };
      }
      return { authenticated: false, roles: [], error: 'Missing Authorization Bearer token or x-api-key' };
    }

    for (const entry of this.keys) {
      if (entry.key && ApiGatewayAuthenticator.timingSafeEquals(rawCredential, entry.key)) {
        return {
          authenticated: true,
          roles: entry.roles,
          orgId: entry.orgId,
          subject: 'api-key',
        };
      }
    }

    if (this.hmacSecret && bearerJwt && bearerJwt.split('.').length === 3) {
      const [hdrB64, payB64, sigB64] = bearerJwt.split('.');
      try {
        const hdr = JSON.parse(Buffer.from(hdrB64, 'base64url').toString('utf-8')) as { alg?: string };
        if (hdr.alg === 'HS256') {
          const expected = crypto.createHmac('sha256', this.hmacSecret).update(`${hdrB64}.${payB64}`).digest();
          const provided = Buffer.from(sigB64, 'base64url');
          if (provided.length === expected.length && crypto.timingSafeEqual(provided, expected)) {
            const claims = JSON.parse(Buffer.from(payB64, 'base64url').toString('utf-8')) as {
              exp?: number;
              sub?: string;
              orgId?: string;
              roles?: unknown;
            };
            const nowSec = Math.floor(Date.now() / 1000);
            if (typeof claims.exp === 'number' && claims.exp > nowSec) {
              return {
                authenticated: true,
                roles: normalizeRoles(claims.roles),
                orgId: claims.orgId,
                subject: claims.sub,
              };
            }
            return { authenticated: false, roles: [], error: 'Bearer token has expired' };
          }
        }
      } catch {
        // Invalid token falls through to fail-closed error
      }
    }

    return { authenticated: false, roles: [], error: 'Invalid API key or bearer token' };
  }
}

export class SlidingRateLimiter {
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();

  constructor(options: { maxRequests?: number; windowMs?: number } = {}) {
    this.maxRequests = options.maxRequests ?? Number(process.env.MCPSHELF_RATE_LIMIT_MAX || 120);
    this.windowMs = options.windowMs ?? Number(process.env.MCPSHELF_RATE_LIMIT_WINDOW_MS || 60_000);
  }

  public check(clientKey: string): {
    allowed: boolean;
    limit: number;
    remaining: number;
    retryAfterSeconds: number;
  } {
    const now = Date.now();
    const existing = this.buckets.get(clientKey);
    if (!existing || existing.resetAt <= now) {
      if (this.buckets.size > 10_000) {
        for (const [k, v] of this.buckets.entries()) {
          if (v.resetAt <= now) this.buckets.delete(k);
        }
      }
      this.buckets.set(clientKey, { count: 1, resetAt: now + this.windowMs });
      return {
        allowed: true,
        limit: this.maxRequests,
        remaining: Math.max(0, this.maxRequests - 1),
        retryAfterSeconds: Math.ceil(this.windowMs / 1000),
      };
    }

    existing.count += 1;
    const remaining = Math.max(0, this.maxRequests - existing.count);
    const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
    return {
      allowed: existing.count <= this.maxRequests,
      limit: this.maxRequests,
      remaining,
      retryAfterSeconds,
    };
  }
}

export function readRequestBodyWithCap(
  req: http.IncomingMessage,
  maxBytes = 64 * 1024
): Promise<string> {
  return new Promise((resolve, reject) => {
    const declaredLen = Number(req.headers['content-length']);
    if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
      req.resume();
      reject(new BodyTooLargeError(maxBytes));
      return;
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf-8');
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        settled = true;
        req.destroy();
        reject(new BodyTooLargeError(maxBytes));
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf-8'));
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}
