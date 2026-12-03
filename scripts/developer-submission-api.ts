/**
 * Unified Developer Submission API Engine for MCPShelf & DevShelf
 * Endpoint: POST /api/v1/submit
 *
 * Allows developers and autonomous AI agents to programmatically validate,
 * audit, and submit MCP servers and developer tools to both registries.
 */

import * as http from 'node:http';
import * as path from 'node:path';
import {
  ApiGatewayAuthenticator,
  BodyTooLargeError,
  SlidingRateLimiter,
  readRequestBodyWithCap,
} from './api-security.js';
import { createConfiguredRegistryStateStore } from './state-store.js';
import { calculateTrustScore } from './trust-score.js';

const PORT = process.env.PORT || 4000;

interface SubmissionPayload {
  target: 'mcpshelf' | 'devshelf';
  apiKey?: string;
  item: {
    name: string;
    title?: string;
    description: string;
    repositoryUrl?: string;
    websiteUrl?: string;
    category: string;
    packageIdentifier?: string;
    transportType?: 'stdio' | 'sse' | 'http';
    envVars?: Array<{ name: string; description?: string }>;
  };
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

export function startApiServer() {
  const stateStore = createConfiguredRegistryStateStore({
    seedPaths: {
      submissions: path.resolve(process.cwd(), 'data', 'submissions.json'),
    },
  });
  const authenticator = new ApiGatewayAuthenticator();
  const rateLimiter = new SlidingRateLimiter();

  const server = http.createServer(async (req, res) => {
    // CORS
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-api-key');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const clientIp = req.socket.remoteAddress || 'local';
    const rl = rateLimiter.check(clientIp);
    if (!rl.allowed) {
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': String(rl.retryAfterSeconds) });
      res.end(JSON.stringify({ success: false, error: 'Too many requests' }));
      return;
    }

    if (req.url === '/api/v1/health' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'healthy', service: 'RitualDev Submission Gateway', stateBackend: stateStore.backend }));
      return;
    }

    if (req.url === '/api/v1/submit' && req.method === 'POST') {
      const auth = authenticator.authenticate(req);
      if (!auth.authenticated) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: auth.error || 'Unauthorized' }));
        return;
      }
      if (!auth.roles.some((r) => r === 'admin' || r === 'developer')) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Forbidden: insufficient role permissions' }));
        return;
      }

      let body = '';
      try {
        body = await readRequestBodyWithCap(req, 64 * 1024);
      } catch (err) {
        if (err instanceof BodyTooLargeError) {
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: err.message }));
          return;
        }
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Invalid request body' }));
        return;
      }

      try {
        const payload = JSON.parse(body) as SubmissionPayload;
        const validation = validateSubmission(payload);

        if (!validation.valid) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: validation.error }));
          return;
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

        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          submissionId,
          target: payload.target,
          status: 'queued',
          trustScore: validation.trustScore,
          message: `Successfully validated and queued for ${payload.target}. It will be included in the next automated sync.`
        }));
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Invalid JSON payload' }));
      }
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Endpoint not found. Use POST /api/v1/submit' }));
  });

  server.listen(PORT, () => {
    console.log(`🚀 [Submission API] Listening on http://localhost:${PORT}/api/v1/submit`);
  });

  return server;
}

if (process.argv[1]?.endsWith('developer-submission-api.ts')) {
  startApiServer();
}
