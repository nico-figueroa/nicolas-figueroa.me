import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runRetentionCleanup } from "../functions/retention-cleanup.mjs";

test("daily scheduled cleanup performs one bounded procedure call and reports backlog", async () => {
  const config = await readFile(new URL("../netlify.toml", import.meta.url), "utf8");
  assert.match(config, /\[functions\."retention-cleanup"\]\s+schedule = "@daily"/);
  const logs = [];
  let calls = 0;
  const result = await runRetentionCleanup({
    getPool: async () => ({ request: () => ({ async query(sql) {
      calls += 1;
      assert.equal(sql, "EXEC dbo.PrunePortfolioRecords @BatchSize = 100;");
      return { recordset: [{ Deleted: 800, Backlog: 1 }] };
    } }) }),
    log: { log: (value) => logs.push(JSON.parse(value)) },
  });
  assert.equal(calls, 1);
  assert.deepEqual(result, { parentRowsDeleted: 800, backlog: true });
  assert.deepEqual(logs, [{ event: "retention_cleanup", status: "success", parentRowsDeleted: 800, backlog: true }]);
});

test("cleanup logs sanitized failure and does not claim deletion on timeout or invalid result", async () => {
  for (const query of [
    async () => { throw new Error("sensitive database detail"); },
    async () => ({ recordset: [{ Deleted: 801, Backlog: 0 }] }),
    async () => ({ recordset: [] }),
  ]) {
    const logs = [];
    await assert.rejects(() => runRetentionCleanup({
      getPool: async () => ({ request: () => ({ query }) }),
      log: { error: (value) => logs.push(JSON.parse(value)) },
    }), /Retention cleanup failed/);
    assert.deepEqual(logs, [{ event: "retention_cleanup", status: "failed", outcome: "partial_or_unknown" }]);
  }
});

test("staged procedure bounds each retention table and preserves the vote cascade", async () => {
  const sql = await readFile(new URL("../migrations/004_guide_adaptation.sql", import.meta.url), "utf8");
  assert.equal((sql.match(/DELETE TOP \(@BatchSize\)/g) || []).length, 8);
  assert.match(sql, /@BatchSize > 100/);
  assert.match(sql, /REFERENCES dbo\.FeedbackVote \(Module, ResponseId\) ON DELETE CASCADE/);
  assert.match(sql, /LastSeenAt <= DATEADD\(minute, -15, @now\)/);
  assert.match(sql, /AbsoluteExpiresAt <= @now/);
  assert.match(sql, /CorpusGeneration = CorpusGeneration \+ 1/);
  assert.match(sql, /AFTER INSERT, UPDATE, DELETE/);
});

test("migration 001 alone creates a fail-closed cleanup procedure with no deletes", async () => {
  const sql = await readFile(new URL("../migrations/001_interactions_and_owner_auth.sql", import.meta.url), "utf8");
  const procedure = sql.match(/CREATE OR ALTER PROCEDURE dbo\.PrunePortfolioRecords[\s\S]*?END;\s*'\);/);
  assert.ok(procedure);
  assert.match(procedure[0], /@BatchSize int = 100/);
  assert.match(procedure[0], /THROW 51006, ''Retention cleanup requires migration 004\.'', 1/);
  assert.doesNotMatch(procedure[0], /\b(?:DELETE|SELECT|RETURN)\b/i);
});
