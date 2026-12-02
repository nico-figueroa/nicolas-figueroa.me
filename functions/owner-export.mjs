import { getInteractionDashboardData } from "../src/server/interactions-store.mjs";
import { validateOwnerSession } from "../src/server/owner-store.mjs";
import { ownerSessionFromRequest } from "../src/server/owner-auth.mjs";
import { jsonResponse } from "../src/server/http.mjs";

const fields = {
  aggregates: ["AggregateDate", "Metric", "Module", "PageKey", "Total"],
  feedback: ["Module", "Vote", "Total"],
  behaviorChanges: ["Module", "ChangeKind", "SettingKey", "PreviousValue", "NewValue", "ChangedAt"],
};

export async function handleOwnerExport(request, store = {
  validateSession: validateOwnerSession,
  getData: () => getInteractionDashboardData({ exportAll: true }),
}, env = process.env) {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405, { allow: "POST" });
  }
  try {
    if (new URL(request.headers.get("origin") || "").origin !== new URL(request.url).origin) {
      return jsonResponse({ error: "Request origin was rejected." }, 403);
    }
  } catch {
    return jsonResponse({ error: "Request origin was rejected." }, 403);
  }
  const tokenHash = ownerSessionFromRequest(request, env);
  if (!tokenHash) return jsonResponse({ error: "Owner authentication is required." }, 401);
  try {
    if (!await store.validateSession(tokenHash, new Date())) {
      return jsonResponse({ error: "Owner authentication is required." }, 401);
    }
    const data = await store.getData();
    const result = Object.fromEntries(Object.entries(fields).map(([key, allowed]) => [
      key,
      (data[key] || []).map((row) => Object.fromEntries(
        allowed.filter((field) => Object.hasOwn(row, field)).map((field) => [field, row[field]]),
      )),
    ]));
    return jsonResponse(result, 200, {
      "content-disposition": 'attachment; filename="portfolio-activity.json"',
    });
  } catch {
    return jsonResponse({ error: "Owner export is temporarily unavailable." }, 503);
  }
}

export default function handler(request) {
  return handleOwnerExport(request);
}
