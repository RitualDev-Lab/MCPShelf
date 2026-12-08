import fs from 'node:fs';
import path from 'node:path';
import { scanSecurityRisks } from './security-scanner.js';
import { synthesizeCapabilitiesForServer, estimateTokenFootprint } from './introspect-server.js';
import { slugify } from './generate-badges.js';
import { calculateTrustScore } from './trust-score.js';
import { extractAuthorFromRepoUrl, normalizeCategorySlug, normalizeCommunityDropin, parseInstallCommand } from './community-dropins.js';

interface RawSubmission {
  serverId?: string;
  title?: string;
  description?: string;
  category?: string;
  repository?: string;
  websiteUrl?: string;
  serverJson?: string;
}

function parseFormBody(body: string): Record<string, string> {
  const sections: Record<string, string> = {};
  const lines = body.split('\n');
  let currentKey = '';
  let currentVal: string[] = [];

  const clean = (val: string) => {
    const trimmed = val.trim();
    return trimmed === '_No response_' ? '' : trimmed;
  };

  for (const line of lines) {
    if (line.startsWith('### ')) {
      if (currentKey) {
        sections[currentKey.toLowerCase()] = clean(currentVal.join('\n'));
      }
      currentKey = line.replace(/^###\s+/, '').trim();
      currentVal = [];
    } else {
      currentVal.push(line);
    }
  }
  if (currentKey) {
    sections[currentKey.toLowerCase()] = clean(currentVal.join('\n'));
  }
  return sections;
}

function extractEmbeddedJson(text: string): Record<string, any> | null {
  const match = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (match && match[1]) {
    try {
      return JSON.parse(match[1]);
    } catch {
      // Ignore
    }
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function normalizeCategory(cat: string): string {
  const c = (cat || '').toLowerCase();
  if (c.includes('sec') || c.includes('priv') || c.includes('guard')) return 'security';
  if (c.includes('data') || c.includes('sql') || c.includes('stor')) return 'databases';
  if (c.includes('bill') || c.includes('monet') || c.includes('pay')) return 'monetization';
  if (c.includes('agent') || c.includes('orchestr') || c.includes('llm') || c.includes('ai')) return 'ai-agents';
  if (c.includes('cloud') || c.includes('devops') || c.includes('infra')) return 'cloud-infra';
  if (c.includes('prod') || c.includes('auto') || c.includes('collab')) return 'productivity';
  if (c.includes('web') || c.includes('scrap') || c.includes('brows')) return 'web-automation';
  return 'developer-tools';
}

export function processSubmissionData(
  issueBody: string,
  options: { dropinOnly?: boolean } = {},
): { server: any; slug: string; dropinPath?: string } {
  const form = parseFormBody(issueBody);

  const rawServerId = form['server identifier / package name'] || form['server_id'] || form['identifier'] || '';
  const rawTitle = form['human-readable title'] || form['title'] || form['server name'] || '';
  const rawDesc = form['detailed description'] || form['description'] || '';
  const rawCategory = form['category'] || 'developer-tools';
  const rawRepo = form['source code repository url'] || form['repository'] || form['repo'] || '';
  const rawInstallCmd =
    form['install command (optional — npx / uvx / docker)'] ||
    form['install command'] ||
    form['install_command'] ||
    '';
  const rawServerJson =
    form['official server.json manifest (optional)'] ||
    form['official server.json manifest'] ||
    form['server_json'] ||
    '';

  const parsedJson = rawServerJson ? extractEmbeddedJson(rawServerJson) : null;
  const normalizedCategory = normalizeCategorySlug(rawCategory || parsedJson?.category || 'developer-tools');

  const dropinInput = {
    id: (rawServerId || parsedJson?.name || rawTitle.toLowerCase().replace(/[^a-z0-9_-]/g, '-')).trim(),
    title: (rawTitle || parsedJson?.title || rawServerId).trim(),
    description: (rawDesc || parsedJson?.description || 'Model Context Protocol Server for autonomous AI workflows.').trim(),
    category: normalizedCategory,
    repositoryUrl: (rawRepo || parsedJson?.repositoryUrl || '').trim(),
    ...(rawInstallCmd ? { installCommand: rawInstallCmd.trim() } : {}),
    ...(parsedJson?.websiteUrl ? { websiteUrl: parsedJson.websiteUrl } : {}),
    ...(parsedJson?.version ? { version: parsedJson.version } : {}),
    ...(parsedJson ? { serverJson: parsedJson } : {}),
  };

  const parsedInstall = parseInstallCommand(rawInstallCmd);
  const author = extractAuthorFromRepoUrl(dropinInput.repositoryUrl);
  const finalServer = normalizeCommunityDropin({ ...dropinInput, author });
  const serverId = finalServer.id;
  const title = finalServer.title;
  const totalScore = finalServer.trustScore;
  if (parsedInstall) {
    finalServer.runtime = parsedInstall.runtimeCmd;
  }

  const slug = slugify(serverId);
  let dropinPath: string | undefined;

  if (options.dropinOnly) {
    const communityDir = path.resolve(process.cwd(), 'data', 'community');
    fs.mkdirSync(communityDir, { recursive: true });
    dropinPath = path.join(communityDir, `${slug}.json`);
    const cleanDropin = {
      id: dropinInput.id,
      title: dropinInput.title,
      description: dropinInput.description,
      repositoryUrl: dropinInput.repositoryUrl,
      category: dropinInput.category,
      ...(dropinInput.installCommand ? { installCommand: dropinInput.installCommand } : {}),
      ...(dropinInput.websiteUrl ? { websiteUrl: dropinInput.websiteUrl } : {}),
      ...(dropinInput.serverJson ? { serverJson: dropinInput.serverJson } : {}),
    };
    fs.writeFileSync(dropinPath, JSON.stringify(cleanDropin, null, 2) + '\n', 'utf8');
  } else {
    // Upsert into data/catalog.json
    const catalogPath = path.resolve(process.cwd(), 'data', 'catalog.json');
    const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));

    const existingIdx = catalog.findIndex((s: any) => s.id === serverId || s.name === serverId);
    if (existingIdx >= 0) {
      catalog[existingIdx] = { ...catalog[existingIdx], ...finalServer };
      console.log(`🔄 Updated existing server entry for ${serverId}`);
    } else {
      catalog.push(finalServer);
      console.log(`✨ Added new server entry for ${serverId}`);
    }

    fs.writeFileSync(catalogPath, JSON.stringify(catalog, null, 2) + '\n', 'utf8');
  }

  // Audit log into data/submissions.json
  const submissionsPath = path.resolve(process.cwd(), 'data', 'submissions.json');
  let submissions: any[] = [];
  if (fs.existsSync(submissionsPath)) {
    try {
      submissions = JSON.parse(fs.readFileSync(submissionsPath, 'utf8'));
    } catch {
      submissions = [];
    }
  }

  submissions.push({
    id: `sub_${Date.now()}`,
    serverId,
    title,
    submittedAt: new Date().toISOString(),
    status: 'pending_pr',
    trustScore: totalScore,
    slug
  });

  fs.writeFileSync(submissionsPath, JSON.stringify(submissions, null, 2) + '\n', 'utf8');

  return { server: finalServer, slug, dropinPath };
}

// Execution
async function main() {
  const issueBody = process.env.ISSUE_BODY || '';
  if (!issueBody) {
    console.warn('⚠️ No ISSUE_BODY provided. Exiting.');
    return;
  }

  const dropinOnly = process.argv.includes('--dropin');
  console.log('🤖 [MCPShelf Pipeline] Processing community submission from issue...');
  const { server, slug } = processSubmissionData(issueBody, { dropinOnly });

  console.log(`✅ Successfully processed submission for ${server.title} (${server.id})!`);
  console.log(`Slug: ${slug}`);

  // Set GitHub Actions output if in GHA environment
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(
      process.env.GITHUB_OUTPUT,
      `server_id=${server.id}\nserver_slug=${slug}\nserver_title=${server.title}\n`,
    );
  }
}

if (import.meta.url.endsWith(process.argv[1]) || process.argv[1]?.includes('process-submission')) {
  main().catch(err => {
    console.error('Submission error:', err);
    process.exit(1);
  });
}
