import { app, type HttpRequest, type HttpResponseInit, type InvocationContext } from "@azure/functions";
import sql from "mssql";
import { getPool } from "../db.js";
import { corsHeaders, invalidOriginResponse, jsonResponse, preflightResponse } from "../http.js";

interface FeedbackPayload {
  module: "guide" | "fit";
  responseId: string;
  vote: "up" | "down";
  adaptation?: {
    experimentId: string;
    arm: "B" | "C";
    half: 0 | 1;
    policyVersion: number;
  };
}

function validPayload(value: unknown): value is FeedbackPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const payload = value as FeedbackPayload;
  if (!["guide", "fit"].includes(payload.module) || !["up", "down"].includes(payload.vote)
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(payload.responseId)) {
    return false;
  }
  if (payload.adaptation && (
    payload.module !== "guide"
    || !["B", "C"].includes(payload.adaptation.arm)
    || ![0, 1].includes(payload.adaptation.half)
    || !Number.isSafeInteger(payload.adaptation.policyVersion)
    || payload.adaptation.policyVersion < 1
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(payload.adaptation.experimentId)
  )) return false;
  return true;
}

export async function interactionFeedbackHandler(
  request: HttpRequest,
  context: InvocationContext,
): Promise<HttpResponseInit> {
  if (request.method === "OPTIONS") return preflightResponse(request, "POST, OPTIONS");
  const headers = corsHeaders(request, "POST, OPTIONS");
  if (!headers) return invalidOriginResponse();
  if (request.method !== "POST") return jsonResponse(405, { error: "Method not allowed." }, { ...headers, allow: "POST" });
  let payload: unknown;
  try {
    const body = await request.text();
    if (Buffer.byteLength(body, "utf8") > 512) return jsonResponse(413, { error: "Request body is too large." }, headers);
    payload = JSON.parse(body);
  } catch {
    return jsonResponse(400, { error: "A valid response rating is required." }, headers);
  }
  if (!validPayload(payload)) return jsonResponse(400, { error: "A valid response rating is required." }, headers);
  const pool = await getPool();
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    if (payload.adaptation) {
      const lock = await new sql.Request(transaction).query(`
        SELECT Id FROM dbo.GuideAdaptation WITH (UPDLOCK, HOLDLOCK) WHERE Id = 1;
      `);
      if (!lock.recordset.length) throw new Error("Policy unavailable.");
    }
    const existing = new sql.Request(transaction);
    existing.input("module", sql.VarChar(8), payload.module);
    existing.input("responseId", sql.UniqueIdentifier, payload.responseId);
    const prior = await existing.query(`
      SELECT TOP (1) 1 AS Existing
        FROM dbo.FeedbackVote WITH (UPDLOCK, SERIALIZABLE)
       WHERE Module = @module AND ResponseId = @responseId;
    `);
    if (prior.recordset.length) {
      await transaction.rollback();
      return jsonResponse(409, { error: "A rating for this response was already recorded." }, headers);
    }
    const vote = new sql.Request(transaction);
    vote.input("module", sql.VarChar(8), payload.module);
    vote.input("responseId", sql.UniqueIdentifier, payload.responseId);
    vote.input("vote", sql.VarChar(4), payload.vote);
    await vote.query(`
      INSERT INTO dbo.FeedbackVote (Module, ResponseId, Vote, CreatedAt)
      VALUES (@module, @responseId, @vote, SYSUTCDATETIME());
    `);
    if (payload.adaptation) {
      const variant = new sql.Request(transaction);
      variant.input("module", sql.VarChar(8), payload.module);
      variant.input("responseId", sql.UniqueIdentifier, payload.responseId);
      variant.input("experimentId", sql.UniqueIdentifier, payload.adaptation.experimentId);
      variant.input("arm", sql.Char(1), payload.adaptation.arm);
      variant.input("half", sql.TinyInt, payload.adaptation.half);
      variant.input("version", sql.Int, payload.adaptation.policyVersion);
      await variant.query(`
        INSERT INTO dbo.GuideVoteVariant (Module, ResponseId, ExperimentId, Arm, Half, PolicyVersion)
        VALUES (@module, @responseId, @experimentId, @arm, @half, @version);
      `);
    }
    const metric = payload.vote === "up" ? "feedback_up" : "feedback_down";
    const aggregate = new sql.Request(transaction);
    aggregate.input("date", sql.Date, new Date());
    aggregate.input("metric", sql.VarChar(40), metric);
    aggregate.input("module", sql.VarChar(12), payload.module);
    await aggregate.query(`
      UPDATE dbo.DailyAggregate WITH (UPDLOCK, SERIALIZABLE)
         SET Total = Total + 1, UpdatedAt = SYSUTCDATETIME()
       WHERE AggregateDate = @date AND Metric = @metric
         AND Module = @module AND PageKey = '';
      IF @@ROWCOUNT = 0
        INSERT INTO dbo.DailyAggregate
          (AggregateDate, Metric, Module, PageKey, Total, UpdatedAt)
        VALUES (@date, @metric, @module, '', 1, SYSUTCDATETIME());
    `);
    await transaction.commit();
    return jsonResponse(200, { saved: true }, headers);
  } catch {
    await transaction.rollback().catch(() => undefined);
    context.error("interaction_feedback.database_unavailable");
    return jsonResponse(503, { error: "Feedback saving could not be confirmed." }, headers);
  }
}

app.http("interactionFeedback", {
  route: "interaction/feedback",
  methods: ["POST", "OPTIONS"],
  authLevel: "anonymous",
  handler: interactionFeedbackHandler,
});
