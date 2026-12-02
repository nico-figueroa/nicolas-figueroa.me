import { getSqlPool, sql } from "./sql.mjs";
import { guideAdaptationQualityConfigured } from "./guide-adaptation.mjs";

const EVENT_MODULES = new Set(["site", "guide", "fit", "resume"]);
const EVENT_METRICS = new Map([
  ["page_view", EVENT_MODULES],
  ["ai_request", new Set(["guide", "fit"])],
  ["resume_download_link_click", new Set(["resume"])],
]);
const PAGE_MODULES = new Map([
  ...["home", "about", "journey", "experience", "projects", "media", "contact",
    "contact-success", "privacy-policy", "owner"].map((key) => [key, "site"]),
  ["the-guide", "guide"],
  ["check-fit", "fit"],
  ...["resume", "resume-ai-engineering", "resume-engineering-manager",
    "resume-leadership", "resume-recruiter"].map((key) => [key, "resume"]),
]);

function utcDate(value = new Date()) {
  return new Date(Date.UTC(
    value.getUTCFullYear(),
    value.getUTCMonth(),
    value.getUTCDate(),
  ));
}

export function validateAggregateEvent(event) {
  const eventKeys = event && typeof event === "object" && !Array.isArray(event)
    ? Object.keys(event).sort().join(",")
    : "";
  if (eventKeys !== "metric,module,pageKey") {
    throw new TypeError("Unsupported aggregate event shape.");
  }
  const { metric, module, pageKey } = event;
  if (!EVENT_METRICS.get(metric)?.has(module)) {
    throw new TypeError("Unsupported aggregate event.");
  }
  if (typeof pageKey !== "string" || PAGE_MODULES.get(pageKey) !== module) {
    throw new TypeError("Unsupported aggregate page key.");
  }
  if (metric === "ai_request" && pageKey !== (module === "guide" ? "the-guide" : "check-fit")) {
    throw new TypeError("AI requests require the corresponding page key.");
  }
  if (metric === "resume_download_link_click" && pageKey !== "resume") {
    throw new TypeError("Resume link clicks require the resume page key.");
  }
  return { metric, module, pageKey };
}

