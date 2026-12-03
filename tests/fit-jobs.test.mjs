import assert from "node:assert/strict";
import { test } from "node:test";
import { handleFitAnalysis } from "../functions/check-nicos-fit.mjs";
import backgroundHandler, { config, runFitJob } from "../functions/fit-assessment-background.mjs";
import { FIT_BACKGROUND_TIME_BUDGET_MS, FitAnalysisError } from "../src/server/fit-ai.mjs";
import { createFitJobStore } from "../src/server/fit-jobs.mjs";
import { awaitFitResult, FIT_WORKER_ENDPOINT } from "../src/scripts/fit-job.mjs";

const JOB_ID = "0b6f3a52-6f1e-4d5c-9a3b-2f4e5d6c7b8a";

// In-memory stand-in with the same lifecycle as the SQL store.
function memoryStore() {
  const jobs = new Map();
  return {
    jobs,
    async create(jobDescription) {
      jobs.set(JOB_ID, { status: "queued", jobDescription });
      return JOB_ID;
    },
    async claim(jobId) {
      const job = jobs.get(jobId);
      if (job?.status !== "queued") return null;
      const text = job.jobDescription;
      Object.assign(job, { status: "running", jobDescription: null });
      return text;
    },
    async complete(jobId, result) {
      Object.assign(jobs.get(jobId), { status: "complete", result });
    },
    async fail(jobId, error, status) {
      Object.assign(jobs.get(jobId), { status: "failed", error, errorStatus: status });
    },
    async collect(jobId) {
      const job = jobs.get(jobId);
      if (!job) return { state: "missing" };
      if (job.status === "complete") {
        jobs.delete(jobId);
        return { state: "complete", result: job.result };
      }
      if (job.status === "failed") {
        jobs.delete(jobId);
        return { state: "failed", error: job.error, status: job.errorStatus };
      }
      return { state: "pending" };
    },
  };
}

function submit(body, ip) {
  return handleFitAnalysis(new Request("https://portfolio.test/.netlify/functions/check-nicos-fit", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }), { ip }, {
    jobStore: store,
    fetchImpl: async () => { throw new Error("Provider must not be called by the submit request."); },
    isOpenAIEnabled: () => true,
    apiKey: "test-only",
  });
}

const poll = (jobId = JOB_ID) => handleFitAnalysis(
  new Request(`https://portfolio.test/.netlify/functions/check-nicos-fit?job=${jobId}`),
  {},
  { jobStore: store },
);

const workerRequest = (body) => new Request("https://portfolio.test/.netlify/functions/fit-assessment-background", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: typeof body === "string" ? body : JSON.stringify(body),
});

let store;

test("a submitted job description is queued for the background worker and delivered once", async () => {
  store = memoryStore();
  const queued = await submit({ jobDescription: "Python and TypeScript engineer." }, "fit-job-queue");
  assert.equal(queued.status, 202);
  assert.deepEqual(await queued.json(), { jobId: JOB_ID, status: "queued" });
  assert.equal(store.jobs.get(JOB_ID).jobDescription, "Python and TypeScript engineer.");

  const pending = await poll();
  assert.equal(pending.status, 202);
  assert.deepEqual(await pending.json(), { status: "pending" });

  const seen = [];
  const outcome = await runFitJob(workerRequest({ jobId: JOB_ID }), {
    store,
    analyze: async (text, options) => {
      seen.push({ text, timeoutMs: options.timeoutMs });
      return { matchScore: 80, requirements: [] };
    },
  });
  assert.equal(outcome, "complete");
  assert.deepEqual(seen, [{ text: "Python and TypeScript engineer.", timeoutMs: FIT_BACKGROUND_TIME_BUDGET_MS }]);

  const delivered = await poll();
  assert.equal(delivered.status, 200);
  assert.equal((await delivered.json()).matchScore, 80);
  assert.equal(store.jobs.size, 0, "the stored report is removed once delivered");
  const gone = await poll();
  assert.equal(gone.status, 404);
});

test("the background worker ignores duplicates and invalid requests and never throws", async () => {
  store = memoryStore();
  await store.create("Role text");
  let analyses = 0;
  const analyze = async () => {
    analyses += 1;
    throw new FitAnalysisError("timeout", "The AI assessment timed out. Please try again.", 503);
  };
  assert.equal(await runFitJob(workerRequest({ jobId: JOB_ID }), { store, analyze }), "failed");
  assert.equal(await runFitJob(workerRequest({ jobId: JOB_ID }), { store, analyze }), "ignored");
  assert.equal(await runFitJob(workerRequest({ jobId: "not-a-uuid" }), { store, analyze }), "ignored");
  assert.equal(await runFitJob(workerRequest("{not json"), { store, analyze }), "ignored");
  assert.equal(analyses, 1);
  const failed = await poll();
  assert.equal(failed.status, 503);
  assert.match((await failed.json()).error, /timed out/);

  const brokenStore = { claim: async () => { throw new Error("db down"); } };
  assert.equal(await runFitJob(workerRequest({ jobId: JOB_ID }), { store: brokenStore, analyze }), "storage_error");
  assert.equal(config.background, true);
  assert.equal(typeof backgroundHandler, "function");
});

