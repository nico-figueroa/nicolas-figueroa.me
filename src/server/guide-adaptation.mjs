import { randomInt, randomUUID } from "node:crypto";
import {
  ADAPTATION_POLICY,
  evaluateAdaptationPromotion,
} from "./adaptation-policy.mjs";
import { guideProvenanceValid } from "./guide-sql.mjs";
import { getDatabaseClient, withDatabaseTransaction } from "./sql.mjs";
import { RESPONSE_ID_TTL_SECONDS } from "./interactions.mjs";

const DAY = 86_400_000;
const WINDOW = ADAPTATION_POLICY.windowDays * DAY;
const BASELINE = 5;
const CANDIDATE = 3;

export function guideAdaptationQualityConfigured(env = process.env) {
  return env.GUIDE_ADAPTATION_QUALITY_VERIFIED === "true";
}

function emptyArm() {
  return {
    responses: 0,
    votes: 0,
    upVotes: 0,
    halves: [
      { responses: 0, votes: 0, upVotes: 0 },
      { responses: 0, votes: 0, upVotes: 0 },
    ],
  };
}

export function experimentEvidence(
  responseRows,
  voteRows,
  state,
  now,
  quality,
) {
  const arms = { B: emptyArm(), C: emptyArm() };
  for (const row of responseRows) {
    if (!arms[row.Arm] || ![0, 1].includes(row.Half))
      throw new Error("Invalid aggregate.");
    const count = Number(row.Responses);
    if (!Number.isSafeInteger(count) || count < 0)
      throw new Error("Invalid aggregate.");
    arms[row.Arm].halves[row.Half].responses += count;
    arms[row.Arm].responses += count;
  }
  for (const row of voteRows) {
    if (
      !arms[row.Arm] ||
      ![0, 1].includes(row.Half) ||
      !["up", "down"].includes(row.Vote)
    ) {
      throw new Error("Invalid vote aggregate.");
    }
    const count = Number(row.Total);
    if (!Number.isSafeInteger(count) || count < 0)
      throw new Error("Invalid vote aggregate.");
    const arm = arms[row.Arm];
    arm.votes += count;
    arm.halves[row.Half].votes += count;
    if (row.Vote === "up") {
      arm.upVotes += count;
      arm.halves[row.Half].upVotes += count;
    }
  }
  return {
    baseline: arms.B,
    candidate: arms.C,
    durationDays: 28,
    promotionsInPrevious28Days:
      state.LastPromotionAt &&
      now.getTime() - new Date(state.LastPromotionAt).getTime() < WINDOW
        ? 1
        : 0,
    quality,
  };
}

