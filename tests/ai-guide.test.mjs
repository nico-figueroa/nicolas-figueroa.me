import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import handler, { handleGuide } from "../functions/ai-guide.mjs";
import { resetOpenAICreditsCircuit } from "../src/server/openai-credits.mjs";
import { verifyInteractionClaims } from "../src/server/interactions.mjs";
import { synthesizeGuideAnswer } from "../src/server/guide-synthesis.mjs";

const question = "What AI engineering work uses RAG and Azure?";

beforeEach((t) => {
  resetOpenAICreditsCircuit();
  const names = [
    "OPENAI_API_KEY",
    "OPENAI_FREE_CREDITS_ONLY",
    "OPENAI_CALLS_ENABLED",
    "OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED",
    "OPENAI_MODEL",
    "OPENAI_EMBEDDING_MODEL",
    "INTERACTION_ID_SECRET",
    "NETLIFY_DB_URL",
  ];
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  t.after(() => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    resetOpenAICreditsCircuit();
  });
  t.mock.method(globalThis, "fetch", async () => {
    assert.fail("Guide outage tests must not make network requests.");
  });
});

test("operator opt-in enables the real Guide embedding and synthesis paths with mocked providers", async () => {
  process.env.OPENAI_CALLS_ENABLED = "true";
  process.env.OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED = "true";
  process.env.NETLIFY_DB_URL = "postgres://synthetic.test/portfolio";
  const calls = [];
  globalThis.fetch.mock.mockImplementation(async (url) => {
    calls.push(url);
    if (url.endsWith("/embeddings")) {
      return Response.json({
        model: "text-embedding-3-small",
        data: [
          {
            embedding: Array.from({ length: 1536 }, (_, index) =>
              index === 0 ? 1 : 0,
            ),
          },
        ],
      });
    }
    return Response.json({
      status: "completed",
      output: [
        {
          content: [
            {
              type: "output_text",
              text: JSON.stringify({
                paragraphs: [
                  {
                    text: "Supported.",
                    citations: [
                      { source_id: "one", supporting_quote: "Evidence." },
                    ],
                  },
                ],
              }),
            },
          ],
        },
      ],
    });
  });
  const response = await handleGuide(
    request({ question }),
    { ip: "guide-real-gate" },
    "synthetic",
    {
      async recordAggregate() {},
      async stateStamp() {
        return "0:1";
      },
      async retrieve() {
        return [
          {
            id: "one",
            title: "Projects",
            source: "/projects/",
            text: "Evidence.",
          },
        ];
      },
    },
  );
  assert.equal((await response.json()).aiStatus, "generated");
  assert.deepEqual(
    calls.map((url) => new URL(url).pathname),
    ["/v1/embeddings", "/v1/responses"],
  );
});

test("Guide handles provider 402 and 429 at either stage and stops later calls in the process", async () => {
  process.env.OPENAI_CALLS_ENABLED = "true";
  process.env.OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED = "true";
  process.env.NETLIFY_DB_URL = "postgres://synthetic.test/portfolio";
  for (const stage of ["embedding", "synthesis"]) {
    for (const status of [402, 429]) {
      resetOpenAICreditsCircuit();
      let calls = 0;
      globalThis.fetch.mock.mockImplementation(async (url) => {
        calls += 1;
        if (stage === "embedding" || url.endsWith("/responses"))
          return new Response("", { status });
        return Response.json({
          model: "text-embedding-3-small",
          data: [
            {
              embedding: Array.from({ length: 1536 }, (_, index) =>
                index === 0 ? 1 : 0,
              ),
            },
          ],
        });
      });
      const deps = {
        async recordAggregate() {},
        async stateStamp() {
          return "0:1";
        },
        async retrieve() {
          return [
            {
              id: "one",
              title: "Projects",
              source: "/projects/",
              text: "Evidence.",
            },
          ];
        },
      };
      const response = await handleGuide(
        request({ question }),
        { ip: `guide-${stage}-${status}` },
        "synthetic",
        deps,
      );
      assert.equal(
        (await response.json()).aiStatus,
        stage === "embedding" ? "unavailable" : "evidence-only",
      );
      const callsAfterFailure = calls;
      const next = await handleGuide(
        request({ question }),
        { ip: `guide-stop-${stage}-${status}` },
        "synthetic",
        deps,
      );
      assert.equal((await next.json()).aiStatus, "unavailable");
      assert.equal(calls, callsAfterFailure);
    }
  }
});

