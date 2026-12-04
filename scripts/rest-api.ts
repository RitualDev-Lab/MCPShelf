/**
 * Unified REST API Gateway for MCPShelf & DevShelf
 *
 * Exposes full REST API endpoints for:
 * - Discovering 419+ MCP Servers (MCPShelf)
 * - Discovering 577+ Open-Source Developer Tools (DevShelf)
 * - Programmatic Developer Submissions for both platforms
 */

import * as http from 'node:http';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ApiGatewayAuthenticator,
  type ApiKeyEntry,
  BodyTooLargeError,
  type GatewayRole,
  SlidingRateLimiter,
  readRequestBodyWithCap,
} from './api-security.js';
import { DodoWebhookProcessor, SPONSORS_FILE, DODO_PRODUCTS, type BoostTier } from './dodo-webhook.js';
import { type RegistryStateStore, createConfiguredRegistryStateStore } from './state-store.js';
import {
  OtlpHttpExporter,
  PrometheusMetrics,
  extractOrCreateRequestId,
} from './observability.js';
import { calculateTrustScore } from './trust-score.js';
import { getMcpAnalyticsSummary, recordMcpAnalyticsEvent } from './analytics.js';
import { buildMcpFounderOutreach } from './spotlight-trial.js';
import { loadMergedCatalog } from './community-dropins.js';

export interface ApiGatewayOptions {
  stateStore?: RegistryStateStore;
  requireAuth?: boolean;
  apiKeys?: ApiKeyEntry[];
  hmacSecret?: string;
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
  maxBodyBytes?: number;
  maxWebhookBodyBytes?: number;
  otelTracesEndpoint?: string;
  dependencyChecks?: Array<{ name: string; check: () => Promise<boolean> }>;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 4000;

// Data Paths
const MCPSHELF_CATALOG = path.resolve(__dirname, '..', 'data', 'catalog.json');
const DEVSHELF_TOOLS = path.resolve(__dirname, '..', 'data', 'devshelf-tools.json');
const SUBMISSIONS_FILE = path.resolve(__dirname, '..', 'data', 'submissions.json');
const SUBSCRIBERS_FILE = path.resolve(__dirname, '..', 'data', 'subscribers.json');
const FEED_JSON_FILE = path.resolve(__dirname, '..', 'site', 'feed.json');

export interface ServerRecord {
  id: string;
  name?: string;
  title: string;
  description: string;
  category: string;
  repositoryUrl?: string;
  websiteUrl?: string;
  trustScore: number;
  securityRating?: string;
  estimatedInstalls?: number;
  installSnippets?: {
    claude?: any;
    cursor?: any;
    windsurf?: any;
    terminal?: string;
  };
}

export interface DevToolRecord {
  id: string;
  name: string;
  repo?: string;
  url?: string;
  category: string;
  shelfCategory?: string;
  description: string;
  language?: string;
  license?: string;
  featured?: boolean;
  statusTags?: string[];
}

export interface SubmissionPayload {
  target: 'mcpshelf' | 'devshelf';
  apiKey?: string;
  item: {
    name: string;
    title?: string;
    description: string;
    repositoryUrl?: string;
    websiteUrl?: string;
    category?: string;
    packageIdentifier?: string;
    transportType?: 'stdio' | 'sse' | 'http';
    envVars?: Array<{ name: string; description?: string }>;
    license?: string;
  };
}

export function loadMcpCatalog(): ServerRecord[] {
  try {
    if (fs.existsSync(MCPSHELF_CATALOG)) {
      return loadMergedCatalog<ServerRecord>(path.dirname(MCPSHELF_CATALOG));
    }
  } catch (err) {}
  return [];
}

export function loadDevShelfTools(): DevToolRecord[] {
  try {
    if (fs.existsSync(DEVSHELF_TOOLS)) {
      return JSON.parse(fs.readFileSync(DEVSHELF_TOOLS, 'utf-8'));
    }
  } catch (err) {}
  return [];
}

export function validateSubmission(payload: SubmissionPayload): { valid: boolean; error?: string; trustScore?: number } {
  if (!payload.target || !['mcpshelf', 'devshelf'].includes(payload.target)) {
    return { valid: false, error: 'target must be either "mcpshelf" or "devshelf"' };
  }

  const item = payload.item;
  if (!item || !item.name || !item.description) {
    return { valid: false, error: 'item.name and item.description are required' };
  }

  if (payload.target === 'mcpshelf') {
    if (!item.category) item.category = 'developer-tools';
    const { score } = calculateTrustScore({
      name: item.name,
      title: item.title,
      description: item.description,
      repositoryUrl: item.repositoryUrl,
      websiteUrl: item.websiteUrl,
      packageIdentifier: item.packageIdentifier,
      hasPackages: Boolean(item.packageIdentifier),
      transportType: item.transportType || 'stdio',
    });
    return { valid: true, trustScore: score };
  }

  if (payload.target === 'devshelf') {
    if (!item.websiteUrl && !item.repositoryUrl) {
      return { valid: false, error: 'DevShelf requires websiteUrl or repositoryUrl' };
    }
    return { valid: true, trustScore: 9.0 };
  }

  return { valid: false, error: 'Unknown validation state' };
}

export function createApiServer(options: ApiGatewayOptions = {}) {
  const mcpCatalog = loadMcpCatalog();
  const devTools = loadDevShelfTools();
  const stateStore =
    options.stateStore ??
    createConfiguredRegistryStateStore({
      seedPaths: {
        sponsors: SPONSORS_FILE,
        submissions: SUBMISSIONS_FILE,
        subscribers: SUBSCRIBERS_FILE,
      },
    });
  const dodoProcessor = new DodoWebhookProcessor({ stateStore });
  const authenticator = new ApiGatewayAuthenticator({
    requireAuth: options.requireAuth,
    apiKeys: options.apiKeys,
    hmacSecret: options.hmacSecret,
  });
  const rateLimiter = new SlidingRateLimiter({
    maxRequests: options.rateLimitMax,
    windowMs: options.rateLimitWindowMs,
  });
  const maxBodyBytes = options.maxBodyBytes ?? Number(process.env.MCPSHELF_MAX_BODY_BYTES || 64 * 1024);
  const maxWebhookBodyBytes = options.maxWebhookBodyBytes ?? 256 * 1024;
  const metrics = new PrometheusMetrics();
  const otlp = new OtlpHttpExporter({
    serviceName: 'mcpshelf-gateway',
    tracesEndpoint: options.otelTracesEndpoint,
  });

  const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;
    const query = parsedUrl.searchParams;
    const requestId = extractOrCreateRequestId(req);
    const span = otlp.startSpan(`${req.method || 'GET'} ${pathname}`, req.headers.traceparent);
    span.setAttribute('http.method', req.method || 'GET');
    span.setAttribute('http.target', pathname);
    span.setAttribute('request.id', requestId);

    res.setHeader('X-Request-Id', requestId);
    res.setHeader('traceparent', span.traceparent);
    res.once('finish', () => {
      metrics.inc('mcpshelf_http_requests_total', {
        method: req.method || 'GET',
        path: pathname,
        status: String(res.statusCode || 200),
      });
      span.setAttribute('http.status_code', res.statusCode || 200);
      void span.end(res.statusCode >= 500 ? 2 : 1);
    });

    // CORS headers
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-api-key, x-request-id, traceparent');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // Helper JSON response
    const sendJson = (statusCode: number, data: any) => {
      res.writeHead(statusCode, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data, null, 2));
    };

