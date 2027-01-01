#!/usr/bin/env node

/**
 * MCPShelf Official Model Context Protocol (MCP) Server
 * Enables AI coding assistants (Claude Desktop, Cursor, Antigravity, Windsurf, Zed)
 * to discover, audit, recommend, and configure 400+ verified MCP servers.
 *
 * Powered by @modelcontextprotocol/sdk (McpServer + StdioServerTransport).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function getPackageVersion() {
  try {
    const pkgPath = path.join(__dirname, '..', 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
      if (pkg?.version) return String(pkg.version);
    }
  } catch {
    // fallback below
  }
  return '1.3.4';
}

export function loadCatalog() {
  try {
    const dataDir = path.join(__dirname, '..', 'data');
    const catalogPath = path.join(dataDir, 'catalog.json');
    const catalog = fs.existsSync(catalogPath)
      ? JSON.parse(fs.readFileSync(catalogPath, 'utf-8'))
      : [];
    const communityDir = path.join(dataDir, 'community');
    if (fs.existsSync(communityDir)) {
      const files = fs.readdirSync(communityDir).filter((f) => f.endsWith('.json')).sort();
      for (const file of files) {
        try {
          const dropin = JSON.parse(fs.readFileSync(path.join(communityDir, file), 'utf-8'));
          const id = String(dropin.id || dropin.name || '').trim();
          if (!id || !dropin.title) continue;
          const exists = catalog.some((s) => String(s.id || '').toLowerCase() === id.toLowerCase());
          if (!exists) {
            catalog.push({
              id,
              name: id,
              title: dropin.title,
              description: dropin.description || '',
              category: dropin.category || 'developer-tools',
              author: dropin.author || 'Community',
              repositoryUrl: dropin.repositoryUrl || '',
              trustScore: typeof dropin.trustScore === 'number' ? dropin.trustScore : 7.5,
              installSnippets: dropin.installSnippets || (dropin.installCommand ? { terminal: dropin.installCommand } : {}),
            });
          }
        } catch {
          // ignore malformed dropin
        }
      }
    }
    return catalog;
  } catch {
    // fallback
  }
  return [];
}

export function searchMcpCatalog(catalog, { query = '', category = 'all', limit = 5 } = {}) {
  const tokens = String(query || '')
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const cat = String(category || 'all').toLowerCase().trim();
  const safeLimit = Math.min(50, Math.max(1, Number(limit) || 5));

  const scored = [];
  for (const s of catalog) {
    if (cat && cat !== 'all' && String(s.category || '').toLowerCase() !== cat) {
      continue;
    }

    const idAndTitle = `${s.id || ''} ${s.name || ''} ${s.title || ''}`.toLowerCase();
    const haystack = `${idAndTitle} ${s.description || ''} ${s.category || ''} ${s.author || ''} ${s.packageIdentifier || ''}`.toLowerCase();

    if (tokens.length > 0 && !tokens.every((tok) => haystack.includes(tok))) {
      continue;
    }

    let relevance = 0;
    const joined = tokens.join(' ');
    if (joined && (String(s.id || '').toLowerCase() === joined || String(s.title || '').toLowerCase() === joined)) {
      relevance += 100;
    }
    for (const tok of tokens) {
      if (idAndTitle.includes(tok)) relevance += 10;
    }
    scored.push({ server: s, relevance });
  }

  scored.sort((a, b) => {
    if (b.relevance !== a.relevance) return b.relevance - a.relevance;
    const trustDiff = (Number(b.server.trustScore) || 0) - (Number(a.server.trustScore) || 0);
    if (trustDiff !== 0) return trustDiff;
    return (Number(b.server.estimatedInstalls) || 0) - (Number(a.server.estimatedInstalls) || 0);
  });

  const results = scored.slice(0, safeLimit).map(({ server: s }) => ({
    id: s.id,
    title: s.title,
    description: s.description,
    category: s.category,
    trustScore: s.trustScore,
    rating: s.averageRating,
    installs: s.estimatedInstalls,
    author: s.author,
    npxCommand: s.installSnippets?.terminal,
  }));

  return {
    count: results.length,
    totalMatched: scored.length,
    results,
  };
}

function findServerById(catalog, serverId) {
  const needle = String(serverId || '').trim().toLowerCase();
  if (!needle) return undefined;
  return (
    catalog.find((s) => String(s.id || '').toLowerCase() === needle) ||
    catalog.find((s) => String(s.id || '').toLowerCase().endsWith(`/${needle}`)) ||
    catalog.find((s) => String(s.id || '').toLowerCase().includes(needle))
  );
}

export function buildInstallConfigForClient(target, client = 'claude') {
  const shortName = String(target.name || target.id?.split('/').pop() || 'mcp-server')
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-');
  if (target.runtime === 'source') {
    return { targetPath: 'manual setup', configuration: target.setupGuideUrl || target.repositoryUrl };
  }
  const pkg = target.packageIdentifier || target.id;

  if (client === 'cursor') {
    return {
      targetPath: '~/.cursor/mcp.json',
      configuration: target.installSnippets?.cursorMcp,
    };
  }
  if (client === 'windsurf') {
    return {
      targetPath: '~/.codeium/windsurf/mcp_config.json',
      configuration: target.installSnippets?.windsurf,
    };
  }
  if (client === 'zed') {
    return {
      targetPath: '~/.config/zed/settings.json',
      configuration: {
        context_servers: {
          [shortName]: {
            command: {
              env: {},
              path: 'npx',
              args: ['-y', pkg],
            },
          },
        },
      },
    };
  }
  if (client === 'vscode') {
    return {
      targetPath: '.vscode/mcp.json',
      configuration: {
        mcpServers: {
          [shortName]: {
            command: 'npx',
            args: ['-y', pkg],
          },
        },
      },
    };
  }
  if (client === 'terminal') {
    return {
      targetPath: 'terminal command',
      configuration: target.installSnippets?.terminal || `npx -y ${pkg}`,
    };
  }
  return {
    targetPath: 'claude_desktop_config.json',
    configuration: target.installSnippets?.claudeDesktop,
  };
}

export function createMcpshelfMcpServer(catalog = loadCatalog(), version = getPackageVersion()) {
  const server = new McpServer({
    name: 'io.github.RitualDev-Lab/mcpshelf',
    version,
  });

  server.registerTool(
    'search_mcp_servers',
    {
      description:
        'Search 400+ verified Model Context Protocol (MCP) servers by keywords, capability, or category (security, databases, developer-tools, ai-agents, etc.).',
      inputSchema: {
        query: z.string().describe('Search terms (e.g. "secret redaction", "postgres guardrail", "billing", "github")'),
        category: z
          .enum([
            'security',
            'databases',
            'developer-tools',
            'monetization',
            'ai-agents',
            'cloud-infra',
            'productivity',
            'web-automation',
            'all',
          ])
          .optional()
          .describe('Optional category filter'),
        limit: z.number().min(1).max(50).optional().describe('Maximum number of results to return (default: 5)'),
      },
    },
    async (args) => {
      const searchResult = searchMcpCatalog(catalog, args);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(searchResult, null, 2),
          },
        ],
      };
    },
  );

  server.registerTool(
    'get_mcp_server',
    {
      description:
        'Get full details, security score, repository URL, and installation instructions for a specific MCP server by its ID.',
      inputSchema: {
        serverId: z
          .string()
          .describe('The unique server identifier (e.g. "io.github.RitualDev-Lab/agentshield" or "io.github.RitualDev-Lab/dbshield")'),
      },
    },
    async ({ serverId }) => {
      const target = findServerById(catalog, serverId);
      if (!target) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Server not found: ${serverId}` }],
        };
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(target, null, 2) }],
      };
    },
  );

  server.registerTool(
    'get_install_config',
    {
      description:
        'Generate 1-click drop-in JSON configuration for Claude Desktop, Cursor (~/.cursor/mcp.json), Windsurf, Zed, or VS Code for any MCP server.',
      inputSchema: {
        serverId: z.string().describe('The unique server identifier'),
        client: z
          .enum(['claude', 'cursor', 'windsurf', 'zed', 'vscode', 'terminal'])
          .describe('Target AI client'),
      },
    },
    async ({ serverId, client }) => {
      const target = findServerById(catalog, serverId);
      if (!target) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Server not found: ${serverId}` }],
        };
      }
      const { targetPath, configuration } = buildInstallConfigForClient(target, client);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ serverId: target.id, client, targetPath, configuration }, null, 2),
          },
        ],
      };
    },
  );

  server.registerTool(
    'audit_mcp_security',
    {
      description:
        'Retrieve the verified security audit report, trust score (0-10), and risk assessment for an MCP server before installation.',
      inputSchema: {
        serverId: z.string().describe('The unique server identifier'),
      },
    },
    async ({ serverId }) => {
      const target = findServerById(catalog, serverId);
      if (!target) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Server not found: ${serverId}` }],
        };
      }
      const audit = {
        serverId: target.id,
        trustScore: target.trustScore,
        securityRating: target.securityRating,
        trustBreakdown: target.trustBreakdown || null,
        provenance: target.repositoryUrl ? 'Verified GitHub Repository' : 'Unverified',
        sandboxCompatibility: target.trustScore >= 9.0 ? 'Compatible with OS Landlock / Seatbelt' : 'Standard Stdio',
        recommendation: target.trustScore >= 8.0 ? 'SAFE TO INSTALL' : 'REVIEW PERMISSIONS CAREFULLY',
      };
      return {
        content: [{ type: 'text', text: JSON.stringify(audit, null, 2) }],
      };
    },
  );

  return server;
}

export async function startMcpServer() {
  const server = createMcpshelfMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  return server;
}

if (process.env.MCPSHELF_MCP_NO_AUTOSTART !== '1') {
  startMcpServer().catch((err) => {
    process.stderr.write(`[mcpshelf-mcp] Fatal startup error: ${err?.message || err}\n`);
    process.exit(1);
  });
}