function request(payload, method = "POST", options = {}) {
  return new Request("https://portfolio.test/guide", {
    method,
    headers: { "content-type": "application/json", ...options.headers },
    ...(method === "POST" ? { body: JSON.stringify(payload) } : {}),
  });
}

test("Guide makes no provider or retrieval call with missing operator flags", async () => {
  process.env.NETLIFY_DB_URL = "postgres://synthetic.test/portfolio";
  const deps = {
    async recordAggregate() {},
    async retrieve() {
      assert.fail("Disabled Guide must not query retrieval.");
    },
  };
  for (const flags of [
    { OPENAI_FREE_CREDITS_ONLY: "true" },
    { OPENAI_CALLS_ENABLED: "true" },
    { OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED: "true" },
  ]) {
    delete process.env.OPENAI_CALLS_ENABLED;
    delete process.env.OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED;
    Object.assign(process.env, flags);
    const response = await handleGuide(
      request({ question }),
      { ip: `guide-disabled-${Object.keys(flags)[0]}` },
      "synthetic",
      deps,
    );
    assert.equal((await response.json()).aiStatus, "unavailable");
  }
  assert.equal(globalThis.fetch.mock.callCount(), 0);
});

test("Guide fails closed to direct resources when Netlify Database retrieval is not configured", async () => {
  const response = await handler(
    request({ question }, "POST", {
      headers: { "x-nf-client-connection-ip": "guide-sql-outage" },
    }),
  );
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.aiStatus, "unavailable");
  assert.equal(payload.searchMode, "netlify-postgres-unavailable");
  assert.deepEqual(payload.supportingEvidence, []);
  assert.deepEqual(payload.sources, [
    { title: "Resume", url: "/resume/" },
    { title: "Projects", url: "/projects/" },
    { title: "Experience", url: "/experience/" },
  ]);
  assert.equal(payload.interactionId, undefined);
  assert.match(payload.notice, /No local retrieval or AI request was used/);
  assert.equal(globalThis.fetch.mock.callCount(), 0);
});

test("Guide rejects unsupported methods", async () => {
  const response = await handler(request({}, "GET"));
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "POST");
});

test("Guide rejects malformed bodies and invalid questions", async () => {
  const invalid = [
    new Request("https://portfolio.test/guide", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "plain text",
    }),
    new Request("https://portfolio.test/guide", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    }),
    request({ question: " " }),
    request({ question: "x".repeat(1_201) }),
    request({ question, prompt: "must not be accepted" }),
  ];
  const statuses = [415, 400, 400, 400, 200];
  for (const [index, invalidRequest] of invalid.entries()) {
    const response = await handleGuide(invalidRequest, {
      ip: `guide-invalid-${index}`,
    });
    assert.equal(response.status, statuses[index]);
    if (index < 4) assert.ok((await response.json()).error);
  }
});

test("Guide rejects oversized bodies", async () => {
  const response = await handleGuide(
    request({ question, padding: "x".repeat(8_000) }),
    { ip: "guide-oversized" },
  );
  assert.equal(response.status, 413);
});

test("Guide enforces the request limit with a bounded retry delay", async (t) => {
  t.mock.method(Date, "now", () => 1_800_000_000_000);
  const context = { ip: "guide-rate-limit" };
  for (let index = 0; index < 12; index += 1) {
    assert.equal(
      (await handleGuide(request({ question }), context)).status,
      200,
    );
  }
  const response = await handleGuide(request({ question }), context);
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), "60");
});

test("Guide does not persist the submitted question in its outage response", async () => {
  const privateQuestion = "synthetic-private-test-question-do-not-store";
  const response = await handleGuide(request({ question: privateQuestion }), {
    ip: "guide-no-question-echo",
  });
  const text = await response.text();
  assert.doesNotMatch(text, /synthetic-private-test-question-do-not-store/);
  assert.equal(globalThis.fetch.mock.callCount(), 0);
});

