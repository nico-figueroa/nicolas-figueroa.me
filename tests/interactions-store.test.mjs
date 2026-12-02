import assert from "node:assert/strict";
import { test } from "node:test";
import { createInteractionStore } from "../src/server/interactions-store.mjs";

function fakeSql() {
  const statements = [];
  const transactions = [];
  let existingVote = false;
  let failQuery = false;
  class Request {
    constructor(transaction = null) {
      this.transaction = transaction;
      this.parameters = {};
    }

    input(name, type, value) {
      this.parameters[name] = { type, value };
      return this;
    }

    async query(statement) {
      statements.push({ statement, parameters: this.parameters });
      if (failQuery) throw new Error("synthetic SQL failure");
      if (/SELECT TOP \(1\) 1 AS Existing/.test(statement)) {
        return { recordset: existingVote ? [{ Existing: 1 }] : [] };
      }
      if (/SELECT Id FROM dbo\.GuideAdaptation/.test(statement)) {
        return { recordset: [{ Id: 1 }] };
      }
      if (/INSERT INTO dbo\.FeedbackVote/.test(statement)) existingVote = true;
      return { recordset: [] };
    }
  }
  class Transaction {
    constructor(pool) {
      this.pool = pool;
      this.state = "new";
      transactions.push(this);
    }

    async begin(level) {
      this.level = level;
      this.state = "open";
    }

    async commit() {
      this.state = "committed";
    }

    async rollback() {
      this.state = "rolled-back";
    }
  }
  return {
    statements,
    transactions,
    setExistingVote(value) {
      existingVote = value;
    },
    setFailQuery(value) {
      failQuery = value;
    },
    driver: {
      Request,
      Transaction,
      Date: "date",
      UniqueIdentifier: "uniqueidentifier",
      Int: "int",
      TinyInt: "tinyint",
      Char: (length) => `char(${length})`,
      VarChar: (length) => `varchar(${length})`,
      ISOLATION_LEVEL: { SERIALIZABLE: "serializable" },
    },
  };
}

test("aggregate writes are parameterized and use serializable race-safe upserts", async () => {
  const fake = fakeSql();
  const store = createInteractionStore({
    driver: fake.driver,
    getPool: async () => ({ request() { return new fake.driver.Request(); } }),
  });
  const now = new Date("2026-12-01T22:00:00.000Z");
  await store.recordAggregateEvent({
    metric: "page_view",
    module: "resume",
    pageKey: "resume",
  }, now);

  assert.equal(fake.transactions[0].level, "serializable");
  assert.equal(fake.transactions[0].state, "committed");
  assert.match(fake.statements[0].statement, /UPDATE dbo\.DailyAggregate WITH \(UPDLOCK, SERIALIZABLE\)/);
  assert.match(fake.statements[0].statement, /IF @@ROWCOUNT = 0\s+INSERT INTO dbo\.DailyAggregate/);
  assert.deepEqual(fake.statements[0].parameters.metric.value, "page_view");
  assert.deepEqual(fake.statements[0].parameters.module.value, "resume");
  assert.equal(fake.statements[0].parameters.aggregateDate.value.toISOString(), "2026-12-01T00:00:00.000Z");
});

test("aggregate event validation rejects text-bearing or unsupported records before SQL", async () => {
  const fake = fakeSql();
  let connections = 0;
  const store = createInteractionStore({
    driver: fake.driver,
    getPool: async () => {
      connections += 1;
      return {};
    },
  });
  await assert.rejects(() => store.recordAggregateEvent({
    metric: "ai_request",
    module: "guide",
    pageKey: "what-user-asked",
    prompt: "must not be accepted",
  }), TypeError);
  await assert.rejects(() => store.recordAggregateEvent({
    metric: "resume_download_link_click",
    module: "resume",
    pageKey: "projects",
  }), TypeError);
  assert.equal(connections, 0);
});

test("response votes and their aggregate are committed atomically and replay is rejected", async () => {
  const fake = fakeSql();
  const store = createInteractionStore({
    driver: fake.driver,
    getPool: async () => ({ request() { return new fake.driver.Request(); } }),
  });

  const vote = {
    module: "guide",
    interactionId: "9c2c2e31-5ee4-4f3c-a010-fb60755bc321",
    vote: "up",
  };
  assert.equal(await store.consumeInteractionVote(vote), true);
  assert.equal(fake.transactions[0].state, "committed");
  assert.ok(fake.statements.some(({ statement }) => /INSERT INTO dbo\.FeedbackVote/.test(statement)));
  assert.ok(fake.statements.some(({ statement }) => /UPDATE dbo\.DailyAggregate/.test(statement)));
  assert.equal(await store.consumeInteractionVote(vote), false);
  assert.equal(fake.transactions[1].state, "committed");
  assert.equal(fake.statements.filter(({ statement }) => /INSERT INTO dbo\.FeedbackVote/.test(statement)).length, 1);
});

test("experiment metadata is stored only with an accepted response-linked vote", async () => {
  const fake = fakeSql();
  const store = createInteractionStore({ driver: fake.driver, getPool: async () => ({}) });
  const adaptation = { experimentId: "ae8a282d-0c55-48a5-b44d-1e6344852213",
    arm: "C", half: 1, policyVersion: 2 };
  assert.equal(await store.consumeInteractionVote({
    module: "guide", interactionId: "9c2c2e31-5ee4-4f3c-a010-fb60755bc321", vote: "up", adaptation,
  }), true);
  const variant = fake.statements.find(({ statement }) => /INSERT INTO dbo\.GuideVoteVariant/.test(statement));
  assert.match(fake.statements[0].statement, /GuideAdaptation WITH \(UPDLOCK, HOLDLOCK\)/);
  assert.equal(variant.parameters.experimentId.value, adaptation.experimentId);
  assert.equal(variant.parameters.arm.value, "C");
  assert.equal(variant.parameters.version.value, 2);
  assert.doesNotMatch(variant.statement, /prompt|answer|visitor/i);
  assert.equal(fake.transactions[0].state, "committed");
});

test("failed SQL transaction rolls back without returning database detail", async () => {
  const fake = fakeSql();
  fake.setFailQuery(true);
  const store = createInteractionStore({
    driver: fake.driver,
    getPool: async () => ({ request() { return new fake.driver.Request(); } }),
  });
  await assert.rejects(
    () => store.recordAggregateEvent({
      metric: "page_view",
      module: "site",
      pageKey: "home",
    }),
    /synthetic SQL failure/,
  );
  assert.equal(fake.transactions[0].state, "rolled-back");
});
