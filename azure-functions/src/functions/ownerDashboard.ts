import { app, type HttpRequest, type HttpResponseInit, type InvocationContext } from "@azure/functions";
import { getPool } from "../db.js";
import { corsHeaders, invalidOriginResponse, jsonResponse } from "../http.js";
import { validateOwnerSession } from "../owner.js";

export async function ownerDashboardHandler(
  request: HttpRequest,
  context: InvocationContext,
): Promise<HttpResponseInit> {
  if (request.method !== "GET") return jsonResponse(405, { error: "Method not allowed." }, { allow: "GET" });
  const headers = corsHeaders(request, "GET, OPTIONS");
  if (!headers) return invalidOriginResponse();
  try {
    if (!await validateOwnerSession(request.headers)) {
      return jsonResponse(401, { error: "Owner authentication is required." }, headers);
    }
    const result = await (await getPool()).request().query(`
      SELECT CONVERT(varchar(10), AggregateDate, 23) AS AggregateDate,
             Metric, Module, PageKey, CONVERT(varchar(20), Total) AS Total
        FROM dbo.DailyAggregate ORDER BY AggregateDate DESC, Module, Metric, PageKey;
      SELECT Module, Vote, COUNT_BIG(*) AS Total
        FROM dbo.FeedbackVote GROUP BY Module, Vote ORDER BY Module, Vote;
      SELECT ChangeId, CONVERT(varchar(33), ChangedAt, 126) AS ChangedAt,
             Module, ChangeKind, SettingKey, PreviousValue, NewValue
        FROM dbo.BehaviorChange ORDER BY ChangedAt DESC, ChangeId DESC;
      SELECT modules.Module,
             COALESCE((SELECT TOP (1) NewValue FROM dbo.BehaviorChange
                        WHERE Module = modules.Module AND SettingKey = 'adaptation_enabled'
                       ORDER BY ChangedAt DESC, ChangeId DESC), 'disabled') AS AdaptationStatus
        FROM (VALUES ('guide'), ('fit')) AS modules(Module);
      SELECT Enabled, ActiveLimit, PolicyVersion,
             CONVERT(varchar(33), ExperimentStart, 126) AS ExperimentStart,
             CONVERT(varchar(20), CorpusGeneration) AS CorpusGeneration
        FROM dbo.GuideAdaptation WHERE Id = 1;
    `);
    const recordsets = result.recordsets as Array<Array<Record<string, unknown>>>;
    const guidePolicy = recordsets[4]?.[0] ?? null;
    return jsonResponse(200, {
      authenticated: true,
      aggregates: recordsets[0] ?? [],
      feedback: recordsets[1] ?? [],
      behaviorChanges: recordsets[2] ?? [],
      adaptationStatus: (recordsets[3] ?? []).map((item) => item.Module === "guide"
        ? { ...item, AdaptationStatus: guidePolicy?.Enabled ? "enabled" : "disabled" }
        : item),
      guidePolicy,
      guideQualityGate: process.env.GUIDE_ADAPTATION_QUALITY_VERIFIED === "true",
      guideEvaluation: null,
    }, headers);
  } catch {
    context.error("owner_dashboard.database_unavailable");
    return jsonResponse(503, { error: "Owner dashboard is temporarily unavailable." }, headers);
  }
}

app.http("ownerDashboard", {
  route: "owner/dashboard",
  methods: ["GET", "OPTIONS"],
  authLevel: "anonymous",
  handler: ownerDashboardHandler,
});