export function createGuideAdaptationStore({
  getClient = getDatabaseClient,
  transaction = (operation) =>
    withDatabaseTransaction(operation, { getClient }),
  qualityConfigured = guideAdaptationQualityConfigured,
  chooseArm = () => (randomInt(2) === 0 ? "B" : "C"),
  newExperimentId = randomUUID,
} = {}) {
  async function retryableTransaction(
    operation,
    { retrySerialization = false } = {},
  ) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await transaction(operation);
      } catch (error) {
        if (
          retrySerialization &&
          attempt < 2 &&
          ["40P01", "40001"].includes(error?.code)
        ) {
          continue;
        }
        throw error;
      }
    }
  }

  async function stateForUpdate(client, { allowMissing = false } = {}) {
    const result = await client.query(
      `SELECT enabled AS "Enabled",
              active_limit AS "ActiveLimit",
              policy_version AS "PolicyVersion",
              experiment_id::text AS "ExperimentId",
              experiment_start AS "ExperimentStart",
              last_promotion_at AS "LastPromotionAt",
              corpus_generation::text AS "CorpusGeneration"
         FROM guide_adaptation
        WHERE id = 1
        FOR UPDATE`,
    );
    const state = result.rows[0];
    if (!state && allowMissing) return null;
    if (
      !state ||
      ![0, 1, false, true].includes(state.Enabled) ||
      ![BASELINE, CANDIDATE].includes(state.ActiveLimit) ||
      !Number.isSafeInteger(state.PolicyVersion) ||
      state.PolicyVersion < 1 ||
      !/^(0|[1-9][0-9]{0,18})$/.test(state.CorpusGeneration || "") ||
      Boolean(state.ExperimentId) !== Boolean(state.ExperimentStart) ||
      (state.ExperimentStart &&
        !Number.isFinite(new Date(state.ExperimentStart).getTime())) ||
      (state.LastPromotionAt &&
        !Number.isFinite(new Date(state.LastPromotionAt).getTime())) ||
      (!state.Enabled &&
        (state.ActiveLimit !== BASELINE || state.ExperimentId)) ||
      (state.Enabled &&
        state.ActiveLimit === BASELINE &&
        !state.ExperimentId) ||
      (state.Enabled && state.ActiveLimit === CANDIDATE && state.ExperimentId)
    ) {
      throw new Error("Guide policy state is unavailable.");
    }
    return state;
  }

  async function audit(client, kind, key, previous, next, now) {
    await client.query(
      `INSERT INTO behavior_change
        (module, change_kind, setting_key, previous_value, new_value, changed_at)
       VALUES ('guide', $1, $2, $3, $4, $5)`,
      [kind, key, previous, next, now],
    );
  }

  async function startWindow(client, now) {
    await client.query(
      `UPDATE guide_adaptation
          SET experiment_id = $1,
              experiment_start = $2,
              policy_version = policy_version + 1
        WHERE id = 1`,
      [newExperimentId(), now],
    );
  }

  async function evaluateWindow(client, state, now) {
    const [responses, votes, corpus] = await Promise.all([
      client.query(
        `SELECT arm AS "Arm", half AS "Half", responses::text AS "Responses"
           FROM guide_experiment_totals
          WHERE experiment_id = $1`,
        [state.ExperimentId],
      ),
      client.query(
        `SELECT variant.arm AS "Arm",
                variant.half AS "Half",
                feedback.vote AS "Vote",
                count(*)::text AS "Total"
           FROM guide_vote_variant AS variant
           JOIN feedback_vote AS feedback
             ON feedback.module = variant.module
            AND feedback.response_id = variant.response_id
          WHERE variant.experiment_id = $1
            AND variant.policy_version = $2
          GROUP BY variant.arm, variant.half, feedback.vote`,
        [state.ExperimentId, state.PolicyVersion],
      ),
      client.query(
        `SELECT content_id AS "ContentId",
                title AS "Title",
                source_uri AS "SourceUri",
                chunk_text AS "ChunkText",
                content_sha256 AS "ContentSha256",
                source_revision AS "SourceRevision",
                embedding_model AS "EmbeddingModel",
                embedding_dimension AS "EmbeddingDimension"
           FROM guide_vector_content`,
      ),
    ]);
    const evidence = experimentEvidence(
      responses.rows,
      votes.rows,
      state,
      now,
      {
        boundedCandidate: true,
        factsUnchanged: true,
        provenanceValid: guideProvenanceValid(corpus.rows),
        retrievalQualityPassed: qualityConfigured(),
      },
    );
    return { evidence, gate: evaluateAdaptationPromotion(evidence) };
  }

  function windowComplete(state, now) {
    return (
      state.Enabled &&
      state.ActiveLimit === BASELINE &&
      state.ExperimentId &&
      now.getTime() - new Date(state.ExperimentStart).getTime() >=
        WINDOW + RESPONSE_ID_TTL_SECONDS * 1_000
    );
  }

  async function evaluation(now = new Date()) {
    return retryableTransaction(
      async (client) => {
        const state = await stateForUpdate(client);
        if (!windowComplete(state, now)) return { status: "not_ready" };
        const result = await evaluateWindow(client, state, now);
        return {
          status: result.gate.eligible ? "pending" : "ineligible",
          experimentId: state.ExperimentId,
          policyVersion: state.PolicyVersion,
          currentLimit: BASELINE,
          proposedLimit: CANDIDATE,
          ...result,
        };
      },
      { retrySerialization: true },
    );
  }

  async function approve(experimentId, policyVersion, now = new Date()) {
    if (
      !qualityConfigured() ||
      typeof experimentId !== "string" ||
      !Number.isSafeInteger(policyVersion) ||
      policyVersion < 1
    )
      return false;
    return retryableTransaction(
      async (client) => {
        const state = await stateForUpdate(client);
        if (
          !windowComplete(state, now) ||
          state.ExperimentId !== experimentId ||
          state.PolicyVersion !== policyVersion
        )
          return false;
        const result = await evaluateWindow(client, state, now);
        if (!result.gate.eligible) return false;
        await client.query(
          `UPDATE guide_adaptation
            SET active_limit = 3,
                experiment_id = NULL,
                experiment_start = NULL,
                last_promotion_at = $1,
                policy_version = policy_version + 1
          WHERE id = 1`,
          [now],
        );
        await audit(client, "promote", "guide_evidence_limit", "5", "3", now);
        return true;
      },
      { retrySerialization: true },
    );
  }

  async function select(now = new Date()) {
    if (!qualityConfigured()) return { limit: BASELINE };
    return retryableTransaction(async (client) => {
      const state = await stateForUpdate(client);
      if (!state.Enabled) return { limit: BASELINE };
      if (state.ActiveLimit === CANDIDATE)
        return {
          limit: CANDIDATE,
          policyVersion: state.PolicyVersion,
        };
      if (!state.ExperimentId) throw new Error("Experiment is unavailable.");
      const start = new Date(state.ExperimentStart).getTime();
      const elapsed = now.getTime() - start;
      if (elapsed < 0 || elapsed >= WINDOW) return { limit: BASELINE };
      const arm = chooseArm();
      if (!["B", "C"].includes(arm)) throw new Error("Invalid experiment arm.");
      return {
        limit: arm === "B" ? BASELINE : CANDIDATE,
        adaptation: {
          experimentId: state.ExperimentId,
          arm,
          half: elapsed < WINDOW / 2 ? 0 : 1,
          policyVersion: state.PolicyVersion,
        },
      };
    });
  }

  async function confirm(selection, now = new Date()) {
    if (!selection.adaptation && selection.limit === BASELINE) return true;
    if (!qualityConfigured()) return false;
    return retryableTransaction(async (client) => {
      const state = await stateForUpdate(client);
      if (!state.Enabled) return false;
      if (!selection.adaptation) {
        return (
          selection.limit === CANDIDATE &&
          state.ActiveLimit === CANDIDATE &&
          state.PolicyVersion === selection.policyVersion
        );
      }
      const { experimentId, arm, half, policyVersion } = selection.adaptation;
      const start = new Date(state.ExperimentStart).getTime();
      const elapsed = now.getTime() - start;
      if (
        state.ActiveLimit !== BASELINE ||
        state.PolicyVersion !== policyVersion ||
        state.ExperimentId !== experimentId ||
        elapsed < 0 ||
        elapsed >= WINDOW ||
        !["B", "C"].includes(arm) ||
        ![0, 1].includes(half) ||
        selection.limit !== (arm === "B" ? BASELINE : CANDIDATE)
      )
        return false;
      await client.query(
        `INSERT INTO guide_experiment_totals
          (experiment_id, arm, half, responses, experiment_start)
         VALUES ($1, $2, $3, 1, $4)
         ON CONFLICT (experiment_id, arm, half)
         DO UPDATE SET responses = guide_experiment_totals.responses + 1`,
        [experimentId, arm, half, new Date(start)],
      );
      return true;
    });
  }

  async function enable(generation, now = new Date()) {
    if (
      !qualityConfigured() ||
      !/^(0|[1-9][0-9]{0,18})$/.test(generation || "")
    )
      return false;
    return retryableTransaction(
      async (client) => {
        const state = await stateForUpdate(client);
        if (
          state.Enabled ||
          state.ActiveLimit !== BASELINE ||
          state.CorpusGeneration !== generation
        )
          return false;
        const corpus = await client.query(
          `SELECT content_id AS "ContentId",
                title AS "Title",
                source_uri AS "SourceUri",
                chunk_text AS "ChunkText",
                content_sha256 AS "ContentSha256",
                source_revision AS "SourceRevision",
                embedding_model AS "EmbeddingModel",
                embedding_dimension AS "EmbeddingDimension"
           FROM guide_vector_content`,
        );
        if (!guideProvenanceValid(corpus.rows)) return false;
        await startWindow(client, now);
        await client.query(
          "UPDATE guide_adaptation SET enabled = true WHERE id = 1",
        );
        await audit(
          client,
          "enable",
          "adaptation_enabled",
          "disabled",
          "enabled",
          now,
        );
        return true;
      },
      { retrySerialization: true },
    );
  }

  async function disable(now = new Date()) {
    return retryableTransaction(async (client) => {
      const state = await stateForUpdate(client, { allowMissing: true });
      if (!state || !state.Enabled) return false;
      await client.query(
        `UPDATE guide_adaptation
            SET enabled = false,
                active_limit = 5,
                experiment_id = NULL,
                experiment_start = NULL,
                policy_version = policy_version + 1
          WHERE id = 1`,
      );
      if (state.ActiveLimit !== BASELINE) {
        await audit(
          client,
          "revert",
          "guide_evidence_limit",
          String(state.ActiveLimit),
          "5",
          now,
        );
      }
      await audit(
        client,
        "disable",
        "adaptation_enabled",
        "enabled",
        "disabled",
        now,
      );
      return true;
    });
  }

  async function revert(now = new Date()) {
    return retryableTransaction(async (client) => {
      const state = await stateForUpdate(client);
      if (state.ActiveLimit !== CANDIDATE) return false;
      await startWindow(client, now);
      await client.query(
        "UPDATE guide_adaptation SET active_limit = 5 WHERE id = 1",
      );
      await audit(client, "revert", "guide_evidence_limit", "3", "5", now);
      return true;
    });
  }

  return { select, confirm, enable, disable, revert, evaluation, approve };
}

export const guideAdaptationStore = createGuideAdaptationStore();
