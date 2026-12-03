import { randomInt, randomUUID } from "node:crypto";
import { ADAPTATION_POLICY, evaluateAdaptationPromotion } from "./adaptation-policy.mjs";
import { guideProvenanceValid } from "./guide-sql.mjs";
import { getSqlPool, sql } from "./sql.mjs";
import { RESPONSE_ID_TTL_SECONDS } from "./interactions.mjs";

const DAY = 86_400_000; // Number of milliseconds in a day
const WINDOW = ADAPTATION_POLICY.windowDays * DAY; // Duration of the adaptation policy window in milliseconds
const BASELINE = 5; // Baseline arm identifier or value
const CANDIDATE = 3; // Candidate arm identifier or value

// An operator attests that the fixed candidate passed a reviewed retrieval
// evaluation. This flag is not evidence that SQL or the provider was tested.
export function guideAdaptationQualityConfigured(env = process.env) {
  return env.GUIDE_ADAPTATION_QUALITY_VERIFIED === "true";
}

function emptyArm() {
  return { responses: 0, votes: 0, upVotes: 0, halves: [
    { responses: 0, votes: 0, upVotes: 0 },
    { responses: 0, votes: 0, upVotes: 0 },
  ] };
}

// Constructs an empty arm structure with response and vote counts initialized to zero
export function experimentEvidence(responseRows, voteRows, state, now, quality) {
  const arms = { B: emptyArm(), C: emptyArm() };
  for (const row of responseRows) {
    if (!arms[row.Arm] || ![0, 1].includes(row.Half)) throw new Error("Invalid aggregate.");
    const count = Number(row.Responses);
    if (!Number.isSafeInteger(count) || count < 0) throw new Error("Invalid aggregate.");
    arms[row.Arm].halves[row.Half].responses += count;
    arms[row.Arm].responses += count;
  }
  for (const row of voteRows) {
    if (!arms[row.Arm] || ![0, 1].includes(row.Half) || !["up", "down"].includes(row.Vote)) {
      throw new Error("Invalid vote aggregate.");
    }
    const count = Number(row.Total);
    if (!Number.isSafeInteger(count) || count < 0) throw new Error("Invalid vote aggregate.");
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
    promotionsInPrevious28Days: state.LastPromotionAt
      && now.getTime() - new Date(state.LastPromotionAt).getTime() < WINDOW ? 1 : 0,
    quality,
  };
}

