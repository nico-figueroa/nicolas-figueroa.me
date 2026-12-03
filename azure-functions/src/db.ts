// Database utility functions for Azure SQL, including connection management and guide evidence retrieval

import sql, { type config as SqlConfig } from "mssql";

const RETRYABLE_CONNECTION_ERRORS = new Set([40613, 40197, 40501, 40540, 40143]);
const RETRY_DELAYS_MS = [5_000, 10_000];

// Error class for signaling missing or invalid SQL configuration
export class SqlConfigurationError extends Error {
  constructor() {
    super("Azure SQL configuration is unavailable.");
    this.name = "SqlConfigurationError";
  }
}

// Retrieves a required environment setting, throwing an error if it is missing or empty
function requiredSetting(name: string, environment: NodeJS.ProcessEnv): string {
  const value = environment[name]?.trim();
  if (!value) throw new SqlConfigurationError();
  return value;
}

// Creates the SQL configuration object from environment variables, validating required settings
export function createSqlConfiguration(
  environment: NodeJS.ProcessEnv = process.env,
): SqlConfig {
  const configuredServer = requiredSetting("AZURE_SQL_SERVER", environment);
  const server = configuredServer.replace(/^tcp:/i, "").split(",")[0]?.trim();
  if (!server || /[;=\s]/.test(server)) throw new SqlConfigurationError();

  return {
    server,
    port: 1433,
    database: requiredSetting("AZURE_SQL_DATABASE", environment),
    user: requiredSetting("AZURE_SQL_RUNTIME_USER", environment),
    password: requiredSetting("AZURE_SQL_RUNTIME_PASSWORD", environment),
    connectionTimeout: 30_000,
    requestTimeout: 12_000,
    pool: {
      max: 4,
      min: 0,
      idleTimeoutMillis: 30_000,
      acquireTimeoutMillis: 30_000,
    },
    options: {
      encrypt: true,
      trustServerCertificate: false,
      enableArithAbort: true,
    },
  };
}

// Singleton promise for the SQL connection pool
let poolPromise: Promise<sql.ConnectionPool> | undefined;

// Establishes a connection to the SQL server with retry logic for transient errors
async function connect(): Promise<sql.ConnectionPool> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    const pool = new sql.ConnectionPool(createSqlConfiguration());
    try {
      return await pool.connect();
    } catch (error) {
      lastError = error;
      await pool.close().catch(() => undefined);
      const sqlNumber = typeof error === "object" && error !== null && "number" in error
        ? Number(error.number)
        : undefined;
      const delay = RETRY_DELAYS_MS[attempt];
      if (!sqlNumber || !RETRYABLE_CONNECTION_ERRORS.has(sqlNumber) || delay === undefined) break;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastError;
}

// Retrieves the singleton SQL connection pool, initializing it if necessary
export function getPool(): Promise<sql.ConnectionPool> {
  poolPromise ??= connect().catch((error) => {
    poolPromise = undefined;
    throw error;
  });
  return poolPromise;
}

// Retrieves guide evidence from the database, optionally filtered by ID and limited in number
export async function selectGuideEvidence(
  options: { id?: string; limit: number },
  poolProvider: () => Promise<sql.ConnectionPool> = getPool,
): Promise<Array<{
  id: string;
  title: string;
  source: string;
  excerpt: string;
}>> {
  const pool = await poolProvider();
  const request = pool.request();
  request.input("limit", sql.Int, options.limit);
  const where = options.id ? "WHERE ContentId = @id" : "";
  if (options.id) request.input("id", sql.NVarChar(160), options.id);
  const result = await request.query(`
    SELECT TOP (@limit)
      ContentId AS Id,
      Title,
      SourceUri AS Source,
      CONVERT(nvarchar(4000), ChunkText) AS Excerpt
    FROM dbo.GuideVectorContent
    ${where}
    ORDER BY ContentId ASC;
  `);
  return result.recordset.map((row: {
    Id: string;
    Title: string;
    Source: string;
    Excerpt: string;
  }) => ({
    id: row.Id,
    title: row.Title,
    source: row.Source,
    excerpt: row.Excerpt,
  }));
}