    // Sliding-window rate limit check (skipped only if explicitly unlimited via <= 0)
    if (options.rateLimitMax === undefined || options.rateLimitMax > 0) {
      const clientIp =
        (typeof req.headers['x-forwarded-for'] === 'string' && req.headers['x-forwarded-for'].split(',')[0].trim()) ||
        req.socket.remoteAddress ||
        'local';
      const rl = rateLimiter.check(clientIp);
      res.setHeader('X-RateLimit-Limit', String(rl.limit));
      res.setHeader('X-RateLimit-Remaining', String(rl.remaining));
      if (!rl.allowed) {
        res.setHeader('Retry-After', String(rl.retryAfterSeconds));
        return sendJson(429, { success: false, error: 'Too many requests. Rate limit exceeded.' });
      }
    }

    const requireAuthorizedRole = (allowed: GatewayRole[]): boolean => {
      const auth = authenticator.authenticate(req);
      if (!auth.authenticated) {
        sendJson(401, { success: false, error: auth.error || 'Unauthorized' });
        return false;
      }
      if (!auth.roles.some((r) => allowed.includes(r))) {
        sendJson(403, {
          success: false,
          error: `Forbidden: requires role in [${allowed.join(', ')}]`,
        });
        return false;
      }
      return true;
    };

    const readSafeBody = async (cap = maxBodyBytes): Promise<string | null> => {
      try {
        return await readRequestBodyWithCap(req, cap);
      } catch (err) {
        if (err instanceof BodyTooLargeError) {
          sendJson(413, { success: false, error: err.message });
          return null;
        }
        sendJson(400, { success: false, error: 'Failed to read request body' });
        return null;
      }
    };

