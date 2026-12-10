// Handles incoming interaction feedback, validates it, enforces rate limits, and records it.

import {
  consumeRateLimit,
  jsonResponse,
  readJsonBody,
  requestIdentifier,
} from "../src/server/http.mjs";
import { verifyInteractionClaims } from "../src/server/interactions.mjs";
import { consumeInteractionVote } from "../src/server/interactions-store.mjs";
import { MAX_FEEDBACK_BODY_BYTES } from "../src/shared/interaction-token.mjs";

const ALLOWED_MODULES = new Set(["guide", "fit"]); // Modules that are allowed to receive feedback
const ALLOWED_VOTES = new Set(["up", "down"]); // Valid vote options for feedback

// Handles the interaction feedback request, including method validation, rate limiting, payload parsing, and feedback recording.
export async function handleInteractionFeedback(
  request,
  context = {},
  store = null,
) {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405, {
      allow: "POST",
    });
  }

  const limit = consumeRateLimit(
    requestIdentifier(request, context),
    Date.now(),
    "feedback",
  );
  if (!limit.allowed) {
    return jsonResponse(
      { error: "Too many requests. Please try again shortly." },
      429,
      { "retry-after": String(limit.retryAfter) },
    );
  }

  const parsed = await readJsonBody(request, MAX_FEEDBACK_BODY_BYTES);
  if (parsed.error) return jsonResponse({ error: parsed.error }, parsed.status);
  const { module, interactionId, vote } = parsed.payload;
  const keys = Object.keys(parsed.payload).sort();
  const claims = verifyInteractionClaims(interactionId, module);
  if (
    keys.join(",") !== "interactionId,module,vote" ||
    !ALLOWED_MODULES.has(module) ||
    !claims ||
    !ALLOWED_VOTES.has(vote)
  ) {
    return jsonResponse({ error: "A valid response rating is required." }, 400);
  }

  if (!store || typeof store.consumeVote !== "function") {
    return jsonResponse(
      {
        error: "Feedback saving is not available yet. No rating was recorded.",
      },
      503,
    );
  }

  try {
    const saved = await store.consumeVote({
      module,
      interactionId: claims.responseId,
      vote,
      createdAt: new Date(),
      ...(claims.adaptation ? { adaptation: claims.adaptation } : {}),
    });
    if (!saved) {
      return jsonResponse(
        { error: "A rating for this response was already recorded." },
        409,
      );
    }
    return jsonResponse({ saved: true });
  } catch {
    return jsonResponse(
      { error: "Feedback saving could not be confirmed." },
      503,
    );
  }
}

export default function handler(request, context) {
  return handleInteractionFeedback(request, context, {
    consumeVote: consumeInteractionVote,
  });
}
