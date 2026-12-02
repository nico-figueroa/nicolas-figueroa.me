import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { executeReviewedMigration, reviewMigration } from "../scripts/migration.mjs";
import { checkRetention } from "../scripts/check-retention.mjs";

function migrationDatabase() {
  const stages = [
    ["GuideContent", "DailyAggregate", "FeedbackVote", "ExperimentAssignment", "BehaviorChange",
      "OwnerMfaChallenge", "OwnerSession", "OwnerSecurityEvent", "PrunePortfolioRecords"],
    ["OwnerPasswordThrottle"], ["GuideVectorContent"],
    ["GuideAdaptation", "GuideExperimentTotals", "GuideVoteVariant", "GuideVectorContent_Changed"],
  ];
  const db = { history: null, procedure: null, batches: [], fail: false, existingObjects: 0, drift: false };
  let tail = Promise.resolve();
  class Transaction {
    async begin() {}
    async lock() {
      const previous = tail;
      tail = new Promise((resolve) => { this.release = resolve; });
      await previous;
      this.before = { history: db.history && [...db.history], procedure: db.procedure };
    }
    async commit() { this.release(); }
    async rollback() { if (this.before) Object.assign(db, this.before); this.release?.(); }
  }
  class Request {
    constructor(tx) { this.tx = tx; this.values = {}; }
    input(name, type, value) { this.values[name] = value; return this; }
    async query(statement) {
      if (statement.includes("sp_getapplock")) {
        await this.tx.lock();
        return { recordset: [{ Result: 0 }] };
      }
      if (statement.includes("AS HasHistory")) return { recordset: [{
        HasHistory: Number(db.history !== null), ExistingObjects: db.existingObjects,
      }] };
      if (statement.includes("SELECT Version, Sha256")) return { recordset: db.history };
      if (statement.includes("SELECT name AS Name")) return { recordset: stages.slice(0, db.history.length).flat()
        .filter((name) => !db.drift || name !== "FeedbackVote")
        .map((Name) => ({ Name, Type: Name === "PrunePortfolioRecords" ? "P"
          : Name === "GuideVectorContent_Changed" ? "TR" : "U" })) };
      if (statement.includes("INSERT INTO dbo.PortfolioMigrationHistory")) {
        db.history.push({ Version: this.values.version, Sha256: this.values.hash });
        return {};
      }
      throw new Error("Unexpected query.");
    }
    async batch(statement) {
      if (statement.includes("CREATE TABLE dbo.PortfolioMigrationHistory")) { db.history = []; return; }
      db.batches.push(statement);
      if (db.fail) throw new Error("Simulated partial migration.");
      if (statement.includes("CREATE OR ALTER PROCEDURE dbo.PrunePortfolioRecords")) {
        db.procedure = statement.includes("Retention cleanup requires migration 004.") ? "disabled"
          : statement.includes("@BatchSize int = 100") ? "bounded" : "unbounded";
      }
    }
  }
  return { db, driver: { Transaction, Request, Char: (n) => n, ISOLATION_LEVEL: { SERIALIZABLE: 1 } },
    getPool: async () => ({}) };
}

test("migration execution requires an exact reviewed digest before connecting", async () => {
  const reviewed = await reviewMigration("001");
  let calls = 0;
  const fake = migrationDatabase();
  const getPool = async () => {
    calls += 1;
    return {};
  };
  const options = { getPool, driver: fake.driver };
  await assert.rejects(() => executeReviewedMigration("001", "0".repeat(64), options));
  await assert.rejects(() => executeReviewedMigration("../001", reviewed.hash, options));
  assert.equal(calls, 0);
  await executeReviewedMigration("001", reviewed.hash, options);
  assert.equal(calls, 1);
  assert.equal(fake.db.batches[0], reviewed.statement);
});

test("migration 001 compares catalog metadata using the database collation", async () => {
  const { statement } = await reviewMigration("001");
  const preflight = statement.slice(0, statement.indexOf("BEGIN TRANSACTION;"));
  const comparisons = preflight.match(
    /(?:existingTable|existingColumn|existingType|keyConstraint|keyColumn|existingKey|existingCheck)\.(?:name|type)(?: COLLATE DATABASE_DEFAULT)?\s*(?:=|<>)/g,
  ) || [];
  assert.equal(comparisons.length, 8);
  assert.ok(comparisons.every((comparison) => / COLLATE DATABASE_DEFAULT\s*(?:=|<>)/.test(comparison)));
  const reverseComparisons = preflight.match(
    /expected\.\w+\s*=\s*(?:existingTable|existingColumn|existingKey|existingCheck)\.(?:name|type)(?: COLLATE DATABASE_DEFAULT)?/g,
  ) || [];
  assert.equal(reverseComparisons.length, 7);
  assert.ok(reverseComparisons.every((comparison) => comparison.endsWith(" COLLATE DATABASE_DEFAULT")));
  for (const ordinal of [1, 2, 3, 4]) {
    assert.match(preflight, new RegExp(
      `MAX\\(CASE WHEN indexColumn\\.key_ordinal = ${ordinal} THEN keyColumn\\.name COLLATE DATABASE_DEFAULT END\\)`,
    ));
  }
  assert.doesNotMatch(preflight, /MAX\(CASE[^)]*expected\./);
  assert.match(preflight, /CHAR\(13\), N''\)\s+COLLATE DATABASE_DEFAULT = LOWER\(expected\.Definition\)/);
});

