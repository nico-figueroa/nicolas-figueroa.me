import assert from "node:assert/strict";
import { test } from "node:test";
import { createGuideAdaptationStore } from "../src/server/guide-adaptation.mjs";
import { newInteractionId, verifyInteractionClaims } from "../src/server/interactions.mjs";
import { handleInteractionFeedback } from "../functions/interaction-feedback.mjs";
import { prepareGuideRows, GUIDE_SOURCE_REVISION } from "../scripts/load-guide-vectors.mjs";
import { guideProvenanceValid } from "../src/server/guide-sql.mjs";

const start = new Date("2026-01-01T00:00:00Z");
const end = new Date(start.getTime() + 28 * 86_400_000 + 1_800_000);
const experimentId = "9c2c2e31-5ee4-4f3c-a010-fb60755bc321";
const nextId = "ae8a282d-0c55-48a5-b44d-1e6344852213";
const secret = "test-only-interaction-signing-key-32";
const manifestRows = (await prepareGuideRows()).map((row) => ({
  ContentId: row.id, Title: row.title, SourceUri: row.source, ChunkText: row.text,
  ContentSha256: row.hash, SourceRevision: GUIDE_SOURCE_REVISION,
  EmbeddingModel: "text-embedding-3-small", EmbeddingDimension: 1536,
}));

function fakeDatabase({ enabled = false, responses = [], votes = [], provenance = 85, failAudit = false,
  failures = [], commitError = null, rollbackError = null } = {}) {
  const state = {
    Enabled: enabled, ActiveLimit: 5, PolicyVersion: 1,
    ExperimentId: enabled ? experimentId : null,
    ExperimentStart: enabled ? start : null, LastPromotionAt: null,
    CorpusGeneration: "0",
  };
  const audit = [];
  const statements = [];
  let begins = 0;
  let commits = 0;
  let rollbacks = 0;
  class Request {
    constructor() { this.values = {}; }
    input(name, type, value) { this.values[name] = value; return this; }
    async query(statement) {
      statements.push({ statement, values: { ...this.values } });
      const failure = failures[0];
      if (failure && statement.includes(failure.match)) {
        failures.shift();
        throw failure.error;
      }
      if (statement.includes("SELECT Enabled, ActiveLimit")) return { recordset: [{ ...state }] };
      if (statement.includes("SELECT Arm, Half, Responses")) {
        return { recordsets: [responses, votes, manifestRows.slice(0, provenance)] };
      }
      if (statement.includes("SELECT ContentId, Title, SourceUri")) {
        return { recordset: manifestRows.slice(0, provenance) };
      }
      if (statement.includes("SET ExperimentId = @experimentId")) {
        state.ExperimentId = this.values.experimentId;
        state.ExperimentStart = this.values.now;
        state.PolicyVersion += 1;
      } else if (statement.includes("SET ActiveLimit = 3")) {
        state.ActiveLimit = 3;
        state.ExperimentId = null;
        state.ExperimentStart = null;
        state.LastPromotionAt = this.values.now;
        state.PolicyVersion += 1;
      } else if (statement.includes("SET Enabled = 0")) {
        state.Enabled = false;
        state.ActiveLimit = 5;
        state.ExperimentId = null;
        state.ExperimentStart = null;
        state.PolicyVersion += 1;
      } else if (statement.includes("SET Enabled = 1")) {
        state.Enabled = true;
      } else if (statement.includes("SET ActiveLimit = 5")) {
        state.ActiveLimit = 5;
      } else if (statement.includes("INSERT INTO dbo.BehaviorChange")) {
        if (failAudit) throw new Error("synthetic audit failure");
        audit.push(this.values);
      } else if (statement.includes("UPDATE dbo.GuideExperimentTotals")) {
        const found = responses.find((item) => item.Arm === this.values.arm && item.Half === this.values.half);
        if (found) found.Responses += 1;
        else responses.push({ Arm: this.values.arm, Half: this.values.half, Responses: 1 });
      } else {
        assert.fail(`Unexpected SQL: ${statement}`);
      }
      return { recordset: [] };
    }
  }
  class Transaction {
    async begin(level) {
      assert.equal(level, "serializable");
      begins += 1;
      this.snapshot = structuredClone(state);
      this.auditLength = audit.length;
      this.responsesSnapshot = structuredClone(responses);
    }
    async commit() {
      commits += 1;
      if (commitError) throw commitError;
    }
    async rollback() {
      rollbacks += 1;
      Object.assign(state, this.snapshot);
      audit.length = this.auditLength;
      responses.splice(0, responses.length, ...this.responsesSnapshot);
      if (rollbackError) throw rollbackError;
    }
  }
  const driver = {
    Request, Transaction, UniqueIdentifier: "uuid", Int: "int", TinyInt: "tinyint",
    Char: (n) => `char(${n})`, VarChar: (n) => `varchar(${n})`,
    NVarChar: (n) => `nvarchar(${n})`, DateTime2: (n) => `datetime2(${n})`,
    ISOLATION_LEVEL: { SERIALIZABLE: "serializable" },
  };
  return {
    state, audit, statements, responses,
    counts: () => ({ begins, commits, rollbacks }),
    changeCorpus() {
      state.CorpusGeneration = String(Number(state.CorpusGeneration) + 1);
      state.Enabled = false;
      state.ActiveLimit = 5;
      state.ExperimentId = null;
      state.ExperimentStart = null;
      state.PolicyVersion += 1;
    },
    store: (arm = "B", quality = true) => createGuideAdaptationStore({
      driver, getPool: async () => ({}), chooseArm: () => arm,
      qualityConfigured: () => quality, newExperimentId: () => nextId,
    }),
  };
}

