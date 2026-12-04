import assert from "node:assert/strict";
import { test } from "node:test";
import { createInteractionStore } from "../src/server/interactions-store.mjs";

function fakeDatabase() {
  const statements = [];
  let existingVote = false;
  let fail = false;
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (fail) throw new Error("synthetic SQL failure");
      if (statement.includes("FROM guide_adaptation")) return { rows: [{ id: 1 }] };
      if (statement.includes("INSERT INTO feedback_vote")) {
        if (existingVote) return { rows: [] };
        existingVote = true;
        return { rows: [{ vote_id: "1" }] };
      }
      return { rows: [] };
    },
  };
  return {
    statements,
    client,
    setFail(value) { fail = value; },
    store: createInteractionStore({
      transaction: async (operation) => operation(client),
      getClient: async () => ({
        sql: async (strings, ...values) => {
          statements.push({ statement: strings.join("?"), values });
          if (fail) throw new Error("synthetic SQL failure");
          return [];
        },
      }),
    }),
  };
}

test("aggregate writes are parameterized race-safe Postgres upserts", async () => {
  const fake = fakeDatabase();
  await fake.store.recordAggregateEvent({
    metric: "page_view",
    module: "resume",
    pageKey: "resume",
  }, new Date("2026-12-01T22:00:00.000Z"));
  assert.match(fake.statements[0].statement, /INSERT INTO daily_aggregate/);
  assert.match(fake.statements[0].statement, /ON CONFLICT/);
  assert.deepEqual(fake.statements[0].values.slice(1), ["page_view", "resume", "resume"]);
  assert.equal(fake.statements[0].values[0].toISOString(), "2026-12-01T00:00:00.000Z");
});

test("aggregate validation rejects text-bearing or unsupported records before SQL", async () => {
  const fake = fakeDatabase();
  await assert.rejects(() => fake.store.recordAggregateEvent({
    metric: "ai_request",
    module: "guide",
    pageKey: "what-user-asked",
    prompt: "must not be accepted",
  }), TypeError);
  await assert.rejects(() => fake.store.recordAggregateEvent({
    metric: "resume_download_link_click",
    module: "resume",
    pageKey: "projects",
  }), TypeError);
  assert.equal(fake.statements.length, 0);
});

test("votes and their aggregate are atomic and replay is rejected", async () => {
  const fake = fakeDatabase();
  const vote = {
    module: "guide",
    interactionId: "9c2c2e31-5ee4-4f3c-a010-fb60755bc321",
    vote: "up",
  };
  assert.equal(await fake.store.consumeInteractionVote(vote), true);
  assert.equal(await fake.store.consumeInteractionVote(vote), false);
  assert.equal(fake.statements.filter(({ statement }) =>
    /INSERT INTO feedback_vote/.test(statement)).length, 2);
  assert.equal(fake.statements.filter(({ statement }) =>
    /INSERT INTO daily_aggregate/.test(statement)).length, 1);
});

test("experiment metadata is stored only after an accepted response-linked vote", async () => {
  const fake = fakeDatabase();
  const adaptation = {
    experimentId: "ae8a282d-0c55-48a5-b44d-1e6344852213",
    arm: "C",
    half: 1,
    policyVersion: 2,
  };
  assert.equal(await fake.store.consumeInteractionVote({
    module: "guide",
    interactionId: "9c2c2e31-5ee4-4f3c-a010-fb60755bc321",
    vote: "up",
    adaptation,
  }), true);
  const lock = fake.statements[0];
  const variant = fake.statements.find(({ statement }) =>
    /INSERT INTO guide_vote_variant/.test(statement));
  assert.match(lock.statement, /FOR UPDATE/);
  assert.deepEqual(variant.values, [
    "guide",
    "9c2c2e31-5ee4-4f3c-a010-fb60755bc321",
    adaptation.experimentId,
    "C",
    1,
    2,
  ]);
  assert.doesNotMatch(variant.statement, /prompt|answer|visitor/i);
});

test("transaction failures propagate without database detail shaping", async () => {
  const fake = fakeDatabase();
  fake.setFail(true);
  await assert.rejects(() => fake.store.recordAggregateEvent({
    metric: "page_view",
    module: "site",
    pageKey: "home",
  }), /synthetic SQL failure/);
});
