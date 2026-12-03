import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createApiServer } from '../scripts/rest-api.js';
import { RuntimeFileStateStore } from '../scripts/state-store.js';

describe('Phase 4 (MCPShelf): OTLP Traces, Correlation IDs, Prometheus Metrics & Probes', () => {
  it('exposes /healthz, dependency-aware /readyz (200/503), /metrics, correlation headers, and OTLP spans', async () => {
    let depHealthy = true;
    const traces: unknown[] = [];
    const otlpSink = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => {
        traces.push(JSON.parse(body));
        res.writeHead(200).end('ok');
      });
    });
    await new Promise<void>((resolve) => otlpSink.listen(0, '127.0.0.1', resolve));
    const otlpPort = (otlpSink.address() as net.AddressInfo).port;

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpshelf-obs-'));
    const store = new RuntimeFileStateStore({ dir: tmpDir });
    const gateway = createApiServer({
      stateStore: store,
      otelTracesEndpoint: `http://127.0.0.1:${otlpPort}/v1/traces`,
      dependencyChecks: [{ name: 'upstream-d1', check: async () => depHealthy }],
      rateLimitMax: 0,
    });
    await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', resolve));
    const gwPort = (gateway.address() as net.AddressInfo).port;

    try {
      const hRes = await fetch(`http://127.0.0.1:${gwPort}/healthz`, {
        headers: { 'X-Request-Id': 'req-mcp-123' },
      });
      assert.equal(hRes.status, 200);
      assert.equal(hRes.headers.get('x-request-id'), 'req-mcp-123');
      assert.ok(hRes.headers.get('traceparent')?.startsWith('00-'));

      const rOk = await fetch(`http://127.0.0.1:${gwPort}/readyz`);
      assert.equal(rOk.status, 200);

      depHealthy = false;
      const rFail = await fetch(`http://127.0.0.1:${gwPort}/readyz`);
      assert.equal(rFail.status, 503);

      const mRes = await fetch(`http://127.0.0.1:${gwPort}/metrics`);
      assert.equal(mRes.status, 200);
      const prom = await mRes.text();
      assert.ok(prom.includes('mcpshelf_http_requests_total'));
      await new Promise((r) => setTimeout(r, 40));
      assert.ok(traces.length >= 1);
    } finally {
      await new Promise<void>((resolve) => gateway.close(() => resolve()));
      await new Promise<void>((resolve) => otlpSink.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
