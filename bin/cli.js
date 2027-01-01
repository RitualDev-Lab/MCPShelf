#!/usr/bin/env node

/**
 * MCPShelf CLI - Terminal Interface for Model Context Protocol Registry
 * Usage:
 *   npx @ritualdev-lab/mcpshelf search <query>
 *   npx @ritualdev-lab/mcpshelf compare <slug1> <slug2> [slug3]
 *   npx @ritualdev-lab/mcpshelf install <serverId>
 *   npx @ritualdev-lab/mcpshelf audit <serverId>
 *   npx @ritualdev-lab/mcpshelf submit <file>
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchExplorer } from './explorer.js';
import {
  buildAuditReport,
  buildComparisonReport,
  buildSearchReport,
  findServer,
  getCollectionShareUrl,
  getInstallCta,
  getPackageVersion,
  getServerPageUrl,
  loadCatalog,
} from './lib/cli-helpers.js';
import { installServer, remoteEndpoint } from './lib/ide-installer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const args = process.argv.slice(2);
const command = args[0] || 'help';

if (command === '--version' || command === '-v' || command === 'version') {
  console.log(`@ritualdev-lab/mcpshelf v${getPackageVersion()}`);
  process.exit(0);
}

// Delegate directly to stdio Model Context Protocol server when invoked with "mcp" or "serve"
if (command === 'mcp' || command === 'serve' || command === 'stdio') {
  import('./mcp.js');
} else {
  const catalog = loadCatalog();

  if (command === 'explore' || command === 'tui') {
    launchExplorer(catalog);
  } else if (command === 'search') {
    const query = args.slice(1).filter(a => !a.startsWith('-')).join(' ').toLowerCase().trim();
    const tokens = query.split(/\s+/).filter(Boolean);
    const jsonOutput = args.includes('--json');
    const markdownOutput = args.includes('--markdown');
    const shareOutput = args.includes('--share');

    if (tokens.length === 0) {
      console.log('Usage: mcpshelf search <query> [--markdown] [--share] [--json]');
      process.exit(1);
    }

    const matches = catalog.filter(s => {
      const text = `${s.id} ${s.name || ''} ${s.title} ${s.description} ${s.category || ''} ${s.author || ''}`.toLowerCase();
      return tokens.every(tok => text.includes(tok));
    });

    if (jsonOutput) {
      console.log(JSON.stringify(buildSearchReport(query, matches), null, 2));
    } else if (markdownOutput) {
      console.log(buildSearchReport(query, matches).markdown);
    } else {
      console.log(`\n🔍 Found ${matches.length} matching MCP server(s) for "${query}":\n`);
      const shown = matches.slice(0, 10);
      for (const s of shown) {
        const installs = Number(s.estimatedInstalls || 0).toLocaleString();
        const installCmd = s.installSnippets?.terminal || getInstallCta(s);
        console.log(`⚡ \x1b[1m${s.title}\x1b[0m (\x1b[36m${s.id}\x1b[0m)`);
        console.log(`   ${s.description}`);
        console.log(`   🛡️ Trust: \x1b[32m${s.trustScore}/10\x1b[0m | Installs: ${installs} | Category: ${s.category}`);
        console.log(`   Install: \x1b[33m${installCmd}\x1b[0m\n`);
      }
      if (shareOutput && shown.length > 0) {
        console.log(`🔗 Share collection: ${getCollectionShareUrl(shown)}`);
        console.log(`⚡ Next step: ${getInstallCta(shown[0])}\n`);
      }
    }
  } else if (command === 'compare') {
    const slugs = args.slice(1).filter(a => !a.startsWith('-'));
    const jsonOutput = args.includes('--json');

    if (slugs.length < 2) {
      console.log('Usage: mcpshelf compare <slug1> <slug2> [slug3] [--markdown|--json]');
      process.exit(1);
    }

    const selected = [];
    for (const slug of slugs.slice(0, 4)) {
      const s = findServer(catalog, slug);
      if (!s) {
        console.error(`\x1b[31mError: Server "${slug}" not found in MCPShelf catalog.\x1b[0m`);
        process.exit(1);
      }
      selected.push(s);
    }

    const report = buildComparisonReport(selected);
    if (jsonOutput) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(report.markdown);
    }
  } else if (command === 'install') {
    const id = args.slice(1).find(a => !a.startsWith('--'));
    const clientArg = args.find(a => a.startsWith('--client='))?.split('=')[1];
    const dryRun = args.includes('--dry-run');
    const applyWrite = args.includes('--write') || args.includes('--apply');
    const workspace = args.includes('--workspace');
    const jsonOutput = args.includes('--json');
    const printOnly =
      args.includes('--print') ||
      args.includes('--snippet') ||
      (Boolean(clientArg) && clientArg !== 'all' && clientArg !== 'auto' && !applyWrite && !dryRun && !jsonOutput);

    if (!id) {
      console.log('Usage: mcpshelf install <serverId> [--client=auto|all|claude|cursor|windsurf|zed|vscode|terminal] [--write] [--workspace] [--dry-run] [--print] [--json]');
      process.exit(1);
    }

    const s = findServer(catalog, id);
    if (!s) {
      console.error(`\x1b[31mError: Server "${id}" not found in MCPShelf catalog.\x1b[0m`);
      process.exit(1);
    }

    const remote = remoteEndpoint(s);
    if (clientArg === 'terminal' && remote) {
      console.log(jsonOutput ? JSON.stringify({ serverId: s.id, client: 'terminal', manualSetup: remote.manualSetup }) : remote.manualSetup);
    } else if (clientArg === 'terminal') {
      const cmd = s.installSnippets?.terminal || `npx -y ${s.packageIdentifier || s.id}`;
      if (jsonOutput) {
        console.log(JSON.stringify({ serverId: s.id, client: 'terminal', command: cmd }, null, 2));
      } else {
        console.log(cmd);
      }
    } else if (printOnly) {
      const target = clientArg || 'claude';
      console.log(`\n📦 Installation Configuration for \x1b[1m${s.title}\x1b[0m (${target}):\n`);
      const snippetHints = {
        cursor: 'Paste this into your ~/.cursor/mcp.json:',
        windsurf: 'Paste this into your ~/.codeium/windsurf/mcp_config.json:',
        zed: 'Paste this into your ~/.config/zed/settings.json:',
        vscode: 'Paste this into your ~/.vscode/mcp.json:',
        claude: 'Paste this into your claude_desktop_config.json:',
      };

      const outcome = installServer(s, { client: target, dryRun: true, workspace });
      const result = outcome.results[0];
      if (result?.manualSetup) {
        console.log(result.manualSetup);
      } else {
        console.log(snippetHints[target] || snippetHints.claude);
        console.log(JSON.stringify(result?.config || {}, null, 2));
        console.log(`\n💡 Tip: Run without --client or add --write to auto-inject directly into detected IDE configs.`);
      }
    } else {
      const outcome = installServer(s, {
        client: clientArg || 'auto',
        dryRun,
        workspace,
      });

      if (jsonOutput) {
        console.log(JSON.stringify(outcome, null, 2));
      } else if (outcome.noClientsDetected) {
        console.log(`\n⚠️  No local MCP IDE configs detected for "${s.title}".`);
        console.log('Pass --client=claude|cursor|windsurf|zed|vscode|all or --print to output config snippets.');
        if (remote) console.log(remote.manualSetup);
        else console.log('\nClaude Desktop snippet:\n' + (s.installSnippets?.claudeDesktop || JSON.stringify(installServer(s, { client: 'claude', dryRun: true }).results[0]?.config, null, 2)));
      } else {
        console.log(`\n⚡ ${dryRun ? '[Dry Run] ' : ''}${remote ? 'Setup for' : 'Installed'} \x1b[1m${s.title}\x1b[0m (${outcome.serverKey}):\n`);
        for (const res of outcome.results) {
          if (res.manualSetup) {
            console.log(`  ${res.client}: ${res.manualSetup}`);
            continue;
          }
          console.log(`  ✓ ${res.client.padEnd(9)} -> ${res.configPath}${res.backupPath ? ` (backup: ${path.basename(res.backupPath)})` : ''}`);
        }
        if (!remote && s.envVars && s.envVars.length > 0) {
          console.log(`\n🔑 Required env placeholders injected: ${s.envVars.map(e => e.name).join(', ')}`);
        }
      }
    }
  } else if (command === 'audit') {
    const id = args.slice(1).find(a => !a.startsWith('-'));
    const jsonOutput = args.includes('--json');
    const markdownOutput = args.includes('--markdown');
    const shareOutput = args.includes('--share');

    if (!id) {
      console.log('Usage: mcpshelf audit <serverId> [--markdown] [--share] [--json]');
      process.exit(1);
    }

    const s = findServer(catalog, id);
    if (!s) {
      console.error(`\x1b[31mError: Server "${id}" not found.\x1b[0m`);
      process.exit(1);
    }

    if (jsonOutput) {
      console.log(JSON.stringify(buildAuditReport(s), null, 2));
    } else if (markdownOutput) {
      console.log(buildAuditReport(s).markdown);
    } else {
      console.log(`\n🛡️  Security Audit Report for \x1b[1m${s.title}\x1b[0m`);
      console.log(`   Identifier: ${s.id} (v${s.version})`);
      console.log(`   Trust Score: \x1b[32m${s.trustScore}/10 (${s.securityRating})\x1b[0m`);
      console.log(`   Source Repository: ${s.repositoryUrl || 'None'}`);
      console.log(`   Package: ${s.packageIdentifier || 'None'} (${s.transportType} transport)`);
      if (s.trustBreakdown) {
        console.log(`   Audit Breakdown:`);
        console.log(`   • Code Provenance: ${s.trustBreakdown.codeProvenance ?? 2.0} / 2.5`);
        console.log(`   • Package Distribution: ${s.trustBreakdown.packageVerification ?? 1.5} / 2.0`);
        console.log(`   • Permission Sandboxing: ${s.trustBreakdown.permissionSandboxing ?? 1.5} / 2.0`);
        console.log(`   • Documentation & Schema: ${s.trustBreakdown.documentationCompliance ?? 1.0} / 1.5`);
        console.log(`   • Automated Security Scan: ${s.trustBreakdown.securityAudit ?? 2.0} / 2.0`);
      }
      console.log(`   Recommendation: ${s.trustScore >= 8.0 ? '\x1b[32mVERIFIED SAFE\x1b[0m' : s.trustScore >= 6.0 ? '\x1b[33mREVIEW PERMISSIONS\x1b[0m' : '\x1b[31mUNVERIFIED / PROCEED WITH CAUTION\x1b[0m'}`);
      if (shareOutput) {
        console.log(`   🔗 Shareable Audit: ${getServerPageUrl(s)}`);
        console.log(`   ⚡ Next Step: ${getInstallCta(s)}`);
      }
      console.log('');
    }
  } else if (command === 'serve-api' || command === 'api') {
    const portArg = args.find(a => a.startsWith('--port='))?.split('=')[1];
    const port = Number(portArg) || Number(process.env.PORT) || 4000;

    const distApiPath = path.join(__dirname, '..', 'dist', 'rest-api.js');
    const devApiPath = path.join(__dirname, '..', 'scripts', 'rest-api.ts');

    (async () => {
      try {
        if (fs.existsSync(distApiPath)) {
          const mod = await import('../dist/rest-api.js');
          mod.startApiServer(port);
          return;
        }
        if (fs.existsSync(devApiPath)) {
          const mod = await import('../scripts/rest-api.ts');
          mod.startApiServer(port);
          return;
        }
        throw new Error('REST API entrypoint not found in dist/rest-api.js or scripts/rest-api.ts');
      } catch (err) {
        console.error(`Could not start REST API server: ${err?.message || err}`);
        process.exit(1);
      }
    })();
  } else if (command === 'submit') {
    const filePath = args.slice(1).find(a => !a.startsWith('--'));
    const explicitTarget = args.find(a => a.startsWith('--target='))?.split('=')[1];
    const apiUrlArg = args.find(a => a.startsWith('--api-url='))?.slice('--api-url='.length);
    const apiKeyArg = args.find(a => a.startsWith('--api-key='))?.slice('--api-key='.length);
    const dryRun = args.includes('--dry-run');

    if (!filePath || !fs.existsSync(filePath)) {
      console.log('Usage: mcpshelf submit <path/to/manifest.json> [--target=mcpshelf|devshelf] [--api-url=<url>] [--api-key=<key>] [--dry-run]');
      process.exit(1);
    }

    const apiBaseUrl = (apiUrlArg || process.env.MCPSHELF_API_URL || 'https://api.ritualdev.in').replace(/\/+$/, '');
    const apiKey = apiKeyArg || process.env.MCPSHELF_API_KEY || '';

    (async () => {
      try {
        const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        const target = explicitTarget || raw.target || 'mcpshelf';
        if (!['mcpshelf', 'devshelf'].includes(target)) {
          throw new Error('target must be either "mcpshelf" or "devshelf"');
        }

        const sourceItem = (raw.item && typeof raw.item === 'object' && !Array.isArray(raw.item)) ? raw.item : raw;
        const itemName = String(sourceItem.name || sourceItem.id || sourceItem.title || '').trim();
        const itemDesc = String(sourceItem.description || '').trim();
        if (!itemName || !itemDesc) {
          throw new Error('Manifest must include non-empty "name" and "description" fields');
        }

        const item = {
          name: itemName,
          ...(sourceItem.title ? { title: String(sourceItem.title).trim() } : {}),
          description: itemDesc,
          category: String(sourceItem.category || 'developer-tools').trim(),
          ...(sourceItem.repositoryUrl || sourceItem.repository?.url
            ? { repositoryUrl: String(sourceItem.repositoryUrl || sourceItem.repository?.url).trim() }
            : {}),
          ...(sourceItem.websiteUrl || sourceItem.website
            ? { websiteUrl: String(sourceItem.websiteUrl || sourceItem.website).trim() }
            : {}),
          ...(sourceItem.packageIdentifier || sourceItem.packages?.[0]?.identifier
            ? { packageIdentifier: String(sourceItem.packageIdentifier || sourceItem.packages?.[0]?.identifier).trim() }
            : {}),
          ...(sourceItem.transportType || sourceItem.packages?.[0]?.transport?.type
            ? { transportType: String(sourceItem.transportType || sourceItem.packages?.[0]?.transport?.type).trim() }
            : {}),
        };

        for (const urlField of ['repositoryUrl', 'websiteUrl']) {
          if (item[urlField]) {
            let parsed;
            try {
              parsed = new URL(item[urlField]);
            } catch {
              throw new Error(`Invalid URL in ${urlField}: ${item[urlField]}`);
            }
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
              throw new Error(`${urlField} must use http or https protocol`);
            }
          }
        }

        if (target === 'devshelf' && !item.websiteUrl && !item.repositoryUrl) {
          throw new Error('DevShelf submissions require websiteUrl or repositoryUrl');
        }

        const payload = { target, item };
        console.log(`\n📤 Validating ${filePath} for [${target}]...`);
        console.log(`✅ Valid manifest: ${item.name}`);

        if (dryRun) {
          console.log('🧪 Dry-run mode enabled: skipping network submission.');
          console.log(JSON.stringify(payload, null, 2));
          return;
        }

        console.log(`🌐 Submitting to ${apiBaseUrl}/api/v1/submit...`);
        const headers = {
          'Content-Type': 'application/json',
          ...(apiKey ? { 'x-api-key': apiKey } : {}),
        };
        const res = await fetch(`${apiBaseUrl}/api/v1/submit`, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(15_000),
        });

        let data = null;
        try {
          data = await res.json();
        } catch {
          data = null;
        }

        if (!res.ok || !data?.success) {
          const reason = data?.error || `HTTP ${res.status} ${res.statusText}`;
          throw new Error(`Submission API rejected request: ${reason}`);
        }

        console.log(`🎉 Successfully queued! Submission ID: ${data.submissionId}`);
        if (data.trustScore !== undefined) {
          console.log(`🛡️ Initial Trust Score: ${data.trustScore}/10`);
        }
        if (data.message) {
          console.log(`ℹ️  ${data.message}`);
        }
      } catch (err) {
        console.error(`\x1b[31mSubmission Error: ${err?.message || err}\x1b[0m`);
        process.exit(1);
      }
    })();
  } else {
    console.log(`
⚡ \x1b[1mMCPShelf CLI\x1b[0m - Open MCP Registry & Marketplace (https://mcp.ritualdev.in)

Usage:
  mcpshelf mcp                        Launch stdio Model Context Protocol (MCP) server
  mcpshelf explore                    Launch interactive keyboard-driven TUI explorer
  mcpshelf search <query>             Search verified MCP servers (--markdown, --share, --json)
  mcpshelf compare <s1> <s2> [s3]     Compare 2-3 servers side-by-side (--markdown, --json)
  mcpshelf install <serverId>         Get 1-click install snippets (Claude / Cursor / Windsurf / Zed / VS Code)
  mcpshelf audit <serverId>           Run trust score & granular audit breakdown (--markdown, --share, --json)
  mcpshelf submit <file.json>         Submit to MCPShelf or DevShelf (--target, --api-url, --api-key, --dry-run)
  mcpshelf serve-api [--port=4000]    Launch unified REST API for MCPShelf & DevShelf
  mcpshelf --version                  Print installed version
  mcpshelf --help                     Show this help message
`);
  }
}
