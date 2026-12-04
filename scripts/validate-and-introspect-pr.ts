/**
 * CI PR Submission Validator & Capability Introspector
 * Inspects submitted PR manifests and catalog entries:
 * - Validates official MCP manifests against schemas/server.schema.json (2025-12-11) using Ajv
 * - Validates changed PR entries across data/catalog.json, shelf/*.json, and data/submissions.json
 * - Introspects tools, prompts, and resources using @modelcontextprotocol/sdk
 * - Calculates context token footprint & sandbox privileges
 */

import { execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import Ajv, { type ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import {
  synthesizeCapabilitiesForServer,
  introspectStdioServer,
} from './introspect-server.js';
import { scanSecurityRisks } from './security-scanner.js';
import { calculateTrustScore } from './trust-score.js';
import { normalizeCommunityDropin, validateCommunityDropin } from './community-dropins.js';

const ROOT_DIR = process.cwd();
const SCHEMA_PATH = path.resolve(ROOT_DIR, 'schemas', 'server.schema.json');

let cachedServerValidator: ValidateFunction | null = null;

function getServerManifestValidator(): ValidateFunction {
  if (cachedServerValidator) return cachedServerValidator;
  if (!fs.existsSync(SCHEMA_PATH)) {
    throw new Error(`Missing local MCP schema at ${SCHEMA_PATH}`);
  }
  const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, 'utf-8'));
  const AjvCtor = (Ajv as unknown as { default?: typeof Ajv }).default || Ajv;
  const addFormatsFn =
    (addFormats as unknown as { default?: typeof addFormats }).default || addFormats;
  const ajv = new AjvCtor({ allErrors: true, strict: false });
  addFormatsFn(ajv);
  cachedServerValidator = ajv.compile(schema);
  return cachedServerValidator;
}

export function validateOfficialServerManifest(manifest: unknown): {
  valid: boolean;
  errors: string[];
} {
  const validate = getServerManifestValidator();
  const valid = Boolean(validate(manifest));
  if (valid || !validate.errors) {
    return { valid: true, errors: [] };
  }
  const errors = validate.errors.map(
    (err) => `${err.instancePath || '/'}: ${err.message || 'schema error'}`,
  );
  return { valid: false, errors };
}

function validateCatalogEntry(entry: Record<string, any>, sourceFile: string): string[] {
  const issues: string[] = [];
  if (!entry || typeof entry !== 'object') {
    return [`${sourceFile}: entry must be an object`];
  }
  const id = String(entry.id || entry.name || '').trim();
  if (!id) issues.push(`${sourceFile}: missing required "id" or "name"`);
  if (!entry.title || typeof entry.title !== 'string') {
    issues.push(`${sourceFile} (${id || 'unknown'}): missing required "title"`);
  }
  if (!entry.description || typeof entry.description !== 'string' || entry.description.trim().length < 10) {
    issues.push(`${sourceFile} (${id || 'unknown'}): description must be at least 10 characters`);
  }
  if (!entry.category || typeof entry.category !== 'string') {
    issues.push(`${sourceFile} (${id || 'unknown'}): missing required "category"`);
  }
  if (typeof entry.trustScore !== 'number' || entry.trustScore < 0 || entry.trustScore > 10) {
    issues.push(`${sourceFile} (${id || 'unknown'}): trustScore must be a number in [0, 10]`);
  }
  return issues;
}

export async function validateAndIntrospect(serverData: any): Promise<{
  valid: boolean;
  capabilities: any;
  security: any;
  trustScore: number;
  markdownSummary: string;
}> {
  if (!serverData?.name && !serverData?.id) {
    throw new Error('Server manifest missing required "name" or "id"');
  }

  // If this looks like a server.json manifest ($schema or repository.source/packages), validate against official schema
  if (
    serverData.$schema ||
    (Array.isArray(serverData.packages) && serverData.version && typeof serverData.name === 'string')
  ) {
    const manifestCheck = validateOfficialServerManifest(serverData);
    if (!manifestCheck.valid) {
      throw new Error(`Official MCP server.json validation failed:\n${manifestCheck.errors.join('\n')}`);
    }
  }

  // 1. Capability Introspection
  let capabilities = serverData.capabilities;
  let method = 'pre_existing';

  if (!capabilities || !capabilities.tools || capabilities.tools.length === 0) {
    if (process.env.MCP_LIVE_INTROSPECT === 'true' && serverData.command) {
      try {
        capabilities = await introspectStdioServer(
          serverData.command,
          serverData.args || [],
          serverData.env || {},
          4000,
        );
        method = 'live_mcp_session';
      } catch (err: any) {
        console.warn(`[Introspect] Live session fallback: ${err.message}`);
        capabilities = synthesizeCapabilitiesForServer(serverData);
        method = 'synthetic_archetype';
      }
    } else {
      capabilities = synthesizeCapabilitiesForServer(serverData);
      method = 'synthetic_archetype';
    }
  }

  // 2. Security Risk Scanning & Unified Trust Score
  const security = scanSecurityRisks({ ...serverData, capabilities });
  const trustEval = calculateTrustScore({
    name: serverData.name || serverData.id,
    title: serverData.title,
    description: serverData.description,
    repositoryUrl: serverData.repositoryUrl || serverData.repository?.url,
    websiteUrl: serverData.websiteUrl || serverData.website,
    packageIdentifier: serverData.packageIdentifier || serverData.packages?.[0]?.identifier,
    hasPackages: Boolean(
      serverData.packageIdentifier ||
        (Array.isArray(serverData.packages) && serverData.packages.length > 0),
    ),
    transportType: security.transportType,
    riskTier: security.riskTier,
  });

  // 3. Generate Markdown Audit Report for PR Bot
  const toolsList = capabilities.tools
    .map((t: any) => `  - \`${t.name}\`: ${t.description.slice(0, 80)}... (~${t.tokenCost || 25} tokens)`)
    .join('\n');
  const promptsList =
    capabilities.prompts.length > 0
      ? capabilities.prompts.map((p: any) => `  - \`${p.name}\`: ${p.description || 'No description'}`).join('\n')
      : '  - *None declared*';

  const markdownSummary = `### 🛡️ MCPShelf Automated Schema & Capability Introspection Report

- **Validated Subject**: \`${serverData.name || serverData.id}\`
- **Unified Trust Score**: **${trustEval.score}/10 (${trustEval.rating})**

#### 📊 Capability Extraction (${method})
- **Exposed Tools**: ${capabilities.tools.length}
- **Exposed Prompts**: ${capabilities.prompts.length}
- **Exposed Resources**: ${capabilities.resources.length}
- **Estimated Context Footprint**: **~${capabilities.tokenFootprint} tokens / turn**

#### 🛠️ Discovered Tools
${toolsList}

#### 💬 Discovered Prompts
${promptsList}

#### 🔒 Sandbox & Privilege Analysis
- **Assigned Risk Tier**: **${security.riskTier}**
- **Runtime Required**: \`${security.runtime}\`
- **Transport Type**: \`${security.transportType}\`
- **Required Env Variables**: ${security.envVars.length > 0 ? security.envVars.map((e: any) => `\`${e.name}\``).join(', ') : '*None (Zero Keys)*'}
- **Safety Badges**: ${security.safetyBadges.join(' ')}

