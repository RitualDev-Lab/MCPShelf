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
import { generateServerDetailHtml } from '../scripts/build-site.js';
import {
  parseClaimIssueBody,
  processClaimAndActivateSpotlight,
  runWeeklySpotlightOutreach,
} from '../scripts/claim-spotlight-loop.js';
import { RuntimeFileStateStore } from '../scripts/state-store.js';
import { createWorkerHandler, type Env } from '../cloudflare/worker.js';

function createMockKV() {
  const store = new Map<string, string>();
  return {
    async get(key: string) {
      return store.get(key) ?? null;
    },
    async put(key: string, value: string) {
      store.set(key, value);
    },
  };
}

function createMockD1() {
  const tables = new Map<string, Map<string, string>>();
  return {
    prepare(query: string) {
      let args: unknown[] = [];
      return {
        bind(...params: unknown[]) {
          args = params;
          return this;
        },
        async run() {
          if (query.includes('INSERT INTO mcpshelf_state')) {
            const key = String(args[0]);
            const val = String(args[1]);
            const t = tables.get('mcpshelf_state') || new Map<string, string>();
            t.set(key, val);
            tables.set('mcpshelf_state', t);
          }
          return { success: true };
        },
        async first<T = Record<string, unknown>>() {
          const key = String(args[0]);
          const val = tables.get('mcpshelf_state')?.get(key);
          return (val ? { state_json: val } : null) as T | null;
        },
      };
    },
  };
}

