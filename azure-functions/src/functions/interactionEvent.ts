import { app, type HttpRequest, type HttpResponseInit, type InvocationContext } from "@azure/functions";
import sql from "mssql";
import { getPool } from "../db.js";
import { corsHeaders, invalidOriginResponse, jsonResponse, preflightResponse } from "../http.js";

const EVENT_FIELDS = "metric,module,pageKey";
const EVENT_MODULES = new Set(["site", "guide", "fit", "resume"]);
const EVENT_METRICS = new Map<string, Set<string>>([
  ["page_view", EVENT_MODULES],
  ["ai_request", new Set(["guide", "fit"])],
  ["resume_download_link_click", new Set(["resume"])],
]);
const PAGE_MODULES = new Map<string, string>([
  ...["home", "about", "journey", "experience", "projects", "media", "contact",
    "contact-success", "privacy-policy", "owner"].map((key) => [key, "site"] as const),
  ["the-guide", "guide"],
  ["check-fit", "fit"],
  ...["resume", "resume-ai-engineering", "resume-engineering-manager",
    "resume-leadership", "resume-recruiter"].map((key) => [key, "resume"] as const),
]);

export function validateEvent(payload: unknown): payload is {
  metric: string;
  module: string;
  pageKey: string;
} {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  const record = payload as Record<string, unknown>;
  if (Object.keys(record).sort().join(",") !== EVENT_FIELDS) return false;
  const { metric, module, pageKey } = record;
  if (
    typeof metric !== "string"
    || typeof module !== "string"
    || typeof pageKey !== "string"
    || !EVENT_METRICS.get(metric)?.has(module)
    || PAGE_MODULES.get(pageKey) !== module
    || (metric === "ai_request" && pageKey !== (module === "guide" ? "the-guide" : "check-fit"))
    || (metric === "resume_download_link_click" && pageKey !== "resume")
  ) return false;
  return true;
}

export async function interactionEventHandler(
  request: HttpRequest,
  context: InvocationContext,
  poolProvider = getPool,
): Promise<HttpResponseInit> {
  if (request.method === "OPTIONS") return preflightResponse(request, "POST, OPTIONS");
  const headers = corsHeaders(request, "POST, OPTIONS");
  if (!headers) return invalidOriginResponse();
  let payload: unknown;
  try {
    const body = await request.text();
    if (Buffer.byteLength(body, "utf8") > 256) {
      return jsonResponse(413, { error: "Request body is too large." }, headers);
    }
    payload = JSON.parse(body);
  } catch {
    return jsonResponse(400, { error: "A valid aggregate event is required." }, headers);
  }
  if (!validateEvent(payload)) {
    return jsonResponse(400, { error: "A valid aggregate event is required." }, headers);
  }
  try {
    const pool = await poolProvider();
    const transaction = new sql.Transaction(pool);
    await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const now = new Date();
      const aggregateDate = new Date(Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate(),
      ));
      const query = new sql.Request(transaction);
      query.input("aggregateDate", sql.Date, aggregateDate);
      query.input("metric", sql.VarChar(40), payload.metric);
      query.input("module", sql.VarChar(12), payload.module);
      query.input("pageKey", sql.VarChar(64), payload.pageKey);
      await query.query(`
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
      await transaction.commit();
      return jsonResponse(200, { recorded: true }, headers);
    } catch (error) {
      await transaction.rollback().catch(() => undefined);
      throw error;
    }
  } catch {
    context.error("interaction_event.database_unavailable");
    return jsonResponse(503, { error: "Usage counting is temporarily unavailable." }, headers);
  }
}

app.http("interactionEvent", {
  route: "interaction/event",
  methods: ["POST", "OPTIONS"],
  authLevel: "anonymous",
  handler: interactionEventHandler,
});
