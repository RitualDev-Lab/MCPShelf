import * as fs from 'node:fs';
import * as path from 'node:path';

export interface RegistryStateStore {
  readonly backend: 'cloudflare-d1' | 'cloudflare-kv' | 'postgres' | 'runtime-file';
  getJson<T>(key: string, fallback: T): Promise<T>;
  setJson<T>(key: string, value: T): Promise<void>;
  close?(): Promise<void>;
}

export class RuntimeFileStateStore implements RegistryStateStore {
  public readonly backend = 'runtime-file' as const;
  private readonly stateDir: string;
  private readonly seedPaths: Record<string, string>;

  constructor(options: { stateDir?: string; seedPaths?: Record<string, string> } = {}) {
    this.stateDir = options.stateDir || path.resolve(process.cwd(), '.runtime-state');
    this.seedPaths = options.seedPaths || {};
  }

  private filePathFor(key: string): string {
    const safeKey = key.replace(/[^a-zA-Z0-9._-]/g, '_');
    return path.join(this.stateDir, `${safeKey}.json`);
  }

  public async getJson<T>(key: string, fallback: T): Promise<T> {
    const file = this.filePathFor(key);
    if (fs.existsSync(file)) {
      try {
        return JSON.parse(fs.readFileSync(file, 'utf-8')) as T;
      } catch {
        // Fall through to seed or fallback
      }
    }
    const seedPath = this.seedPaths[key];
    if (seedPath && fs.existsSync(seedPath)) {
      try {
        return JSON.parse(fs.readFileSync(seedPath, 'utf-8')) as T;
      } catch {
        // Fall through
      }
    }
    return fallback;
  }

  public async setJson<T>(key: string, value: T): Promise<void> {
    if (!fs.existsSync(this.stateDir)) {
      fs.mkdirSync(this.stateDir, { recursive: true });
    }
    const target = this.filePathFor(key);
    const tmp = `${target}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf-8');
    fs.renameSync(tmp, target);
  }
}

export class CloudflareD1StateStore implements RegistryStateStore {
  public readonly backend = 'cloudflare-d1' as const;
  private readonly accountId: string;
  private readonly databaseId: string;
  private readonly apiToken: string;
  private readonly apiBaseUrl: string;
  private readonly tableName: string;
  private schemaInitialized = false;

  constructor(options: {
    accountId: string;
    databaseId: string;
    apiToken: string;
    apiBaseUrl?: string;
    tableName?: string;
  }) {
    this.accountId = options.accountId;
    this.databaseId = options.databaseId;
    this.apiToken = options.apiToken;
    this.apiBaseUrl = (options.apiBaseUrl || 'https://api.cloudflare.com/client/v4').replace(/\/+$/, '');
    this.tableName = options.tableName || 'registry_state';
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(this.tableName)) {
      throw new Error(`Invalid D1 table identifier: ${this.tableName}`);
    }
  }

  private async queryD1<R = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<R[]> {
    const endpoint = `${this.apiBaseUrl}/accounts/${encodeURIComponent(this.accountId)}/d1/database/${encodeURIComponent(this.databaseId)}/query`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ sql, params }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`Cloudflare D1 query failed with HTTP ${res.status}`);
    }
    const json = (await res.json()) as {
      success?: boolean;
      result?: Array<{ results?: R[]; success?: boolean }>;
      errors?: Array<{ message?: string }>;
    };
    if (json.success === false) {
      throw new Error(json.errors?.[0]?.message || 'Cloudflare D1 query error');
    }
    return json.result?.[0]?.results || [];
  }

  private async ensureSchema(): Promise<void> {
    if (this.schemaInitialized) return;
    await this.queryD1(
      `CREATE TABLE IF NOT EXISTS ${this.tableName} (state_key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)`
    );
    this.schemaInitialized = true;
  }

  public async getJson<T>(key: string, fallback: T): Promise<T> {
    await this.ensureSchema();
    const rows = await this.queryD1<{ value_json?: string }>(
      `SELECT value_json FROM ${this.tableName} WHERE state_key = ? LIMIT 1`,
      [key]
    );
    const raw = rows[0]?.value_json;
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  }

  public async setJson<T>(key: string, value: T): Promise<void> {
    await this.ensureSchema();
    await this.queryD1(
      `INSERT INTO ${this.tableName} (state_key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(state_key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      [key, JSON.stringify(value), new Date().toISOString()]
    );
  }
}

export class CloudflareKvStateStore implements RegistryStateStore {
  public readonly backend = 'cloudflare-kv' as const;
  private readonly accountId: string;
  private readonly namespaceId: string;
  private readonly apiToken: string;
  private readonly apiBaseUrl: string;

