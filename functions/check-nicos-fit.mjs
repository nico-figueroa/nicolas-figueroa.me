// check-nicos-fit.mjs - Handles AI-guided fit analysis for job descriptions, including rate limiting and error handling.
// Exposes a handler function for processing POST requests with job descriptions and returning fit analysis results.

import { analyzeFitWithAI, FitAnalysisError } from "../src/server/fit-ai.mjs"; // Functions for performing AI-guided fit analysis and handling related errors
import {
  consumeRateLimit,
  jsonResponse,
  requestIdentifier,
} from "../src/server/http.mjs"; // Utility functions for HTTP request handling, rate limiting, and JSON responses
import { FitInputError, readFitInput } from "../src/server/fit-input.mjs"; // Functions for reading and validating job description input
import { newInteractionId } from "../src/server/interactions.mjs";
import { recordAggregateEvent } from "../src/server/interactions-store.mjs";
import { postAzureFunction } from "../src/server/azure-api-proxy.mjs";

// Handles the incoming request, validates it, enforces rate limits, reads the job description input, and performs fit analysis.
export function handleFitAnalysis(request, context = {}, options = {}) {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405, { allow: "POST" });
  }

  const limit = consumeRateLimit(requestIdentifier(request, context), Date.now(), "fit");
  if (!limit.allowed) {
    return jsonResponse(
      { error: "Too many requests. Please try again shortly." },
      429,
      { "retry-after": String(limit.retryAfter) },
    );
  }

  return readFitInput(request)
    .then(async (jobDescription) => {
      const recordEvent = process.env.PUBLIC_AZURE_FUNCTION_BASE_URL
        ? (event) => postAzureFunction("api/interaction/event", event, new URL(request.url).origin)
        : recordAggregateEvent;
      await recordEvent({
        metric: "ai_request",
        module: "fit",
        pageKey: "check-fit",
      }).catch(() => {});
      const interactionId = newInteractionId("fit");
      return jsonResponse({
        ...await analyzeFitWithAI(jobDescription, options),
        ...(interactionId ? { interactionId } : {}),
      });
    })
    .catch((error) => {
      if (error instanceof FitInputError) return jsonResponse({ error: error.message }, error.status);
      if (error instanceof FitAnalysisError) {
        console.error("Fit assessment failed", { code: error.code });
        return jsonResponse({ error: error.message }, error.status);
      }
      console.error("Fit assessment failed", { code: "unexpected_error" });
      return jsonResponse({ error: "Fit analysis failed unexpectedly. Please try again later." }, 500);
    });
}

// Export the default handler function for the Netlify function endpoint.
export default function handler(request, context) {
  return handleFitAnalysis(request, context);
}
