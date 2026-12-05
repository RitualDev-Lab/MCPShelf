/**
 * Deterministic 5-Factor MCPShelf Trust Score Rubric (0.0 – 10.0 scale).
 * Shared across official registry sync, REST API validation, and automated PR pipelines.
 */

export interface TrustBreakdown {
  codeProvenance: number;
  packageVerification: number;
  permissionSandboxing: number;
  documentationCompliance: number;
  securityAudit: number;
}

export interface TrustScoreInput {
  name: string;
  title?: string;
  description?: string;
  repositoryUrl?: string;
  websiteUrl?: string;
  packageIdentifier?: string;
  hasPackages?: boolean;
  transportType?: string;
  riskTier?: 'Low' | 'Moderate' | 'High';
  status?: string;
}

export interface TrustScoreResult {
  score: number;
  rating: 'Very High' | 'High' | 'Moderate' | 'Caution';
  breakdown: TrustBreakdown;
}

const TRUSTED_REPO_PREFIXES = ['https://github.com/', 'https://gitlab.com/'];

export function calculateTrustScore(input: TrustScoreInput): TrustScoreResult {
  const name = input.name || '';
  const title = input.title || '';
  const description = (input.description || '').trim();
  const repositoryUrl = (input.repositoryUrl || '').trim();
  const websiteUrl = (input.websiteUrl || '').trim();
  const packageIdentifier = (input.packageIdentifier || '').trim();
  const transportType = (input.transportType || 'stdio').toLowerCase();
  const isFirstParty = name.startsWith('io.github.RitualDev-Lab/');
  const hasPackages = input.hasPackages ?? Boolean(packageIdentifier);

  // Factor 1: Code Provenance (max 2.5)
  let codeProvenance = 0.5;
  const hasTrustedHostRepo = TRUSTED_REPO_PREFIXES.some((prefix) =>
    repositoryUrl.startsWith(prefix),
  );
  if (hasTrustedHostRepo) {
    codeProvenance += 1.5;
    if (!repositoryUrl.includes('modelcontextprotocol/registry')) {
      codeProvenance += 0.5;
    }
  } else if (repositoryUrl.startsWith('https://')) {
    codeProvenance += 1.0;
  }
  if (isFirstParty) {
    codeProvenance = 2.5;
  }

  // Factor 2: Package Verification & Distribution (max 2.0)
  let packageVerification = 0.5;
  if (packageIdentifier) {
    packageVerification += 1.0;
    if (packageIdentifier.includes('/') || packageIdentifier.startsWith('@')) {
      packageVerification += 0.5;
    }
  } else if (hasPackages) {
    packageVerification += 0.7;
  }

  // Factor 3: Permission Sandboxing & Transport (max 2.0)
  let permissionSandboxing = 1.3;
  if (input.riskTier === 'Low') {
    permissionSandboxing = 2.0;
  } else if (input.riskTier === 'Moderate') {
    permissionSandboxing = 1.5;
  } else if (input.riskTier === 'High') {
    permissionSandboxing = 0.8;
  } else if (transportType === 'stdio') {
    permissionSandboxing = 1.8;
  }

  // Factor 4: Documentation & Protocol Compliance (max 1.5)
  let documentationCompliance = 0.5;
  if (description.length > 40) {
    documentationCompliance += 0.7;
  } else if (description.length > 15) {
    documentationCompliance += 0.3;
  }
  if (websiteUrl || description.length >= 70) {
    documentationCompliance += 0.3;
  }

  // Factor 5: Security Audit & Supply Chain Completeness (max 2.0)
  let securityAudit = 0.5;
  if (isFirstParty) {
    securityAudit = 2.0;
  } else if (repositoryUrl && packageIdentifier) {
    securityAudit = 1.5;
  } else if (repositoryUrl || packageIdentifier) {
    securityAudit = 1.0;
  }

  const breakdown: TrustBreakdown = {
    codeProvenance: Math.min(2.5, Math.round(codeProvenance * 10) / 10),
    packageVerification: Math.min(2.0, Math.round(packageVerification * 10) / 10),
    permissionSandboxing: Math.min(2.0, Math.round(permissionSandboxing * 10) / 10),
    documentationCompliance: Math.min(1.5, Math.round(documentationCompliance * 10) / 10),
    securityAudit: Math.min(2.0, Math.round(securityAudit * 10) / 10),
  };

  let totalScore =
    breakdown.codeProvenance +
    breakdown.packageVerification +
    breakdown.permissionSandboxing +
    breakdown.documentationCompliance +
    breakdown.securityAudit;

  // Transparent metadata completeness penalties
  if (!repositoryUrl) totalScore -= 1.0;
  if (!hasPackages) totalScore -= 0.8;
  if (title.toLowerCase() === 'mcp' || name.endsWith('/mcp')) totalScore -= 0.5;

  totalScore = Math.max(1.5, Math.min(10.0, Math.round(totalScore * 10) / 10));

  let rating: TrustScoreResult['rating'] = 'Moderate';
  if (totalScore >= 9.0) rating = 'Very High';
  else if (totalScore >= 7.5) rating = 'High';
  else if (totalScore >= 5.5) rating = 'Moderate';
  else rating = 'Caution';

  return { score: totalScore, rating, breakdown };
}

