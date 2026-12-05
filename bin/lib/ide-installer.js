import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SUPPORTED_CLIENTS = ['claude', 'cursor', 'windsurf', 'zed', 'vscode'];

/**
 * Resolve OS-specific or workspace-scoped config file paths for supported MCP clients.
 */
export function getDefaultClientPaths(options = {}) {
  const homeDir = options.homeDir || os.homedir();
  const platform = options.platform || process.platform;
  const appData = options.appData || process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
  const cwd = options.cwd || process.cwd();
  const workspace = Boolean(options.workspace);

  const claude =
    platform === 'win32'
      ? path.join(appData, 'Claude', 'claude_desktop_config.json')
      : platform === 'darwin'
        ? path.join(homeDir, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
        : path.join(homeDir, '.config', 'Claude', 'claude_desktop_config.json');

  const cursor = workspace
    ? path.join(cwd, '.cursor', 'mcp.json')
    : path.join(homeDir, '.cursor', 'mcp.json');

  const windsurf = path.join(homeDir, '.codeium', 'windsurf', 'mcp_config.json');

  const zed = workspace
    ? path.join(cwd, '.zed', 'settings.json')
    : platform === 'win32'
      ? path.join(appData, 'Zed', 'settings.json')
      : path.join(homeDir, '.config', 'zed', 'settings.json');

  const vscode = workspace
    ? path.join(cwd, '.vscode', 'mcp.json')
    : platform === 'win32'
      ? path.join(appData, 'Code', 'User', 'mcp.json')
      : platform === 'darwin'
        ? path.join(homeDir, 'Library', 'Application Support', 'Code', 'User', 'mcp.json')
        : path.join(homeDir, '.config', 'Code', 'User', 'mcp.json');

  return { claude, cursor, windsurf, zed, vscode };
}

/**
 * Detect which MCP-capable IDEs exist on this machine (or workspace if workspace=true).
 */
export function detectInstalledClients(options = {}) {
  const paths = options.paths ? { ...getDefaultClientPaths(options), ...options.paths } : getDefaultClientPaths(options);
  return SUPPORTED_CLIENTS.map((client) => {
    const configPath = paths[client];
    const configExists = Boolean(configPath && fs.existsSync(configPath));
    const dirExists = Boolean(configPath && fs.existsSync(path.dirname(configPath)));
    return {
      client,
      configPath,
      detected: configExists || dirExists,
      configExists,
    };
  });
}

/**
 * Derive a deterministic key name for mcpServers / context_servers objects.
 */
export function normalizeServerKey(server) {
  const raw = (server.name && String(server.name).split('/').pop()) ||
    (server.id && String(server.id).split('/').pop()) ||
    'mcp-server';
  const slug = raw.toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/^-+|-+$/g, '');
  return slug || 'mcp-server';
}

/**
 * Derive command/args/env launch payload from a catalog server entry.
 */
export function resolveServerCommandSpec(server, envOverrides = {}) {
  const pkg = server.packageIdentifier || server.id;
  const runtime = String(server.runtime || '').toLowerCase();
  const terminalCmd = String(server.installSnippets?.terminal || '').trim();

  let command = 'npx';
  let args = ['-y', pkg];

  if (runtime === 'uvx' || terminalCmd.startsWith('uvx ')) {
    command = 'uvx';
    const parts = terminalCmd.startsWith('uvx ') ? terminalCmd.slice(4).trim().split(/\s+/) : [pkg];
    args = parts.length > 0 && parts[0] ? parts : [pkg];
  } else if (runtime === 'docker' && terminalCmd.startsWith('docker ')) {
    command = 'docker';
    args = terminalCmd.slice(7).trim().split(/\s+/).filter(Boolean);
  }

  const env = {};
  if (Array.isArray(server.envVars)) {
    for (const item of server.envVars) {
      if (item && item.name) {
        env[item.name] = envOverrides[item.name] ?? `<${item.name}>`;
      }
    }
  }
  for (const [k, v] of Object.entries(envOverrides)) {
    env[k] = v;
  }

  return { command, args, env };
}

/**
 * Safely parse an existing IDE JSON config file without mutating malformed JSON.
 */
