import sql from "mssql";

const CONNECT_TIMEOUT_MS = 5_000;
const REQUEST_TIMEOUT_MS = 8_000;
const POOL_MAX = 4;
const IDLE_TIMEOUT_MS = 30_000;

export class SqlConfigurationError extends Error {
  constructor() {
    super("Azure SQL server configuration is unavailable.");
    this.name = "SqlConfigurationError";
  }
}

export class SqlUnavailableError extends Error {
  constructor() {
    super("Azure SQL is temporarily unavailable.");
    this.name = "SqlUnavailableError";
  }
}

export function createSqlConfig(env = process.env) {
  const server = env.AZURE_SQL_SERVER?.trim();
  const database = env.AZURE_SQL_DATABASE?.trim();
  const user = env.AZURE_SQL_USER?.trim();
  const password = env.AZURE_SQL_PASSWORD;
  if (
    !server
    || !database
    || !user
    || typeof password !== "string"
    || !password
    || env.AZURE_SQL_TRUST_SERVER_CERTIFICATE === "true"
    || env.AZURE_SQL_ENCRYPT === "false"
  ) {
    throw new SqlConfigurationError();
  }
  return {
    server,
    database,
    user,
    password,
    connectionTimeout: CONNECT_TIMEOUT_MS,
    requestTimeout: REQUEST_TIMEOUT_MS,
    pool: {
      max: POOL_MAX,
      min: 0,
      idleTimeoutMillis: IDLE_TIMEOUT_MS,
      acquireTimeoutMillis: CONNECT_TIMEOUT_MS,
    },
    options: {
      encrypt: true,
      trustServerCertificate: false,
      enableArithAbort: true,
    },
  };
}

export function sqlConfigurationAvailable(env = process.env) {
  try {
    createSqlConfig(env);
    return true;
  } catch {
    return false;
  }
}

export function createSqlPoolManager({
  driver = sql,
  getEnvironment = () => process.env,
  delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
} = {}) {
  let poolPromise;

  async function connect() {
    const config = createSqlConfig(getEnvironment());
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const pool = new driver.ConnectionPool(config);
      try {
        return await pool.connect();
      } catch (error) {
        await pool.close().catch(() => {});
        if (attempt === 0 && error?.number === 40613) {
          await delay(250);
          continue;
        }
        throw new SqlUnavailableError();
      }
    }
    throw new SqlUnavailableError();
  }

  return {
    async getPool() {
      if (!poolPromise) {
        poolPromise = connect().catch((error) => {
          poolPromise = null;
          throw error;
        });
      }
      return poolPromise;
    },
    async close() {
      if (!poolPromise) return;
      const pool = await poolPromise.catch(() => null);
      poolPromise = null;
      if (pool) await pool.close().catch(() => {});
    },
  };
}

const poolManager = createSqlPoolManager();

export function getSqlPool() {
  return poolManager.getPool();
}

export function closeSqlPool() {
  return poolManager.close();
}

export { sql };
