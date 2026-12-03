// fit-assessment-background.mjs - Netlify Background Function that runs a queued
// Fit assessment outside the 60-second synchronous limit. Netlify answers the
// caller with 202 immediately; the report is written to temporary SQL storage
// and collected by polling check-nicos-fit.

import {
  analyzeFitWithAI,
  FIT_BACKGROUND_TIME_BUDGET_MS,
  FitAnalysisError,
} from "../src/server/fit-ai.mjs";
import { createFitJobStore, isFitJobId } from "../src/server/fit-jobs.mjs";
import { newInteractionId } from "../src/server/interactions.mjs";

export const config = { background: true };

let defaultJobStore;

async function readJobId(request) {
  if (request.method !== "POST") return null;
  try {
    const text = await request.text();
    if (text.length > 200) return null;
    const jobId = JSON.parse(text)?.jobId;
    return isFitJobId(jobId) ? jobId : null;
  } catch {
    return null;
  }
}

// Never throws: Netlify retries failed background invocations, and a retry must
// not repeat provider calls. Claiming the job also makes duplicates no-ops.
export async function runFitJob(request, {
  store = (defaultJobStore ??= createFitJobStore()),
  analyze = analyzeFitWithAI,
  analysisOptions = {},
} = {}) {
  const jobId = await readJobId(request);
  if (!jobId) return "ignored";
  let jobDescription;
  try {
    jobDescription = await store.claim(jobId);
  } catch {
    console.error("Fit job claim failed", { code: "storage_error" });
    return "storage_error";
  }
  if (!jobDescription) return "ignored";

  try {
    const report = await analyze(jobDescription, {
      timeoutMs: FIT_BACKGROUND_TIME_BUDGET_MS,
      ...analysisOptions,
    });
    const interactionId = newInteractionId("fit");
    await store.complete(jobId, { ...report, ...(interactionId ? { interactionId } : {}) });
    return "complete";
  } catch (error) {
    const known = error instanceof FitAnalysisError;
    console.error("Fit assessment failed", { code: known ? error.code : "unexpected_error" });
    try {
      await store.fail(
        jobId,
        known ? error.message : "Fit analysis failed unexpectedly. Please try again later.",
        known ? error.status : 500,
      );
    } catch {
      console.error("Fit job failure could not be recorded", { code: "storage_error" });
    }
    return "failed";
  }
}

export default async function handler(request) {
  await runFitJob(request);
  return new Response(null, { status: 202 });
}
