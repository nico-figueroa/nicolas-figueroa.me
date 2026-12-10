// Handles incoming interaction events, validates them, enforces rate limits, and records them.

import {
  consumeRateLimit,
  jsonResponse,
  readJsonBody,
  requestIdentifier,
} from "../src/server/http.mjs";
import {
  recordAggregateEvent,
  validateAggregateEvent,
} from "../src/server/interactions-store.mjs";

const EVENT_FIELDS = "metric,module,pageKey"; // Required fields for an aggregate event

// Handles the interaction event request, including method validation, rate limiting, payload parsing, and event recording.
export async function handleInteractionEvent(
  request,
  context = {},
  recordEvent = recordAggregateEvent,
) {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405, {
      allow: "POST",
    });
  }
  const limit = consumeRateLimit(
    requestIdentifier(request, context),
    Date.now(),
    "events",
  );
  if (!limit.allowed) {
    return jsonResponse(
      { error: "Too many requests. Please try again shortly." },
      429,
      { "retry-after": String(limit.retryAfter) },
    );
  }
  const parsed = await readJsonBody(request, 256);
  if (parsed.error) return jsonResponse({ error: parsed.error }, parsed.status);
  const { metric, module, pageKey } = parsed.payload;
  if (
    Object.keys(parsed.payload).sort().join(",") !== EVENT_FIELDS ||
    typeof metric !== "string" ||
    typeof module !== "string" ||
    typeof pageKey !== "string"
  ) {
    return jsonResponse({ error: "A valid aggregate event is required." }, 400);
  }
  try {
    validateAggregateEvent({ metric, module, pageKey });
  } catch {
    return jsonResponse({ error: "A valid aggregate event is required." }, 400);
  }
  try {
    await recordEvent({ metric, module, pageKey });
    return jsonResponse({ recorded: true });
  } catch {
    return jsonResponse(
      { error: "Usage counting is temporarily unavailable." },
      503,
    );
  }
}

export default function handler(request, context) {
  return handleInteractionEvent(request, context);
}
