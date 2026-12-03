import assert from "node:assert/strict";
import { test } from "node:test";
import { createOwnerStore } from "../src/server/owner-store.mjs";

function clientWith(rows) {
  const statements = [];
  return {
    statements,
    client: {
      async query(statement, values) {
        statements.push({ statement, values });
        if (statement.includes("SELECT new_value")) return { rows: rows.status ? [rows.status] : [] };
        if (statement.includes("SELECT setting_key")) return { rows: rows.promotion ? [rows.promotion] : [] };
        return { rows: [] };
      },
    },
  };
}

test("Fit controls preserve serializable state transitions", async () => {
  const disabled = clientWith({ status: { new_value: "enabled" } });
  const store = createOwnerStore({
    transaction: async (operation) => operation(disabled.client),
    guideAdaptation: {},
  });
  assert.equal(await store.disableAdaptation("fit"), true);
  assert.match(disabled.statements[0].statement, /FOR UPDATE/);
  assert.match(disabled.statements[1].statement, /'disable'/);

  const promotion = clientWith({
    promotion: {
      setting_key: "fit_evidence_limit",
      previous_value: "173",
      new_value: "128",
      change_kind: "promote",
    },
  });
  const reverting = createOwnerStore({
    transaction: async (operation) => operation(promotion.client),
    guideAdaptation: {},
  });
  assert.equal(await reverting.revertLatestPromotion("fit"), true);
  assert.deepEqual(promotion.statements[1].values.slice(2, 4), ["128", "173"]);
});

test("owner store delegates Guide controls and enriches dashboard evaluation", async () => {
  const calls = [];
  const guideAdaptation = {
    async enable(generation) { calls.push(["enable", generation]); return true; },
    async disable() { calls.push(["disable"]); return true; },
    async revert() { calls.push(["revert"]); return true; },
    async approve(id, version) { calls.push(["approve", id, version]); return true; },
    async evaluation() { return { status: "not_ready" }; },
  };
  const store = createOwnerStore({
    guideAdaptation,
    transaction: async () => { throw new Error("unexpected transaction"); },
    getDashboardData: async () => ({ aggregates: [] }),
  });
  assert.equal(await store.enableAdaptation("guide", "4"), true);
  assert.equal(await store.disableAdaptation("guide"), true);
  assert.equal(await store.revertLatestPromotion("guide"), true);
  assert.deepEqual(await store.getDashboardData(), {
    aggregates: [],
    guideEvaluation: { status: "not_ready" },
  });
  assert.deepEqual(calls.slice(0, 3), [["enable", "4"], ["disable"], ["revert"]]);
});
