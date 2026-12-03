import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { checkRetention } from "../scripts/check-retention.mjs";

test("Netlify owns schema application through ordered native migrations", async () => {
  const names = await readdir(new URL("../netlify/database/migrations/", import.meta.url));
  assert.deepEqual(names.sort(), [
    "20261203010000_create_portfolio_storage.sql",
    "20261203011000_seed_guide_vectors.sql",
    "20261203020000_create_fit_jobs.sql",
    "20261203030000_drop_fit_jobs.sql",
    "20261203040000_refresh_guide_vectors.sql",
    "20261203050000_add_link_click_metric.sql",
  ]);
  const [schema, seed, , dropFitJobs, refresh, linkClicks] = await Promise.all(names.sort().map((name) =>
    readFile(new URL(`../netlify/database/migrations/${name}`, import.meta.url), "utf8")));
  // Fit must not keep job text or reports server-side (FR-07).
  assert.match(dropFitJobs, /DROP TABLE IF EXISTS fit_job;/);
  assert.match(refresh, /DELETE FROM guide_vector_content;\s+INSERT INTO guide_vector_content/);
  assert.match(linkClicks, /'link_click'/);
  assert.match(linkClicks, /'resume_download_link_click'/);
  assert.match(schema, /CREATE TABLE feedback_vote/);
  assert.match(schema, /CREATE TRIGGER guide_vector_content_changed/);
  assert.match(schema, /CREATE OR REPLACE FUNCTION prune_portfolio_records/);
  assert.doesNotMatch(schema, /OwnerSession|OwnerMfaChallenge|AZURE|dbo\./i);
  assert.match(seed, /INSERT INTO guide_vector_content/);
});

test("offline vector generation validates artifacts without a database connection", () => {
  const result = spawnSync(process.execPath, [
    "scripts/load-guide-vectors.mjs",
    "--check",
  ], { encoding: "utf8", timeout: 15_000 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Reviewed vector artifacts: 165 rows/);
  const invalid = spawnSync(process.execPath, [
    "scripts/load-guide-vectors.mjs",
    "--write",
  ], { encoding: "utf8", timeout: 15_000 });
  assert.equal(invalid.status, 1);
});

test("retention monitoring is read-only and distinguishes missing counts from zero", async () => {
  const row = { votes: 0, experiments: 1, aggregates: 0, changes: 0 };
  let statement;
  const getClient = async () => ({
    sql: async (parts) => {
      statement = String.raw({ raw: parts.raw }, ...parts.raw);
      return [row];
    },
  });
  assert.equal((await checkRetention({ getClient })).experiments, 1);
  assert.doesNotMatch(statement, /\b(?:DELETE|UPDATE|INSERT|EXEC)\b/i);
  row.experiments = null;
  await assert.rejects(() => checkRetention({ getClient }));
});