test("corpus-reading transitions restart only deadlock-victim transactions without duplicate effects", async () => {
  const deadlock = () => Object.assign(new Error("deadlock victim"), { code: "EREQUEST", number: 1205 });
  for (const action of ["enable", "evaluation", "approve"]) {
    const failure = action === "evaluation" ? "SELECT Arm, Half, Responses" : "INSERT INTO dbo.BehaviorChange";
    const db = fakeDatabase({ enabled: action !== "enable", ...sample(),
      failures: [{ match: failure, error: deadlock() }] });
    const store = db.store();
    const result = action === "enable" ? await store.enable("0", end)
      : action === "evaluation" ? await store.evaluation(end)
        : await store.approve(experimentId, 1, end);
    assert.equal(action === "evaluation" ? result.status : result, action === "evaluation" ? "pending" : true);
    assert.deepEqual(db.counts(), { begins: 2, commits: 1, rollbacks: 1 });
    assert.equal(db.audit.length, action === "evaluation" ? 0 : 1);
    assert.equal(db.state.PolicyVersion, action === "evaluation" ? 1 : 2);
  }
});

test("deadlock retries are bounded and other operation or commit errors propagate unchanged", async () => {
  const deadlock = Object.assign(new Error("deadlock victim"), { code: "EREQUEST", number: 1205 });
  const failures = Array.from({ length: 3 }, () => ({ match: "SELECT ContentId", error: deadlock }));
  const exhausted = fakeDatabase({ failures });
  await assert.rejects(() => exhausted.store().enable("0", end), (error) => error === deadlock);
  assert.deepEqual(exhausted.counts(), { begins: 3, commits: 0, rollbacks: 3 });
  assert.equal(exhausted.state.Enabled, false);
  assert.equal(exhausted.audit.length, 0);

  for (const error of [new Error("other SQL failure"), Object.assign(new Error("not a request error"), { number: 1205 }),
    Object.assign(new Error("other SQL number"), { code: "EREQUEST", number: 1206 })]) {
    const db = fakeDatabase({ failures: [{ match: "SELECT ContentId", error }] });
    await assert.rejects(() => db.store().enable("0", end), (actual) => actual === error);
    assert.deepEqual(db.counts(), { begins: 1, commits: 0, rollbacks: 1 });
  }
  const uncertain = fakeDatabase({ commitError: deadlock });
  await assert.rejects(() => uncertain.store().enable("0", end), (error) => error === deadlock);
  assert.deepEqual(uncertain.counts(), { begins: 1, commits: 1, rollbacks: 1 });

  const unexpectedRollback = new Error("rollback failed");
  const broken = fakeDatabase({ failures: [{ match: "SELECT ContentId", error: deadlock }],
    rollbackError: unexpectedRollback });
  await assert.rejects(() => broken.store().enable("0", end),
    (error) => error instanceof AggregateError
      && error.errors[0] === deadlock && error.errors[1] === unexpectedRollback);
  assert.deepEqual(broken.counts(), { begins: 1, commits: 0, rollbacks: 1 });

  const aborted = fakeDatabase({ failures: [{ match: "SELECT ContentId", error: deadlock }],
    rollbackError: Object.assign(new Error("already aborted"), { code: "EABORT" }) });
  assert.equal(await aborted.store().enable("0", end), true);
  assert.deepEqual(aborted.counts(), { begins: 2, commits: 1, rollbacks: 1 });
});

function sample() {
  return {
    responses: ["B", "C"].flatMap((Arm) => [0, 1].map((Half) => ({ Arm, Half, Responses: 500 }))),
    votes: ["B", "C"].flatMap((Arm) => [0, 1].flatMap((Half) => [
      { Arm, Half, Vote: "up", Total: Arm === "B" ? 125 : 175 },
      { Arm, Half, Vote: "down", Total: Arm === "B" ? 125 : 75 },
    ])),
  };
}

