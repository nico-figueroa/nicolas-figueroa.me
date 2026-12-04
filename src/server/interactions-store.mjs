// Interactions store for handling aggregate events and interaction votes

import { getDatabaseClient, withDatabaseTransaction } from "./sql.mjs";
import { guideAdaptationQualityConfigured } from "./guide-adaptation.mjs";

const EVENT_MODULES = new Set(["site", "guide", "fit", "resume"]); // Set of allowed event modules
export const LINK_CATEGORIES = Object.freeze([
  "internal-navigation",
  "evidence-download",
  "resume-download",
  "linkedin",
  "github",
  "email",
  "youtube",
  "project-demo",
  "external-other",
]); // List of allowed link categories
const LINK_CATEGORY_KEYS = LINK_CATEGORIES.map(
  (category) => `link-${category}`,
); // Map of event metrics to their allowed modules
const EVENT_METRICS = new Map([
  ["page_view", EVENT_MODULES],
  ["ai_request", new Set(["guide", "fit"])],
  ["resume_download_link_click", new Set(["resume"])],
  ["link_click", new Set(["site"])],
]); // Map of event metrics to their allowed modules
const PAGE_MODULES = new Map([
  ...[
    "home",
    "about",
    "journey",
    "experience",
    "projects",
    "media",
    "contact",
    "contact-success",
    "privacy-policy",
    "owner",
  ].map((key) => [key, "site"]),
  ["the-guide", "guide"],
  ["check-fit", "fit"],
  ...[
    "resume",
    "resume-ai-engineering",
    "resume-engineering-manager",
    "resume-leadership",
    "resume-recruiter",
  ].map((key) => [key, "resume"]),
  ...LINK_CATEGORY_KEYS.map((key) => [key, "site"]),
]); // Map of page keys to their corresponding modules

function utcDate(value = new Date()) {
  return new Date(
    Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()),
  );
}

export function validateAggregateEvent(event) {
  const eventKeys =
    event && typeof event === "object" && !Array.isArray(event)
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
  if (
    metric === "ai_request" &&
    pageKey !== (module === "guide" ? "the-guide" : "check-fit")
  ) {
    throw new TypeError("AI requests require the corresponding page key.");
  }
  if (metric === "resume_download_link_click" && pageKey !== "resume") {
    throw new TypeError("Resume link clicks require the resume page key.");
  }
  if ((metric === "link_click") !== LINK_CATEGORY_KEYS.includes(pageKey)) {
    throw new TypeError("Link clicks require a link category key.");
  }
  return { metric, module, pageKey };
}

