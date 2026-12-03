// Handler function for the guide evidence endpoint, processing requests and returning evidence from the database

// Guide evidence endpoint for the Azure Functions app, retrieving evidence from the database
import { app, type HttpRequest, type HttpResponseInit, type InvocationContext } from "@azure/functions";
import { selectGuideEvidence } from "../db.js";
import { parseEvidenceQuery } from "../guide.js";
import { corsHeaders, invalidOriginResponse, jsonResponse, preflightResponse } from "../http.js";

// Handler function for the guide evidence endpoint, processing requests and returning evidence from the database
export async function guideEvidenceHandler(
  request: HttpRequest,
  context: InvocationContext,
  select = selectGuideEvidence,
): Promise<HttpResponseInit> {
  if (request.method === "OPTIONS") return preflightResponse(request, "GET, OPTIONS");
  const headers = corsHeaders(request, "GET, OPTIONS");
  if (!headers) return invalidOriginResponse();
  const query = parseEvidenceQuery(request.query);
  if (!query) {
    return jsonResponse(400, { error: "A valid evidence id or limit between 1 and 10 is required." }, headers);
  }
  try {
    const evidence = await select(query);
    if (query.id && evidence.length === 0) {
      return jsonResponse(404, { error: "Evidence was not found." }, headers);
    }
    return jsonResponse(200, { evidence }, headers);
  } catch {
    context.error("guide_evidence.database_unavailable");
    return jsonResponse(503, { error: "Guide evidence is temporarily unavailable." }, headers);
  }
}

// Registers the guide evidence endpoint with the Azure Functions app
app.http("guideEvidence", {
  route: "guide/evidence",
  methods: ["GET", "OPTIONS"],
  authLevel: "anonymous",
  handler: guideEvidenceHandler,
});