test("baseline and candidate assignments are random-arm settings with aggregate-only response recording", async () => {
  const db = fakeDatabase({ enabled: true });
  const baseline = await db.store("B").select(start);
  const candidate = await db.store("C").select(start);
  assert.equal(baseline.limit, 5);
  assert.equal(candidate.limit, 3);
  assert.equal(candidate.adaptation.arm, "C");
  assert.equal(await db.store("C").confirm(candidate, start), true);
  assert.deepEqual(db.responses, [{ Arm: "C", Half: 0, Responses: 1 }]);
  const aggregate = db.statements.find(({ statement }) => statement.includes("UPDATE dbo.GuideExperimentTotals"));
  assert.doesNotMatch(aggregate.statement, /ResponseId|prompt|answer/i);
  assert.deepEqual(Object.keys(aggregate.values).sort(), ["arm", "experimentId", "half", "start"]);
  const secondHalf = await db.store("B").select(new Date(start.getTime() + 14 * 86_400_000));
  assert.equal(secondHalf.adaptation.half, 1);
});

test("changed or reverted corpus invalidates selection and approval and needs a fresh review and window", async () => {
  const db = fakeDatabase({ enabled: true, ...sample() });
  const store = db.store("C");
  const selection = await store.select(start);
  assert.equal((await store.evaluation(end)).status, "pending");
  db.changeCorpus();
  db.changeCorpus(); // Reverting contents is another change, not the old generation.
  assert.equal((await store.select(end)).limit, 5);
  assert.equal(await store.confirm(selection, start), false);
  assert.equal(await store.approve(experimentId, 1, end), false);
  assert.equal(await store.enable("0", end), false);
  assert.equal(await store.enable("2", end), true);
  assert.equal(db.state.ExperimentId, nextId);
  assert.equal((await store.evaluation(end)).status, "not_ready");
});

test("a corpus change invalidates a selected promoted setting", async () => {
  const db = fakeDatabase({ enabled: true, ...sample() });
  const store = db.store();
  assert.equal(await store.approve(experimentId, 1, end), true);
  const selected = await store.select(end);
  assert.equal(selected.limit, 3);
  db.changeCorpus();
  assert.equal(await store.confirm(selected, end), false);
  assert.equal((await store.select(end)).limit, 5);
});

test("signed response token binds experiment, arm, half and policy version to a vote", async (t) => {
  const previous = process.env.INTERACTION_ID_SECRET;
  process.env.INTERACTION_ID_SECRET = secret;
  t.after(() => {
    if (previous === undefined) delete process.env.INTERACTION_ID_SECRET;
    else process.env.INTERACTION_ID_SECRET = previous;
  });
  const adaptation = { experimentId, arm: "C", half: 1, policyVersion: 2 };
  const token = newInteractionId("guide", secret, Date.now(), adaptation);
  assert.deepEqual(verifyInteractionClaims(token, "guide", secret).adaptation, adaptation);
  const altered = `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`;
  assert.equal(verifyInteractionClaims(altered, "guide", secret), null);
  assert.equal(verifyInteractionClaims(token, "fit", secret), null);
  let saved;
  const response = await handleInteractionFeedback(new Request("https://example.test/feedback", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ module: "guide", interactionId: token, vote: "up" }),
  }), { ip: "adaptation-token" }, { async consumeVote(value) { saved = value; return true; } });
  assert.equal(response.status, 200);
  assert.deepEqual(saved.adaptation, adaptation);
  assert.ok(!JSON.stringify(saved).includes("prompt"));
});

test("low sample or failed provenance remains ineligible without changing the window", async () => {
  assert.equal(guideProvenanceValid(manifestRows), true);
  assert.equal(guideProvenanceValid([{ ...manifestRows[0], ChunkText: "changed" }, ...manifestRows.slice(1)]), false);
  for (const data of [{}, { ...sample(), provenance: 0 }]) {
    const db = fakeDatabase({ enabled: true, ...data });
    const result = await db.store().evaluation(end);
    assert.equal(result.status, "ineligible");
    assert.equal(await db.store().approve(experimentId, 1, end), false);
    assert.equal(db.state.ActiveLimit, 5);
    assert.equal(db.state.ExperimentId, experimentId);
    assert.equal(db.audit.length, 0);
  }
});

