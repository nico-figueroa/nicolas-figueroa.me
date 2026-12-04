import assert from "node:assert/strict";
import { test } from "node:test";
import { createGuideAdaptationStore } from "../src/server/guide-adaptation.mjs";
import {
  newInteractionId,
  verifyInteractionClaims,
} from "../src/server/interactions.mjs";
import { handleInteractionFeedback } from "../functions/interaction-feedback.mjs";
import {
  prepareGuideRows,
  GUIDE_SOURCE_REVISION,
} from "../scripts/load-guide-vectors.mjs";
import { guideProvenanceValid } from "../src/server/guide-sql.mjs";

const start = new Date("2026-01-01T00:00:00Z");
const end = new Date(start.getTime() + 28 * 86_400_000 + 1_800_000);
const experimentId = "9c2c2e31-5ee4-4f3c-a010-fb60755bc321";
const nextId = "ae8a282d-0c55-48a5-b44d-1e6344852213";
const manifestRows = (await prepareGuideRows()).map((row) => ({
  ContentId: row.id,
  Title: row.title,
  SourceUri: row.source,
  ChunkText: row.text,
  ContentSha256: row.hash,
  SourceRevision: GUIDE_SOURCE_REVISION,
  EmbeddingModel: "text-embedding-3-small",
  EmbeddingDimension: 1536,
}));

function sample() {
  return {
    responses: ["B", "C"].flatMap((Arm) =>
      [0, 1].map((Half) => ({ Arm, Half, Responses: 500 })),
    ),
    votes: ["B", "C"].flatMap((Arm) =>
      [0, 1].flatMap((Half) => [
        { Arm, Half, Vote: "up", Total: Arm === "B" ? 125 : 175 },
        { Arm, Half, Vote: "down", Total: Arm === "B" ? 125 : 75 },
      ]),
    ),
  };
}

function fakeDatabase({
  enabled = false,
  responses = [],
  votes = [],
  provenance = 85,
  failAudit = false,
  failures = [],
} = {}) {
  const state = {
    Enabled: enabled,
    ActiveLimit: 5,
    PolicyVersion: 1,
    ExperimentId: enabled ? experimentId : null,
    ExperimentStart: enabled ? start : null,
    LastPromotionAt: null,
    CorpusGeneration: "0",
  };
  const audit = [];
  const statements = [];
  let begins = 0;
  let rollbacks = 0;

  function restore(snapshot) {
    Object.assign(state, snapshot.state);
    audit.splice(0, audit.length, ...snapshot.audit);
    responses.splice(0, responses.length, ...snapshot.responses);
  }

  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      const failure = failures[0];
      if (failure && statement.includes(failure.match)) {
        failures.shift();
        throw failure.error;
      }
      if (statement.includes("FROM guide_adaptation"))
        return { rows: state.CorpusGeneration === null ? [] : [{ ...state }] };
      if (statement.includes("FROM guide_experiment_totals"))
        return { rows: responses };
      if (statement.includes("FROM guide_vote_variant")) return { rows: votes };
      if (statement.includes("FROM guide_vector_content"))
        return { rows: manifestRows.slice(0, provenance) };
      if (statement.includes("INSERT INTO behavior_change")) {
        if (failAudit) throw new Error("synthetic audit failure");
        audit.push({
          kind: values[0],
          key: values[1],
          previous: values[2],
          next: values[3],
        });
      } else if (
        statement.includes("UPDATE guide_adaptation") &&
        statement.includes("experiment_id = $1")
      ) {
        state.ExperimentId = values[0];
        state.ExperimentStart = values[1];
        state.PolicyVersion += 1;
      } else if (statement.includes("SET active_limit = 3")) {
        state.ActiveLimit = 3;
        state.ExperimentId = null;
        state.ExperimentStart = null;
        state.LastPromotionAt = values[0];
        state.PolicyVersion += 1;
      } else if (statement.includes("SET enabled = false")) {
        state.Enabled = false;
        state.ActiveLimit = 5;
        state.ExperimentId = null;
        state.ExperimentStart = null;
        state.PolicyVersion += 1;
      } else if (statement.includes("SET enabled = true")) {
        state.Enabled = true;
      } else if (statement.includes("SET active_limit = 5")) {
        state.ActiveLimit = 5;
      } else if (statement.includes("INSERT INTO guide_experiment_totals")) {
        const found = responses.find(
          (item) => item.Arm === values[1] && item.Half === values[2],
        );
        if (found) found.Responses += 1;
        else responses.push({ Arm: values[1], Half: values[2], Responses: 1 });
      } else if (
        statement.includes("SELECT ") ||
        statement.includes("UPDATE guide_adaptation")
      ) {
        return { rows: [] };
      } else {
        assert.fail(`Unexpected SQL: ${statement}`);
      }
      return { rows: [] };
    },
  };

  const transaction = async (operation) => {
    begins += 1;
    const snapshot = {
      state: { ...state },
      audit: [...audit],
      responses: structuredClone(responses),
    };
    try {
      return await operation(client);
    } catch (error) {
      rollbacks += 1;
      restore(snapshot);
      throw error;
    }
  };

  return {
    state,
    audit,
    statements,
    responses,
    counts: () => ({ begins, rollbacks }),
    changeCorpus() {
      state.CorpusGeneration = String(Number(state.CorpusGeneration) + 1);
      state.Enabled = false;
      state.ActiveLimit = 5;
      state.ExperimentId = null;
      state.ExperimentStart = null;
      state.PolicyVersion += 1;
    },
    store: (arm = "B", quality = true) =>
      createGuideAdaptationStore({
        transaction,
        getClient: async () => ({ client }),
        chooseArm: () => arm,
        qualityConfigured: () => quality,
        newExperimentId: () => nextId,
      }),
  };
}