export type MaintenanceGrade = 'A' | 'B' | 'C' | 'D' | 'F';

export interface RepoHealthMetrics {
  stars?: number | null;
  pushedAt?: string;
  commitVelocity?: number;
  openClosedIssueRatio?: number;
  contributorCount?: number;
  archived?: boolean;
  licenseSpdx?: string;
}

export interface MaintenanceTelemetry {
  maintenanceGrade: MaintenanceGrade;
  busFactorScore: number;
  commitVelocity: number;
  openClosedIssueRatio: number;
  contributorCount: number;
  stars: number | null;
  pushedAt: string;
  archived: boolean;
}

/**
 * Compute an A–F Maintenance & Bus-Factor grade from cached/live GitHub repository telemetry
 * with a deterministic offline fallback when live API data is unavailable.
 */
export function calculateMaintenanceGrade(
  metrics: Partial<RepoHealthMetrics> = {},
  options: { fallbackDate?: string; isFirstParty?: boolean; hasRepo?: boolean } = {},
): MaintenanceTelemetry {
  const archived = Boolean(metrics.archived);
  const pushedAt =
    (typeof metrics.pushedAt === 'string' && metrics.pushedAt) ||
    options.fallbackDate ||
    new Date().toISOString();
  const contributorCount =
    typeof metrics.contributorCount === 'number' && Number.isFinite(metrics.contributorCount)
      ? Math.max(0, Math.round(metrics.contributorCount))
      : options.isFirstParty
        ? 4
        : options.hasRepo
          ? 2
          : 1;
  const commitVelocity =
    typeof metrics.commitVelocity === 'number' && Number.isFinite(metrics.commitVelocity)
      ? Math.max(0, Math.round(metrics.commitVelocity * 10) / 10)
      : options.isFirstParty
        ? 12
        : options.hasRepo
          ? 5
          : 1;
  const openClosedIssueRatio =
    typeof metrics.openClosedIssueRatio === 'number' &&
    Number.isFinite(metrics.openClosedIssueRatio)
      ? Math.max(0, Math.round(metrics.openClosedIssueRatio * 100) / 100)
      : options.isFirstParty
        ? 0.15
        : 0.35;
  const stars =
    typeof metrics.stars === 'number' && Number.isFinite(metrics.stars) ? metrics.stars : null;

  let points = 0;

  // 1. Recency (max 35)
  const ageDays = Math.max(0, Math.floor((Date.now() - new Date(pushedAt).getTime()) / 86400000));
  if (archived) {
    points += 0;
  } else if (!Number.isNaN(ageDays)) {
    if (ageDays <= 30) points += 35;
    else if (ageDays <= 90) points += 28;
    else if (ageDays <= 180) points += 18;
    else if (ageDays <= 365) points += 8;
  } else {
    points += 20;
  }

  // 2. Contributor Bus-Factor (max 25)
  if (contributorCount >= 10) points += 25;
  else if (contributorCount >= 5) points += 20;
  else if (contributorCount >= 2) points += 14;
  else points += 6;

  // 3. Commit Velocity (max 20)
  if (commitVelocity >= 10) points += 20;
  else if (commitVelocity >= 4) points += 15;
  else if (commitVelocity >= 1) points += 10;
  else points += 2;

  // 4. Issue Resolution Ratio (max 20)
  if (openClosedIssueRatio <= 0.25) points += 20;
  else if (openClosedIssueRatio <= 0.6) points += 14;
  else if (openClosedIssueRatio <= 1.0) points += 8;
  else points += 3;

  if (archived) {
    points = Math.min(points, 35);
  }

  let maintenanceGrade: MaintenanceGrade = 'F';
  if (points >= 85) maintenanceGrade = 'A';
  else if (points >= 70) maintenanceGrade = 'B';
  else if (points >= 55) maintenanceGrade = 'C';
  else if (points >= 40) maintenanceGrade = 'D';

  const busRaw = Math.min(
    10,
    Math.max(1, (contributorCount >= 5 ? 6 : contributorCount * 1.4) + Math.min(4, commitVelocity * 0.35)),
  );
  const busFactorScore = Math.round((archived ? Math.min(busRaw, 3) : busRaw) * 10) / 10;

  return {
    maintenanceGrade,
    busFactorScore,
    commitVelocity,
    openClosedIssueRatio,
    contributorCount,
    stars,
    pushedAt,
    archived,
  };
}