    // 1. Health check, readiness probe & Prometheus metrics
    if ((pathname === '/api/v1/health' || pathname === '/healthz') && req.method === 'GET') {
      return sendJson(200, {
        status: 'healthy',
        service: 'MCPShelf & DevShelf Unified REST Gateway',
        version: '1.0.0',
        requestId,
        stateBackend: stateStore.backend,
        authRequired: authenticator.requireAuth,
        platforms: ['mcpshelf', 'devshelf'],
        stats: {
          mcpServers: mcpCatalog.length,
          devTools: devTools.length,
          categories: ['security', 'databases', 'developer-tools', 'monetization', 'ai-agents', 'cloud-infra', 'productivity', 'web-automation']
        },
        endpoints: {
          mcpServers: 'GET /api/v1/servers',
          mcpServerDetail: 'GET /api/v1/servers/:id',
          devTools: 'GET /api/v1/tools',
          devToolDetail: 'GET /api/v1/tools/:id',
          sponsors: 'GET /api/v1/sponsors',
          boostCheckout: 'POST /api/v1/boosts/checkout',
          dodoWebhook: 'POST /api/v1/webhooks/dodo',
          digest: 'GET /api/v1/digest',
          subscribe: 'POST /api/v1/subscribe',
          submitUnified: 'POST /api/v1/submit',
          submitMcp: 'POST /api/v1/mcpshelf/submit',
          submitDevTool: 'POST /api/v1/devshelf/submit'
        }
      });
    }

    if (pathname === '/readyz' && req.method === 'GET') {
      const dependencies: Record<string, boolean> = {};
      let ready = mcpCatalog.length >= 0;
      try {
        await stateStore.getJson('sponsors', []);
        dependencies.stateStore = true;
      } catch {
        dependencies.stateStore = false;
        ready = false;
      }
      for (const dep of options.dependencyChecks || []) {
        try {
          dependencies[dep.name] = await dep.check();
        } catch {
          dependencies[dep.name] = false;
        }
        if (!dependencies[dep.name]) ready = false;
      }
      return sendJson(ready ? 200 : 503, {
        status: ready ? 'ready' : 'not_ready',
        service: 'mcpshelf-gateway',
        requestId,
        dependencies,
      });
    }

    if (pathname === '/metrics' && req.method === 'GET') {
      metrics.inc('mcpshelf_metrics_scrapes_total');
      res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' });
      res.end(metrics.toPrometheus());
      return;
    }

    // 2. Query MCP Servers (MCPShelf)
    if (pathname === '/api/v1/servers' && req.method === 'GET') {
      const q = (query.get('q') || '').toLowerCase().trim();
      const category = (query.get('category') || '').toLowerCase().trim();
      const limit = Math.min(100, Math.max(1, Number(query.get('limit')) || 20));
      const offset = Math.max(0, Number(query.get('offset')) || 0);

      let filtered = mcpCatalog;
      if (category && category !== 'all') {
        filtered = filtered.filter(s => s.category?.toLowerCase() === category);
      }
      if (q) {
        filtered = filtered.filter(s =>
          `${s.id} ${s.title} ${s.description}`.toLowerCase().includes(q)
        );
      }

      const paginated = filtered.slice(offset, offset + limit);
      return sendJson(200, {
        total: filtered.length,
        offset,
        limit,
        count: paginated.length,
        servers: paginated
      });
    }

    // 3. Get Single MCP Server by ID
    if (pathname.startsWith('/api/v1/servers/') && req.method === 'GET') {
      const id = decodeURIComponent(pathname.replace('/api/v1/servers/', '')).toLowerCase().trim();
      const target = mcpCatalog.find(s => s.id.toLowerCase() === id || s.id.toLowerCase().endsWith(`/${id}`));

      if (!target) {
        return sendJson(404, { error: `MCP server not found for identifier "${id}"` });
      }
      return sendJson(200, target);
    }