test("strong evidence stays pending until version-matched owner approval; revert and disable are audited", async () => {
  const db = fakeDatabase({ enabled: true, ...sample() });
  const store = db.store();
  assert.equal((await store.select(end)).limit, 5);
  assert.equal((await store.evaluation(end)).status, "pending");
  assert.equal(db.state.ActiveLimit, 5);
  assert.equal(await store.approve(experimentId, 2, end), false);
  assert.equal(await store.approve(experimentId, 1, end), true);
  assert.equal(await store.approve(experimentId, 1, end), false);
  assert.equal(db.state.ActiveLimit, 3);
  assert.deepEqual(db.audit.map(({ kind, previous, next }) => [kind, previous, next]), [
    ["promote", "5", "3"],
  ]);
  const promoted = await store.select(end);
  assert.equal(promoted.limit, 3);
  assert.equal(await store.confirm(promoted, end), true);
  assert.equal(await store.revert(end), true);
  assert.equal(db.state.ActiveLimit, 5);
  assert.equal(await store.disable(end), true);
  assert.equal(await store.disable(end), false);
  assert.deepEqual(db.audit.map(({ kind }) => kind), ["promote", "revert", "disable"]);
  assert.equal((await store.select(end)).limit, 5);
});

test("disabled default, stale selections and missing quality gate fail closed", async () => {
  const disabled = fakeDatabase();
  assert.equal(await disabled.store().disable(start), false);
  assert.equal(disabled.audit.length, 0);
  assert.equal(await disabled.store("B", false).enable("0", start), false);
  assert.equal(await fakeDatabase({ provenance: 0 }).store().enable("0", start), false);
  assert.equal(await disabled.store().enable("0", start), true);
  assert.deepEqual(disabled.audit.map(({ kind }) => kind), ["enable"]);
  const selected = await disabled.store("C").select(start);
  await disabled.store().disable(start);
  assert.equal(await disabled.store("C").confirm(selected, start), false);
  assert.equal((await disabled.store("C", false).select(start)).limit, 5);
  const unavailable = createGuideAdaptationStore({
    getPool: async () => { throw new Error("offline"); }, qualityConfigured: () => true,
  });
  await assert.rejects(() => unavailable.select(start));
});

test("missing policy row is already disabled and never creates an audit transition", async () => {
  class Request { async query() { return { recordset: [] }; } }
  class Transaction {
    async begin() {}
    async commit() {}
    async rollback() {}
  }
  const store = createGuideAdaptationStore({
    driver: { Request, Transaction, ISOLATION_LEVEL: { SERIALIZABLE: "serializable" } },
    getPool: async () => ({}), qualityConfigured: () => true,
  });
  assert.equal(await store.disable(start), false);
  await assert.rejects(() => store.select(start));
});

test("disabling a promoted policy restores baseline and audits both transitions", async () => {
  const db = fakeDatabase({ enabled: true, ...sample() });
  const store = db.store();
  await store.approve(experimentId, 1, end);
  assert.equal(await store.disable(end), true);
  assert.equal(db.state.ActiveLimit, 5);
  assert.equal(db.state.Enabled, false);
  assert.deepEqual(db.audit.map(({ kind, key, previous, next }) => [kind, key, previous, next]), [
    ["promote", "guide_evidence_limit", "5", "3"],
    ["revert", "guide_evidence_limit", "3", "5"],
    ["disable", "adaptation_enabled", "enabled", "disabled"],
  ]);
});

test("promotion rolls back if its audit record cannot be written", async () => {
  const db = fakeDatabase({ enabled: true, ...sample(), failAudit: true });
  await assert.rejects(() => db.store().approve(experimentId, 1, end), /synthetic audit failure/);
  assert.equal(db.state.ActiveLimit, 5);
  assert.equal(db.state.ExperimentId, experimentId);
  assert.equal(db.audit.length, 0);
});

test("approval rechecks timing, experiment identity and quality under the policy lock", async () => {
  const db = fakeDatabase({ enabled: true, ...sample() });
  assert.equal(await db.store().approve(experimentId, 1, start), false);
  assert.equal(await db.store().approve(nextId, 1, end), false);
  assert.equal(await db.store("B", false).approve(experimentId, 1, end), false);
  assert.equal(db.state.ActiveLimit, 5);
  assert.equal(db.audit.length, 0);
});

test("approval reevaluates changed vote evidence instead of trusting a prior pending result", async () => {
  const data = sample();
  const db = fakeDatabase({ enabled: true, ...data });
  const store = db.store();
  assert.equal((await store.evaluation(end)).status, "pending");
  data.votes.find((row) => row.Arm === "C" && row.Half === 0 && row.Vote === "up").Total = 1;
  assert.equal(await store.approve(experimentId, 1, end), false);
  assert.equal(db.state.ActiveLimit, 5);
  assert.equal(db.audit.length, 0);
});