test("Guide returns evidence from retrieval and fails closed on SQL failure", async () => {
  process.env.NETLIFY_DB_URL = "postgres://synthetic.test/portfolio";
  process.env.OPENAI_FREE_CREDITS_ONLY = "true";
  const dependencies = {
    isOpenAIEnabled: () => true,
    async recordAggregate() {},
    async stateStamp() {
      return "0:1";
    },
    async embed() {
      return [1];
    },
    async retrieve() {
      return [
        {
          id: "one",
          title: "Projects",
          source: "/projects/",
          text: "Public evidence.",
        },
      ];
    },
  };
  const success = await handleGuide(
    request({ question }),
    { ip: "guide-retrieval-success" },
    "synthetic",
    dependencies,
  );
  const payload = await success.json();
  assert.equal(payload.searchMode, "netlify-postgres-exact");
  assert.equal(payload.answer, "Public evidence.");
  assert.equal(payload.supportingEvidence[0].source, "/projects/");
  const failure = await handleGuide(
    request({ question: "private test content" }),
    { ip: "guide-retrieval-failure" },
    "synthetic",
    {
      ...dependencies,
      async retrieve() {
        throw new Error("private SQL details");
      },
    },
  );
  const text = await failure.text();
  assert.match(text, /netlify-postgres-unavailable/);
  assert.doesNotMatch(
    text,
    /private test content|private SQL details|Public evidence/,
  );
});

test("Guide applies confirmed candidate and falls back to baseline if policy confirmation fails", async () => {
  process.env.NETLIFY_DB_URL = "postgres://synthetic.test/portfolio";
  process.env.OPENAI_FREE_CREDITS_ONLY = "true";
  process.env.INTERACTION_ID_SECRET = "test-only-interaction-signing-key-32";
  const metadata = {
    experimentId: "ae8a282d-0c55-48a5-b44d-1e6344852213",
    arm: "C",
    half: 0,
    policyVersion: 2,
  };
  const limits = [];
  let accept = true;
  const deps = {
    isOpenAIEnabled: () => true,
    async recordAggregate() {},
    async stateStamp() {
      return "0:1";
    },
    async embed() {
      return [1];
    },
    async retrieve(vector, { limit }) {
      limits.push(limit);
      return [
        {
          id: "one",
          title: "Projects",
          source: "/projects/",
          text: "Public evidence.",
        },
      ];
    },
    adaptation: {
      async select() {
        return { limit: 3, adaptation: metadata };
      },
      async confirm() {
        return accept;
      },
    },
  };
  const first = await handleGuide(
    request({ question }),
    { ip: "guide-candidate" },
    "synthetic",
    deps,
  );
  const payload = await first.json();
  assert.deepEqual(limits, [3]);
  assert.deepEqual(
    verifyInteractionClaims(payload.interactionId, "guide").adaptation,
    metadata,
  );
  accept = false;
  limits.length = 0;
  const second = await handleGuide(
    request({ question }),
    { ip: "guide-candidate-stale" },
    "synthetic",
    deps,
  );
  assert.deepEqual(limits, [3, 5]);
  assert.equal(
    verifyInteractionClaims((await second.json()).interactionId, "guide")
      .adaptation,
    undefined,
  );
});

test("Guide generates only from retrieved SQL evidence and returns evidence-only on synthesis failure", async () => {
  process.env.NETLIFY_DB_URL = "postgres://synthetic.test/portfolio";
  process.env.INTERACTION_ID_SECRET = "test-only-interaction-signing-key-32";
  const item = {
    id: "one",
    title: "Projects",
    source: "/projects/",
    text: "Public evidence.",
  };
  let resultIds = ["one"];
  let quote = "Public evidence.";
  const dependencies = {
    isOpenAIEnabled: () => true,
    async recordAggregate() {},
    async stateStamp() {
      return "0:1";
    },
    async embed() {
      return [1];
    },
    async retrieve() {
      return [item];
    },
    adaptation: {
      async select() {
        return { limit: 5 };
      },
    },
    async synthesize(q, rows, key) {
      return synthesizeGuideAnswer(q, rows, key, {
        isEnabled: () => true,
        fetchImpl: async () =>
          Response.json({
            status: "completed",
            output: [
              {
                content: [
                  {
                    type: "output_text",
                    text: JSON.stringify({
                      paragraphs: [
                        {
                          text: "Supported.",
                          citations: resultIds.map((id) => ({
                            source_id: id,
                            supporting_quote: quote,
                          })),
                        },
                      ],
                    }),
                  },
                ],
              },
            ],
          }),
      });
    },
  };
  const generated = await handleGuide(
    request({ question }),
    { ip: "guide-synth-ok" },
    "synthetic",
    dependencies,
  );
  const generatedPayload = await generated.json();
  assert.equal(generatedPayload.aiStatus, "generated");
  assert.ok(verifyInteractionClaims(generatedPayload.interactionId, "guide"));
  quote = "Invented evidence.";
  const badQuote = await handleGuide(
    request({ question }),
    { ip: "guide-synth-bad-quote" },
    "synthetic",
    dependencies,
  );
  assert.equal((await badQuote.json()).aiStatus, "evidence-only");
  quote = "Public evidence.";
  resultIds = ["invented"];
  const fallback = await handleGuide(
    request({ question }),
    { ip: "guide-synth-invalid" },
    "synthetic",
    dependencies,
  );
  const payload = await fallback.json();
  assert.equal(payload.aiStatus, "evidence-only");
  assert.ok(verifyInteractionClaims(payload.interactionId, "guide"));
  assert.equal(payload.supportingEvidence[0].excerpt, "Public evidence.");
  assert.match(payload.notice, /synthesis is unavailable/i);
  assert.doesNotMatch(payload.notice, /verified/i);
  let called = false;
  const empty = await handleGuide(
    request({ question }),
    { ip: "guide-synth-empty" },
    "synthetic",
    {
      ...dependencies,
      async retrieve() {
        return [];
      },
      async synthesize() {
        called = true;
      },
    },
  );
  const emptyPayload = await empty.json();
  assert.equal(emptyPayload.aiStatus, "unavailable");
  assert.equal(emptyPayload.interactionId, undefined);
  assert.equal(called, false);
  const outage = await handleGuide(
    request({ question }),
    { ip: "guide-synth-outage" },
    "synthetic",
    {
      ...dependencies,
      async synthesize() {
        throw new Error("provider unavailable");
      },
    },
  );
  assert.equal((await outage.json()).aiStatus, "evidence-only");
});

