// Retention cleanup logic for pruning old portfolio records from the database
// This module defines the function for running the retention cleanup and handling its results

import { getSqlPool } from "../src/server/sql.mjs";

// Utility function for executing the retention cleanup query and validating its results
export async function runRetentionCleanup({ getPool = getSqlPool, log = console } = {}) {
  try {
    const result = await (await getPool()).request().query("EXEC dbo.PrunePortfolioRecords @BatchSize = 100;");
    const row = result.recordset?.[0];
    if (!Number.isInteger(row?.Deleted) || row.Deleted < 0 || row.Deleted > 800
      || ![0, 1, false, true].includes(row.Backlog)) throw new Error("Invalid retention result.");
    log.log(JSON.stringify({ event: "retention_cleanup", status: "success",
      parentRowsDeleted: row.Deleted, backlog: Boolean(row.Backlog) }));
    return { parentRowsDeleted: row.Deleted, backlog: Boolean(row.Backlog) };
  } catch {
    // A timeout may leave some independently committed batches completed.
    log.error(JSON.stringify({ event: "retention_cleanup", status: "failed",
      outcome: "partial_or_unknown" }));
    throw new Error("Retention cleanup failed; inspect authoritative state.");
  }
}

// Default handler for invoking the retention cleanup function
export default async function handler() {
  await runRetentionCleanup();
}
