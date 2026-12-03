// fit-job.mjs - Client side of the asynchronous Fit assessment: starts the
// background worker for a queued job and polls until the report is delivered.

import { readApiResponse } from "./api-response.mjs";

export const FIT_ENDPOINT = "/.netlify/functions/check-nicos-fit";
export const FIT_WORKER_ENDPOINT = "/.netlify/functions/fit-assessment-background";
export const FIT_POLL_INTERVAL_MS = 2_500;
export const FIT_CLIENT_TIMEOUT_MS = 6 * 60_000;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function awaitFitResult(payload, {
  fetchImpl = fetch,
  sleep = wait,
  now = Date.now,
  intervalMs = FIT_POLL_INTERVAL_MS,
  timeoutMs = FIT_CLIENT_TIMEOUT_MS,
} = {}) {
  // Without a job identifier the server answered synchronously.
  if (typeof payload?.jobId !== "string") return payload;
  const jobId = payload.jobId;

  // The browser starts the worker so the request carries the same access
  // context (for example Deploy Preview protection) as the original submit.
  const started = await fetchImpl(FIT_WORKER_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jobId }),
  });
  if (!started.ok) {
    await started.body?.cancel();
    throw new Error("The AI assessment could not be started. Please try again.");
  }
  await started.body?.cancel();

  const deadline = now() + timeoutMs;
  const pollUrl = `${FIT_ENDPOINT}?job=${encodeURIComponent(jobId)}`;
  let lastTransientError = null;
  while (now() < deadline) {
    await sleep(intervalMs);
    const response = await fetchImpl(pollUrl, {
      headers: { accept: "application/json" },
      cache: "no-store",
    }).catch((error) => {
      lastTransientError = error;
      return null;
    });
    if (!response) continue;
    // Network errors, gateway pages, and storage hiccups must not abandon a job
    // the worker is still completing; only a definite answer ends the wait.
    if (!(response.headers.get("content-type") || "").toLowerCase().includes("application/json")) {
      await response.body?.cancel();
      lastTransientError = new Error("The API did not return a JSON response.");
      continue;
    }
    const body = await response.clone().json().catch(() => null);
    if (body?.retryable === true) {
      lastTransientError = new Error(body.error || "Fit results are temporarily unavailable.");
      continue;
    }
    const result = await readApiResponse(response);
    if (result?.status !== "pending") return result;
  }
  if (lastTransientError) console.warn("Fit polling ended after transient errors", lastTransientError.message);
  throw new Error("The AI assessment is taking longer than expected. Please try again.");
}