    // 4. Query Dev Tools (DevShelf)
    if (pathname === '/api/v1/tools' && req.method === 'GET') {
      const q = (query.get('q') || '').toLowerCase().trim();
      const category = (query.get('category') || '').toLowerCase().trim();
      const limit = Math.min(100, Math.max(1, Number(query.get('limit')) || 20));
      const offset = Math.max(0, Number(query.get('offset')) || 0);

      let filtered = devTools;
      if (category && category !== 'all') {
        filtered = filtered.filter(t => (t.shelfCategory?.toLowerCase() === category || t.category?.toLowerCase() === category));
      }
      if (q) {
        filtered = filtered.filter(t =>
          `${t.name} ${t.description} ${t.language || ''}`.toLowerCase().includes(q)
        );
      }

      const paginated = filtered.slice(offset, offset + limit);
      return sendJson(200, {
        total: filtered.length,
        offset,
        limit,
        count: paginated.length,
        tools: paginated
      });
    }

    // 5. Get Single Dev Tool by ID or Name
    if (pathname.startsWith('/api/v1/tools/') && req.method === 'GET') {
      const toolId = decodeURIComponent(pathname.replace('/api/v1/tools/', '')).toLowerCase().trim();
      const target = devTools.find(t => t.id === toolId || t.name.toLowerCase() === toolId);

      if (!target) {
        return sendJson(404, { error: `DevShelf tool not found for identifier "${toolId}"` });
      }
      return sendJson(200, target);
    }

    // 5b. Admin/Auditor view & moderation of persisted submissions
    if (pathname === '/api/v1/submissions' && req.method === 'GET') {
      if (!requireAuthorizedRole(['admin', 'security_auditor'])) return;
      const existing = await stateStore.getJson<any[]>('submissions', []);
      return sendJson(200, { count: existing.length, submissions: existing });
    }

    const submissionPatchMatch = pathname.match(/^\/api\/v1\/submissions\/([^/]+)$/);
    if (submissionPatchMatch && (req.method === 'PATCH' || req.method === 'DELETE')) {
      if (!requireAuthorizedRole(['admin'])) return;
      const subId = decodeURIComponent(submissionPatchMatch[1]);
      const existing = await stateStore.getJson<any[]>('submissions', []);
      const idx = existing.findIndex((s) => s.id === subId);
      if (idx === -1) {
        return sendJson(404, { success: false, error: `Submission "${subId}" not found` });
      }
      if (req.method === 'DELETE') {
        existing.splice(idx, 1);
        await stateStore.setJson('submissions', existing);
        return sendJson(200, { success: true, deleted: subId });
      }
      const body = await readSafeBody();
      if (body === null) return;
      try {
        const patch = JSON.parse(body || '{}');
        existing[idx] = { ...existing[idx], ...patch, id: subId, updatedAt: new Date().toISOString() };
        await stateStore.setJson('submissions', existing);
        return sendJson(200, { success: true, submission: existing[idx] });
      } catch (err: any) {
        return sendJson(400, { success: false, error: `Invalid JSON body: ${err.message}` });
      }
    }

    // 6. Unified Developer Submissions (POST /api/v1/submit or dedicated endpoints)
    const isSubmitEndpoint =
      (pathname === '/api/v1/submit' ||
       pathname === '/api/v1/mcpshelf/submit' ||
       pathname === '/api/v1/devshelf/submit') &&
      req.method === 'POST';

