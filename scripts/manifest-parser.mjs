import fs from 'node:fs';
import path from 'node:path';

export const ALLOWED_MCP_CATEGORIES = new Set([
  'security',
  'databases',
  'developer-tools',
  'monetization',
  'ai-agents',
  'cloud-infra',
  'productivity',
  'web-automation',
]);

function stripQuotes(val) {
  const s = String(val || '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

function parseScalar(raw) {
  const s = stripQuotes(raw);
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if (s.startsWith('[') && s.endsWith(']')) {
    return s
      .slice(1, -1)
      .split(',')
      .map((x) => stripQuotes(x))
      .filter(Boolean);
  }
  return s;
}

/**
 * Lightweight zero-dependency YAML subset parser for `.mcpshelf.yml` manifests.
 */
export function parseMcpManifestYaml(yamlText) {
  const result = {};
  const lines = String(yamlText || '').split(/\r?\n/);
  let activeArrayKey = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (activeArrayKey && trimmed.startsWith('- ')) {
      result[activeArrayKey].push(stripQuotes(trimmed.slice(2)));
      continue;
    }
    activeArrayKey = null;

    const kvMatch = rawLine.match(/^\s*([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (!kvMatch) continue;
    const key = kvMatch[1].trim();
    const rest = kvMatch[2].trim();
    if (!rest) {
      result[key] = [];
      activeArrayKey = key;
    } else {
      result[key] = parseScalar(rest);
    }
  }
  return result;
}

function isSafeHttpUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return false;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Validate parsed `.mcpshelf.yml` fields against `community-submission.schema.json` constraints.
 */
export function validateMcpManifest(manifest) {
  const errors = [];
  const rawId = typeof manifest.id === 'string' && manifest.id.trim()
    ? manifest.id.trim()
    : typeof manifest.name === 'string'
      ? manifest.name.trim()
      : '';
  const title = typeof manifest.title === 'string' ? manifest.title.trim() : '';
  const description = typeof manifest.description === 'string' ? manifest.description.trim() : '';
  const repositoryUrl = typeof manifest.repositoryUrl === 'string'
    ? manifest.repositoryUrl.trim()
    : typeof manifest.repository === 'string'
      ? manifest.repository.trim()
      : '';
  const category = typeof manifest.category === 'string' ? manifest.category.trim().toLowerCase() : '';
  const installCommand = typeof manifest.installCommand === 'string' ? manifest.installCommand.trim() : '';
  const websiteUrl = typeof manifest.websiteUrl === 'string' ? manifest.websiteUrl.trim() : '';
  const transportType = typeof manifest.transportType === 'string' ? manifest.transportType.trim().toLowerCase() : 'stdio';

  if (!rawId || rawId.length < 2 || rawId.length > 140) {
    errors.push('Field "id" (or "name") is required (2-140 chars), e.g. io.github.org/my-server');
  }
  if (!title || title.length < 2 || title.length > 160) {
    errors.push('Field "title" is required (2-160 chars).');
  }
  if (!description || description.length < 10 || description.length > 1000) {
    errors.push('Field "description" is required (10-1000 chars).');
  }
  if (!isSafeHttpUrl(repositoryUrl)) {
    errors.push('Field "repositoryUrl" must be a valid http:// or https:// URL.');
  }
  if (!category || !ALLOWED_MCP_CATEGORIES.has(category)) {
    errors.push(`Field "category" must be one of: ${Array.from(ALLOWED_MCP_CATEGORIES).join(', ')}`);
  }
  if (websiteUrl && !isSafeHttpUrl(websiteUrl)) {
    errors.push('Optional "websiteUrl" must be a valid http:// or https:// URL.');
  }
  if (installCommand && /[;|&`$><\n\r]/.test(installCommand)) {
    errors.push('Field "installCommand" must not contain shell chaining or redirection operators.');
  }
  if (!['stdio', 'sse', 'http'].includes(transportType)) {
    errors.push('Optional "transportType" must be one of: stdio, sse, http.');
  }

  const normalized = {
    id: rawId,
    title,
    description,
    repositoryUrl,
    category,
    ...(installCommand ? { installCommand } : {}),
    ...(manifest.packageIdentifier ? { packageIdentifier: String(manifest.packageIdentifier).trim() } : {}),
    ...(websiteUrl ? { websiteUrl } : {}),
    ...(manifest.version ? { version: String(manifest.version).trim() } : {}),
    ...(manifest.license ? { license: String(manifest.license).trim() } : {}),
    ...(manifest.author ? { author: String(manifest.author).trim() } : {}),
    ...(transportType ? { transportType } : {}),
  };

  return {
    valid: errors.length === 0,
    errors,
    normalized,
  };
}

export function buildMcpPrefilledIssueUrl(normalized) {
  const params = new URLSearchParams({
    template: '01_submit_server.yml',
    title: `[MCP Server Submission]: ${normalized.title || normalized.id}`,
    server_id: normalized.id,
    server_title: normalized.title,
    repository_url: normalized.repositoryUrl,
    category: normalized.category,
    description: normalized.description,
    ...(normalized.installCommand ? { install_command: normalized.installCommand } : {}),
  });
  return `https://github.com/RitualDev-Lab/MCPShelf/issues/new?${params.toString()}`;
}

export async function syncMcpManifest(options = {}) {
  const manifestPath = path.resolve(process.cwd(), options.manifestPath || '.mcpshelf.yml');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Manifest file not found: ${manifestPath}`);
  }

  const raw = fs.readFileSync(manifestPath, 'utf8');
  const parsed = parseMcpManifestYaml(raw);
  const validation = validateMcpManifest(parsed);
  if (!validation.valid) {
    throw new Error(`Invalid .mcpshelf.yml:\n- ${validation.errors.join('\n- ')}`);
  }

  const normalized = validation.normalized;
  const issueUrl = buildMcpPrefilledIssueUrl(normalized);
  const slug = normalized.id.replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase();

  if (options.dryRun) {
    return {
      valid: true,
      syncMode: 'dry_run',
      serverId: normalized.id,
      slug,
      normalized,
      issueUrl,
      prUrl: '',
    };
  }

  // Optional direct upstream PR via GitHub token (when PAT/App token with repo write access is provided)
  let prUrl = '';
  let syncMode = 'issue_fallback';

  if (options.githubToken) {
    const branchName = `auto-sync/${slug.slice(0, 48)}`;
    const filePath = `data/community/${slug}.json`;
    const fileContent = `${JSON.stringify(normalized, null, 2)}\n`;
    const ghHeaders = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${options.githubToken}`,
      'Content-Type': 'application/json',
      'User-Agent': 'MCPShelf-Sync-Action/1.0',
    };
    try {
      const refRes = await fetch('https://api.github.com/repos/RitualDev-Lab/MCPShelf/git/ref/heads/main', {
        headers: ghHeaders,
      });
      if (refRes.ok) {
        const refData = await refRes.json();
        const baseSha = refData?.object?.sha;
        if (baseSha) {
          await fetch('https://api.github.com/repos/RitualDev-Lab/MCPShelf/git/refs', {
            method: 'POST',
            headers: ghHeaders,
            body: JSON.stringify({ ref: `refs/heads/${branchName}`, sha: baseSha }),
          });
          const existingRes = await fetch(
            `https://api.github.com/repos/RitualDev-Lab/MCPShelf/contents/${filePath}?ref=${encodeURIComponent(branchName)}`,
            { headers: ghHeaders },
          );
          const existingJson = existingRes.ok ? await existingRes.json() : null;
          const putRes = await fetch(
            `https://api.github.com/repos/RitualDev-Lab/MCPShelf/contents/${filePath}`,
            {
              method: 'PUT',
              headers: ghHeaders,
              body: JSON.stringify({
                message: `chore(sync): auto-sync ${normalized.id} from .mcpshelf.yml`,
                content: Buffer.from(fileContent, 'utf8').toString('base64'),
                branch: branchName,
                ...(existingJson?.sha ? { sha: existingJson.sha } : {}),
              }),
            },
          );
          if (putRes.ok) {
            const prRes = await fetch('https://api.github.com/repos/RitualDev-Lab/MCPShelf/pulls', {
              method: 'POST',
              headers: ghHeaders,
              body: JSON.stringify({
                title: `chore(sync): update MCP server ${normalized.title} (${normalized.id})`,
                head: branchName,
                base: 'main',
                body: `Automated manifest sync from \`.mcpshelf.yml\`.\n\n- **ID**: \`${normalized.id}\`\n- **Category**: \`${normalized.category}\`\n- **Repository**: ${normalized.repositoryUrl}`,
              }),
            });
            if (prRes.ok) {
              const prJson = await prRes.json();
              prUrl = prJson.html_url || '';
              syncMode = 'pr';
            }
          }
        }
      }
    } catch {
      // Fallback to Edge Gateway API below
    }
  }

  if (!prUrl) {
    const endpoint = options.submissionEndpoint || 'https://mcp.ritualdev.in/api/v1/mcpshelf/submit';
    try {
      const apiRes = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target: 'mcpshelf',
          item: {
            name: normalized.id,
            title: normalized.title,
            description: normalized.description,
            repositoryUrl: normalized.repositoryUrl,
            category: normalized.category,
            websiteUrl: normalized.websiteUrl,
            packageIdentifier: normalized.packageIdentifier,
            transportType: normalized.transportType,
          },
        }),
      });
      if (apiRes.ok) {
        syncMode = 'api';
      }
    } catch {
      // Offline / network disabled fallback keeps prefilled issueUrl
    }
  }

  return {
    valid: true,
    syncMode,
    serverId: normalized.id,
    slug,
    normalized,
    issueUrl,
    prUrl,
  };
}
