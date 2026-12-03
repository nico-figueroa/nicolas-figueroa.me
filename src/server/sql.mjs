import { getDatabase } from "@netlify/database";

export class SqlConfigurationError extends Error {
  constructor() {
    super("Netlify Database configuration is unavailable.");
    this.name = "SqlConfigurationError";
  }
}

export class SqlUnavailableError extends Error {
  constructor() {
    super("Netlify Database is temporarily unavailable.");
    this.name = "SqlUnavailableError";
  }
}

export function sqlConfigurationAvailable(env = process.env) {
  return typeof env.NETLIFY_DB_URL === "string" && env.NETLIFY_DB_URL.trim().length > 0;
}

export function createDatabaseClient({
  connectionString,
  factory = getDatabase,
} = {}) {
  try {
    return factory(connectionString ? { connectionString } : undefined);
  } catch (error) {
    const configurationError = new SqlConfigurationError();
    configurationError.cause = error;
    throw configurationError;
  }
}

let databaseClient;

export function getDatabaseClient() {
  if (!databaseClient) databaseClient = createDatabaseClient();
  return databaseClient;
}

export async function withDatabaseTransaction(
  operation,
  { getClient = getDatabaseClient } = {},
) {
  const database = await getClient();
  const client = await database.pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
