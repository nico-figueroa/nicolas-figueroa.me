// Health check function for the Azure Functions app, verifying database connectivity

import { app, type HttpRequest, type HttpResponseInit, type InvocationContext } from "@azure/functions";
import { getPool } from "../db.js";
import { corsHeaders, invalidOriginResponse, jsonResponse, preflightResponse } from "../http.js";

// Handler function for the health check endpoint
export async function healthHandler(
  request: HttpRequest,
  context: InvocationContext,
  poolProvider = getPool,
): Promise<HttpResponseInit> {
  if (request.method === "OPTIONS") return preflightResponse(request, "GET, OPTIONS");
  const headers = corsHeaders(request, "GET, OPTIONS");
  if (!headers) return invalidOriginResponse();
  try {
    const pool = await poolProvider();
    const result = await pool.request().query("SELECT 1 AS Healthy;");
    if (result.recordset[0]?.Healthy !== 1) throw new Error("Invalid database health result.");
    return jsonResponse(200, { ok: true }, headers);
  } catch {
    context.error("health.database_unavailable");
    return jsonResponse(503, { ok: false, error: "Service is temporarily unavailable." }, headers);
  }
}

// Registers the health check endpoint with the Azure Functions app
app.http("health", {
  route: "health",
  methods: ["GET", "OPTIONS"],
  authLevel: "anonymous",
  handler: healthHandler,
});
