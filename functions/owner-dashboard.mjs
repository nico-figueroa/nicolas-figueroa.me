// Handles owner dashboard requests, enforcing authentication and providing dashboard data.
import { getOwnerDashboardData } from "../src/server/owner-store.mjs";
import { getOwnerIdentity } from "../src/server/owner-identity.mjs";
import { jsonResponse } from "../src/server/http.mjs";

// Handles requests to the owner dashboard, ensuring the requester is an authenticated owner.
export async function handleOwnerDashboard(
  request,
  { getDashboardData = getOwnerDashboardData, resolveUser } = {},
) {
  if (request.method !== "GET") {
    return jsonResponse({ error: "Method not allowed." }, 405, {
      allow: "GET",
    });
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
    return jsonResponse({
      authenticated: true,
      ...(await getDashboardData()),
    });
  } catch {
    return jsonResponse(
      { error: "Owner dashboard is temporarily unavailable." },
      503,
    );
  }
}

export default function handler(request) {
  return handleOwnerDashboard(request);
}
