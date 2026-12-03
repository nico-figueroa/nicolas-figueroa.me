import {
  consumeRateLimit,
  jsonResponse,
  readJsonBody,
  requestIdentifier,
} from "../src/server/http.mjs";
import {
  validateAggregateEvent,
} from "../src/server/interactions-store.mjs";
import { postAzureFunction } from "../src/server/azure-api-proxy.mjs";

const EVENT_FIELDS = "metric,module,pageKey";

async function recordAggregateEventViaAzure(event, request) {
  const origin = new URL(request.url).origin;
  await postAzureFunction("api/interaction/event", event, origin);
}

export async function handleInteractionEvent(request, context = {}, recordEvent = recordAggregateEventViaAzure) {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405, { allow: "POST" });
  }
  const limit = consumeRateLimit(requestIdentifier(request, context), Date.now(), "events");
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
    Object.keys(parsed.payload).sort().join(",") !== EVENT_FIELDS
    || typeof metric !== "string"
    || typeof module !== "string"
    || typeof pageKey !== "string"
  ) {
    return jsonResponse({ error: "A valid aggregate event is required." }, 400);
  }
  try {
    validateAggregateEvent({ metric, module, pageKey });
  } catch {
    return jsonResponse({ error: "A valid aggregate event is required." }, 400);
  }
  try {
    await recordEvent({ metric, module, pageKey }, request);
    return jsonResponse({ recorded: true });
  } catch {
    return jsonResponse({ error: "Usage counting is temporarily unavailable." }, 503);
  }
}

export default function handler(request, context) {
  return handleInteractionEvent(request, context);
}
