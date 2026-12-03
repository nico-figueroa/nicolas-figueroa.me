import { app, type HttpRequest, type HttpResponseInit, type InvocationContext } from "@azure/functions";
import {
  acceptsOwnerOrigin,
  loginOwner,
  ownerSessionCookie,
  resendOwnerCode,
  revokeOwnerSession,
  verifyOwnerCode,
} from "../owner.js";
import { corsHeaders, invalidOriginResponse, jsonResponse } from "../http.js";

export async function ownerAuthHandler(
  request: HttpRequest,
  context: InvocationContext,
): Promise<HttpResponseInit> {
  if (request.method !== "POST") {
    return jsonResponse(405, { error: "Method not allowed." }, { allow: "POST" });
  }
  const origin = request.headers.get("origin");
  const headers = corsHeaders(request, "POST, OPTIONS");
  if (!headers || !acceptsOwnerOrigin(origin)) return invalidOriginResponse();
  let payload: unknown;
  try {
    const body = await request.text();
    if (Buffer.byteLength(body, "utf8") > 1_024) {
      return jsonResponse(413, { error: "Request body is too large." }, headers);
    }
    payload = JSON.parse(body);
  } catch {
    return jsonResponse(400, { error: "A valid JSON request is required." }, headers);
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return jsonResponse(400, { error: "Invalid sign-in request." }, headers);
  }
  const action = (payload as { action?: unknown }).action;
  try {
    if (action === "logout") {
      const cookie = request.headers.has("cookie");
      const revoked = cookie ? await revokeOwnerSession(request.headers) : false;
      const clear = ownerSessionCookie("", 0);
      if (cookie && revoked !== true) {
        context.warn("owner_logout_revocation_unconfirmed");
        return jsonResponse(503, {
          authenticated: false,
          error: "Server-side sign-out could not be confirmed.",
          revocation: "unconfirmed",
        }, { ...headers, "set-cookie": clear });
      }
      return jsonResponse(200, { authenticated: false }, { ...headers, "set-cookie": clear });
    }
    const result = action === "login"
      ? await loginOwner(payload as Record<string, unknown>)
      : action === "resend"
        ? await resendOwnerCode(payload as Record<string, unknown>)
        : action === "verify"
          ? await verifyOwnerCode(payload as Record<string, unknown>)
          : { status: 400, body: { error: "Invalid sign-in request." } };
    const responseHeaders = { ...headers };
    if ("retryAfter" in result && result.retryAfter) responseHeaders["retry-after"] = result.retryAfter;
    if ("cookie" in result && result.cookie) responseHeaders["set-cookie"] = result.cookie;
    return jsonResponse(result.status, result.body, responseHeaders);
  } catch {
    context.error("owner_auth.database_unavailable");
    return jsonResponse(503, { error: "Owner sign-in is temporarily unavailable." }, headers);
  }
}

app.http("ownerAuth", {
  route: "owner/auth",
  methods: ["POST"],
  authLevel: "anonymous",
  handler: ownerAuthHandler,
});
