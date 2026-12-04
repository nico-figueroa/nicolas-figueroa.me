// Handles Guide questions with embeddings and Netlify Database evidence retrieval.
// Synthesizes from database evidence, or returns excerpts or resource links on failure.

import { guideRetrievalUnavailableResponse } from "../src/server/guide-resources.mjs";
import {
  consumeRateLimit,
  jsonResponse,
  readJsonBody,
  requestIdentifier,
  sanitizeText,
} from "../src/server/http.mjs";
import { recordAggregateEvent } from "../src/server/interactions-store.mjs";
import { openAIEnabled } from "../src/server/openai-credits.mjs";
import { sqlConfigurationAvailable } from "../src/server/sql.mjs";
import {
  embedGuideQuestion,
  retrieveGuideVectors,
  guideEvidenceResponse,
  guideStateStamp,
} from "../src/server/guide-sql.mjs";
import { newInteractionId } from "../src/server/interactions.mjs";
import { guideAdaptationStore } from "../src/server/guide-adaptation.mjs";
import { synthesizeGuideAnswer } from "../src/server/guide-synthesis.mjs";
const MAX_BODY_BYTES = 8_000; // Maximum allowed size for the request body in bytes.
const MAX_QUESTION_LENGTH = 1_200; // Maximum allowed length for the question in characters.

// Handles requests using exact Netlify Database retrieval, failing closed to resource links.
async function handleGuideRequest(
  request,
  context = {},
  apiKeyValue = process.env.OPENAI_API_KEY || "",
  dependencies = {},
) {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405, {
      allow: "POST",
    });
  }

  const limit = consumeRateLimit(
    requestIdentifier(request, context),
    Date.now(),
    "guide",
  );
  if (!limit.allowed) {
    return jsonResponse(
      { error: "Too many requests. Please try again shortly." },
      429,
      { "retry-after": String(limit.retryAfter) },
    );
  }

  const parsed = await readJsonBody(request, MAX_BODY_BYTES);
  if (parsed.error) {
    return jsonResponse({ error: parsed.error }, parsed.status);
  }
  const question = sanitizeText(parsed.payload.question, MAX_QUESTION_LENGTH);
  if (!question) {
    return jsonResponse(
      {
        error: `Question must be plain text between 1 and ${MAX_QUESTION_LENGTH} characters.`,
      },
      400,
    );
  }

  await (dependencies.recordAggregate || recordAggregateEvent)({
    metric: "ai_request",
    module: "guide",
    pageKey: "the-guide",
  }).catch(() => {});

  const providerEnabled = (dependencies.isOpenAIEnabled || openAIEnabled)();
  if (
    (dependencies.isDatabaseAvailable || sqlConfigurationAvailable)() &&
    providerEnabled &&
    apiKeyValue
  ) {
    try {
      const vector = await (dependencies.embed || embedGuideQuestion)(
        question,
        apiKeyValue,
      );
      const retrieve = dependencies.retrieve || retrieveGuideVectors;
      const adaptation = dependencies.adaptation || guideAdaptationStore;
      const stateStamp = dependencies.stateStamp || guideStateStamp;
      const initialStamp = await stateStamp();
      const baselineToken = newInteractionId("guide");
      let selection = { limit: 5 };
      if (baselineToken) {
        try {
          selection = await adaptation.select();
        } catch {
          // Policy storage is unavailable: never select a non-baseline policy.
        }
      }
      let evidence = await retrieve(vector, { limit: selection.limit });
      let interactionId = selection.adaptation
        ? newInteractionId("guide", undefined, Date.now(), selection.adaptation)
        : baselineToken;
      if (selection.adaptation || selection.limit !== 5) {
        let confirmed = false;
        try {
          confirmed =
            Boolean(interactionId) && (await adaptation.confirm(selection));
        } catch {
          // Unconfirmed settings must not be served.
        }
        if (!confirmed) {
          if (selection.limit !== 5)
            evidence = await retrieve(vector, { limit: 5 });
          interactionId = baselineToken;
        }
      }
      if ((await stateStamp()) !== initialStamp)
        throw new Error("Guide state changed.");
      let result = guideEvidenceResponse(evidence);
      try {
        result = await (dependencies.synthesize || synthesizeGuideAnswer)(
          question,
          evidence,
          apiKeyValue,
        );
      } catch {
        result.notice =
          "AI synthesis is unavailable. Showing retrieved corpus excerpts only.";
      }
      // This is the response's last SQL observation, not an atomic HTTP/SQL
      // boundary: a concurrent change can commit after this check.
      if ((await stateStamp()) !== initialStamp)
        throw new Error("Guide state changed.");
      return jsonResponse({
        ...result,
        ...(interactionId ? { interactionId } : {}),
      });
    } catch {
      return jsonResponse({
        ...guideRetrievalUnavailableResponse(),
        notice:
          "Portfolio retrieval is unavailable. No local retrieval fallback was used; browse the links below or try again later.",
      });
    }
  }
  const notice = !sqlConfigurationAvailable()
    ? "Netlify Database retrieval is not configured. No local retrieval or AI request was used; browse the links below or try again later."
    : !providerEnabled
      ? "The AI service is disabled or temporarily unavailable. No local retrieval or AI request was used; browse the links below or try again later."
      : "The embedding service is not configured. No local retrieval or AI request was used; browse the links below or try again later.";
  return jsonResponse({
    ...guideRetrievalUnavailableResponse(),
    notice,
  });
}

export async function handleGuide(
  request,
  context = {},
  apiKeyValue = process.env.OPENAI_API_KEY || "",
  dependencies = {},
) {
  return handleGuideRequest(request, context, apiKeyValue, dependencies);
}

export default async function handler(request, context) {
  return handleGuide(request, context);
}
