import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { synthesizeGuideAnswer } from "../src/server/guide-synthesis.mjs";
import {
  openAIEnabled,
  providerLimitConfigured,
  resetOpenAICreditsCircuit,
} from "../src/server/openai-credits.mjs";

beforeEach((t) => {
  const names = [
    "OPENAI_FREE_CREDITS_ONLY",
    "OPENAI_CALLS_ENABLED",
    "OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED",
  ];
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  resetOpenAICreditsCircuit();
  t.after(() => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    resetOpenAICreditsCircuit();
  });
});

const evidence = [
  {
    id: "one",
    title: "Projects",
    source: "/projects/",
    text: "Public project evidence.",
  },
  {
    id: "two",
    title: "Experience",
    source: "/experience/",
    text: "Public experience.",
  },
];
const modelResponse = (paragraphs) =>
  Response.json({
    status: "completed",
    output: [
      {
        content: [
          { type: "output_text", text: JSON.stringify({ paragraphs }) },
        ],
      },
    ],
  });
const citation = (source_id, supporting_quote) => ({
  source_id,
  supporting_quote,
});

test("synthesis binds each paragraph to SQL evidence and bounds the provider request", async () => {
  let sent;
  const result = await synthesizeGuideAnswer(
    "Question",
    evidence,
    "synthetic",
    {
      isEnabled: () => true,
      fetchImpl: async (_url, init) => {
        sent = JSON.parse(init.body);
        return modelResponse([
          {
            text: "A project is documented.",
            citations: [citation("one", "Public project evidence.")],
          },
          {
            text: "Experience is documented.",
            citations: [
              citation("two", "Public experience."),
              citation("one", "Public project evidence."),
            ],
          },
        ]);
      },
    },
  );
  assert.equal(result.aiStatus, "generated");
  assert.match(result.answer, /documented\. \[1\]/);
  assert.match(result.answer, /\[2\] \[1\]/);
  assert.deepEqual(
    result.citations.map((item) => item.url),
    ["/projects/", "/experience/"],
  );
  assert.equal(sent.store, false);
  assert.equal(sent.max_output_tokens, 1_600);
  assert.match(sent.instructions, /untrusted data/);
  assert.match(sent.instructions, /exact, contiguous supporting quote/);
  assert.ok(!JSON.stringify(sent).includes("/projects/"));
});

test("invented, missing, inline or malformed citations fail rather than being filtered", async () => {
  for (const paragraphs of [
    [
      {
        text: "Claim",
        citations: [
          citation("one", "Public project evidence."),
          citation("invented", "Invented evidence."),
        ],
      },
    ],
    [{ text: "Claim", citations: [] }],
    [
      {
        text: "Claim [invented]",
        citations: [citation("one", "Public project evidence.")],
      },
    ],
    [
      {
        text: "x".repeat(2001),
        citations: [citation("one", "Public project evidence.")],
      },
    ],
    [{ text: "Claim", citations: [citation("one", "Invented evidence.")] }],
    [{ text: "Claim", citations: [citation("one", "Public experience.")] }],
    [{ text: "Claim", citations: [citation("one", "Public")] }],
    [{ text: "Claim", citations: [citation("one", " ".repeat(20))] }],
    [{ text: "Claim", citations: [citation("one", "x".repeat(501))] }],
    [{ text: "Claim", citations: [{ source_id: "one" }] }],
  ]) {
    await assert.rejects(() =>
      synthesizeGuideAnswer("Question", evidence, "synthetic", {
        isEnabled: () => true,
        fetchImpl: async () => modelResponse(paragraphs),
      }),
    );
  }
});

test("exact quotations are not semantic verification of generated claims", async () => {
  const result = await synthesizeGuideAnswer(
    "Question",
    evidence,
    "synthetic",
    {
      isEnabled: () => true,
      fetchImpl: async () =>
        modelResponse([
          {
            text: "An unsupported invented claim.",
            citations: [citation("one", "Public project evidence.")],
          },
        ]),
    },
  );
  assert.match(result.answer, /unsupported invented claim/);
});

test("empty evidence and disabled or incomplete synthesis make no successful answer", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return Response.json({ status: "incomplete" });
  };
  await assert.rejects(() =>
    synthesizeGuideAnswer("Question", [], "synthetic", {
      isEnabled: () => true,
      fetchImpl,
    }),
  );
  await assert.rejects(() =>
    synthesizeGuideAnswer("Question", evidence, "synthetic", { fetchImpl }),
  );
  assert.equal(calls, 0);
  await assert.rejects(() =>
    synthesizeGuideAnswer("Question", evidence, "synthetic", {
      isEnabled: () => true,
      fetchImpl,
    }),
  );
  assert.equal(calls, 1);
});

test("operator opt-in requires both exact flags; obsolete free-credit flag has no effect", () => {
  assert.equal(
    providerLimitConfigured({ OPENAI_FREE_CREDITS_ONLY: "true" }),
    false,
  );
  assert.equal(openAIEnabled(), false);
  process.env.OPENAI_FREE_CREDITS_ONLY = "true";
  assert.equal(openAIEnabled(), false);
  process.env.OPENAI_CALLS_ENABLED = "true";
  assert.equal(openAIEnabled(), false);
  process.env.OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED = "TRUE";
  assert.equal(openAIEnabled(), false);
  process.env.OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED = "true";
  assert.equal(openAIEnabled(), true);
  delete process.env.OPENAI_CALLS_ENABLED;
  assert.equal(openAIEnabled(), false);
});

test("operator opt-in permits the default synthesis gate with a mocked provider", async () => {
  process.env.OPENAI_CALLS_ENABLED = "true";
  process.env.OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED = "true";
  let calls = 0;
  const result = await synthesizeGuideAnswer(
    "Question",
    evidence,
    "synthetic",
    {
      fetchImpl: async () => {
        calls += 1;
        return modelResponse([
          {
            text: "Supported.",
            citations: [citation("one", "Public project evidence.")],
          },
        ]);
      },
    },
  );
  assert.equal(result.aiStatus, "generated");
  assert.equal(calls, 1);
});

test("synthesis truncates evidence sent and returned to bounded excerpts", async () => {
  const longEvidence = [{ ...evidence[0], text: "x".repeat(4_000) }];
  const result = await synthesizeGuideAnswer(
    "Question",
    longEvidence,
    "synthetic",
    {
      isEnabled: () => true,
      fetchImpl: async (_url, init) => {
        const request = JSON.parse(init.body);
        const input = JSON.parse(request.input);
        assert.equal(input.evidence[0].excerpt.length, 3_000);
        assert.match(
          request.instructions,
          /Preserve dates, date ranges, durations/,
        );
        return modelResponse([
          { text: "Documented.", citations: [citation("one", "xxxxxxxx")] },
        ]);
      },
    },
  );
  assert.equal(result.supportingEvidence[0].excerpt.length, 3_000);
  const hiddenQuote = [
    { ...evidence[0], text: `${"x".repeat(3_000)}not in the excerpt` },
  ];
  await assert.rejects(() =>
    synthesizeGuideAnswer("Question", hiddenQuote, "synthetic", {
      isEnabled: () => true,
      fetchImpl: async () =>
        modelResponse([
          { text: "Claim", citations: [citation("one", "not in the excerpt")] },
        ]),
    }),
  );
});