    if (isSubmitEndpoint) {
      if (!requireAuthorizedRole(['admin', 'developer'])) return;
      const body = await readSafeBody();
      if (body === null) return;
      try {
        const payload = JSON.parse(body) as SubmissionPayload;

        // Override target if route is explicit
        if (pathname === '/api/v1/mcpshelf/submit') payload.target = 'mcpshelf';
        if (pathname === '/api/v1/devshelf/submit') payload.target = 'devshelf';

        const validation = validateSubmission(payload);
        if (!validation.valid) {
          return sendJson(400, { success: false, error: validation.error });
        }

        const submissionId = `sub_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
        const submissionRecord = {
          id: submissionId,
          target: payload.target,
          submittedAt: new Date().toISOString(),
          status: 'queued',
          trustScore: validation.trustScore,
          item: payload.item
        };

        const existing = await stateStore.getJson<any[]>('submissions', []);
        existing.push(submissionRecord);
        await stateStore.setJson('submissions', existing);

        return sendJson(201, {
          success: true,
          submissionId,
          target: payload.target,
          status: 'queued',
          trustScore: validation.trustScore,
          message: `Successfully validated and queued for ${payload.target}. It will be included in the registry upon automated CI verification.`
        });
      } catch (err: any) {
        return sendJson(400, { success: false, error: `Invalid JSON body: ${err.message}` });
      }
    }

    // 7. Sponsors & Placement Boosts (GET /api/v1/sponsors or /api/v1/boosts)
    if ((pathname === '/api/v1/sponsors' || pathname === '/api/v1/boosts') && req.method === 'GET') {
      const sponsorsData = await dodoProcessor.loadSponsorsAsync();
      return sendJson(200, sponsorsData);
    }

    // 7b. Create Dodo Boost Checkout Session (POST /api/v1/boosts/checkout)
    if (pathname === '/api/v1/boosts/checkout' && req.method === 'POST') {
      if (!requireAuthorizedRole(['admin', 'developer'])) return;
      const body = await readSafeBody();
      if (body === null) return;
      try {
        const payload = JSON.parse(body || '{}');
        const serverId = (payload.serverId || payload.server_id || payload.metadata_serverId || '').trim();
        const rawTier = (payload.tier || 'spotlight').toLowerCase().trim();
        const tierRaw = rawTier === 'partner_annual' || rawTier === 'partner-annual' ? 'partner' : rawTier;
        const customerEmail = (payload.email || payload.customerEmail || '').trim();
        const returnUrl = payload.returnUrl || 'https://mcp.ritualdev.in/boost.html?success=true';

        if (!serverId) {
          return sendJson(400, { success: false, error: 'serverId is required to initiate a boost checkout' });
        }

        if (!['spotlight', 'hero', 'partner'].includes(tierRaw)) {
          return sendJson(400, { success: false, error: 'tier must be one of: spotlight, hero, partner' });
        }

        const tier = tierRaw as BoostTier;
        const product = DODO_PRODUCTS[tier];
        const checkoutUrl = `${product.url}?quantity=1&metadata.serverId=${encodeURIComponent(serverId)}&metadata.tier=${tier}${customerEmail ? `&email=${encodeURIComponent(customerEmail)}` : ''}&return_url=${encodeURIComponent(returnUrl)}`;

        return sendJson(200, {
          success: true,
          serverId,
          tier,
          productId: product.productId,
          priceUSD: product.priceUSD,
          checkoutUrl,
          message: `Checkout session generated for ${product.name} on server "${serverId}". Redirecting to Dodo Payments.`
        });
      } catch (err: any) {
        return sendJson(400, { success: false, error: `Invalid JSON body: ${err.message}` });
      }
    }

    // 8. Automated Dodo Payments Webhook (POST /api/v1/webhooks/dodo)
    if (pathname === '/api/v1/webhooks/dodo' && req.method === 'POST') {
      const rawBody = await readSafeBody(maxWebhookBodyBytes);
      if (rawBody === null) return;
      const sigHeader =
        (req.headers['webhook-signature'] as string) ||
        (req.headers['x-dodo-signature'] as string) ||
        (req.headers['signature'] as string);

      const result = await dodoProcessor.handleWebhook(rawBody, sigHeader, {
        headers: {
          'webhook-id': req.headers['webhook-id'] as string | undefined,
          'webhook-timestamp': req.headers['webhook-timestamp'] as string | undefined,
        },
      });
      return sendJson(result.statusCode, result);
    }

    // 9. Weekly Digest Feed (GET /api/v1/digest or /api/v1/feed)
    if ((pathname === '/api/v1/digest' || pathname === '/api/v1/feed') && req.method === 'GET') {
      if (fs.existsSync(FEED_JSON_FILE)) {
        try {
          const feed = JSON.parse(fs.readFileSync(FEED_JSON_FILE, 'utf-8'));
          return sendJson(200, feed);
        } catch {}
      }
      return sendJson(200, {
        title: 'MCPShelf - Weekly AI Agent Digest',
        description: 'Feed temporarily unavailable or building.',
        items: []
      });
    }

    // 9b. Admin/Auditor view of persisted subscribers
    if (pathname === '/api/v1/subscribers' && req.method === 'GET') {
      if (!requireAuthorizedRole(['admin', 'security_auditor'])) return;
      const subscribers = await stateStore.getJson<any[]>('subscribers', []);
      return sendJson(200, { count: subscribers.length, subscribers });
    }

    // 10. Newsletter Subscription (POST /api/v1/subscribe)
    if (pathname === '/api/v1/subscribe' && req.method === 'POST') {
      if (!requireAuthorizedRole(['admin', 'developer'])) return;
      const body = await readSafeBody();
      if (body === null) return;
      try {
        const payload = JSON.parse(body);
        const email = (payload.email || '').trim().toLowerCase();
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          return sendJson(400, { success: false, error: 'Valid email address is required' });
        }

        const subscribers = await stateStore.getJson<any[]>('subscribers', []);
        const existing = subscribers.find(s => s.email?.toLowerCase() === email);
        if (existing) {
          return sendJson(200, { success: true, message: 'You are already subscribed to Weekly AI Agent Digest!' });
        }

        subscribers.push({
          email,
          subscribedAt: new Date().toISOString(),
          source: payload.source || 'api',
          status: 'active'
        });
        await stateStore.setJson('subscribers', subscribers);

        return sendJson(201, {
          success: true,
          message: 'Successfully subscribed to Weekly AI Agent Digest! Check your inbox every Friday.'
        });
      } catch (err: any) {
        return sendJson(400, { success: false, error: `Invalid JSON body: ${err.message}` });
      }
    }

    // 11. Outbound Click, Pageview & Install Telemetry (POST /api/v1/analytics/event & GET /api/v1/analytics/summary)
    if (pathname === '/api/v1/analytics/event' && req.method === 'POST') {
      const body = await readSafeBody(Math.min(maxBodyBytes, 4096));
      if (body === null) return;
      try {
        const payload = JSON.parse(body || '{}') as Record<string, unknown>;
        const out = await recordMcpAnalyticsEvent(stateStore, payload);
        if (!out.accepted) {
          return sendJson(400, { success: false, error: out.error });
        }
        return sendJson(202, { success: true, record: out.record });
      } catch (err: any) {
        return sendJson(400, { success: false, error: `Invalid JSON payload: ${err.message}` });
      }
    }

    if (pathname === '/api/v1/analytics/summary' && req.method === 'GET') {
      if (!requireAuthorizedRole(['admin', 'security_auditor', 'developer'])) return;
      const serverId = query.get('serverId') || query.get('slug') || undefined;
      const summary = await getMcpAnalyticsSummary(stateStore, serverId);
      return sendJson(200, { success: true, ...summary });
    }

    if (pathname === '/api/v1/analytics/outreach' && req.method === 'GET') {
      if (!requireAuthorizedRole(['admin', 'security_auditor'])) return;
      const serverId = query.get('serverId') || query.get('slug') || '';
      const serverTitle = query.get('title') || serverId;
      if (!serverId) {
        return sendJson(400, { success: false, error: 'serverId query parameter is required' });
      }
      const summary = await getMcpAnalyticsSummary(stateStore, serverId);
      const item = summary.servers[0];
      const outreach = buildMcpFounderOutreach({
        serverId,
        serverTitle: item?.title || serverTitle,
        outboundClicks: item?.outboundClicks ?? 0,
        installCopies: item?.installCopies ?? 0,
        pageviews: item?.pageviews ?? 0,
      });
      return sendJson(200, { success: true, metrics: item || null, outreach });
    }

    return sendJson(404, {
      error: 'Route not found',
      validEndpoints: [
        'GET /api/v1/health',
        'GET /api/v1/servers',
        'GET /api/v1/servers/:id',
        'GET /api/v1/tools',
        'GET /api/v1/tools/:id',
        'GET /api/v1/sponsors',
        'POST /api/v1/boosts/checkout',
        'GET /api/v1/digest',
        'POST /api/v1/subscribe',
        'POST /api/v1/webhooks/dodo',
        'POST /api/v1/submit',
        'POST /api/v1/mcpshelf/submit',
        'POST /api/v1/devshelf/submit'
      ]
    });
  });

  return server;
}

export function startApiServer(port = PORT) {
  const server = createApiServer();
  server.listen(port, () => {
    console.log(`\n🚀 [MCPShelf & DevShelf API Gateway] Live on http://localhost:${port}`);
    console.log(`   Health:  http://localhost:${port}/api/v1/health`);
    console.log(`   Servers:  http://localhost:${port}/api/v1/servers`);
    console.log(`   Tools:    http://localhost:${port}/api/v1/tools`);
    console.log(`   Sponsors: http://localhost:${port}/api/v1/sponsors`);
    console.log(`   Webhooks: http://localhost:${port}/api/v1/webhooks/dodo`);
    console.log(`   Submit:   http://localhost:${port}/api/v1/submit\n`);
  });
  return server;
}

if (process.argv[1]?.endsWith('rest-api.ts') || process.argv[1]?.endsWith('rest-api.js')) {
  startApiServer();
}
