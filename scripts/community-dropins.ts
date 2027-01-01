import * as fs from 'node:fs';
import * as path from 'node:path';
import { estimateTokenFootprint, synthesizeCapabilitiesForServer } from './introspect-server.js';
import { scanSecurityRisks } from './security-scanner.js';
import { calculateTrustScore } from './trust-score.js';

export type CanonicalMcpCategory =
  | 'security'
  | 'databases'
  | 'developer-tools'
  | 'monetization'
  | 'ai-agents'
  | 'cloud-infra'
  | 'productivity'
  | 'web-automation';

export interface CommunityDropinInput {
  id?: string;
  name?: string;
  title: string;
  description: string;
  repositoryUrl: string;
  category: string;
  installCommand?: string;
  packageIdentifier?: string;
  websiteUrl?: string;
  setupGuideUrl?: string;
  version?: string;
  license?: string;
  author?: string;
  remotes?: Array<{ type?: string; url?: string }>;
  capabilities?: { tools?: any[]; prompts?: any[]; resources?: any[] };
  serverJson?: Record<string, any>;
}

const VALID_CATEGORIES = new Set<CanonicalMcpCategory>([
  'security',
  'databases',
  'developer-tools',
  'monetization',
  'ai-agents',
  'cloud-infra',
  'productivity',
  'web-automation',
]);

