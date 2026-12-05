import * as fs from 'node:fs';
import * as path from 'node:path';
import type { RepoHealthMetrics } from './trust-score.js';

export interface RegistrySnapshotEntry {
  id: string;
  packageIdentifier?: string;
  license?: string;
  envKeys: string[];
  shellExec?: boolean;
  riskTier?: string;
}

export interface RegistryDriftAlert {
  serverId: string;
  type: 'PACKAGE_RENAME' | 'LICENSE_SHIFT' | 'PERMISSION_ESCALATION';
  severity: 'warning' | 'critical';
  summary: string;
  detectedAt: string;
}

const RESTRICTIVE_LICENSES = new Set([
  'busl-1.1',
  'bsl-1.1',
  'sspl-1.0',
  'proprietary',
  'commercial',
]);

export function parseGitHubOwnerRepo(urlStr?: string): { owner: string; repo: string } | null {
  if (!urlStr) return null;
  try {
    const parsed = new URL(urlStr.trim());
    if (parsed.hostname !== 'github.com' && parsed.hostname !== 'www.github.com') {
      return null;
    }
    const parts = parsed.pathname.replace(/^\/+/, '').replace(/\/+$/, '').split('/');
    if (parts.length < 2 || !parts[0] || !parts[1]) return null;
    return {
      owner: parts[0],
      repo: parts[1].replace(/\.git$/i, ''),
    };
  } catch {
    return null;
  }
}

/**
 * Diff two registry snapshots to detect package renames, license shifts, and new high-risk permissions.
 */
export function diffRegistrySnapshots(
  previousEntries: RegistrySnapshotEntry[],
  currentEntries: RegistrySnapshotEntry[],
  detectedAt = new Date().toISOString(),
): Record<string, RegistryDriftAlert[]> {
  const prevMap = new Map<string, RegistrySnapshotEntry>();
  for (const prev of previousEntries) {
    if (prev && prev.id) prevMap.set(prev.id, prev);
  }

  const alerts: Record<string, RegistryDriftAlert[]> = {};
  for (const curr of currentEntries) {
    const prev = prevMap.get(curr.id);
    if (!prev) continue;

    const list: RegistryDriftAlert[] = [];

    if (
      prev.packageIdentifier &&
      curr.packageIdentifier &&
      prev.packageIdentifier !== curr.packageIdentifier
    ) {
      list.push({
        serverId: curr.id,
        type: 'PACKAGE_RENAME',
        severity: 'warning',
        summary: `Package identifier changed from "${prev.packageIdentifier}" to "${curr.packageIdentifier}"`,
        detectedAt,
      });
    }

    if (prev.license && curr.license && prev.license.toLowerCase() !== curr.license.toLowerCase()) {
      const nextLower = curr.license.toLowerCase();
      list.push({
        serverId: curr.id,
        type: 'LICENSE_SHIFT',
        severity: RESTRICTIVE_LICENSES.has(nextLower) ? 'critical' : 'warning',
        summary: `License shifted from "${prev.license}" to "${curr.license}"`,
        detectedAt,
      });
    }

    const prevEnvSet = new Set(prev.envKeys || []);
    const newEnvKeys = (curr.envKeys || []).filter((k) => !prevEnvSet.has(k));
    const shellAdded = !prev.shellExec && Boolean(curr.shellExec);
    if (shellAdded || newEnvKeys.length > 0) {
      const parts: string[] = [];
      if (shellAdded) parts.push('shell execution permission enabled');
      if (newEnvKeys.length > 0) parts.push(`new env keys: ${newEnvKeys.join(', ')}`);
      list.push({
        serverId: curr.id,
        type: 'PERMISSION_ESCALATION',
        severity: shellAdded ? 'critical' : 'warning',
        summary: `High-risk permission delta: ${parts.join('; ')}`,
        detectedAt,
      });
    }

    if (list.length > 0) {
      alerts[curr.id] = list;
    }
  }

  return alerts;
}

export function loadCachedRepoHealth(dataDir: string): Record<string, RepoHealthMetrics> {
  try {
    const filePath = path.join(dataDir, 'repo-health.json');
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    return parsed && typeof parsed === 'object' ? (parsed.repos || parsed) : {};
  } catch {
    return {};
  }
}

export function loadRegistryDriftAlerts(dataDir: string): Record<string, RegistryDriftAlert[]> {
  try {
    const filePath = path.join(dataDir, 'registry-drift.json');
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    return parsed && typeof parsed === 'object' ? (parsed.alerts || {}) : {};
  } catch {
    return {};
  }
}

export function buildBrokenServerFlagUrl(server: {
  id: string;
  title?: string;
  slug?: string;
}): string {
  const slug =
    server.slug || String(server.id || '').replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase();
  const params = new URLSearchParams({
    template: '03_report_broken_server.yml',
    title: `[Broken / Drift]: ${server.title || server.id}`,
    server_id: `https://mcp.ritualdev.in/servers/${slug}.html (${server.id})`,
  });
  return `https://github.com/RitualDev-Lab/MCPShelf/issues/new?${params.toString()}`;
}