test("Guide refuses stale corpus or policy at each in-flight boundary", async () => {
  process.env.NETLIFY_DB_URL = "postgres://synthetic.test/portfolio";
  process.env.INTERACTION_ID_SECRET = "test-only-interaction-signing-key-32";
  for (const stage of [
    "before retrieval",
    "between reads",
    "after confirmation",
    "synthesis",
    "late response",
    "policy",
    "state unavailable",
  ]) {
    let generation = 1;
    let version = 1;
    let reads = 0;
    let synthesized = false;
    const change = () => {
      if (stage === "policy") version += 1;
      else generation += 1;
    };
    const deps = {
      isOpenAIEnabled: () => true,
      async recordAggregate() {},
      async embed() {
        return [1];
      },
      async stateStamp() {
        reads += 1;
        if (stage === "state unavailable" && reads === 3)
          throw new Error("SQL unavailable");
        if (stage === "late response" && reads === 3) change();
        return `${generation}:${version}`;
      },
      adaptation: {
        async select() {
          if (stage === "before retrieval") change();
          return { limit: 3, policyVersion: 1 };
        },
        async confirm() {
          if (stage === "after confirmation" || stage === "policy") change();
          return true;
        },
      },
      async retrieve() {
        // Simulates a commit between the ranked and full-corpus SQL reads.
        if (stage === "between reads") change();
        return [
          {
            id: "old",
            title: "Old",
            source: "/projects/",
            text: "Stale corpus text.",
          },
        ];
      },
      async synthesize() {
        synthesized = true;
        if (stage === "synthesis") change();
        return {
          answer: "Stale generated text.",
          supportingEvidence: [{ excerpt: "Stale corpus text." }],
        };
      },
    };
    const response = await handleGuide(
      request({ question }),
      { ip: `guide-race-${stage}` },
      "synthetic",
      deps,
    );
    const text = await response.text();
    assert.match(text, /netlify-postgres-unavailable/);
    assert.doesNotMatch(text, /Stale|interactionId/);
    assert.equal(
      synthesized,
      ["synthesis", "late response", "state unavailable"].includes(stage),
    );
  }
});

test("a commit after the last SQL observation remains an HTTP delivery gap", async () => {
  process.env.NETLIFY_DB_URL = "postgres://synthetic.test/portfolio";
  let generation = 1;
  let checks = 0;
  const deps = {
    isOpenAIEnabled: () => true,
    async recordAggregate() {},
    async embed() {
      return [1];
    },
    async stateStamp() {
      const observed = `${generation}:1`;
      if (++checks === 3) generation += 1; // Commit after the observation.
      return observed;
    },
    async retrieve() {
      return [
        {
          id: "one",
          title: "One",
          source: "/projects/",
          text: "Old evidence.",
        },
      ];
    },
    async synthesize() {
      return { answer: "Old answer.", aiStatus: "generated" };
    },
  };
  const payload = await (
    await handleGuide(
      request({ question }),
      { ip: "guide-delivery-gap" },
      "synthetic",
      deps,
    )
  ).json();
  assert.equal(payload.answer, "Old answer.");
  assert.equal(generation, 2);
});