export function readClientConfig(configPath) {
  if (!fs.existsSync(configPath)) {
    return {};
  }
  const raw = fs.readFileSync(configPath, 'utf-8').trim();
  if (!raw) {
    return {};
  }
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Expected JSON object in ${configPath}`);
  }
  return parsed;
}

/**
 * Create a timestamped backup copy before modifying an existing config file.
 */
export function createConfigBackup(configPath) {
  if (!fs.existsSync(configPath)) {
    return null;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = `${configPath}.bak.${stamp}`;
  fs.copyFileSync(configPath, backupPath);
  return backupPath;
}

/**
 * Merge a single MCP server configuration into the target client's JSON file.
 */
export function installServerToClient({
  server,
  client,
  configPath,
  dryRun = false,
  env = {},
}) {
  if (!SUPPORTED_CLIENTS.includes(client)) {
    throw new Error(`Unsupported MCP client "${client}". Supported: ${SUPPORTED_CLIENTS.join(', ')}`);
  }

  const serverKey = normalizeServerKey(server);
  const spec = resolveServerCommandSpec(server, env);
  const existing = readClientConfig(configPath);
  const nextConfig = { ...existing };

  if (client === 'zed') {
    const contextServers =
      nextConfig.context_servers && typeof nextConfig.context_servers === 'object'
        ? { ...nextConfig.context_servers }
        : {};
    contextServers[serverKey] = {
      command: {
        path: spec.command,
        args: spec.args,
        env: spec.env,
      },
    };
    nextConfig.context_servers = contextServers;
  } else {
    const rootKey = client === 'vscode' && existing.servers && !existing.mcpServers ? 'servers' : 'mcpServers';
    const serversMap =
      nextConfig[rootKey] && typeof nextConfig[rootKey] === 'object'
        ? { ...nextConfig[rootKey] }
        : {};
    const entry = {
      command: spec.command,
      args: spec.args,
    };
    if (Object.keys(spec.env).length > 0) {
      entry.env = spec.env;
    }
    serversMap[serverKey] = entry;
    nextConfig[rootKey] = serversMap;
  }

  let backupPath = null;
  if (!dryRun) {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    backupPath = createConfigBackup(configPath);
    fs.writeFileSync(configPath, `${JSON.stringify(nextConfig, null, 2)}\n`, 'utf-8');
  }

  return {
    client,
    serverKey,
    configPath,
    backupPath,
    written: !dryRun,
    dryRun: Boolean(dryRun),
    config: nextConfig,
  };
}

/**
 * Resolve target clients (explicit list, 'all', or auto-detected installed IDEs) and apply install.
 */
export function installServer(server, options = {}) {
  const paths = options.paths ? { ...getDefaultClientPaths(options), ...options.paths } : getDefaultClientPaths(options);
  const detected = detectInstalledClients({ ...options, paths });

  let targetClients = [];
  if (options.client && options.client !== 'auto') {
    if (options.client === 'all') {
      const detectedNames = detected.filter((d) => d.detected).map((d) => d.client);
      targetClients = detectedNames.length > 0 ? detectedNames : [...SUPPORTED_CLIENTS];
    } else {
      targetClients = String(options.client)
        .split(',')
        .map((c) => c.trim().toLowerCase())
        .filter(Boolean);
    }
  } else {
    targetClients = detected.filter((d) => d.detected).map((d) => d.client);
  }

  if (targetClients.length === 0) {
    return {
      serverId: server.id,
      serverKey: normalizeServerKey(server),
      detectedClients: detected.filter((d) => d.detected).map((d) => d.client),
      results: [],
      noClientsDetected: true,
    };
  }

  const results = targetClients.map((client) => {
    const configPath = paths[client];
    if (!configPath) {
      throw new Error(`Unsupported MCP client "${client}". Supported: ${SUPPORTED_CLIENTS.join(', ')}`);
    }
    return installServerToClient({
      server,
      client,
      configPath,
      dryRun: Boolean(options.dryRun),
      env: options.env || {},
    });
  });

  return {
    serverId: server.id,
    serverKey: normalizeServerKey(server),
    detectedClients: detected.filter((d) => d.detected).map((d) => d.client),
    results,
    noClientsDetected: false,
  };
}
