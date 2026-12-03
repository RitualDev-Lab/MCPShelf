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