  constructor(options: {
    accountId: string;
    namespaceId: string;
    apiToken: string;
    apiBaseUrl?: string;
  }) {
    this.accountId = options.accountId;
    this.namespaceId = options.namespaceId;
    this.apiToken = options.apiToken;
    this.apiBaseUrl = (options.apiBaseUrl || 'https://api.cloudflare.com/client/v4').replace(/\/+$/, '');
  }

  private valueUrl(key: string): string {
    return `${this.apiBaseUrl}/accounts/${encodeURIComponent(this.accountId)}/storage/kv/namespaces/${encodeURIComponent(this.namespaceId)}/values/${encodeURIComponent(key)}`;
  }

  public async getJson<T>(key: string, fallback: T): Promise<T> {
    const res = await fetch(this.valueUrl(key), {
      headers: { Authorization: `Bearer ${this.apiToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 404) return fallback;
    if (!res.ok) throw new Error(`Cloudflare KV read failed with HTTP ${res.status}`);
    const text = await res.text();
    return text ? (JSON.parse(text) as T) : fallback;
  }

  public async setJson<T>(key: string, value: T): Promise<void> {
    const res = await fetch(this.valueUrl(key), {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${this.apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(value),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Cloudflare KV write failed with HTTP ${res.status}`);
  }
}

export class PostgresStateStore implements RegistryStateStore {
  public readonly backend = 'postgres' as const;
  private readonly connectionString: string;
  private readonly tableName: string;
  private pool: {
    query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
    end: () => Promise<void>;
  } | null = null;
  private schemaInitialized = false;

  constructor(connectionString: string, tableName = 'mcpshelf_state') {
    this.connectionString = connectionString;
    this.tableName = tableName;
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(this.tableName)) {
      throw new Error(`Invalid Postgres table identifier: ${this.tableName}`);
    }
  }

  private async getPool() {
    if (this.pool) return this.pool;
    // Dynamic import keeps `pg` optional unless Postgres state backend is explicitly configured
    const pgMod = (await import('pg' as string)) as {
      Pool?: new (opts: { connectionString: string }) => PostgresStateStore['pool'];
      default?: { Pool?: new (opts: { connectionString: string }) => PostgresStateStore['pool'] };
    };
    const PoolCtor = pgMod.Pool || pgMod.default?.Pool;
    if (!PoolCtor) throw new Error("Package 'pg' is required for PostgresStateStore");
    this.pool = new PoolCtor({ connectionString: this.connectionString });
    return this.pool!;
  }

  private async ensureSchema(): Promise<void> {
    if (this.schemaInitialized) return;
    const pool = await this.getPool();
    await pool.query(
      `CREATE TABLE IF NOT EXISTS ${this.tableName} (state_key TEXT PRIMARY KEY, value_json JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`
    );
    this.schemaInitialized = true;
  }

  public async getJson<T>(key: string, fallback: T): Promise<T> {
    await this.ensureSchema();
    const pool = await this.getPool();
    const res = await pool.query(
      `SELECT value_json FROM ${this.tableName} WHERE state_key = $1 LIMIT 1`,
      [key]
    );
    const val = res.rows[0]?.value_json;
    if (val === undefined || val === null) return fallback;
    return (typeof val === 'string' ? JSON.parse(val) : val) as T;
  }

  public async setJson<T>(key: string, value: T): Promise<void> {
    await this.ensureSchema();
    const pool = await this.getPool();
    await pool.query(
      `INSERT INTO ${this.tableName} (state_key, value_json, updated_at) VALUES ($1, $2::jsonb, NOW()) ON CONFLICT (state_key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = NOW()`,
      [key, JSON.stringify(value)]
    );
  }

  public async close(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
    }
  }
}

export function createConfiguredRegistryStateStore(options: {
  stateDir?: string;
  seedPaths?: Record<string, string>;
} = {}): RegistryStateStore {
  const cfAccount = process.env.CLOUDFLARE_ACCOUNT_ID;
  const cfToken = process.env.CLOUDFLARE_API_TOKEN;
  const cfD1Db = process.env.CLOUDFLARE_D1_DATABASE_ID;
  const cfKvNs = process.env.CLOUDFLARE_KV_NAMESPACE_ID;
  const pgUrl = process.env.MCPSHELF_POSTGRES_URL || process.env.DATABASE_URL;

  if (cfAccount && cfToken && cfD1Db) {
    return new CloudflareD1StateStore({
      accountId: cfAccount,
      databaseId: cfD1Db,
      apiToken: cfToken,
      apiBaseUrl: process.env.CLOUDFLARE_API_BASE_URL,
    });
  }
  if (cfAccount && cfToken && cfKvNs) {
    return new CloudflareKvStateStore({
      accountId: cfAccount,
      namespaceId: cfKvNs,
      apiToken: cfToken,
      apiBaseUrl: process.env.CLOUDFLARE_API_BASE_URL,
    });
  }
  if (pgUrl) {
    return new PostgresStateStore(pgUrl);
  }
  return new RuntimeFileStateStore(options);
}
