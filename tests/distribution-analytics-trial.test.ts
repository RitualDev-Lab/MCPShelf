import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import {
  buildMcpOutboundTrackerScript,
  getMcpAnalyticsSummary,
  recordMcpAnalyticsEvent,
} from '../scripts/analytics.js';
import { createApiServer } from '../scripts/rest-api.js';
import {
  buildMcpFounderOutreach,
  grantMcpFreeTrialBoost,
  pruneExpiredMcpTrialBoosts,
} from '../scripts/spotlight-trial.js';
import { RuntimeFileStateStore } from '../scripts/state-store.js';
import { extractUrlsFromSitemap } from '../scripts/submit-indexnow.js';
import { auditMcpShelfDistribution } from '../scripts/verify-distribution.js';

describe('MCPShelf Distribution: Outbound Analytics, 14-Day Trial Spotlight, IndexNow & Outreach', () => {
  it('records outbound clicks & install copies and exposes analytics outreach API', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpshelf-analytics-'));
    try {
      const store = new RuntimeFileStateStore({ stateDir: tmpDir });
      await recordMcpAnalyticsEvent(store, {
        event: 'outbound_click',
        serverId: 'io.github.ritualdev-lab/dbshield',
        title: 'DBShield',
        targetUrl: 'https://github.com/RitualDev-Lab/DBShield',
      });
      await recordMcpAnalyticsEvent(store, {
        event: 'install_copy',
        serverId: 'io.github.ritualdev-lab/dbshield',
        title: 'DBShield',
      });

      const summary = await getMcpAnalyticsSummary(store, 'io.github.ritualdev-lab/dbshield');
      assert.equal(summary.totals.outboundClicks, 1);
      assert.equal(summary.totals.installCopies, 1);

      const server = createApiServer({ stateStore: store, requireAuth: false });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const addr = server.address() as { port: number };
      try {
        const postRes = await fetch(`http://127.0.0.1:${addr.port}/api/v1/analytics/event`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            event: 'install_copy',
            serverId: 'io.github.ritualdev-lab/dbshield',
            title: 'DBShield',
          }),
        });
        assert.equal(postRes.status, 202);

        const outRes = await fetch(
          `http://127.0.0.1:${addr.port}/api/v1/analytics/outreach?serverId=io.github.ritualdev-lab/dbshield`,
        );
        assert.equal(outRes.status, 200);
        const body = (await outRes.json()) as {
          metrics: { outboundClicks: number; installCopies: number };
          outreach: { message: string; spotlightCheckoutUrl: string; partnerAnnualCheckoutUrl: string };
        };
        assert.equal(body.metrics.outboundClicks, 1);
        assert.equal(body.metrics.installCopies, 2);
        assert.match(body.outreach.message, /1 clicks.*2 installs/);
        assert.match(body.outreach.spotlightCheckoutUrl, /^https:\/\/checkout\.dodopayments\.com\/buy\/pdt_/);
        assert.match(body.outreach.partnerAnnualCheckoutUrl, /^https:\/\/checkout\.dodopayments\.com\/buy\/pdt_/);
      } finally {
        server.closeAllConnections?.();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('grants a 14-day Free Spotlight boost and prunes it after expiration without removing paid boosts', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpshelf-trial-'));
    try {
      const store = new RuntimeFileStateStore({ stateDir: tmpDir });
      const sponsorsPath = path.join(tmpDir, 'sponsors.json');
      fs.writeFileSync(
        sponsorsPath,
        JSON.stringify({
          boostTiers: {},
          activeBoosts: [
            {
              serverId: 'io.github.paid/server',
              tier: 'hero',
              badge: 'Featured Hero',
              customCallout: 'Paid Hero',
              startedAt: '2026-01-01T00:00:00.000Z',
              expiresAt: '2028-01-01T00:00:00.000Z',
              verifiedStatus: 'audit-passed',
            },
          ],
        }),
      );

      const startMs = Date.UTC(2026, 11, 1, 0, 0, 0);
      const grant = await grantMcpFreeTrialBoost({
        serverId: 'io.github.founder/mcp-tool',
        serverTitle: 'Founder MCP',
        days: 14,
        sponsorsPath,
        stateStore: store,
        nowMs: startMs,
      });
      assert.equal(grant.granted, true);
      assert.equal(grant.boost?.badge, '14-Day Free Spotlight');

      const early = await pruneExpiredMcpTrialBoosts({
        sponsorsPath,
        stateStore: store,
        nowMs: startMs + 5 * 86_400_000,
      });
      assert.equal(early.prunedCount, 0);

      const expired = await pruneExpiredMcpTrialBoosts({
        sponsorsPath,
        stateStore: store,
        nowMs: startMs + 15 * 86_400_000,
      });
      assert.equal(expired.prunedCount, 1);
      assert.deepEqual(expired.prunedServerIds, ['io.github.founder/mcp-tool']);

      const after = await store.getJson<{ activeBoosts: Array<{ serverId: string }> }>('sponsors', {
        activeBoosts: [],
      });
      assert.equal(after.activeBoosts.length, 1);
      assert.equal(after.activeBoosts[0].serverId, 'io.github.paid/server');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('extracts IndexNow URLs, audits live Dodo/SEO readiness, and formats founder outreach', () => {
    const urls = extractUrlsFromSitemap('<urlset><url><loc>https://mcp.ritualdev.in/</loc></url></urlset>');
    assert.deepEqual(urls, ['https://mcp.ritualdev.in/']);

    const script = buildMcpOutboundTrackerScript();
    assert.match(script, /sendBeacon/);
    assert.match(script, /install_copy/);

    const outreach = buildMcpFounderOutreach({
      serverId: 'io.github.keenable/mcp',
      serverTitle: 'Keenable MCP',
      outboundClicks: 64,
      installCopies: 23,
      pageviews: 410,
      maintainerHandle: 'KGKallasmaa',
    });
    assert.match(outreach.message, /64 clicks.*23 installs/);
    assert.match(outreach.message, /\$19\/mo/);
    assert.match(outreach.message, /\$99\/yr/);

    const audit = auditMcpShelfDistribution(process.cwd());
    assert.equal(audit.liveCheckoutUrls.length, 3);
    assert.deepEqual(audit.sandboxCheckoutUrls, []);
    assert.equal(audit.hasIndexNowKeyFile, true);
    assert.equal(audit.hasRobotsTxt, true);
    assert.ok(audit.sitemapUrlCount > 100);
  });
});