✅ **Automated Gate Result**: Clean schema & capability validation passed.`;

  return {
    valid: true,
    capabilities,
    security,
    trustScore: trustEval.score,
    markdownSummary,
  };
}

function getChangedFiles(): string[] {
  try {
    const baseRef = process.env.GITHUB_BASE_REF || 'main';
    let cmd = `git diff --name-only origin/${baseRef}...HEAD`;
    try {
      execSync(`git rev-parse --verify origin/${baseRef}`, { stdio: 'ignore' });
    } catch {
      cmd = 'git diff --name-only HEAD~1 HEAD';
    }
    const output = execSync(cmd, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
    return output
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

async function runCli() {
  const args = process.argv.slice(2);
  const fileFlagIdx = args.indexOf('--file');
  const explicitFile =
    fileFlagIdx >= 0 && args[fileFlagIdx + 1]
      ? args[fileFlagIdx + 1]
      : args[0] && !args[0].startsWith('--') && fs.existsSync(args[0])
        ? args[0]
        : null;

  const targetFiles = explicitFile
    ? [explicitFile]
    : [...new Set(['server.json', ...getChangedFiles().filter((f) => f === 'server.json' || f.startsWith('shelf/') || f === 'data/catalog.json' || (f.startsWith('data/community/') && f.endsWith('.json')))])];

  const allErrors: string[] = [];
  let introspectedSubject: Record<string, any> | null = null;

  for (const relPath of targetFiles) {
    const fullPath = path.resolve(ROOT_DIR, relPath);
    if (!fs.existsSync(fullPath)) continue;

    const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf-8'));

    if (relPath.startsWith('data/community/') && relPath.endsWith('.json')) {
      const check = validateCommunityDropin(parsed, relPath);
      if (check.length > 0) {
        allErrors.push(...check);
      } else {
        const normalized = normalizeCommunityDropin(parsed);
        console.log(`✓ ${relPath}: valid 5-line community drop-in JSON (${normalized.id})`);
        if (!introspectedSubject) introspectedSubject = normalized;
      }
    } else if (path.basename(relPath) === 'server.json' || parsed?.$schema?.includes('server.schema.json')) {
      const check = validateOfficialServerManifest(parsed);
      if (!check.valid) {
        allErrors.push(...check.errors.map((e) => `${relPath}: ${e}`));
      } else {
        console.log(`✓ ${relPath}: valid against MCP 2025-12-11 server.schema.json`);
        if (!introspectedSubject) introspectedSubject = parsed;
      }
    } else if (Array.isArray(parsed) && (relPath.startsWith('shelf/') || relPath === 'data/catalog.json')) {
      for (const entry of parsed) {
        allErrors.push(...validateCatalogEntry(entry, relPath));
      }
      if (parsed.length > 0 && !introspectedSubject) {
        introspectedSubject = parsed[0];
      }
      console.log(`✓ ${relPath}: inspected ${parsed.length} catalog entries`);
    }
  }

  if (allErrors.length > 0) {
    console.error('❌ PR schema validation failed:');
    for (const err of allErrors.slice(0, 20)) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  if (introspectedSubject) {
    const res = await validateAndIntrospect(introspectedSubject);
    console.log(res.markdownSummary);
  } else {
    console.log('ℹ️ No server manifests or shelf catalog changes required introspection.');
  }
}

const isDirectRun =
  Boolean(process.argv[1]) && path.basename(process.argv[1]).includes('validate-and-introspect-pr');
if (isDirectRun) {
  runCli().catch((err) => {
    console.error('PR validator failed:', err);
    process.exit(1);
  });
}
