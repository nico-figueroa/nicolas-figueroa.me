// Read-only overdue-record monitoring. Does not prune or schedule jobs.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getDatabaseClient } from "../src/server/sql.mjs";

const KEYS = ["votes", "experiments", "aggregates", "changes"]; // Keys corresponding to retention counts for different record types

// Checks the retention status of various record types in the database.
export async function checkRetention({ getClient = getDatabaseClient } = {}) {
  const database = await getClient();
  const rows = await database.sql`
    SELECT
      (SELECT count(*) FROM feedback_vote WHERE created_at < now() - interval '90 days') AS votes,
      (SELECT count(*) FROM guide_experiment_totals WHERE experiment_start < now() - interval '90 days') AS experiments,
      (SELECT count(*) FROM daily_aggregate WHERE aggregate_date < (current_date - interval '12 months')::date) AS aggregates,
      (SELECT count(*) FROM behavior_change WHERE changed_at < now() - interval '12 months') AS changes
  `;
  const row = rows[0];
  if (!row) throw new Error("Retention monitoring is unavailable.");
  return Object.fromEntries(
    KEYS.map((key) => {
      if (row[key] === null || row[key] === undefined)
        throw new Error("Retention count is unavailable.");
      const count = Number(row[key]);
      if (!Number.isSafeInteger(count) || count < 0)
        throw new Error("Invalid retention count.");
      return [key, count];
    }),
  );
}

// Main entry point for the script, handling command-line arguments and invoking the retention check.
async function main(args) {
  if (args.length !== 1 || args[0] !== "--check") {
    throw new Error("Invalid invocation.");
  }
  const counts = await checkRetention();
  console.log(JSON.stringify({ overdueRecords: counts }));
  if (Object.values(counts).some((count) => count > 0)) process.exitCode = 1;
}

const entryPath = process.argv[1] && resolve(process.argv[1]);
const modulePath = fileURLToPath(import.meta.url);
if (
  entryPath &&
  (process.platform === "win32"
    ? entryPath.toLowerCase() === modulePath.toLowerCase()
    : entryPath === modulePath)
) {
  main(process.argv.slice(2)).catch(() => {
    console.error("Retention status is unavailable; no pruning was attempted.");
    process.exitCode = 1;
  });
}