// Creates a guide adaptation store with transaction management and state handling
export function createGuideAdaptationStore({
  getPool = getSqlPool,
  driver = sql,
  qualityConfigured = guideAdaptationQualityConfigured,
  chooseArm = () => randomInt(2) === 0 ? "B" : "C",
  newExperimentId = randomUUID,
} = {}) {
  async function transaction(operation, { retryDeadlock = false } = {}) {
    for (let attempt = 0; ; attempt += 1) {
      const tx = new driver.Transaction(await getPool());
      await tx.begin(driver.ISOLATION_LEVEL.SERIALIZABLE);
      let result;
      try {
        result = await operation(tx);
      } catch (error) {
        const deadlock = error?.code === "EREQUEST" && error.number === 1205;
        try {
          await tx.rollback();
        } catch (rollbackError) {
          // A deadlock victim may already have been rolled back by the driver.
          if (deadlock && !["EABORT", "ENOTBEGUN"].includes(rollbackError?.code)) {
            throw new AggregateError([error, rollbackError], "Deadlock rollback failed.");
          }
        }
        // SQL Server rolls back a 1205 victim. Retry only operations whose
        // effects are confined to this transaction, never an uncertain commit.
        if (retryDeadlock && attempt < 2 && deadlock) continue;
        throw error;
      }
      try {
        await tx.commit();
      } catch (error) {
        await tx.rollback().catch(() => {});
        throw error;
      }
      return result;
    }
  }

  async function stateForUpdate(tx, { allowMissing = false } = {}) {
    // Every policy transition locks the same singleton row until commit.
    const result = await new driver.Request(tx).query(`
      SELECT Enabled, ActiveLimit, PolicyVersion, ExperimentId, ExperimentStart, LastPromotionAt,
             CONVERT(varchar(20), CorpusGeneration) AS CorpusGeneration
        FROM dbo.GuideAdaptation WITH (UPDLOCK, HOLDLOCK) WHERE Id = 1;
    `);
    const state = result.recordset[0];
    if (!state && allowMissing) return null;
    // Disabled means baseline without a window; enabled baseline requires a
    // window, while a promoted candidate cannot have an active experiment.
    if (!state || ![0, 1, false, true].includes(state.Enabled)
      || ![BASELINE, CANDIDATE].includes(state.ActiveLimit)
      || !Number.isSafeInteger(state.PolicyVersion) || state.PolicyVersion < 1
      || !/^(0|[1-9][0-9]{0,18})$/.test(state.CorpusGeneration || "")
      || Boolean(state.ExperimentId) !== Boolean(state.ExperimentStart)
      || (state.ExperimentStart && !Number.isFinite(new Date(state.ExperimentStart).getTime()))
      || (state.LastPromotionAt && !Number.isFinite(new Date(state.LastPromotionAt).getTime()))
      || (!state.Enabled && (state.ActiveLimit !== BASELINE || state.ExperimentId))
      || (state.Enabled && state.ActiveLimit === BASELINE && !state.ExperimentId)
      || (state.Enabled && state.ActiveLimit === CANDIDATE && state.ExperimentId)) {
      throw new Error("Guide policy state is unavailable.");
    }
    return state;
  }

  async function audit(tx, kind, key, previous, next, now) {
    const request = new driver.Request(tx);
    request.input("kind", driver.VarChar(12), kind);
    request.input("key", driver.VarChar(48), key);
    request.input("previous", driver.VarChar(48), previous);
    request.input("next", driver.VarChar(48), next);
    request.input("now", driver.DateTime2(0), now);
    await request.query(`
      INSERT INTO dbo.BehaviorChange
        (Module, ChangeKind, SettingKey, PreviousValue, NewValue, ChangedAt)
      VALUES ('guide', @kind, @key, @previous, @next, @now);
    `);
  }

  async function startWindow(tx, now) {
    const request = new driver.Request(tx);
    request.input("experimentId", driver.UniqueIdentifier, newExperimentId());
    request.input("now", driver.DateTime2(0), now);
    await request.query(`
      UPDATE dbo.GuideAdaptation SET ExperimentId = @experimentId, ExperimentStart = @now,
        PolicyVersion = PolicyVersion + 1 WHERE Id = 1;
    `);
  }

  async function evaluateWindow(tx, state, now) {
    // Caller holds the policy lock, serializing vote writes and owner controls.
    const request = new driver.Request(tx);
    request.input("experimentId", driver.UniqueIdentifier, state.ExperimentId);
    request.input("version", driver.Int, state.PolicyVersion);
    const result = await request.query(`
      SELECT Arm, Half, Responses FROM dbo.GuideExperimentTotals WHERE ExperimentId = @experimentId;
      SELECT v.Arm, v.Half, f.Vote, COUNT_BIG(*) AS Total
        FROM dbo.GuideVoteVariant AS v
        JOIN dbo.FeedbackVote AS f ON f.Module = v.Module AND f.ResponseId = v.ResponseId
       WHERE v.ExperimentId = @experimentId AND v.PolicyVersion = @version
       GROUP BY v.Arm, v.Half, f.Vote;
      SELECT ContentId, Title, SourceUri, ChunkText, ContentSha256,
             SourceRevision, EmbeddingModel, EmbeddingDimension
        FROM dbo.GuideVectorContent;
    `);
    const evidence = experimentEvidence(result.recordsets[0], result.recordsets[1], state, now, {
      boundedCandidate: true,
      factsUnchanged: true,
      provenanceValid: guideProvenanceValid(result.recordsets[2]),
      retrievalQualityPassed: qualityConfigured(),
    });
    return { evidence, gate: evaluateAdaptationPromotion(evidence) };
  }

  function windowComplete(state, now) {
    return state.Enabled && state.ActiveLimit === BASELINE && state.ExperimentId
      && now.getTime() - new Date(state.ExperimentStart).getTime()
        >= WINDOW + RESPONSE_ID_TTL_SECONDS * 1_000;
  }

  async function evaluation(now = new Date()) {
    return transaction(async (tx) => {
      const state = await stateForUpdate(tx);
      if (!windowComplete(state, now)) return { status: "not_ready" };
      const result = await evaluateWindow(tx, state, now);
      return {
        status: result.gate.eligible ? "pending" : "ineligible",
        experimentId: state.ExperimentId,
        policyVersion: state.PolicyVersion,
        currentLimit: BASELINE,
        proposedLimit: CANDIDATE,
        ...result,
      };
    }, { retryDeadlock: true });
  }

  async function approve(experimentId, policyVersion, now = new Date()) {
    if (!qualityConfigured() || typeof experimentId !== "string"
      || !Number.isSafeInteger(policyVersion) || policyVersion < 1) return false;
    return transaction(async (tx) => {
      const state = await stateForUpdate(tx);
      if (!windowComplete(state, now) || state.ExperimentId !== experimentId
        || state.PolicyVersion !== policyVersion) return false;
      const result = await evaluateWindow(tx, state, now);
      if (!result.gate.eligible) return false;
      const update = new driver.Request(tx);
      update.input("now", driver.DateTime2(0), now);
      await update.query(`
        UPDATE dbo.GuideAdaptation SET ActiveLimit = 3, ExperimentId = NULL,
          ExperimentStart = NULL, LastPromotionAt = @now, PolicyVersion = PolicyVersion + 1
         WHERE Id = 1;
      `);
      await audit(tx, "promote", "guide_evidence_limit", "5", "3", now);
      return true;
    }, { retryDeadlock: true });
  }

  async function select(now = new Date()) {
    if (!qualityConfigured()) return { limit: BASELINE };
    return transaction(async (tx) => {
      const state = await stateForUpdate(tx);
      if (!state.Enabled) return { limit: BASELINE };
      if (state.ActiveLimit === CANDIDATE) return { limit: CANDIDATE, policyVersion: state.PolicyVersion };
      if (!state.ExperimentId) throw new Error("Experiment is unavailable.");
      const start = new Date(state.ExperimentStart).getTime();
      const elapsed = now.getTime() - start;
      if (elapsed < 0) return { limit: BASELINE };
      // Allow issued feedback tokens to expire before evaluating the window.
      if (elapsed >= WINDOW + RESPONSE_ID_TTL_SECONDS * 1_000) {
        // Evaluation alone never changes policy; wait for explicit owner approval.
        return { limit: BASELINE };
      }
      if (elapsed >= WINDOW) return { limit: BASELINE };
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
    return transaction(async (tx) => {
      // Recheck the version under lock before counting or serving a selection:
      // owner controls or promotion may have changed it during retrieval.
      const state = await stateForUpdate(tx);
      if (!state.Enabled) return false;
      if (!selection.adaptation) {
        return selection.limit === CANDIDATE && state.ActiveLimit === CANDIDATE
          && state.PolicyVersion === selection.policyVersion;
      }
      const { experimentId, arm, half, policyVersion } = selection.adaptation;
      const start = new Date(state.ExperimentStart).getTime();
      const elapsed = now.getTime() - start;
      if (state.ActiveLimit !== BASELINE || state.PolicyVersion !== policyVersion
        || state.ExperimentId !== experimentId || elapsed < 0 || elapsed >= WINDOW
        || !["B", "C"].includes(arm) || ![0, 1].includes(half)
        || selection.limit !== (arm === "B" ? BASELINE : CANDIDATE)) return false;
      const update = new driver.Request(tx);
      update.input("experimentId", driver.UniqueIdentifier, experimentId);
      update.input("arm", driver.Char(1), arm);
      update.input("half", driver.TinyInt, half);
      update.input("start", driver.DateTime2(0), new Date(start));
      await update.query(`
        UPDATE dbo.GuideExperimentTotals WITH (UPDLOCK, SERIALIZABLE)
           SET Responses = Responses + 1
         WHERE ExperimentId = @experimentId AND Arm = @arm AND Half = @half;
        IF @@ROWCOUNT = 0
          INSERT INTO dbo.GuideExperimentTotals (ExperimentId, Arm, Half, Responses, ExperimentStart)
          VALUES (@experimentId, @arm, @half, 1, @start);
      `);
      return true;
    });
  }

  async function enable(generation, now = new Date()) {
    if (!qualityConfigured() || !/^(0|[1-9][0-9]{0,18})$/.test(generation || "")) return false;
    return transaction(async (tx) => {
      const state = await stateForUpdate(tx);
      if (state.Enabled || state.ActiveLimit !== BASELINE || state.CorpusGeneration !== generation) return false;
      const corpus = await new driver.Request(tx).query(`
        SELECT ContentId, Title, SourceUri, ChunkText, ContentSha256,
               SourceRevision, EmbeddingModel, EmbeddingDimension
          FROM dbo.GuideVectorContent;
      `);
      if (!guideProvenanceValid(corpus.recordset)) return false;
      await startWindow(tx, now);
      await new driver.Request(tx).query("UPDATE dbo.GuideAdaptation SET Enabled = 1 WHERE Id = 1;");
      await audit(tx, "enable", "adaptation_enabled", "disabled", "enabled", now);
      return true;
    }, { retryDeadlock: true });
  }

  async function disable(now = new Date()) {
    return transaction(async (tx) => {
      const state = await stateForUpdate(tx, { allowMissing: true });
      if (!state || !state.Enabled) return false;
      await new driver.Request(tx).query(`
        UPDATE dbo.GuideAdaptation SET Enabled = 0, ActiveLimit = 5, ExperimentId = NULL,
          ExperimentStart = NULL, PolicyVersion = PolicyVersion + 1 WHERE Id = 1;
      `);
      if (state.ActiveLimit !== BASELINE) {
        await audit(tx, "revert", "guide_evidence_limit", String(state.ActiveLimit), "5", now);
      }
      await audit(tx, "disable", "adaptation_enabled", "enabled", "disabled", now);
      return true;
    });
  }

  async function revert(now = new Date()) {
    return transaction(async (tx) => {
      const state = await stateForUpdate(tx);
      if (state.ActiveLimit !== CANDIDATE) return false;
      await startWindow(tx, now);
      await new driver.Request(tx).query("UPDATE dbo.GuideAdaptation SET ActiveLimit = 5 WHERE Id = 1;");
      await audit(tx, "revert", "guide_evidence_limit", "3", "5", now);
      return true;
    });
  }

  return { select, confirm, enable, disable, revert, evaluation, approve };
}

export const guideAdaptationStore = createGuideAdaptationStore();