test("staged migration history refuses old versions, drift and partial retries", async () => {
  const fake = migrationDatabase();
  const reviewed = await Promise.all(["001", "002", "003", "004"].map(reviewMigration));
  await assert.rejects(() => executeReviewedMigration("002", reviewed[1].hash, fake));
  fake.db.existingObjects = 1;
  await assert.rejects(() => executeReviewedMigration("001", reviewed[0].hash, fake));
  fake.db.existingObjects = 0;
  fake.db.fail = true;
  await assert.rejects(() => executeReviewedMigration("001", reviewed[0].hash, fake));
  assert.equal(fake.db.history, null);
  fake.db.fail = false;
  for (const [index, migration] of reviewed.entries()) {
    await executeReviewedMigration(String(index + 1).padStart(3, "0"), migration.hash, fake);
    if (index === 0) {
      assert.equal(fake.db.procedure, "disabled");
      fake.db.drift = true;
      await assert.rejects(() => executeReviewedMigration("002", reviewed[1].hash, fake));
      fake.db.drift = false;
    }
  }
  assert.equal(fake.db.procedure, "bounded");
  const batches = fake.db.batches.length;
  await assert.rejects(() => executeReviewedMigration("001", reviewed[0].hash, fake));
  assert.equal(fake.db.batches.length, batches);
  assert.equal(fake.db.procedure, "bounded");
  fake.db.history[0].Sha256 = "0".repeat(64);
  await assert.rejects(() => executeReviewedMigration("004", reviewed[3].hash, fake));
  assert.match(reviewed[0].statement, /IF OBJECT_ID\(N'dbo\.PrunePortfolioRecords'\) IS NOT NULL/);
  for (const migration of reviewed) {
    assert.match(migration.statement, /sp_getapplock @Resource = N'portfolio-reviewed-migrations'/);
  }
});

test("001 refuses existing untracked objects and tracked reapplication without running its batch", async () => {
  const reviewed = await Promise.all(["001", "002", "003", "004"].map(reviewMigration));
  const fake = migrationDatabase();
  fake.db.existingObjects = 1;
  await assert.rejects(() => executeReviewedMigration("001", reviewed[0].hash, fake),
    /Untracked schema requires manual preflight/);
  assert.equal(fake.db.history, null);
  assert.deepEqual(fake.db.batches, []);

  for (const count of [1, 4]) {
    fake.db.history = reviewed.slice(0, count).map((migration, index) => ({
      Version: String(index + 1).padStart(3, "0"), Sha256: migration.hash,
    }));
    fake.db.procedure = count === 4 ? "bounded" : "disabled";
    const historyBefore = structuredClone(fake.db.history);
    await assert.rejects(() => executeReviewedMigration("001", reviewed[0].hash, fake),
      /Migration history is not the reviewed ordered prefix/);
    assert.deepEqual(fake.db.history, historyBefore);
    assert.equal(fake.db.procedure, count === 4 ? "bounded" : "disabled");
    assert.deepEqual(fake.db.batches, []);
  }
});

test("concurrent reviewed migrations serialize before history inspection", async () => {
  const fake = migrationDatabase();
  const migration = await reviewMigration("001");
  const outcomes = await Promise.allSettled([
    executeReviewedMigration("001", migration.hash, fake),
    executeReviewedMigration("001", migration.hash, fake),
  ]);
  assert.deepEqual(outcomes.map((item) => item.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(fake.db.history.length, 1);
  assert.equal(fake.db.batches.length, 1);
});

test("offline review and vector check avoid SQL; incomplete mutation commands refuse", () => {
  for (const [file, args, expected] of [
    ["scripts/migration.mjs", ["--review", "003"], 0],
    ["scripts/migration.mjs", ["--apply", "003"], 1],
    ["scripts/load-guide-vectors.mjs", ["--check"], 0],
    ["scripts/load-guide-vectors.mjs", ["--load"], 1],
    ["scripts/check-retention.mjs", ["--check"], 1],
  ]) {
    const result = spawnSync(process.execPath, [file, ...args], { encoding: "utf8", timeout: 15_000 });
    assert.equal(result.status, expected, result.stderr);
    if (expected === 0) assert.match(result.stdout, /no SQL connection made/i);
  }
});

test("001 offline review warns against standalone execution and treating inventory as verification", () => {
  const result = spawnSync(process.execPath, ["scripts/migration.mjs", "--review", "001"],
    { encoding: "utf8", timeout: 15_000 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /No SQL connection made/);
  assert.match(result.stdout, /Direct SQL execution and reapplication are unsupported/);
  assert.match(result.stdout, /do not verify schema or constraint definitions/);

  const invalid = spawnSync(process.execPath, ["scripts/migration.mjs", "--apply", "001"],
    { encoding: "utf8", timeout: 15_000 });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /Do not execute SQL directly or retry/);
});

test("retention monitor is read-only and distinguishes missing counts from zero", async () => {
  const row = { votes: 0, experiments: 1, assignments: 0, aggregates: 0,
    changes: 0, security: 0, challenges: 0, sessions: 0 };
  let statement;
  const getPool = async () => ({ request: () => ({ async query(sql) {
    statement = sql;
    return { recordset: [row] };
  } }) });
  assert.equal((await checkRetention({ getPool })).experiments, 1);
  assert.doesNotMatch(statement, /\b(?:DELETE|UPDATE|INSERT|EXEC)\b/i);
  row.sessions = null;
  await assert.rejects(() => checkRetention({ getPool }));
});
