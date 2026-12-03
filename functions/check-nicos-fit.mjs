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
import { createFitJobStore } from "../src/server/fit-jobs.mjs";
import { sqlConfigurationAvailable } from "../src/server/sql.mjs";

let defaultJobStore;

// Uses temporary SQL job storage when Netlify Database is configured; otherwise
// (local development and tests) Fit answers within the synchronous request.
function resolveJobStore(options) {
  if ("jobStore" in options) return options.jobStore;
  if (!sqlConfigurationAvailable()) return null;
  defaultJobStore ??= createFitJobStore();
  return defaultJobStore;
}

// Delivers a finished job once: the stored report is deleted as it is read.
export async function handleFitJobPoll(request, options = {}) {
  const jobId = new URL(request.url).searchParams.get("job");
  const store = resolveJobStore(options);
  if (!store) return jsonResponse({ error: "Fit job storage is unavailable.", retryable: true }, 503);
  try {
    const outcome = await store.collect(jobId);
    if (outcome.state === "pending") return jsonResponse({ status: "pending" }, 202);
    if (outcome.state === "complete") return jsonResponse(outcome.result);
    if (outcome.state === "failed") return jsonResponse({ error: outcome.error }, outcome.status);
    if (outcome.state === "stalled") {
      return jsonResponse({ error: "The AI assessment did not finish. Please try again." }, 504);
    }
    return jsonResponse({ error: "This Fit assessment is no longer available. Please submit it again." }, 404);
  } catch {
    console.error("Fit job poll failed", { code: "storage_error" });
    return jsonResponse({ error: "Fit results are temporarily unavailable. Please try again.", retryable: true }, 503);
  }
}

// Handles the incoming request, validates it, enforces rate limits, reads the job description input, and performs fit analysis.
export function handleFitAnalysis(request, context = {}, options = {}) {
  if (request.method === "GET" && new URL(request.url).searchParams.has("job")) {
    return handleFitJobPoll(request, options);
  }
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405, { allow: "GET, POST" });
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
      await recordAggregateEvent({
        metric: "ai_request",
        module: "fit",
        pageKey: "check-fit",
      }).catch(() => {});
      const store = resolveJobStore(options);
      if (store) {
        try {
          const jobId = await store.create(jobDescription);
          return jsonResponse({ jobId, status: "queued" }, 202);
        } catch {
          console.error("Fit job storage failed", { code: "storage_error" });
        }
      }
      const { jobStore: _jobStore, ...analysisOptions } = options;
      const interactionId = newInteractionId("fit");
      return jsonResponse({
        ...await analyzeFitWithAI(jobDescription, analysisOptions),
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

function streamFitResponse(request, context) {
  const encoder = new TextEncoder();
  const operation = handleFitAnalysis(request, context);
  return new Response(new ReadableStream({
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
        controller.enqueue(encoder.encode(JSON.stringify({
          error: "Fit analysis failed unexpectedly. Please try again later.",
        })));
        controller.close();
      }
    },
  }), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

// A streaming JSON body keeps Netlify's edge connection active when Fit falls
// back to answering synchronously. Leading JSON whitespace is a heartbeat.
export default function handler(request, context) {
  if (request.method === "GET") return handleFitAnalysis(request, context);
  return streamFitResponse(request, context);
}