const UNSAFE_SHELL_METACHARS = /[;&|`$<>()\r\n]/;

export function normalizeCategorySlug(cat: string): CanonicalMcpCategory {
  const c = String(cat || '').toLowerCase().trim();
  if (VALID_CATEGORIES.has(c as CanonicalMcpCategory)) return c as CanonicalMcpCategory;
  if (c.includes('sec') || c.includes('priv') || c.includes('guard')) return 'security';
  if (c.includes('data') || c.includes('sql') || c.includes('stor') || c.includes('cache')) return 'databases';
  if (c.includes('bill') || c.includes('monet') || c.includes('pay')) return 'monetization';
  if (c.includes('agent') || c.includes('orchestr') || c.includes('llm') || c.includes('ai')) return 'ai-agents';
  if (c.includes('cloud') || c.includes('devops') || c.includes('infra')) return 'cloud-infra';
  if (c.includes('prod') || c.includes('auto') || c.includes('collab')) return 'productivity';
  if (c.includes('web') || c.includes('scrap') || c.includes('brows')) return 'web-automation';
  return 'developer-tools';
}

export function extractAuthorFromRepoUrl(repositoryUrl: string): string {
  try {
    const parsed = new URL(String(repositoryUrl || '').trim());
    if (parsed.hostname === 'github.com' || parsed.hostname === 'gitlab.com') {
      const parts = parsed.pathname.split('/').filter(Boolean);
      if (parts.length > 0) return parts[0];
    }
  } catch {
    // fallback below
  }
  return 'Community';
}

export function parseInstallCommand(installCommand?: string): {
  runtimeCmd: 'npx' | 'uvx' | 'docker' | 'python';
  runtimeArgs: string[];
  packageIdentifier: string;
  terminal: string;
} | null {
  const raw = String(installCommand || '').trim();
  if (!raw || UNSAFE_SHELL_METACHARS.test(raw)) return null;

  const tokens = raw.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;

  const head = tokens[0].toLowerCase();
  if (head === 'npx') {
    const pkgTokens = tokens.slice(1).filter((t) => t !== '-y' && t !== '--yes');
    const pkg = pkgTokens[0] || '';
    if (!pkg) return null;
    return {
      runtimeCmd: 'npx',
      runtimeArgs: ['-y', ...tokens.slice(1).filter((t) => t !== '-y' && t !== '--yes')],
      packageIdentifier: pkg,
      terminal: `npx -y ${tokens.slice(1).filter((t) => t !== '-y' && t !== '--yes').join(' ')}`,
    };
  }
  if (head === 'uvx') {
    const pkg = tokens[1] || '';
    if (!pkg) return null;
    return {
      runtimeCmd: 'uvx',
      runtimeArgs: tokens.slice(1),
      packageIdentifier: pkg,
      terminal: `uvx ${tokens.slice(1).join(' ')}`,
    };
  }
  if (head === 'docker') {
    const nonFlags = tokens.slice(1).filter((t) => !t.startsWith('-') && t !== 'run');
    const pkg = nonFlags[nonFlags.length - 1] || '';
    return {
      runtimeCmd: 'docker',
      runtimeArgs: tokens.slice(1),
      packageIdentifier: pkg,
      terminal: raw,
    };
  }
  if (head === 'python' || head === 'python3') {
    const rest = tokens.slice(1);
    const pkg = rest.find((t) => !t.startsWith('-')) || '';
    return {
      runtimeCmd: 'python',
      runtimeArgs: rest,
      packageIdentifier: pkg,
      terminal: raw,
    };
  }
  if (head === 'pip' || head === 'pipx') {
    const rest = tokens.slice(1).filter((t) => t !== 'install');
    const pkg = rest[0] || '';
    if (!pkg) return null;
    return {
      runtimeCmd: 'uvx',
      runtimeArgs: [pkg],
      packageIdentifier: pkg,
      terminal: `uvx ${pkg}`,
    };
  }

  return null;
}

export function validateCommunityDropin(raw: any, sourceFile: string): string[] {
  const issues: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return [`${sourceFile}: must be a JSON object`];
  }

  const serverId = String(raw.id || raw.name || '').trim();
  if (serverId.length < 2 || serverId.length > 140) {
    issues.push(`${sourceFile}: "id" (or "name") must be 2–140 characters`);
  }

  if (typeof raw.title !== 'string' || raw.title.trim().length < 2) {
    issues.push(`${sourceFile}: "title" must be at least 2 characters`);
  }

  if (typeof raw.description !== 'string' || raw.description.trim().length < 10) {
    issues.push(`${sourceFile}: "description" must be at least 10 characters`);
  }

  if (typeof raw.repositoryUrl !== 'string') {
    issues.push(`${sourceFile}: "repositoryUrl" must be an http(s) URL`);
  } else {
    try {
      const parsed = new URL(raw.repositoryUrl.trim());
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        issues.push(`${sourceFile}: "repositoryUrl" must use http or https`);
      }
    } catch {
      issues.push(`${sourceFile}: "repositoryUrl" is not a valid URL`);
    }
  }

  if (raw.websiteUrl) {
    try {
      const parsedWeb = new URL(String(raw.websiteUrl).trim());
      if (parsedWeb.protocol !== 'https:' && parsedWeb.protocol !== 'http:') {
        issues.push(`${sourceFile}: "websiteUrl" must use http or https`);
      }
    } catch {
      issues.push(`${sourceFile}: "websiteUrl" is not a valid URL`);
    }
  }

  if (typeof raw.category !== 'string' || raw.category.trim().length < 2) {
    issues.push(`${sourceFile}: missing required "category"`);
  }

  if (raw.installCommand !== undefined && typeof raw.installCommand !== 'string') {
    issues.push(`${sourceFile}: "installCommand" must be a string`);
  } else if (typeof raw.installCommand === 'string' && raw.installCommand.trim()) {
    if (UNSAFE_SHELL_METACHARS.test(raw.installCommand)) {
      issues.push(`${sourceFile}: "installCommand" contains disallowed shell metacharacters`);
    }
  }

  return issues;
}

export function normalizeCommunityDropin(raw: CommunityDropinInput): Record<string, any> {
  const serverJson = raw.serverJson && typeof raw.serverJson === 'object' ? raw.serverJson : undefined;
  const serverId = String(raw.id || raw.name || serverJson?.name || '').trim();
  const title = String(raw.title || serverJson?.title || serverId).trim();
  const description = String(
    raw.description || serverJson?.description || 'Model Context Protocol server for autonomous AI workflows.',
  ).trim();
  const category = normalizeCategorySlug(raw.category || serverJson?.category || 'developer-tools');
  const repositoryUrl = String(raw.repositoryUrl || serverJson?.repositoryUrl || serverJson?.repository?.url || '').trim();
  const websiteUrl = String(raw.websiteUrl || serverJson?.websiteUrl || serverJson?.website || '').trim();
  const author = String(raw.author || extractAuthorFromRepoUrl(repositoryUrl)).trim() || 'Community';

  const remotes = Array.isArray(raw.remotes)
    ? raw.remotes
    : Array.isArray(serverJson?.remotes)
      ? serverJson.remotes
      : undefined;
  const hasExplicitPackage = Boolean(
    raw.packageIdentifier ||
      (Array.isArray(serverJson?.packages) && serverJson.packages.length > 0) ||
      raw.installCommand,
  );
  const isRemoteOnly = Boolean(Array.isArray(remotes) && remotes.length > 0 && !hasExplicitPackage);
  const primaryRemoteUrl = isRemoteOnly ? String(remotes![0]?.url || '').trim() : '';
  const primaryRemoteType = isRemoteOnly ? String(remotes![0]?.type || 'streamable-http').trim() : '';

  let packageId = String(raw.packageIdentifier || '').trim();
  let version = String(raw.version || serverJson?.version || '1.0.0').trim();
  if (!packageId && Array.isArray(serverJson?.packages) && serverJson.packages.length > 0) {
    packageId = String(serverJson.packages[0].identifier || '').trim();
    version = String(serverJson.packages[0].version || version).trim();
  }

  const parsedInstall = parseInstallCommand(raw.installCommand);
  if (!packageId && parsedInstall?.packageIdentifier) {
    packageId = parsedInstall.packageIdentifier;
  }
  const sourceOnly = !packageId && !isRemoteOnly && !parsedInstall;
  const setupGuideUrl = raw.setupGuideUrl || websiteUrl || (sourceOnly ? repositoryUrl : '');
  if (isRemoteOnly) packageId = primaryRemoteUrl;

  const secScan = scanSecurityRisks({
    id: serverId,
    name: serverId,
    title,
    description,
    category,
    author,
    repositoryUrl,
    packageIdentifier: packageId,
    installCommand: raw.installCommand,
    remotes,
    transportType: primaryRemoteType || undefined,
    runtime: sourceOnly ? 'source' : isRemoteOnly ? 'remote' : undefined,
  });

  const caps = sourceOnly || isRemoteOnly
    ? {
        tools: Array.isArray(raw.capabilities?.tools) ? raw.capabilities.tools : [],
        prompts: Array.isArray(raw.capabilities?.prompts) ? raw.capabilities.prompts : [],
        resources: Array.isArray(raw.capabilities?.resources) ? raw.capabilities.resources : [],
      }
    : synthesizeCapabilitiesForServer({
        id: serverId,
        name: serverId,
        title,
        description,
        category,
        author,
        repositoryUrl,
        packageIdentifier: packageId,
      });

  const footprint = estimateTokenFootprint({
    tools: caps.tools,
    prompts: caps.prompts,
    resources: caps.resources,
  });

  const normalizedRiskForTrust: 'Low' | 'Moderate' | 'High' =
    secScan.riskTier === 'High' ? 'High' : secScan.riskTier === 'Low' ? 'Low' : 'Moderate';

  const trustEval = calculateTrustScore({
    name: serverId,
    title,
    description,
    repositoryUrl,
    websiteUrl,
    packageIdentifier: packageId,
    hasPackages: Boolean(packageId),
    transportType: secScan.transportType,
    riskTier: normalizedRiskForTrust,
  });

  const shortName = (serverId.split('/').pop() || 'server').toLowerCase().replace(/[^a-z0-9_-]/g, '-');
  const runtimeCmd = isRemoteOnly
    ? 'remote'
    : parsedInstall?.runtimeCmd ||
      (secScan.runtime === 'uvx'
        ? 'uvx'
        : secScan.runtime === 'docker'
          ? 'docker'
          : secScan.runtime === 'python'
            ? 'python'
            : 'npx');
  const runtimeArgs = isRemoteOnly
    ? []
    : parsedInstall?.runtimeArgs || (runtimeCmd === 'npx' ? ['-y', packageId] : [packageId]);

  const defaultEnvObj: Record<string, string> = {};
  if (!isRemoteOnly) {
    for (const ev of secScan.envVars) {
      defaultEnvObj[ev.name] = `<INSERT_${ev.name}>`;
    }
  }

  const envSpread = Object.keys(defaultEnvObj).length > 0 ? { env: defaultEnvObj } : {};
  const terminal = isRemoteOnly
    ? primaryRemoteUrl
    : parsedInstall?.terminal ||
      (runtimeCmd === 'npx'
        ? `npx -y ${packageId}`
        : runtimeCmd === 'uvx'
          ? `uvx ${packageId}`
          : `${runtimeCmd} ${packageId}`);

  const remoteClientConfig = isRemoteOnly
    ? JSON.stringify(
        {
          mcpServers: {
            [shortName]: {
              url: primaryRemoteUrl,
            },
          },
        },
        null,
        2,
      )
    : '';

  const installSnippets = sourceOnly
    ? { terminal: '', claudeDesktop: '', cursorMcp: '', windsurf: '' }
    : isRemoteOnly
    ? {
        claudeDesktop: remoteClientConfig,
        cursorMcp: JSON.stringify({ url: primaryRemoteUrl }, null, 2),
        windsurf: remoteClientConfig,
        terminal: primaryRemoteUrl,
      }
    : {
        claudeDesktop: JSON.stringify(
          {
            mcpServers: {
              [shortName]: {
                command: runtimeCmd,
                args: runtimeArgs,
                ...envSpread,
              },
            },
          },
          null,
          2,
        ),
        cursorMcp: JSON.stringify(
          {
            command: runtimeCmd,
            args: runtimeArgs,
            ...envSpread,
          },
          null,
          2,
        ),
        windsurf: JSON.stringify(
          {
            mcpServers: {
              [shortName]: {
                command: runtimeCmd,
                args: runtimeArgs,
                ...envSpread,
              },
            },
          },
          null,
          2,
        ),
        terminal,
      };

  return {
    id: serverId,
    name: serverId,
    title,
    description,
    version,
    category,
    author,
    repositoryUrl,
    websiteUrl,
    isOfficialLatest: true,
    publishedAt: new Date().toISOString(),
    trustScore: trustEval.score,
    securityRating: trustEval.rating,
    riskTier: secScan.riskTier,
    safetyBadges: secScan.safetyBadges,
    safetyFlags: secScan.safetyFlags,
    envVars: isRemoteOnly ? [] : secScan.envVars,
    capabilities: caps,
    tokenFootprint: footprint,
    trustBreakdown: trustEval.breakdown,
    reviewsCount: 0,
    averageRating: 0,
    estimatedInstalls: 0,
    transportType: secScan.transportType,
    runtime: isRemoteOnly ? 'remote' : (parsedInstall?.runtimeCmd || secScan.runtime),
    packageIdentifier: packageId,
    ...(remotes ? { remotes } : {}),
    ...(setupGuideUrl ? { setupGuideUrl } : {}),
    installSnippets,
    communityDropin: true,
  };
}

export function loadCommunityDropins(dataDir = path.resolve(process.cwd(), 'data')): Array<Record<string, any>> {
  const communityDir = path.join(dataDir, 'community');
  if (!fs.existsSync(communityDir)) return [];

  const files = fs
    .readdirSync(communityDir)
    .filter((f) => f.endsWith('.json'))
    .sort();

  const entries: Array<Record<string, any>> = [];
  for (const file of files) {
    const fullPath = path.join(communityDir, file);
    const raw = JSON.parse(fs.readFileSync(fullPath, 'utf-8'));
    const errors = validateCommunityDropin(raw, path.join('data', 'community', file));
    if (errors.length > 0) {
      throw new Error(errors.join('; '));
    }
    entries.push(normalizeCommunityDropin(raw));
  }
  return entries;
}

export function mergeCatalogWithCommunityDropins<T extends Record<string, any>>(
  baseCatalog: T[],
  dataDir = path.resolve(process.cwd(), 'data'),
): T[] {
  const dropins = loadCommunityDropins(dataDir);
  if (dropins.length === 0) return baseCatalog;

  const merged = [...baseCatalog];
  for (const dropin of dropins) {
    const normId = String(dropin.id || '').toLowerCase();
    const normRepo = String(dropin.repositoryUrl || '').replace(/\/+$/, '').toLowerCase();
    const existingIdx = merged.findIndex(
      (s) =>
        String(s.id || '').toLowerCase() === normId ||
        String(s.name || '').toLowerCase() === normId ||
        (normRepo && String(s.repositoryUrl || '').replace(/\/+$/, '').toLowerCase() === normRepo),
    );
    if (existingIdx >= 0) {
      merged[existingIdx] = { ...merged[existingIdx], ...dropin };
    } else {
      merged.push(dropin as unknown as T);
    }
  }
  return merged;
}

export function loadMergedCatalog<T extends Record<string, any> = Record<string, any>>(
  dataDir = path.resolve(process.cwd(), 'data'),
): T[] {
  const catalogPath = path.join(dataDir, 'catalog.json');
  const baseCatalog: T[] = fs.existsSync(catalogPath)
    ? JSON.parse(fs.readFileSync(catalogPath, 'utf-8'))
    : [];
  return mergeCatalogWithCommunityDropins(baseCatalog, dataDir);
}
