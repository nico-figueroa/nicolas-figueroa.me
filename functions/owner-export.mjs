// Handles owner export requests, enforcing authentication and filtering export data based on allowed fields.

import { getInteractionDashboardData } from "../src/server/interactions-store.mjs";
import { getOwnerIdentity } from "../src/server/owner-identity.mjs";
import { jsonResponse } from "../src/server/http.mjs";

const fields = {
  aggregates: ["AggregateDate", "Metric", "Module", "PageKey", "Total"],
  feedback: ["Module", "Vote", "Total"],
  behaviorChanges: [
    "Module",
    "ChangeKind",
    "SettingKey",
    "PreviousValue",
    "NewValue",
    "ChangedAt",
  ],
}; // Defines the allowed fields for each export category.

// Handles owner export requests, enforcing authentication and filtering export data based on allowed fields.
export async function handleOwnerExport(
  request,
  {
    getData = () => getInteractionDashboardData({ exportAll: true }),
    resolveUser,
  } = {},
) {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405, {
      allow: "POST",
    });
  }
  try {
    if (
      new URL(request.headers.get("origin") || "").origin !==
      new URL(request.url).origin
    ) {
      return jsonResponse({ error: "Request origin was rejected." }, 403);
    }
  } catch {
    return jsonResponse({ error: "Request origin was rejected." }, 403);
  }
  try {
    const identity = await getOwnerIdentity(resolveUser);
    if (!identity.authenticated) {
      return jsonResponse({ error: "Owner authentication is required." }, 401);
    }
    if (!identity.user) {
      return jsonResponse(
        { error: "The signed-in account is not authorized as an owner." },
        403,
      );
    }
    const data = await getData();
    const result = Object.fromEntries(
      Object.entries(fields).map(([key, allowed]) => [
        key,
        (data[key] || []).map((row) =>
          Object.fromEntries(
            allowed
              .filter((field) => Object.hasOwn(row, field))
              .map((field) => [field, row[field]]),
          ),
        ),
      ]),
    );
    return jsonResponse(result, 200, {
      "content-disposition": 'attachment; filename="portfolio-activity.json"',
    });
  } catch {
    return jsonResponse(
      { error: "Owner export is temporarily unavailable." },
      503,
    );
  }
}

export default function handler(request) {
  return handleOwnerExport(request);
}
