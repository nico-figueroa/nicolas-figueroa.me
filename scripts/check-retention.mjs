// Read-only overdue-record monitoring. Does not prune or schedule jobs.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { closeSqlPool, getSqlPool } from "../src/server/sql.mjs";

const KEYS = ["votes", "experiments", "assignments", "aggregates", "changes", "security", "challenges", "sessions"];

export async function checkRetention({ getPool = getSqlPool } = {}) {
  const result = await (await getPool()).request().query(`
    SELECT
      (SELECT COUNT_BIG(*) FROM dbo.FeedbackVote WHERE CreatedAt < DATEADD(day, -90, SYSUTCDATETIME())) AS votes,
      (SELECT COUNT_BIG(*) FROM dbo.GuideExperimentTotals WHERE ExperimentStart < DATEADD(day, -90, SYSUTCDATETIME())) AS experiments,
      (SELECT COUNT_BIG(*) FROM dbo.ExperimentAssignment WHERE AssignedAt < DATEADD(day, -90, SYSUTCDATETIME())) AS assignments,
      (SELECT COUNT_BIG(*) FROM dbo.DailyAggregate WHERE AggregateDate < DATEADD(month, -12, CONVERT(date, SYSUTCDATETIME()))) AS aggregates,
      (SELECT COUNT_BIG(*) FROM dbo.BehaviorChange WHERE ChangedAt < DATEADD(month, -12, SYSUTCDATETIME())) AS changes,
      (SELECT COUNT_BIG(*) FROM dbo.OwnerSecurityEvent WHERE CreatedAt < DATEADD(day, -30, SYSUTCDATETIME())) AS security,
      (SELECT COUNT_BIG(*) FROM dbo.OwnerMfaChallenge WHERE ExpiresAt <= SYSUTCDATETIME() OR CreatedAt < DATEADD(day, -1, SYSUTCDATETIME())) AS challenges,
      (SELECT COUNT_BIG(*) FROM dbo.OwnerSession WHERE RevokedAt IS NOT NULL OR LastSeenAt <= DATEADD(minute, -15, SYSUTCDATETIME()) OR AbsoluteExpiresAt <= SYSUTCDATETIME()) AS sessions;
  `);
  const row = result.recordset?.[0];
  if (!row) throw new Error("Retention monitoring is unavailable.");
  return Object.fromEntries(KEYS.map((key) => {
    if (row[key] === null || row[key] === undefined) throw new Error("Retention count is unavailable.");
    const count = Number(row[key]);
    if (!Number.isSafeInteger(count) || count < 0) throw new Error("Invalid retention count.");
    return [key, count];
  }));
}

async function main(args) {
  if (args.length !== 2 || args[0] !== "--check" || args[1] !== "--confirm-sql-preflight") {
    throw new Error("Invalid invocation.");
  }
  try {
    const counts = await checkRetention();
    console.log(JSON.stringify({ overdueRecords: counts }));
    if (Object.values(counts).some((count) => count > 0)) process.exitCode = 1;
  } finally {
    await closeSqlPool();
  }
}

const entryPath = process.argv[1] && resolve(process.argv[1]);
const modulePath = fileURLToPath(import.meta.url);
if (entryPath && (process.platform === "win32"
  ? entryPath.toLowerCase() === modulePath.toLowerCase() : entryPath === modulePath)) {
  main(process.argv.slice(2)).catch(() => {
    console.error("Retention status is unavailable; no pruning was attempted.");
    process.exitCode = 1;
  });
}
