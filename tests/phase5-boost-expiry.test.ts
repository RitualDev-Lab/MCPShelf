import { describe, it } from 'node:test';
import * as assert from 'node:assert';
import { filterActiveBoosts, isBoostActive } from '../scripts/boost-expiry.js';
import { DodoWebhookProcessor } from '../scripts/dodo-webhook.js';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';

const TEST_SECRET = 'whsec_phase5_test_secret';
const sign = (payload: string) => crypto.createHmac('sha256', TEST_SECRET).update(payload).digest('hex');

describe('Phase 5: boost expiry gate', () => {
  const now = Date.parse('2026-12-12T00:00:00Z');

  it('keeps future boosts and drops past/missing/garbage expiries (fail closed)', () => {
    const boosts = [
      { serverId: 'a', expiresAt: '2027-01-01T00:00:00Z' },
      { serverId: 'b', expiresAt: '2026-12-01T00:00:00Z' },
      { serverId: 'c' },
      { serverId: 'd', expiresAt: 'not-a-date' },
      { serverId: 'e', expiresAt: '2026-12-12T00:00:00Z' }, // exactly now -> expired
    ] as Array<{ serverId: string; expiresAt?: string }>;

    assert.deepEqual(filterActiveBoosts(boosts, now).map((b) => b.serverId), ['a']);
    assert.equal(isBoostActive({ expiresAt: '2027-01-01T00:00:00Z' }, now), true);
    assert.equal(isBoostActive({ expiresAt: '' }, now), false);
    assert.equal(isBoostActive({}, now), false);
  });
});

describe('Phase 5: webhook honesty rules', () => {
  it('payment grants pending-review, never audit-passed; rejected 422 event can retry', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpshelf-phase5-'));
    const sponsorsPath = path.join(tmpDir, 'sponsors.json');
    fs.writeFileSync(
      sponsorsPath,
      JSON.stringify({ boostTiers: { spotlight: {}, hero: {}, partner: {} }, activeBoosts: [] }, null, 2),
      'utf-8',
    );
    const processor = new DodoWebhookProcessor({ sponsorsPath, webhookSecret: TEST_SECRET });

    try {
      // 1) Missing-serverId event is rejected with 422...
      const bad = JSON.stringify({
        id: 'evt_phase5_retry',
        type: 'payment.succeeded',
        data: { product_id: 'pdt_hero_mcp', metadata: {} },
      });
      const rejected = await processor.handleWebhook(bad, sign(bad));
      assert.equal(rejected.success, false);
      assert.equal(rejected.statusCode, 422);

      // 2) ...and its redelivery with corrected metadata fulfills (not a replay).
      const good = JSON.stringify({
        id: 'evt_phase5_retry',
        type: 'payment.succeeded',
        data: { product_id: 'pdt_hero_mcp', metadata: { serverId: 'io.github.example/paid-tool', tier: 'hero' } },
      });
      const fulfilled = await processor.handleWebhook(good, sign(good));
      assert.equal(fulfilled.success, true, fulfilled.error || 'expected fulfillment on retry');

      const data = JSON.parse(fs.readFileSync(sponsorsPath, 'utf-8'));
      const boost = data.activeBoosts.find((b: any) => b.serverId === 'io.github.example/paid-tool');
      assert.ok(boost, 'boost recorded');
      assert.equal(boost.verifiedStatus, 'pending-review', 'payment alone never grants audit-passed');
      assert.notEqual(boost.verifiedStatus, 'audit-passed');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
