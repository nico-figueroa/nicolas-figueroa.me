import {
  getOwnerDashboardData,
  validateOwnerSession,
} from "../src/server/owner-store.mjs";
import { jsonResponse } from "../src/server/http.mjs";
import { ownerSessionFromRequest } from "../src/server/owner-auth.mjs";
import { proxyAzureFunction } from "../src/server/azure-api-proxy.mjs";

const ownerStore = {
  validateSession: validateOwnerSession,
};

export async function handleOwnerDashboard(
  request,
  store = { ...ownerStore, getDashboardData: getOwnerDashboardData },
  env = process.env,
) {
  if (request.method !== "GET") {
    return jsonResponse({ error: "Method not allowed." }, 405, { allow: "GET" });
  }
  const tokenHash = ownerSessionFromRequest(request, env);
  if (!tokenHash) {
    return jsonResponse({ error: "Owner authentication is required." }, 401);
  }
  try {
    if (!await store.validateSession(tokenHash, new Date())) {
      return jsonResponse({ error: "Owner authentication is required." }, 401);
    }
    const data = await store.getDashboardData();
    return jsonResponse({ authenticated: true, ...data });
  } catch {
    return jsonResponse({ error: "Owner dashboard is temporarily unavailable." }, 503);
  }
}

export default async function handler(request) {
  if (process.env.PUBLIC_AZURE_FUNCTION_BASE_URL) {
    try {
      return await proxyAzureFunction(request, "api/owner/dashboard");
    } catch {
      return jsonResponse({ error: "Owner dashboard is temporarily unavailable." }, 503);
    }
  }
  return handleOwnerDashboard(request);
}