export function createInteractionStore({
  getClient = getDatabaseClient,
  transaction = (operation) =>
    withDatabaseTransaction(operation, { getClient }),
} = {}) {
  async function updateAggregate(client, { metric, module, pageKey, date }) {
    await client.query(
      `INSERT INTO daily_aggregate
        (aggregate_date, metric, module, page_key, total, updated_at)
       VALUES ($1, $2, $3, $4, 1, now())
       ON CONFLICT (aggregate_date, metric, module, page_key)
       DO UPDATE SET
         total = daily_aggregate.total + 1,
         updated_at = now()`,
      [date, metric, module, pageKey],
    );
  }

  async function recordAggregateEvent(event, now = new Date()) {
    const validated = validateAggregateEvent(event);
    const database = await getClient();
    await database.sql`
      INSERT INTO daily_aggregate
        (aggregate_date, metric, module, page_key, total, updated_at)
       VALUES (
         ${utcDate(now)},
         ${validated.metric},
         ${validated.module},
         ${validated.pageKey},
         1,
         now()
       )
       ON CONFLICT (aggregate_date, metric, module, page_key)
       DO UPDATE SET
         total = daily_aggregate.total + 1,
         updated_at = now()
    `;
  }

  async function consumeInteractionVote(
    { module, interactionId, vote, adaptation },
    now = new Date(),
  ) {
    if (!["guide", "fit"].includes(module) || !["up", "down"].includes(vote)) {
      throw new TypeError("Unsupported feedback record.");
    }

    return transaction(async (client) => {
      if (adaptation) {
        const policyLock = await client.query(
          "SELECT id FROM guide_adaptation WHERE id = 1 FOR UPDATE",
        );
        if (policyLock.rows.length !== 1)
          throw new Error("Guide policy is unavailable.");
      }
      const inserted = await client.query(
        `INSERT INTO feedback_vote (module, response_id, vote, created_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (module, response_id) DO NOTHING
         RETURNING vote_id`,
        [module, interactionId, vote, now],
      );
      if (inserted.rows.length === 0) return false;

      if (adaptation) {
        if (
          module !== "guide" ||
          !["B", "C"].includes(adaptation.arm) ||
          ![0, 1].includes(adaptation.half) ||
          !Number.isSafeInteger(adaptation.policyVersion) ||
          adaptation.policyVersion < 1 ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
            adaptation.experimentId || "",
          )
        ) {
          throw new TypeError("Invalid experiment metadata.");
        }
        await client.query(
          `INSERT INTO guide_vote_variant
            (module, response_id, experiment_id, arm, half, policy_version)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            module,
            interactionId,
            adaptation.experimentId,
            adaptation.arm,
            adaptation.half,
            adaptation.policyVersion,
          ],
        );
      }
      await updateAggregate(client, {
        metric: vote === "up" ? "feedback_up" : "feedback_down",
        module,
        pageKey: "",
        date: utcDate(now),
      });
      return true;
    });
  }

  async function getInteractionDashboardData({ exportAll = false } = {}) {
    const database = await getClient();
    const behaviorChangesQuery = exportAll
      ? database.sql`
          SELECT module AS "Module",
                 change_kind AS "ChangeKind",
                 setting_key AS "SettingKey",
                 previous_value AS "PreviousValue",
                 new_value AS "NewValue",
                 changed_at AS "ChangedAt"
            FROM behavior_change
           WHERE changed_at >= now() - interval '12 months'
           ORDER BY changed_at DESC, change_id DESC
        `
      : database.sql`
          SELECT module AS "Module",
                 change_kind AS "ChangeKind",
                 setting_key AS "SettingKey",
                 previous_value AS "PreviousValue",
                 new_value AS "NewValue",
                 changed_at AS "ChangedAt"
            FROM behavior_change
           WHERE changed_at >= now() - interval '12 months'
           ORDER BY changed_at DESC, change_id DESC
           LIMIT 100
        `;
    const [aggregates, feedback, behaviorChanges, adaptationStatus, policy] =
      await Promise.all([
        database.sql`
        SELECT aggregate_date::text AS "AggregateDate",
               metric AS "Metric",
               module AS "Module",
               page_key AS "PageKey",
               total::text AS "Total"
          FROM daily_aggregate
         WHERE aggregate_date >= (current_date - interval '12 months')::date
         ORDER BY aggregate_date DESC, module, metric, page_key
      `,
        database.sql`
        SELECT module AS "Module", vote AS "Vote", count(*)::text AS "Total"
          FROM feedback_vote
         WHERE created_at >= now() - interval '90 days'
         GROUP BY module, vote
         ORDER BY module, vote
      `,
        behaviorChangesQuery,
        database.sql`
        SELECT module AS "Module",
               COALESCE((
                 SELECT new_value
                   FROM behavior_change AS log
                  WHERE log.module = modules.module
                    AND log.setting_key = 'adaptation_enabled'
                  ORDER BY log.changed_at DESC, log.change_id DESC
                  LIMIT 1
               ), 'disabled') AS "AdaptationStatus"
          FROM (VALUES ('guide'), ('fit')) AS modules(module)
      `,
        database.sql`
        SELECT enabled AS "Enabled",
               active_limit AS "ActiveLimit",
               policy_version AS "PolicyVersion",
               experiment_start AS "ExperimentStart",
               corpus_generation::text AS "CorpusGeneration"
          FROM guide_adaptation
         WHERE id = 1
      `,
      ]);
    const guidePolicy = policy[0] || null;
    return {
      aggregates,
      feedback,
      behaviorChanges,
      adaptationStatus: adaptationStatus.map((item) =>
        item.Module === "guide" && !exportAll
          ? {
              ...item,
              AdaptationStatus: guidePolicy
                ? guidePolicy.Enabled
                  ? "enabled"
                  : "disabled"
                : "unavailable",
            }
          : item,
      ),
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
export const getInteractionDashboardData =
  interactionStore.getInteractionDashboardData;

export const interactionEventPolicy = Object.freeze({
  metrics: [...EVENT_METRICS.keys()],
  modules: [...EVENT_MODULES],
  pageKeys: [...PAGE_MODULES.keys()],
});
