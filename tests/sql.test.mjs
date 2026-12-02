import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createSqlConfig,
  createSqlPoolManager,
  SqlConfigurationError,
  SqlUnavailableError,
} from "../src/server/sql.mjs";

const fakeEnvironment = {
  AZURE_SQL_SERVER: "sql.example.test",
  AZURE_SQL_DATABASE: "portfolio-test",
  AZURE_SQL_USER: "test-owner",
  AZURE_SQL_PASSWORD: "test-password-not-used",
};

function fakeDriver(connect) {
  const pools = [];
  class ConnectionPool {
    constructor(config) {
      this.config = config;
      pools.push(this);
    }

    connect() {
      return connect(this, pools.length);
    }

    async close() {}
  }
  return { driver: { ConnectionPool }, pools };
}

test("SQL configuration requires all credentials and hard-codes verified TLS settings", () => {
  assert.throws(() => createSqlConfig({}), SqlConfigurationError);
  assert.throws(
    () => createSqlConfig({ ...fakeEnvironment, AZURE_SQL_TRUST_SERVER_CERTIFICATE: "true" }),
    SqlConfigurationError,
  );
  assert.throws(
    () => createSqlConfig({ ...fakeEnvironment, AZURE_SQL_ENCRYPT: "false" }),
    SqlConfigurationError,
  );

  const config = createSqlConfig(fakeEnvironment);
  assert.equal(config.options.encrypt, true);
  assert.equal(config.options.trustServerCertificate, false);
  assert.equal(config.connectionTimeout, 5_000);
  assert.equal(config.requestTimeout, 8_000);
  assert.equal(config.pool.max, 4);
  assert.equal(config.pool.min, 0);
});

test("SQL pool is shared across concurrent calls and retained after connection", async () => {
  const connectedPool = { connected: true, async close() {} };
  const { driver, pools } = fakeDriver(async () => connectedPool);
  const manager = createSqlPoolManager({
    driver,
    getEnvironment: () => fakeEnvironment,
  });
  const [first, second] = await Promise.all([manager.getPool(), manager.getPool()]);
  assert.equal(first, connectedPool);
  assert.equal(second, connectedPool);
  assert.equal(pools.length, 1);
  assert.equal(pools[0].config.options.encrypt, true);
  await manager.close();
});

test("SQL connection retries 40613 once with a bounded delay", async () => {
  let attempts = 0;
  const waits = [];
  const connectedPool = { connected: true, async close() {} };
  const { driver, pools } = fakeDriver(async () => {
    attempts += 1;
    if (attempts === 1) throw { number: 40613 };
    return connectedPool;
  });
  const manager = createSqlPoolManager({
    driver,
    getEnvironment: () => fakeEnvironment,
    delay: async (milliseconds) => waits.push(milliseconds),
  });
  assert.equal(await manager.getPool(), connectedPool);
  assert.equal(attempts, 2);
  assert.deepEqual(waits, [250]);
  assert.equal(pools.length, 2);
  await manager.close();
});

test("SQL connection errors other than 40613 do not retry or expose provider details", async () => {
  let attempts = 0;
  const { driver, pools } = fakeDriver(async () => {
    attempts += 1;
    throw Object.assign(new Error("sensitive connection detail"), { code: "ELOGIN" });
  });
  const manager = createSqlPoolManager({
    driver,
    getEnvironment: () => fakeEnvironment,
  });
  await assert.rejects(manager.getPool(), (error) => {
    assert.ok(error instanceof SqlUnavailableError);
    assert.doesNotMatch(error.message, /sensitive|ELOGIN/);
    return true;
  });
  assert.equal(attempts, 1);
  assert.equal(pools.length, 1);
});
