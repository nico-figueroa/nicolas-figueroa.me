import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runRetentionCleanup } from "../functions/retention-cleanup.mjs";

test("daily scheduled cleanup performs one bounded Postgres call, purges expired Fit jobs, and reports backlog", async () => {
  const config = await readFile(new URL("../netlify.toml", import.meta.url), "utf8");
  assert.match(config, /\[functions\."retention-cleanup"\]\s+schedule = "@daily"/);
  const logs = [];
  const statements = [];
  const result = await runRetentionCleanup({
    getClient: async () => ({
      sql: async (parts) => {
        statements.push(parts.join("?"));
        return [{ Deleted: "300", Backlog: true }];
      },
    }),
    log: { log: (value) => logs.push(JSON.parse(value)) },
  });
  assert.equal(statements.length, 2);
  assert.match(statements[0], /prune_portfolio_records\(100\)/);
  assert.match(statements[1], /DELETE FROM fit_job WHERE created_at < now\(\) - interval '15 minutes'/);
  assert.deepEqual(result, { parentRowsDeleted: 300, backlog: true });
  assert.deepEqual(logs, [{
    event: "retention_cleanup",
    status: "success",
    parentRowsDeleted: 300,
    backlog: true,
  }]);
});

test("cleanup logs sanitized failure and does not claim deletion", async () => {
  for (const result of [
    async () => { throw new Error("sensitive database detail"); },
    async () => [{ Deleted: "401", Backlog: false }],
    async () => [],
  ]) {
    const logs = [];
    await assert.rejects(() => runRetentionCleanup({
      getClient: async () => ({ sql: result }),
      log: { error: (value) => logs.push(JSON.parse(value)) },
    }), /Retention cleanup failed/);
    assert.deepEqual(logs, [{
      event: "retention_cleanup",
      status: "failed",
      outcome: "partial_or_unknown",
    }]);
  }
});

test("migration bounds each retention table and preserves the vote cascade", async () => {
  const sql = await readFile(
    new URL("../netlify/database/migrations/20261203010000_create_portfolio_storage.sql", import.meta.url),
    "utf8",
  );
  assert.equal((sql.match(/LIMIT batch_size/g) || []).length, 4);
  assert.match(sql, /batch_size > 100/);
  assert.match(sql, /REFERENCES feedback_vote \(module, response_id\) ON DELETE CASCADE/);
  assert.match(sql, /interval '90 days'/);
  assert.match(sql, /interval '12 months'/);
  assert.doesNotMatch(sql, /OwnerSession|OwnerSecurityEvent/);
});
