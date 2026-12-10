// check-nicos-fit.mjs - Handles AI-guided fit analysis for job descriptions, including rate limiting and error handling.
// Exposes a handler function for processing POST requests with job descriptions and returning fit analysis results.

import {
  analyzeFitWithAI,
  FIT_TIME_BUDGET_MS,
  FitAnalysisError,
} from "../src/server/fit-ai.mjs"; // Functions for performing AI-guided fit analysis and handling related errors
import {
  consumeRateLimit,
  jsonResponse,
  requestIdentifier,
} from "../src/server/http.mjs"; // Utility functions for HTTP request handling, rate limiting, and JSON responses
import { FitInputError, readFitInput } from "../src/server/fit-input.mjs"; // Functions for reading and validating job description input
import { newInteractionId } from "../src/server/interactions.mjs";
import { recordAggregateEvent } from "../src/server/interactions-store.mjs";

// Handles the incoming request, validates it, enforces rate limits, reads the job description input, and performs fit analysis.
export function handleFitAnalysis(request, context = {}, options = {}) {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405, {
      allow: "POST",
    });
  }

  const startedAt = Date.now();
  const limit = consumeRateLimit(
    requestIdentifier(request, context),
    startedAt,
    "fit",
  );
  if (!limit.allowed) {
    return jsonResponse(
      { error: "Too many requests. Please try again shortly." },
      429,
      { "retry-after": String(limit.retryAfter) },
    );
  }

  return readFitInput(request)
    .then(async (jobDescription) => {
      await recordAggregateEvent({
        metric: "ai_request",
        module: "fit",
        pageKey: "check-fit",
      }).catch(() => {});
      const interactionId = newInteractionId("fit");
      // Input retrieval and the usage write share Netlify's 60s limit with the AI calls.
      const timeoutMs =
        options.timeoutMs ??
        Math.max(1_000, FIT_TIME_BUDGET_MS - (Date.now() - startedAt));
      return jsonResponse({
        ...(await analyzeFitWithAI(jobDescription, { ...options, timeoutMs })),
        ...(interactionId ? { interactionId } : {}),
      });
    })
    .catch((error) => {
      if (error instanceof FitInputError)
        return jsonResponse({ error: error.message }, error.status);
      if (error instanceof FitAnalysisError) {
        console.error("Fit assessment failed", { code: error.code });
        return jsonResponse({ error: error.message }, error.status);
      }
      console.error("Fit assessment failed", { code: "unexpected_error" });
      return jsonResponse(
        { error: "Fit analysis failed unexpectedly. Please try again later." },
        500,
      );
    });
}

// Streams the fit analysis response to the client, keeping the connection alive with heartbeats.
function streamFitResponse(request, context) {
  const encoder = new TextEncoder();
  const operation = handleFitAnalysis(request, context);
  return new Response(
    new ReadableStream({
      async start(controller) {
        const heartbeat = setInterval(() => {
          try {
            controller.enqueue(encoder.encode("\n"));
          } catch {
            clearInterval(heartbeat);
          }
        }, 4_000);
        try {
          const response = await operation;
          clearInterval(heartbeat);
          controller.enqueue(encoder.encode(await response.text()));
          controller.close();
        } catch {
          clearInterval(heartbeat);
          controller.enqueue(
            encoder.encode(
              JSON.stringify({
                error:
                  "Fit analysis failed unexpectedly. Please try again later.",
              }),
            ),
          );
          controller.close();
        }
      },
    }),
    {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    },
  );
}

// A streaming JSON body keeps Netlify's edge connection active while the two
// required provider calls run. Leading JSON whitespace is used as a heartbeat.
export default function handler(request, context) {
  return streamFitResponse(request, context);
}