test("Fit answers synchronously when job storage cannot accept the submission", async (t) => {
  t.mock.method(console, "error", () => {});
  store = { create: async () => { throw new Error("db down"); } };
  const response = await submit({ jobDescription: "Python engineer." }, "fit-job-fallback");
  const payload = await response.json();
  assert.ok(response.status >= 500, "falls through to the provider call, which the test blocks");
  assert.ok(payload.error);
  assert.equal(payload.jobId, undefined);
});

test("SQL job store clears submitted text on claim and deletes rows as results are read", async () => {
  const statements = [];
  const responses = [[{ JobDescription: "Role text" }], [{ Status: "complete", Result: '{"matchScore":70}' }]];
  const sqlStore = createFitJobStore({
    getClient: async () => ({
      sql: async (parts, ...values) => {
        statements.push({ text: parts.join("$"), values });
        return responses.shift() ?? [];
      },
    }),
  });
  assert.equal(await sqlStore.claim("bad id"), null);
  assert.deepEqual(await sqlStore.collect("bad id"), { state: "missing" });
  assert.equal(statements.length, 0, "invalid identifiers never reach the database");

  assert.equal(await sqlStore.claim(JOB_ID), "Role text");
  assert.match(statements[0].text, /status = 'queued'[\s\S]*FOR UPDATE/);
  assert.match(statements[0].text, /SET status = 'running', job_description = NULL/);
  assert.deepEqual(await sqlStore.collect(JOB_ID), { state: "complete", result: { matchScore: 70 } });
  assert.match(statements[1].text, /DELETE FROM fit_job[\s\S]*RETURNING/);
});

test("transient poll failures keep waiting while a stored job failure ends the wait", async (t) => {
  t.mock.method(console, "warn", () => {});
  const replies = [
    new Response(null, { status: 202 }),
    new Error("network down"),
    new Response("<html>Bad gateway</html>", { status: 502, headers: { "content-type": "text/html" } }),
    Response.json({ error: "Fit results are temporarily unavailable.", retryable: true }, { status: 503 }),
    Response.json({ matchScore: 71 }),
  ];
  const fetchImpl = async () => {
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return reply;
  };
  assert.deepEqual(await awaitFitResult({ jobId: JOB_ID }, { fetchImpl, sleep: async () => {} }), { matchScore: 71 });

  const failed = [
    new Response(null, { status: 202 }),
    Response.json({ error: "The AI assessment timed out. Please try again." }, { status: 503 }),
  ];
  await assert.rejects(() => awaitFitResult({ jobId: JOB_ID }, {
    fetchImpl: async () => failed.shift(),
    sleep: async () => {},
  }), /timed out/);

  store = { collect: async () => { throw new Error("db down"); } };
  t.mock.method(console, "error", () => {});
  const unavailable = await poll();
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).retryable, true);
});

test("the browser starts the worker and polls until the report is ready", async () => {
  const calls = [];
  const replies = [
    new Response(null, { status: 202 }),
    Response.json({ status: "pending" }, { status: 202 }),
    Response.json({ matchScore: 64 }),
  ];
  const result = await awaitFitResult({ jobId: JOB_ID }, {
    sleep: async () => {},
    fetchImpl: async (url, init = {}) => {
      calls.push({ url, method: init.method ?? "GET", body: init.body });
      return replies.shift();
    },
  });
  assert.deepEqual(result, { matchScore: 64 });
  assert.deepEqual(calls[0], { url: FIT_WORKER_ENDPOINT, method: "POST", body: JSON.stringify({ jobId: JOB_ID }) });
  assert.ok(calls.slice(1).every((call) => call.method === "GET" && call.url.endsWith(`?job=${JOB_ID}`)));

  const direct = { matchScore: 50 };
  assert.equal(await awaitFitResult(direct, { fetchImpl: async () => assert.fail("no request expected") }), direct);

  await assert.rejects(() => awaitFitResult({ jobId: JOB_ID }, {
    fetchImpl: async () => new Response("", { status: 401 }),
  }), /could not be started/);

  let clock = 0;
  await assert.rejects(() => awaitFitResult({ jobId: JOB_ID }, {
    timeoutMs: 5_000,
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    fetchImpl: async (url) => url === FIT_WORKER_ENDPOINT
      ? new Response(null, { status: 202 })
      : Response.json({ status: "pending" }, { status: 202 }),
  }), /longer than expected/);
});