export function createInteractionStore({
  getPool = getSqlPool,
  driver = sql,
} = {}) {
  async function updateAggregate(transaction, { metric, module, pageKey, date }) {
    const request = new driver.Request(transaction);
    request.input("aggregateDate", driver.Date, date);
    request.input("metric", driver.VarChar(40), metric);
    request.input("module", driver.VarChar(12), module);
    request.input("pageKey", driver.VarChar(64), pageKey);
    await request.query(`
    UPDATE dbo.DailyAggregate WITH (UPDLOCK, SERIALIZABLE)
       SET Total = Total + 1,
           UpdatedAt = SYSUTCDATETIME()
     WHERE AggregateDate = @aggregateDate
       AND Metric = @metric
       AND Module = @module
       AND PageKey = @pageKey;
    IF @@ROWCOUNT = 0
      INSERT INTO dbo.DailyAggregate
        (AggregateDate, Metric, Module, PageKey, Total, UpdatedAt)
      VALUES
        (@aggregateDate, @metric, @module, @pageKey, 1, SYSUTCDATETIME());
    `);
  }

  async function runSerializable(operation) {
    const pool = await getPool();
    const transaction = new driver.Transaction(pool);
    await transaction.begin(driver.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const result = await operation(transaction);
      await transaction.commit();
      return result;
    } catch (error) {
      await transaction.rollback().catch(() => {});
      throw error;
    }
  }

  async function recordAggregateEvent(event, now = new Date()) {
    const validated = validateAggregateEvent(event);
    await runSerializable((transaction) => updateAggregate(transaction, {
      ...validated,
      date: utcDate(now),
    }));
  }

  async function consumeInteractionVote({ module, interactionId, vote, adaptation }, now = new Date()) {
    if (!["guide", "fit"].includes(module) || !["up", "down"].includes(vote)) {
      throw new TypeError("Unsupported feedback record.");
    }

    return runSerializable(async (transaction) => {
      if (adaptation) {
        // Serialize feedback with window evaluation and owner controls, so
        // promotion cannot observe a partially committed vote.
        const policyLock = await new driver.Request(transaction).query(`
          SELECT Id FROM dbo.GuideAdaptation WITH (UPDLOCK, HOLDLOCK) WHERE Id = 1;
        `);
        if (!policyLock.recordset.length) throw new Error("Guide policy is unavailable.");
      }
      const existing = new driver.Request(transaction);
      existing.input("module", driver.VarChar(8), module);
      existing.input("responseId", driver.UniqueIdentifier, interactionId);
      const priorVote = await existing.query(`
      SELECT TOP (1) 1 AS Existing
        FROM dbo.FeedbackVote WITH (UPDLOCK, SERIALIZABLE)
       WHERE Module = @module
         AND ResponseId = @responseId;
      `);
      if (priorVote.recordset.length) return false;

      const insert = new driver.Request(transaction);
      insert.input("module", driver.VarChar(8), module);
      insert.input("responseId", driver.UniqueIdentifier, interactionId);
      insert.input("vote", driver.VarChar(4), vote);
      await insert.query(`
      INSERT INTO dbo.FeedbackVote (Module, ResponseId, Vote, CreatedAt)
      VALUES (@module, @responseId, @vote, SYSUTCDATETIME());
      `);
      if (adaptation) {
        if (module !== "guide" || !["B", "C"].includes(adaptation.arm)
          || ![0, 1].includes(adaptation.half)
          || !Number.isSafeInteger(adaptation.policyVersion) || adaptation.policyVersion < 1
          || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(adaptation.experimentId || "")) {
          throw new TypeError("Invalid experiment metadata.");
        }
        const variant = new driver.Request(transaction);
        variant.input("module", driver.VarChar(8), module);
        variant.input("responseId", driver.UniqueIdentifier, interactionId);
        variant.input("experimentId", driver.UniqueIdentifier, adaptation.experimentId);
        variant.input("arm", driver.Char(1), adaptation.arm);
        variant.input("half", driver.TinyInt, adaptation.half);
        variant.input("version", driver.Int, adaptation.policyVersion);
        await variant.query(`
          INSERT INTO dbo.GuideVoteVariant (Module, ResponseId, ExperimentId, Arm, Half, PolicyVersion)
          VALUES (@module, @responseId, @experimentId, @arm, @half, @version);
        `);
      }
      await updateAggregate(transaction, {
        metric: vote === "up" ? "feedback_up" : "feedback_down",
        module,
        pageKey: "",
        date: utcDate(now),
      });
      return true;
    });
  }

  async function getInteractionDashboardData({ exportAll = false } = {}) {
    const pool = await getPool();
    const request = pool.request();
    const result = await request.query(`
    SELECT AggregateDate, Metric, Module, PageKey, Total
      FROM dbo.DailyAggregate
     WHERE AggregateDate >= DATEADD(month, -12, CONVERT(date, SYSUTCDATETIME()))
     ORDER BY AggregateDate DESC, Module, Metric, PageKey;

    SELECT Module, Vote, COUNT_BIG(*) AS Total
      FROM dbo.FeedbackVote
     WHERE CreatedAt >= DATEADD(day, -90, SYSUTCDATETIME())
     GROUP BY Module, Vote
     ORDER BY Module, Vote;

    SELECT ${exportAll ? "" : "TOP (100) "}Module, ChangeKind, SettingKey, PreviousValue, NewValue, ChangedAt
      FROM dbo.BehaviorChange
     WHERE ChangedAt >= DATEADD(month, -12, SYSUTCDATETIME())
     ORDER BY ChangedAt DESC;

    SELECT modules.Module,
           COALESCE((
             SELECT TOP (1) changeLog.NewValue
               FROM dbo.BehaviorChange AS changeLog
              WHERE changeLog.Module = modules.Module
                AND changeLog.SettingKey = 'adaptation_enabled'
              ORDER BY changeLog.ChangedAt DESC, changeLog.ChangeId DESC
           ), 'disabled') AS AdaptationStatus
      FROM (VALUES ('guide'), ('fit')) AS modules(Module);
    `);
    let guidePolicy = null;
    if (!exportAll) {
      try {
        const policyResult = await pool.request().query(`
          SELECT Enabled, ActiveLimit, PolicyVersion, ExperimentStart,
                 CONVERT(varchar(20), CorpusGeneration) AS CorpusGeneration
            FROM dbo.GuideAdaptation WHERE Id = 1;
        `);
        guidePolicy = policyResult.recordset[0] || null;
      } catch {
        // The dashboard can still show retained aggregates if policy storage
        // is missing; the Guide itself fails back to the baseline.
      }
    }
    return {
      aggregates: result.recordsets[0],
      feedback: result.recordsets[1],
      behaviorChanges: result.recordsets[2],
      adaptationStatus: result.recordsets[3].map((item) => item.Module === "guide" && !exportAll
        ? { ...item, AdaptationStatus: guidePolicy
          ? (guidePolicy.Enabled ? "enabled" : "disabled") : "unavailable" }
        : item),
      guidePolicy,
      guideQualityGate: guideAdaptationQualityConfigured(),
    };
  }

  return {
    recordAggregateEvent,
    consumeInteractionVote,
    getInteractionDashboardData,
  };
}

const interactionStore = createInteractionStore();
export const recordAggregateEvent = interactionStore.recordAggregateEvent;
export const consumeInteractionVote = interactionStore.consumeInteractionVote;
export const getInteractionDashboardData = interactionStore.getInteractionDashboardData;

export const interactionEventPolicy = Object.freeze({
  metrics: [...EVENT_METRICS.keys()],
  modules: [...EVENT_MODULES],
  pageKeys: [...PAGE_MODULES.keys()],
});
