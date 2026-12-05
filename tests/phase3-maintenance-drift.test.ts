import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { calculateMaintenanceGrade } from '../scripts/trust-score.js';
import {
  buildBrokenServerFlagUrl,
  diffRegistrySnapshots,
  loadCachedRepoHealth,
  loadRegistryDriftAlerts,
} from '../scripts/phase3-telemetry.js';

describe('Phase 3: Maintenance Telemetry & Registry Snapshot Drift Alerts', () => {
  it('computes A-F maintenance grades and bus-factor scores deterministically', () => {
    const gradeA = calculateMaintenanceGrade({
      stars: 1200,
      pushedAt: new Date(Date.now() - 5 * 86400000).toISOString(),
      commitVelocity: 14,
      openClosedIssueRatio: 0.12,
      contributorCount: 12,
      archived: false,
    });
    assert.equal(gradeA.maintenanceGrade, 'A');
    assert.ok(gradeA.busFactorScore >= 9.0);

    const archivedF = calculateMaintenanceGrade({
      stars: 10,
      pushedAt: '2023-01-01T00:00:00Z',
      commitVelocity: 0,
      openClosedIssueRatio: 2.0,
      contributorCount: 1,
      archived: true,
    });
    assert.equal(archivedF.maintenanceGrade, 'F');
    assert.equal(archivedF.archived, true);

    // Offline fallback with zero API data never throws
    const fallback = calculateMaintenanceGrade({}, { isFirstParty: true, hasRepo: true });
    assert.ok(['A', 'B'].includes(fallback.maintenanceGrade));
  });

  it('diffRegistrySnapshots detects package renames, license shifts, and permission escalations', () => {
    const prev = [
      {
        id: 'io.example/tool',
        packageIdentifier: '@example/old-pkg',
        license: 'MIT',
        envKeys: ['API_URL'],
        shellExec: false,
      },
    ];
    const curr = [
      {
        id: 'io.example/tool',
        packageIdentifier: '@example/new-pkg',
        license: 'BUSL-1.1',
        envKeys: ['API_URL', 'AWS_SECRET_ACCESS_KEY'],
        shellExec: true,
      },
    ];

    const diff = diffRegistrySnapshots(prev, curr, '2026-12-05T00:00:00Z');
    const alerts = diff['io.example/tool'];
    assert.ok(Array.isArray(alerts) && alerts.length === 3);
    assert.ok(alerts.some((a) => a.type === 'PACKAGE_RENAME'));
    assert.ok(alerts.some((a) => a.type === 'LICENSE_SHIFT' && a.severity === 'critical'));
    assert.ok(alerts.some((a) => a.type === 'PERMISSION_ESCALATION' && a.severity === 'critical'));
  });

  it('builds prefilled 03_report_broken_server.yml flag URLs and loads cached JSON baselines offline', () => {
    const flagUrl = buildBrokenServerFlagUrl({
      id: 'io.github.RitualDev-Lab/agentshield',
      title: 'AgentShield',
    });
    const parsed = new URL(flagUrl);
    assert.equal(parsed.searchParams.get('template'), '03_report_broken_server.yml');
    assert.ok(parsed.searchParams.get('server_id')?.includes('agentshield'));

    const dataDir = path.resolve(process.cwd(), 'data');
    const health = loadCachedRepoHealth(dataDir);
    const drift = loadRegistryDriftAlerts(dataDir);
    assert.ok(Object.keys(health).length >= 50, 'Expected seeded repo-health cache');
    assert.ok(typeof drift === 'object');
  });

  it('surfaces maintenance telemetry and Flag Issue / Drift UI on built HTML pages', () => {
    const detailPath = path.resolve(
      process.cwd(),
      'site',
      'servers',
      'io-github-ritualdev-lab-agentshield.html',
    );
    const detailHtml = fs.readFileSync(detailPath, 'utf-8');
    assert.ok(detailHtml.includes('id="maintenanceTelemetry"'));
    assert.ok(detailHtml.includes('id="flagServerDriftBtn"'));
    assert.ok(detailHtml.includes('03_report_broken_server.yml'));

    const indexHtml = fs.readFileSync(path.resolve(process.cwd(), 'site', 'index.html'), 'utf-8');
    assert.ok(indexHtml.includes('🩺 Grade '));
    assert.ok(indexHtml.includes('Maintenance &amp; Bus Factor'));
  });
});