test("serialization failures retry boundedly without duplicate effects", async () => {
  const deadlock = Object.assign(new Error("deadlock victim"), {
    code: "40P01",
  });
  const db = fakeDatabase({
    enabled: true,
    ...sample(),
    failures: [{ match: "INSERT INTO behavior_change", error: deadlock }],
  });
  assert.equal(await db.store().approve(experimentId, 1, end), true);
  assert.equal(db.counts().begins, 2);
  assert.equal(db.counts().rollbacks, 1);
  assert.equal(db.audit.length, 1);
});

test("baseline and candidate selections record only aggregate response data", async () => {
  const db = fakeDatabase({ enabled: true });
  const baseline = await db.store("B").select(start);
  const candidate = await db.store("C").select(start);
  assert.equal(baseline.limit, 5);
  assert.equal(candidate.limit, 3);
  assert.equal(candidate.adaptation.arm, "C");
  assert.equal(await db.store("C").confirm(candidate, start), true);
  assert.deepEqual(db.responses, [{ Arm: "C", Half: 0, Responses: 1 }]);
  const aggregate = db.statements.find(({ statement }) =>
    statement.includes("INSERT INTO guide_experiment_totals"),
  );
  assert.doesNotMatch(aggregate.statement, /ResponseId|prompt|answer/i);
});

test("corpus changes invalidate selection and approval until a fresh generation is reviewed", async () => {
  const db = fakeDatabase({ enabled: true, ...sample() });
  const store = db.store("C");
  const selection = await store.select(start);
  assert.equal((await store.evaluation(end)).status, "pending");
  db.changeCorpus();
  assert.equal((await store.select(end)).limit, 5);
  assert.equal(await store.confirm(selection, start), false);
  assert.equal(await store.approve(experimentId, 1, end), false);
  assert.equal(await store.enable("1", end), true);
  assert.equal(db.state.ExperimentId, nextId);
  assert.equal((await store.evaluation(end)).status, "not_ready");
});

test("strong evidence waits for owner approval and promotion is reversible", async () => {
  const db = fakeDatabase({ enabled: true, ...sample() });
  const store = db.store();
  assert.equal((await store.evaluation(end)).status, "pending");
  assert.equal(await store.approve(experimentId, 2, end), false);
  assert.equal(await store.approve(experimentId, 1, end), true);
  assert.equal(db.state.ActiveLimit, 3);
  assert.equal(await store.revert(end), true);
  assert.equal(db.state.ActiveLimit, 5);
  assert.equal(await store.disable(end), true);
  assert.deepEqual(
    db.audit.map(({ kind }) => kind),
    ["promote", "revert", "disable"],
  );
});

test("disabled, low-quality, and missing-gate policies fail closed", async () => {
  const disabled = fakeDatabase({ provenance: 85 });
  assert.equal(await disabled.store().disable(start), false);
  assert.equal(await disabled.store("B", false).enable("0", start), false);
  assert.equal(
    await fakeDatabase({ provenance: 0 }).store().enable("0", start),
    false,
  );
  assert.equal(await disabled.store().enable("0", start), true);
  const selected = await disabled.store("C").select(start);
  await disabled.store().disable(start);
  assert.equal(await disabled.store("C").confirm(selected, start), false);
});

test("promotion rolls back when its audit record cannot be written", async () => {
  const db = fakeDatabase({ enabled: true, ...sample(), failAudit: true });
  await assert.rejects(
    () => db.store().approve(experimentId, 1, end),
    /synthetic audit failure/,
  );
  assert.equal(db.state.ActiveLimit, 5);
  assert.equal(db.state.ExperimentId, experimentId);
  assert.equal(db.audit.length, 0);
});

test("signed response tokens bind adaptation metadata to the feedback record", async (t) => {
  const secret = "test-only-interaction-signing-key-32";
  const previous = process.env.INTERACTION_ID_SECRET;
  process.env.INTERACTION_ID_SECRET = secret;
  t.after(() => {
    if (previous === undefined) delete process.env.INTERACTION_ID_SECRET;
    else process.env.INTERACTION_ID_SECRET = previous;
  });
  const adaptation = { experimentId, arm: "C", half: 1, policyVersion: 2 };
  const token = newInteractionId("guide", secret, Date.now(), adaptation);
  assert.deepEqual(
    verifyInteractionClaims(token, "guide", secret).adaptation,
    adaptation,
  );
  let saved;
  const response = await handleInteractionFeedback(
    new Request("https://example.test/feedback", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        module: "guide",
        interactionId: token,
        vote: "up",
      }),
    }),
    { ip: "adaptation-token" },
    {
      async consumeVote(value) {
        saved = value;
        return true;
      },
    },
  );
  assert.equal(response.status, 200);
  assert.deepEqual(saved.adaptation, adaptation);
});

test("corpus provenance remains self-consistency rather than independent verification", () => {
  assert.equal(guideProvenanceValid(manifestRows), true);
  assert.equal(
    guideProvenanceValid([{ ...manifestRows[0], ChunkText: "changed" }]),
    false,
  );
});
