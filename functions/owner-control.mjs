import {
  approveOwnerGuideCandidate,
  disableOwnerAdaptation,
  enableOwnerAdaptation,
  recordOwnerSecurityEvent,
  revertOwnerPromotion,
  validateOwnerSession,
} from "../src/server/owner-store.mjs";
import {
  consumeRateLimit,
  jsonResponse,
  readJsonBody,
  requestIdentifier,
} from "../src/server/http.mjs";
import { ownerSessionFromRequest } from "../src/server/owner-auth.mjs";

const ownerStore = {
  validateSession: validateOwnerSession,
  disableAdaptation: disableOwnerAdaptation,
  enableAdaptation: enableOwnerAdaptation,
  approveGuideCandidate: approveOwnerGuideCandidate,
  revertLatestPromotion: revertOwnerPromotion,
  recordSecurityEvent: recordOwnerSecurityEvent,
};

const CONTROL_CONFLICT_MESSAGES = {
  enable: "Adaptation cannot be enabled. Check its quality gate and current state.",
  disable: "Adaptation is already disabled.",
  revert: "There is no active promotion to revert.",
  approve: "The candidate is no longer eligible or has changed. Reload the dashboard.",
};

function isSameOrigin(request) {
  try {
    return new URL(request.headers.get("origin") || "").origin
      === new URL(request.url).origin;
  } catch {
    return false;
  }
}

function hasExactKeys(payload, expected) {
  return Object.keys(payload).sort().join(",") === [...expected].sort().join(",");
}

export async function handleOwnerControl(
  request,
  context = {},
  store = ownerStore,
  env = process.env,
) {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405, { allow: "POST" });
  }
  if (!isSameOrigin(request)) return jsonResponse({ error: "Request origin was rejected." }, 403);
  const limit = consumeRateLimit(requestIdentifier(request, context), Date.now(), "owner-control");
  if (!limit.allowed) {
    return jsonResponse(
      { error: "Too many dashboard control requests." },
      429,
      { "retry-after": String(limit.retryAfter) },
    );
  }
  const tokenHash = ownerSessionFromRequest(request, env);
  if (!tokenHash) return jsonResponse({ error: "Owner authentication is required." }, 401);
  try {
    if (!await store.validateSession(tokenHash, new Date())) {
      return jsonResponse({ error: "Owner authentication is required." }, 401);
    }
  } catch {
    return jsonResponse({ error: "Owner dashboard is temporarily unavailable." }, 503);
  }

  const parsed = await readJsonBody(request, 256);
  if (parsed.error) return jsonResponse({ error: parsed.error }, parsed.status);
  const { action, module } = parsed.payload;
  if (
    !hasExactKeys(parsed.payload, action === "approve"
      ? ["action", "module", "experimentId", "policyVersion"] : action === "enable"
        ? ["action", "module", "corpusGeneration", "qualityReviewed"] : ["action", "module"])
    || !["enable", "disable", "revert", "approve"].includes(action)
    || !["guide", "fit"].includes(module)
    || (["enable", "approve"].includes(action) && module !== "guide")
    || (action === "enable" && (parsed.payload.qualityReviewed !== true
      || typeof parsed.payload.corpusGeneration !== "string"
      || !/^(0|[1-9][0-9]{0,18})$/.test(parsed.payload.corpusGeneration)))
    || (action === "approve" && (typeof parsed.payload.experimentId !== "string"
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(parsed.payload.experimentId)
      || !Number.isSafeInteger(parsed.payload.policyVersion) || parsed.payload.policyVersion < 1))
  ) {
    return jsonResponse({ error: "Invalid adaptation control." }, 400);
  }

  try {
    const updated = action === "approve"
      ? await store.approveGuideCandidate(parsed.payload.experimentId, parsed.payload.policyVersion)
      : action === "disable"
        ? await store.disableAdaptation(module)
        : action === "enable"
          ? await store.enableAdaptation(module, parsed.payload.corpusGeneration)
          : await store.revertLatestPromotion(module);
    if (!updated) {
      return jsonResponse({
        error: CONTROL_CONFLICT_MESSAGES[action],
      }, 409);
    }
    await store.recordSecurityEvent?.("behavior_change").catch(() => {});
    return jsonResponse({ updated: true, action, module });
  } catch {
    return jsonResponse({ error: "Adaptation control is temporarily unavailable." }, 503);
  }
}

export default function handler(request, context) {
  return handleOwnerControl(request, context);
}