describe('Creator Claim & Badge Loop + Spotlight Outreach + Worker Analytics', () => {
  it('renders prominent Creator Claim / Fix Trust Score / Copy Verified Badge box on every server detail page', () => {
    const html = generateServerDetailHtml(
      {
        id: 'io.github.example/mcp-demo',
        name: 'mcp-demo',
        title: 'MCP Demo Server',
        description: 'Fast demo MCP server',
        category: 'Developer Tools',
        repositoryUrl: 'https://github.com/example/mcp-demo',
        trustScore: 9.2,
        securityRating: 'Trusted & Audited',
        averageRating: 4.9,
        reviewsCount: 18,
        estimatedInstalls: 1200,
        version: '1.0.0',
        author: 'example',
        runtime: 'npx',
      },
      [{ id: 'developer-tools', name: 'Developer Tools', icon: '⚡' }],
      [],
    );

    assert.match(html, /id="creator-claim-box"/);
    assert.match(html, /Are you the creator of MCP Demo Server\? Claim \/ Fix Trust Score \/ Copy Verified Badge/);
    assert.match(html, /template=02_claim_or_update_server\.yml/);
    assert.match(html, /server_id=io\.github\.example%2Fmcp-demo/);
    assert.match(html, /new\/main\/data\/community\?filename=io-github-example-mcp-demo\.json/);
    assert.match(html, /Copy Verified Badge Markdown/);
    assert.match(html, /twitter\.com\/intent\/tweet/);
    assert.match(html, /linkedin\.com\/sharing\/share-offsite/);
    assert.match(html, /window\.mcpshelfTrack\('badge_copy'/);
  });

  it('processes Claim issue, activates 14-day Spotlight, and builds weekly outreach report', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpshelf-claim-loop-'));
    try {
      const dataDir = path.join(tmpDir, 'data');
      fs.mkdirSync(path.join(dataDir, 'community'), { recursive: true });
      fs.writeFileSync(
        path.join(dataDir, 'catalog.json'),
        JSON.stringify([
          {
            id: 'io.github.ritualdev-lab/dbshield',
            name: 'dbshield',
            title: 'DBShield Guardrail',
            trustScore: 9.8,
            repositoryUrl: 'https://github.com/RitualDev-Lab/DBShield',
          },
        ]),
      );
      const sponsorsPath = path.join(dataDir, 'sponsors.json');
      fs.writeFileSync(sponsorsPath, JSON.stringify({ boostTiers: {}, activeBoosts: [] }));

      const issueBody = [
        '### Listed Server Identifier or URL on mcp.ritualdev.in',
        'https://mcp.ritualdev.in/servers/io-github-ritualdev-lab-dbshield.html',
        '',
        '### Metadata / Install Snippet Updates',
        'Please activate Free 14-Day Spotlight and verify README badge.',
        '',
        '### Maintainer Proof / README Trust Badge URL (optional)',
        'https://github.com/RitualDev-Lab/DBShield#readme',
      ].join('\n');

      const parsed = parseClaimIssueBody(issueBody);
      assert.equal(parsed.badgeRepoUrl, 'https://github.com/RitualDev-Lab/DBShield#readme');

      const nowMs = Date.parse('2026-12-01T00:00:00Z');
      const res = await processClaimAndActivateSpotlight({
        issueBody,
        submitterHandle: 'maintainer',
        dataDir,
        sponsorsPath,
        nowMs,
      });

      assert.equal(res.matched, true);
      assert.equal(res.granted, true);
      assert.equal(res.boost?.badge, '14-Day Free Spotlight');
      assert.match(res.commentMarkdown, /14-Day Free Category Spotlight Activated/);
      assert.match(res.commentMarkdown, /Share on LinkedIn/);
      assert.match(res.commentMarkdown, /badges\/verified\/io-github-ritualdev-lab-dbshield\.svg/);

      const store = new RuntimeFileStateStore({ stateDir: tmpDir });
      await recordMcpAnalyticsEvent(store, {
        event: 'pageview',
        serverId: 'io.github.ritualdev-lab/dbshield',
        title: 'DBShield Guardrail',
        referrer: 'https://github.com/RitualDev-Lab/DBShield',
      });
      await recordMcpAnalyticsEvent(store, {
        event: 'badge_copy',
        serverId: 'io.github.ritualdev-lab/dbshield',
        title: 'DBShield Guardrail',
      });
      await recordMcpAnalyticsEvent(store, {
        event: 'claim_click',
        serverId: 'io.github.ritualdev-lab/dbshield',
        title: 'DBShield Guardrail',
      });

      const summary = await getMcpAnalyticsSummary(store, 'io.github.ritualdev-lab/dbshield');
      assert.equal(summary.totals.badgeReferrals, 1);
      assert.equal(summary.totals.badgeCopies, 1);
      assert.equal(summary.totals.claimClicks, 1);

      const report = await runWeeklySpotlightOutreach({
        dataDir,
        sponsorsPath,
        stateStore: store,
        nowMs: nowMs + 3 * 86_400_000,
      });
      assert.equal(report.prunedCount, 0);
      assert.equal(report.activeTrialsCount, 1);
      assert.match(report.reports[0].subject, /DBShield Guardrail on MCPShelf/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('tracks badge_copy, claim_click, GitHub referrals and serves /api/v1/analytics/outreach in Worker', async () => {
    const tracker = buildMcpOutboundTrackerScript();
    assert.match(tracker, /data-claim-action/);
    assert.match(tracker, /claim_click/);
    assert.match(tracker, /document\.referrer/);

    const db = createMockD1();
    const analyticsKv = createMockKV();
    const env: Env = { DB: db, ANALYTICS_KV: analyticsKv };
    const worker = createWorkerHandler();

    const evBadge = await worker.fetch(
      new Request('https://api.ritualdev.in/api/v1/analytics/event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://mcp.ritualdev.in' },
        body: JSON.stringify({
          event: 'badge_copy',
          serverId: 'io.github.ritualdev-lab/dbshield',
          title: 'DBShield',
        }),
      }),
      env,
    );
    assert.equal(evBadge.status, 202);

    const evRef = await worker.fetch(
      new Request('https://api.ritualdev.in/api/v1/analytics/event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://mcp.ritualdev.in' },
        body: JSON.stringify({
          event: 'pageview',
          serverId: 'io.github.ritualdev-lab/dbshield',
          referrer: 'https://github.com/RitualDev-Lab/DBShield',
        }),
      }),
      env,
    );
    assert.equal(evRef.status, 202);

    const outRes = await worker.fetch(
      new Request('https://api.ritualdev.in/api/v1/analytics/outreach?serverId=io.github.ritualdev-lab/dbshield'),
      env,
    );
    assert.equal(outRes.status, 200);
    const body = (await outRes.json()) as {
      success: boolean;
      metrics: { badgeCopies: number; badgeReferrals: number; pageviews: number };
      outreach: { subject: string; message: string; spotlightCheckoutUrl: string };
    };
    assert.equal(body.success, true);
    assert.equal(body.metrics.badgeCopies, 1);
    assert.equal(body.metrics.badgeReferrals, 1);
    assert.match(body.outreach.message ?? body.outreach.subject, /DBShield/);
  });
});
