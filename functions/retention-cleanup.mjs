import { getDatabaseClient } from "../src/server/sql.mjs";

export async function runRetentionCleanup({
  getClient = getDatabaseClient,
  log = console,
} = {}) {
  try {
    const database = await getClient();
    const rows = await database.sql`
      SELECT deleted AS "Deleted", backlog AS "Backlog"
        FROM prune_portfolio_records(100)
    `;
    const row = rows[0];
    // Undelivered Fit jobs are normally removed on the next submission or poll;
    // this daily pass removes any abandoned ones.
    await database.sql`
      DELETE FROM fit_job WHERE created_at < now() - interval '15 minutes'
    `;
    const deleted = Number(row?.Deleted);
    if (!Number.isSafeInteger(deleted) || deleted < 0 || deleted > 400
      || ![0, 1, false, true].includes(row.Backlog)) {
      throw new Error("Invalid retention result.");
    }
    const result = { parentRowsDeleted: deleted, backlog: Boolean(row.Backlog) };
    log.log(JSON.stringify({ event: "retention_cleanup", status: "success", ...result }));
    return result;
  } catch {
    log.error(JSON.stringify({
      event: "retention_cleanup",
      status: "failed",
      outcome: "partial_or_unknown",
    }));
    throw new Error("Retention cleanup failed; inspect authoritative state.");
  }
}

export default async function handler() {
  await runRetentionCleanup();
}
