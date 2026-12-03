import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createDatabaseClient,
  sqlConfigurationAvailable,
  SqlConfigurationError,
  withDatabaseTransaction,
} from "../src/server/sql.mjs";

test("database configuration uses Netlify's injected connection URL", () => {
  assert.equal(sqlConfigurationAvailable({}), false);
  assert.equal(sqlConfigurationAvailable({ NETLIFY_DB_URL: "postgres://synthetic" }), true);
  assert.throws(() => createDatabaseClient({
    factory: () => { throw new Error("sensitive provider detail"); },
  }), SqlConfigurationError);
});

test("transactions commit on success and roll back on failure", async () => {
  const queries = [];
  let released = 0;
  const database = {
    pool: {
      async connect() {
        return {
          async query(statement) { queries.push(statement); return { rows: [] }; },
          release() { released += 1; },
        };
      },
    },
  };
  const result = await withDatabaseTransaction(async (client) => {
    await client.query("SELECT 1");
    return 42;
  }, { getClient: async () => database });
  assert.equal(result, 42);
  assert.deepEqual(queries, ["BEGIN ISOLATION LEVEL SERIALIZABLE", "SELECT 1", "COMMIT"]);
  assert.equal(released, 1);

  const rollbackQueries = [];
  await assert.rejects(() => withDatabaseTransaction(async () => {
    throw new Error("synthetic failure");
  }, {
    getClient: async () => ({
      pool: {
        async connect() {
          return {
            async query(statement) { rollbackQueries.push(statement); },
            release() {},
          };
        },
      },
    }),
  }), /synthetic failure/);
  assert.deepEqual(rollbackQueries, ["BEGIN ISOLATION LEVEL SERIALIZABLE", "ROLLBACK"]);
});
