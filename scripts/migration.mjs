// One reviewed migration at a time; never executes on import.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { closeSqlPool, getSqlPool, sql } from "../src/server/sql.mjs";

const MIGRATIONS = Object.freeze({
  "001": "001_interactions_and_owner_auth.sql",
  "002": "002_owner_password_throttle.sql",
  "003": "003_guide_vectors.sql",
  "004": "004_guide_adaptation.sql",
});

const STAGE_OBJECTS = [
  ["GuideContent", "DailyAggregate", "FeedbackVote", "ExperimentAssignment", "BehaviorChange",
    "OwnerMfaChallenge", "OwnerSession", "OwnerSecurityEvent", "PrunePortfolioRecords"],
  ["OwnerPasswordThrottle"],
  ["GuideVectorContent"],
  ["GuideAdaptation", "GuideExperimentTotals", "GuideVoteVariant", "GuideVectorContent_Changed"],
];

export async function reviewMigration(id) {
  if (!Object.hasOwn(MIGRATIONS, id)) throw new Error("Unknown migration.");
  const name = MIGRATIONS[id];
  const bytes = await readFile(new URL(`../migrations/${name}`, import.meta.url));
  const statement = bytes.toString("utf8");
  if (/^\s*GO\s*(?:--.*)?$/im.test(statement)) throw new Error("Unsupported batch separator.");
  return { name, statement, hash: createHash("sha256").update(bytes).digest("hex") };
}

export async function executeReviewedMigration(id, reviewedHash, { getPool = getSqlPool, driver = sql } = {}) {
  if (!/^[a-f0-9]{64}$/.test(reviewedHash || "")) throw new Error("Invalid reviewed hash.");
  const migration = await reviewMigration(id);
  if (migration.hash !== reviewedHash) throw new Error("Migration changed after review.");
  const expected = await Promise.all(Object.keys(MIGRATIONS).map(async (version) => ({
    version, hash: (await reviewMigration(version)).hash,
  })));
  const tx = new driver.Transaction(await getPool());
  await tx.begin(driver.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const lock = await new driver.Request(tx).query(`
      DECLARE @result int;
      EXEC @result = sys.sp_getapplock @Resource = N'portfolio-reviewed-migrations',
        @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 8000;
      SELECT @result AS Result;
    `);
    if (!Number.isInteger(lock.recordset?.[0]?.Result) || lock.recordset[0].Result < 0) {
      throw new Error("Migration lock unavailable.");
    }
    const schema = await new driver.Request(tx).query(`
      SELECT CASE WHEN OBJECT_ID(N'dbo.PortfolioMigrationHistory', N'U') IS NULL THEN 0 ELSE 1 END AS HasHistory,
        (SELECT COUNT(*) FROM sys.objects WHERE schema_id = SCHEMA_ID(N'dbo')
          AND name IN (N'GuideContent', N'DailyAggregate', N'FeedbackVote', N'ExperimentAssignment',
            N'BehaviorChange', N'OwnerMfaChallenge', N'OwnerSession', N'OwnerSecurityEvent',
            N'OwnerPasswordThrottle', N'GuideVectorContent', N'GuideAdaptation',
            N'GuideExperimentTotals', N'GuideVoteVariant', N'PrunePortfolioRecords',
            N'PortfolioMigrationHistory')) AS ExistingObjects;
    `);
    const { HasHistory, ExistingObjects } = schema.recordset?.[0] || {};
    if (![0, 1, false, true].includes(HasHistory) || !Number.isInteger(ExistingObjects)) {
      throw new Error("Migration preflight unavailable.");
    }
    if (!HasHistory) {
      if (ExistingObjects !== 0 || id !== "001") throw new Error("Untracked schema requires manual preflight.");
      await new driver.Request(tx).batch(`
        CREATE TABLE dbo.PortfolioMigrationHistory (
          Version char(3) NOT NULL PRIMARY KEY, Sha256 char(64) NOT NULL
        );
      `);
    }
    const history = await new driver.Request(tx).query(
      "SELECT Version, Sha256 FROM dbo.PortfolioMigrationHistory ORDER BY Version;",
    );
    const rows = history.recordset;
    if (!Array.isArray(rows) || rows.length !== Number(id) - 1
      || rows.some((row, index) => row.Version !== expected[index]?.version || row.Sha256 !== expected[index]?.hash)) {
      throw new Error("Migration history is not the reviewed ordered prefix.");
    }
    const inventory = await new driver.Request(tx).query(`
      SELECT name AS Name, RTRIM(type) AS Type FROM sys.objects
       WHERE schema_id = SCHEMA_ID(N'dbo') AND name IN
         (N'GuideContent', N'DailyAggregate', N'FeedbackVote', N'ExperimentAssignment',
          N'BehaviorChange', N'OwnerMfaChallenge', N'OwnerSession', N'OwnerSecurityEvent',
          N'PrunePortfolioRecords', N'OwnerPasswordThrottle', N'GuideVectorContent',
          N'GuideAdaptation', N'GuideExperimentTotals', N'GuideVoteVariant',
          N'GuideVectorContent_Changed');
    `);
    const objects = inventory.recordset;
    const required = STAGE_OBJECTS.slice(0, rows.length).flat();
    if (!Array.isArray(objects) || objects.length !== required.length
      || objects.some(({ Name, Type }) => !required.includes(Name)
        || Type !== (Name === "PrunePortfolioRecords" ? "P" : Name === "GuideVectorContent_Changed" ? "TR" : "U"))) {
      throw new Error("Migration object inventory differs from the staged schema.");
    }
    await new driver.Request(tx).batch(migration.statement);
    const insert = new driver.Request(tx);
    insert.input("version", driver.Char(3), id);
    insert.input("hash", driver.Char(64), migration.hash);
    await insert.query("INSERT INTO dbo.PortfolioMigrationHistory (Version, Sha256) VALUES (@version, @hash);");
    await tx.commit();
  } catch (error) {
    await tx.rollback().catch(() => {});
    throw error;
  }
}

async function main(args) {
  if (args.length === 2 && args[0] === "--review") {
    const migration = await reviewMigration(args[1]);
    console.log(`${migration.name}: SHA-256 ${migration.hash}. No SQL connection made.`);
    if (args[1] === "001") {
      console.log("Migration 001 is only supported on a clean staged schema with empty migration history. Direct SQL execution and reapplication are unsupported.");
      console.log("The runner's history and object inventory do not verify schema or constraint definitions.");
    }
    return;
  }
  if (args.length !== 5 || args[0] !== "--apply" || args[2] !== "--reviewed-sha256"
    || args[4] !== "--confirm-sql-preflight") {
    throw new Error("Invalid invocation.");
  }
  try {
    await executeReviewedMigration(args[1], args[3]);
    console.log("Migration batch returned successfully. Verify the target schema.");
  } finally {
    await closeSqlPool();
  }
}

const entryPath = process.argv[1] && resolve(process.argv[1]);
const modulePath = fileURLToPath(import.meta.url);
if (entryPath && (process.platform === "win32"
  ? entryPath.toLowerCase() === modulePath.toLowerCase() : entryPath === modulePath)) {
  main(process.argv.slice(2)).catch(() => {
    console.error("Migration not confirmed. Do not execute SQL directly or retry; check authoritative SQL state and the recovery plan.");
    process.exitCode = 1;
  });
}
