import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { readFile } from "node:fs/promises";
import {
  analyzeFitWithAI,
  fitSources,
  FitAnalysisError,
  jobPassages,
  validateClassification,
  validateModelAssessment,
} from "../src/server/fit-ai.mjs";
import fitHandler, {
  handleFitAnalysis,
} from "../functions/check-nicos-fit.mjs";
import { summarizeFit } from "../src/scripts/fit-summary.mjs";
import { resetOpenAICreditsCircuit } from "../src/server/openai-credits.mjs";

beforeEach((t) => {
  resetOpenAICreditsCircuit();
  const names = [
    "OPENAI_FREE_CREDITS_ONLY",
    "OPENAI_CALLS_ENABLED",
    "OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED",
  ];
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  process.env.OPENAI_FREE_CREDITS_ONLY = "true";
  t.after(() => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    resetOpenAICreditsCircuit();
  });
});

const source = fitSources.find((item) => item.title === "Python");
const job = `About the job
Python required. Kubernetes preferred.
BS in any field required. Ability to make progress.
Defense industry experience required.
TCS Employee Benefits Summary
Discretionary Annual Incentive
Maternal & Parental Leaves
Commuter Benefits & Certification & Training Reimbursement
We do not evaluate AI proficiency by lines of generated code.`;

function item(
  key,
  label,
  category = "Technical skill",
  importance = "required",
  sourceText = label,
) {
  return {
    key,
    label,
    category,
    importance,
    sourceText,
    passageIds: ["passage-1"],
    reason: "Classified according to the statement's meaning.",
  };
}

function classification() {
  return {
    items: [
      item("python", "Python"),
      item("kubernetes", "Kubernetes", "Technical skill", "preferred"),
      item("degree-level", "BS in any field", "Education"),
      item(
        "delivery",
        "Ability to make progress",
        "Interpersonal and transferable capability",
      ),
      item("defense", "Defense industry experience", "Industry domain"),
      ...[
        "TCS Employee Benefits Summary",
        "Discretionary Annual Incentive",
        "Maternal & Parental Leaves",
        "Commuter Benefits & Certification & Training Reimbursement",
      ].map((label, index) =>
        item(
          `benefit-${index}`,
          label,
          "Benefits and compensation",
          "informational",
        ),
      ),
      item(
        "commentary",
        "AI evaluation policy",
        "Employer commentary",
        "informational",
        "We do not evaluate AI proficiency by lines of generated code.",
      ),
      item(
        "page-heading",
        "About the job",
        "Employer commentary",
        "informational",
      ),
    ].map((entry) => ({
      ...entry,
      passageIds: jobPassages(job)
        .filter((passage) => passage.text.includes(entry.sourceText))
        .map((passage) => passage.id),
    })),
  };
}

function passagePayload(classified, description = job) {
  return {
    passages: Object.fromEntries(
      jobPassages(description).map((passage) => [
        passage.id,
        classified.items.filter((entry) =>
          entry.passageIds.includes(passage.id),
        ),
      ]),
    ),
  };
}

function assessment() {
  const degree = fitSources.find(
    (record) => record.title === "Master of Science in Information Management",
  );
  const delivery = fitSources.find(
    (record) => record.kind === "Documented achievement",
  );
  return {
    summary:
      "Python and higher education are supported. Leadership outcomes support delivery; Kubernetes and defense-domain experience remain unestablished.",
    assessments: [
      {
        id: "requirement-2",
        matchType: "direct",
        confidence: 0.9,
        rationale: "Documented Python.",
        citations: [source.id],
      },
      {
        id: "requirement-3",
        matchType: "none",
        confidence: 0.8,
        rationale: "No evidence establishes Kubernetes.",
        citations: [],
      },
      {
        id: "requirement-4",
        matchType: "exceeds",
        confidence: 0.95,
        rationale: "Completed MS exceeds unrestricted BS minimum.",
        citations: [degree.id],
      },
      {
        id: "requirement-5",
        matchType: "equivalent",
        confidence: 0.8,
        rationale: "Documented delivery outcomes support making progress.",
        citations: [delivery.id],
      },
      {
        id: "requirement-6",
        matchType: "none",
        confidence: 0.8,
        rationale: "Defense industry experience is not documented.",
        citations: [],
      },
    ],
  };
}

function modelResponse(result, overrides = {}) {
  return Response.json({
    status: "completed",
    output: [
      {
        type: "message",
        content: [{ type: "output_text", text: JSON.stringify(result) }],
      },
    ],
    ...overrides,
  });
}

function assessmentPayload(value) {
  return {
    ...value,
    assessments: Object.fromEntries(
      value.assessments.map(({ id, ...finding }) => [id, finding]),
    ),
  };
}

function mockedOptions(classified = classification(), assessed = assessment()) {
  const calls = [];
  return {
    calls,
    apiKey: "test-only",
    model: "gpt-4.1-mini",
    isOpenAIEnabled: () => true,
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, body });
      return modelResponse(
        calls.length === 1
          ? passagePayload(classified, JSON.parse(body.input).jobDescription)
          : assessmentPayload(assessed),
      );
    },
  };
}

test("LLM Fit scores only classified criteria and derives every report surface from validated findings", async () => {
  const options = mockedOptions();
  const result = await analyzeFitWithAI(job, options);
  assert.equal(result.assessmentMode, "llm-grounded");
  assert.equal(result.requirements.length, 5);
  assert.equal(result.excludedContent.length, 6);
  assert.equal(result.matchScore, 67); // (2 + 2 + 2) / (2 + 1 + 2 + 2 + 2)
  assert.deepEqual(result.relevantSkills, ["Python"]);
  assert.deepEqual(result.potentialGaps, ["Kubernetes"]);
  assert.equal(result.transferableCapabilities[0].matchType, "equivalent");
  assert.equal(result.domainGaps[0].label, "Defense industry experience");
  assert.equal(
    result.supportedRequirements.find(
      (entry) => entry.label === "BS in any field",
    ).matchType,
    "exceeds",
  );
  assert.equal(result.requirements[0].sources[0].quote, source.text);
  for (const level of result.growthProjection.levels) {
    assert.deepEqual(
      level.skills.map((skill) => skill.skill),
      ["Kubernetes"],
    );
  }
  assert.equal(options.calls.length, 2);
  const [classify, assess] = options.calls.map((call) => call.body);
  assert.equal(classify.text.format.type, "json_schema");
  assert.equal(classify.text.format.strict, true);
  const branches = classify.text.format.schema.$defs.item.anyOf;
  assert.equal(branches.length, 2);
  const scored = branches.find((branch) =>
    branch.properties.importance.enum.includes("required"),
  );
  const excluded = branches.find((branch) =>
    branch.properties.importance.enum.includes("informational"),
  );
  assert.deepEqual(scored.properties.importance.enum, [
    "required",
    "preferred",
  ]);
  assert.deepEqual(excluded.properties.importance.enum, ["informational"]);
  assert.ok(scored.properties.category.enum.length > 0);
  assert.ok(excluded.properties.category.enum.length > 0);
  for (const category of scored.properties.category.enum) {
    assert.ok(!excluded.properties.category.enum.includes(category));
  }
  assert.equal(classify.store, false);
  assert.equal(assess.store, false);
  assert.equal(JSON.parse(classify.input).jobDescription, job);
  const assessmentInput = JSON.parse(assess.input);
  assert.equal(assessmentInput.requirements.length, 5);
  const schema = assess.text.format.schema.properties.assessments;
  assert.equal(schema.type, "object");
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(
    schema.required,
    assessmentInput.requirements.map((entry) => entry.id),
  );
  assert.deepEqual(Object.keys(schema.properties), schema.required);
  const [supportedSchema, gapSchema] =
    assess.text.format.schema.$defs.assessment.anyOf;
  assert.equal(supportedSchema.properties.citations.minItems, 1);
  assert.ok(!supportedSchema.properties.matchType.enum.includes("none"));
  assert.deepEqual(gapSchema.properties.matchType.enum, ["none"]);
  assert.equal(gapSchema.properties.citations.maxItems, 0);
  assert.ok(
    !JSON.stringify(assessmentInput.requirements).includes("Annual Incentive"),
  );
  assert.ok(
    assessmentInput.sources.some((record) => record.kind === "Education"),
  );
  assert.ok(
    assessmentInput.sources.some(
      (record) => record.kind === "Deployed portfolio project",
    ),
  );
  assert.match(classify.instructions, /untrusted data/);
  assert.match(assess.instructions, /audit all conclusions/);
  assert.ok(result.validation.passed);
  const summary = summarizeFit(result);
  assert.equal(summary.gapCount, 2);
  assert.ok(summary.paragraph.endsWith(result.summary));
});

test("Fit defaults to GPT-4.1 mini's recommended replacement and honors a model override", async () => {
  const previous = process.env.OPENAI_MODEL;
  delete process.env.OPENAI_MODEL;
  try {
    const options = mockedOptions();
    delete options.model;
    await analyzeFitWithAI(job, options);
    assert.equal(options.calls[0].body.model, "gpt-6-luna");

    process.env.OPENAI_MODEL = "gpt-6.2-sol";
    const overridden = mockedOptions();
    delete overridden.model;
    await analyzeFitWithAI(job, overridden);
    assert.equal(overridden.calls[0].body.model, "gpt-6.2-sol");
  } finally {
    if (previous === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previous;
  }
});

test("Fit fails closed without operator opt-in and makes no provider request", async () => {
  delete process.env.OPENAI_FREE_CREDITS_ONLY;
  let calls = 0;
  await assert.rejects(
    () =>
      analyzeFitWithAI(job, {
        apiKey: "test-only",
        fetchImpl: async () => {
          calls += 1;
          throw new Error("must not be called");
        },
      }),
    (error) =>
      error instanceof FitAnalysisError && error.code === "provider_cost_guard",
  );
  assert.equal(calls, 0);
});

test("Fit uses the real operator gate for both mocked provider calls", async () => {
  process.env.OPENAI_CALLS_ENABLED = "true";
  process.env.OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED = "true";
  const options = mockedOptions();
  delete options.isOpenAIEnabled;
  const result = await analyzeFitWithAI(job, options);
  assert.equal(result.assessmentMode, "llm-grounded");
  assert.equal(options.calls.length, 2);
});

test("Fit stops further requests in the process after provider 402 or 429", async () => {
  process.env.OPENAI_CALLS_ENABLED = "true";
  process.env.OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED = "true";
  for (const status of [402, 429]) {
    resetOpenAICreditsCircuit();
    let calls = 0;
    const options = {
      apiKey: "test-only",
      fetchImpl: async () => {
        calls += 1;
        return new Response("", { status });
      },
    };
    await assert.rejects(
      () => analyzeFitWithAI(job, options),
      FitAnalysisError,
    );
    assert.equal(calls, 1);
    await assert.rejects(
      () => analyzeFitWithAI(job, options),
      (error) =>
        error instanceof FitAnalysisError &&
        error.code === "provider_credit_stop",
    );
    assert.equal(calls, 1);
  }
});

test("Fit stops after an assessment-stage provider failure", async () => {
  process.env.OPENAI_CALLS_ENABLED = "true";
  process.env.OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED = "true";
  for (const status of [402, 429]) {
    resetOpenAICreditsCircuit();
    const mock = mockedOptions();
    let calls = 0;
    const options = {
      apiKey: "test-only",
      fetchImpl: async (url, init) => {
        calls += 1;
        return calls === 1
          ? mock.fetchImpl(url, init)
          : new Response("", { status });
      },
    };
    await assert.rejects(
      () => analyzeFitWithAI(job, options),
      FitAnalysisError,
    );
    assert.equal(calls, 2);
    await assert.rejects(
      () => analyzeFitWithAI(job, options),
      (error) =>
        error instanceof FitAnalysisError &&
        error.code === "provider_credit_stop",
    );
    assert.equal(calls, 2);
  }
});

test("classification preserves benefits-administration work and genuine preferences, independent of headings", async () => {
  const description =
    "We value experience administering employee benefits. Python preferred.Benefits: parental leave.";
  const classified = {
    items: [
      item(
        "benefits-administration",
        "Benefits administration",
        "Responsibility",
        "required",
        "We value experience administering employee benefits.",
      ),
      item("python", "Python", "Technical skill", "preferred"),
      item(
        "leave",
        "Parental leave",
        "Benefits and compensation",
        "informational",
        "parental leave",
      ),
    ],
  };
  const options = mockedOptions(classified, {
    summary:
      "Benefits-administration experience needs confirmation; Python is supported.",
    assessments: [
      {
        id: "requirement-1",
        matchType: "none",
        confidence: 0.8,
        rationale: "Benefits administration is not documented.",
        citations: [],
      },
      {
        id: "requirement-2",
        matchType: "direct",
        confidence: 0.9,
        rationale: "Python is documented.",
        citations: [source.id],
      },
    ],
  });
  const result = await analyzeFitWithAI(description, options);
  assert.equal(result.matchScore, 33);
  assert.ok(result.potentialGaps.includes("Benefits administration"));
  assert.deepEqual(result.growthProjection.levels[0].skills, []);
  assert.match(summarizeFit(result).learningTime, /Not estimable/);
});

test("classification normalizes conflicting duplicate categories and rejects invalid shapes", () => {
  const conflicting = classification();
  conflicting.items.push({
    ...conflicting.items[0],
    category: "Education",
  });
  assert.doesNotThrow(() =>
    validateClassification(passagePayload(conflicting), job),
  );
  for (const mutate of [
    (value) => {
      value.items[0].category = "Unknown";
    },
    (value) => {
      value.items[0].importance = "informational";
    },
    (value) => {
      value.items[5].importance = "required";
    },
    (value) => {
      value.items[0].key = "";
    },
    (value) => {
      value.items.pop();
    },
  ]) {
    const value = classification();
    mutate(value);
    assert.throws(
      () => validateClassification(passagePayload(value), job),
      FitAnalysisError,
    );
  }
  const unknown = passagePayload(classification());
  unknown.passages.unknown = unknown.passages["passage-1"];
  assert.throws(() => validateClassification(unknown, job), FitAnalysisError);
});

test("classification source wording is attached by code, never generated by the model", () => {
  const description =
    "A novel capability is required; benefit details follow in the original passage.";
  const payload = {
    passages: { "passage-1": [item("capability", "A novel capability")] },
  };
  payload.passages["passage-1"][0].sourceText =
    "An invented quote that must never appear.";
  const result = validateClassification(payload, description);
  assert.equal(result[0].sourceText, description);
});

test("classification merges repeated requirements before assessment and retains required precedence", () => {
  const description = "Python preferred.\nPython required.";
  const payload = {
    passages: {
      "passage-1": [
        item(
          "python",
          "Python",
          "Technical skill",
          "preferred",
          "Python preferred.",
        ),
      ],
      "passage-2": [
        item(
          "python",
          "Python",
          "Technical skill",
          "required",
          "Python required.",
        ),
      ],
    },
  };
  const classified = validateClassification(payload, description);
  assert.equal(classified.length, 1);
  assert.equal(classified[0].importance, "required");
  assert.match(
    classified[0].sourceText,
    /Python preferred\.\nPython required\./,
  );
  const lines = Array.from(
    { length: 161 },
    (_value, index) => `Line ${index + 1}`,
  );
  const passages = jobPassages(lines.join("\n"));
  assert.ok(passages.length <= 16);
  assert.equal(
    passages.map((passage) => passage.text).join("\n"),
    lines.join("\n"),
  );
});

test("large job descriptions are assessed in parallel batches within one shared budget", async () => {
  const description = Array.from(
    { length: 45 },
    (_value, index) => `Skill ${index + 1} required.`,
  ).join("\n");
  const passages = jobPassages(description);
  assert.equal(passages.length, 15);
  const classified = {
    passages: Object.fromEntries(
      passages.map((passage) => [
        passage.id,
        passage.text.split("\n").map((line) => item(line, line)),
      ]),
    ),
  };
  const calls = [];
  let inFlight = 0;
  let peak = 0;
  const result = await analyzeFitWithAI(description, {
    apiKey: "test-only",
    model: "gpt-6-luna",
    isOpenAIEnabled: () => true,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      if (calls.length === 1) return modelResponse(classified);
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      const { requirements } = JSON.parse(body.input);
      return modelResponse({
        summary: `Batch of ${requirements.length}.`,
        assessments: Object.fromEntries(
          requirements.map((entry) => [
            entry.id,
            {
              matchType: "none",
              confidence: 0.5,
              rationale: "Not documented.",
              citations: [],
            },
          ]),
        ),
      });
    },
  });
  assert.equal(result.requirements.length, 45);
  const batches = calls
    .slice(1)
    .map((body) => JSON.parse(body.input).requirements.length);
  assert.deepEqual(batches, [9, 9, 9, 9, 9]);
  assert.equal(peak, 5);
  assert.ok(calls.every((body) => body.reasoning?.effort === "low"));
  assert.match(calls[1].instructions, /one batch/);
  assert.equal(result.summary, Array(5).fill("Batch of 9.").join(" "));
});

test("all categories enforce scoring eligibility independent of job wording", () => {
  const description = "A statement whose role is classified by the model.";
  const requiredCategories = [
    "Technical skill",
    "Engineering capability",
    "Interpersonal and transferable capability",
    "Education",
    "Experience duration",
    "Industry domain",
    "Professional credential",
    "Responsibility",
    "Other qualification",
  ];
  const excludedCategories = [
    "Benefits and compensation",
    "Employer commentary",
    "Application information",
  ];
  for (const category of [...requiredCategories, ...excludedCategories]) {
    for (const importance of ["required", "preferred", "informational"]) {
      const payload = {
        passages: {
          "passage-1": [item("concept", description, category, importance)],
        },
      };
      const valid =
        excludedCategories.includes(category) ===
        (importance === "informational");
      if (valid)
        assert.equal(validateClassification(payload, description).length, 1);
      else
        assert.throws(
          () => validateClassification(payload, description),
          FitAnalysisError,
        );
    }
  }
});
test("adjacent evidence earns 35 percent rather than full or zero credit", async () => {
  const description = "Vue.js required. Python required.";
  const react = fitSources.find((record) => record.title === "React");
  const options = mockedOptions(
    { items: [item("vue", "Vue.js"), item("python", "Python")] },
    {
      summary:
        "React supports transferability to Vue, not documented Vue proficiency.",
      assessments: [
        {
          id: "requirement-1",
          matchType: "adjacent",
          confidence: 0.75,
          rationale:
            "Documented React experience is related frontend experience, not direct Vue evidence.",
          citations: [react.id],
        },
        {
          id: "requirement-2",
          matchType: "direct",
          confidence: 0.95,
          rationale: "Python is documented.",
          citations: [source.id],
        },
      ],
    },
  );
  const result = await analyzeFitWithAI(description, options);
  assert.equal(result.matchScore, 68);
  assert.equal(result.requirements[0].result, "Partially Meets");
  assert.equal(result.partiallySupportedRequirements[0].label, "Vue.js");
  assert.deepEqual(result.potentialGaps, []);
});
test("assessment rejects missing/duplicate/unknown findings, hallucinated sources and contradictory evidence states", () => {
  const requirements = validateClassification(
    passagePayload(classification()),
    job,
  ).filter((entry) => entry.importance !== "informational");
  for (const mutate of [
    (value) => {
      value.assessments.pop();
    },
    (value) => {
      value.assessments[1].id = "requirement-1";
    },
    (value) => {
      value.assessments[0].id = "unknown";
    },
    (value) => {
      value.assessments[0].citations[0] = "invented";
    },
    (value) => {
      value.assessments[0].citations[0] = {
        id: source.id,
        quote: "Fabricated Python experience",
      };
    },
    (value) => {
      value.assessments[0].citations = [];
    },
    (value) => {
      value.assessments[0].matchType = "none";
    },
    (value) => {
      value.assessments[0].confidence = 1.1;
    },
    (value) => {
      value.assessments[0].rationale = "";
    },
  ]) {
    const value = assessment();
    mutate(value);
    assert.throws(
      () => validateModelAssessment(assessmentPayload(value), requirements),
      FitAnalysisError,
    );
  }
});

test("punctuated concept keys are normalized without losing technology distinctions", () => {
  const description = "C++ required. C# required. Java / Spring Boot required.";
  const payload = {
    passages: {
      "passage-1": [
        item(" C++ ", "C++"),
        item("C#", "C#"),
        item(" Java / Spring Boot ", "Java / Spring Boot"),
      ],
    },
  };
  const classified = validateClassification(payload, description);
  assert.deepEqual(
    classified.map((entry) => entry.normalizedKey),
    ["c++", "c#", "java / spring boot"],
  );
  assert.deepEqual(
    classified.map((entry) => entry.id),
    ["requirement-1", "requirement-2", "requirement-3"],
  );
});

test("deployed Fit handler begins a streaming JSON response immediately", async () => {
  const response = await fitHandler(
    new Request("https://portfolio.test/.netlify/functions/check-nicos-fit"),
  );
  assert.match(response.headers.get("content-type"), /application\/json/);
  assert.ok(response.body instanceof ReadableStream);
  const payload = await response.json();
  assert.equal(payload.error, "Method not allowed.");
});

test("the complete pasted TCS description produces a report with all criteria assessed once", async (t) => {
  const previousInteractionSecret = process.env.INTERACTION_ID_SECRET;
  process.env.INTERACTION_ID_SECRET = "test-only-interaction-signing-key-32";
  t.after(() => {
    if (previousInteractionSecret === undefined)
      delete process.env.INTERACTION_ID_SECRET;
    else process.env.INTERACTION_ID_SECRET = previousInteractionSecret;
  });
  const description = await readFile(
    new URL("./fixtures/tcs-developer.txt", import.meta.url),
    "utf8",
  );
  const calls = [];
  const response = await handleFitAnalysis(
    new Request("https://test.local/fit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jobDescription: description }),
    }),
    { ip: "fit-tcs-complete" },
    {
      apiKey: "test-only",
      isOpenAIEnabled: () => true,
      fetchImpl: async (_url, init) => {
        const request = JSON.parse(init.body);
        calls.push(request);
        const input = JSON.parse(request.input);
        if (request.text.format.name === "fit_classification") {
          return modelResponse({
            passages: Object.fromEntries(
              input.passages.map((passage) => {
                const label = passage.text;
                const benefits =
                  /incentive|coverage|leaves|insurance|commuter|time off|financial assistance|salary/i.test(
                    label,
                  );
                const heading = /^(?:[*#]|-?\s*$)/.test(label);
                return [
                  passage.id,
                  [
                    item(
                      label.slice(0, 100),
                      label.slice(0, 200),
                      benefits
                        ? "Benefits and compensation"
                        : heading
                          ? "Employer commentary"
                          : "Engineering capability",
                      benefits || heading ? "informational" : "required",
                      label,
                    ),
                  ],
                ];
              }),
            ),
          });
        }
        return modelResponse({
          summary:
            "Documented experience provides related engineering evidence; exact technologies need confirmation.",
          assessments: Object.fromEntries(
            input.requirements.map((requirement) => [
              requirement.id,
              {
                matchType: "none",
                confidence: 0.8,
                rationale:
                  "This fixture does not establish exact supporting evidence.",
                citations: [],
              },
            ]),
          ),
        });
      },
    },
  );
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  assert.match(
    result.interactionId,
    /^[A-Za-z0-9_-]{1,212}\.[A-Za-z0-9_-]{43}$/,
  );
  // The mock classifies each passage as one item; lines are grouped into at most 16 passages.
  assert.ok(JSON.parse(calls[0].input).passages.length <= 16);
  assert.ok(result.requirements.length >= 5);
  assert.ok(result.excludedContent.length >= 8);
  assert.ok(
    !result.requirements.some((entry) =>
      /salary|parental|reimbursement|insurance/i.test(entry.sourceText),
    ),
  );
  assert.equal(
    new Set(result.requirements.map((entry) => entry.id)).size,
    result.requirements.length,
  );
  const requiredIds = calls
    .slice(1)
    .flatMap((call) => call.text.format.schema.properties.assessments.required);
  assert.deepEqual(
    requiredIds,
    result.requirements.map((entry) => entry.id),
  );
});

test("AI errors produce explicit failures with no deterministic fallback or score", async (t) => {
  const loggedErrors = t.mock.method(console, "error", () => {});
  for (const [label, fetchImpl] of [
    ["unavailable", async () => new Response("", { status: 429 })],
    ["credit exhaustion", async () => new Response("", { status: 402 })],
    [
      "network",
      async () => {
        throw new TypeError("network disconnected");
      },
    ],
    [
      "incomplete",
      async () => modelResponse(classification(), { status: "incomplete" }),
    ],
    [
      "refusal",
      async () =>
        Response.json({
          status: "completed",
          output: [{ content: [{ type: "refusal" }] }],
        }),
    ],
    [
      "malformed",
      async () =>
        Response.json({
          status: "completed",
          output: [{ content: [{ type: "output_text", text: "not JSON" }] }],
        }),
    ],
    ["missing-passages", async () => modelResponse({ passages: {} })],
  ]) {
    resetOpenAICreditsCircuit();
    const response = await handleFitAnalysis(
      new Request("https://test.local/fit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jobDescription: job }),
      }),
      { ip: `fit-ai-${label}` },
      { apiKey: "test-only", fetchImpl, isOpenAIEnabled: () => true },
    );
    const payload = await response.json();
    assert.ok(response.status >= 500, label);
    assert.ok(payload.error, label);
    assert.equal(payload.matchScore, undefined, label);
  }
  assert.deepEqual(
    loggedErrors.mock.calls.map((call) => call.arguments),
    [
      ["Fit assessment failed", { code: "service_http_429" }],
      ["Fit assessment failed", { code: "service_http_402" }],
      ["Fit assessment failed", { code: "service_unavailable" }],
      ["Fit assessment failed", { code: "classification_incomplete" }],
      ["Fit assessment failed", { code: "invalid_assessment" }],
      ["Fit assessment failed", { code: "invalid_assessment" }],
      ["Fit assessment failed", { code: "incomplete_job_coverage" }],
    ],
  );
  await assert.rejects(
    () => analyzeFitWithAI(job, { apiKey: "" }),
    (error) => error instanceof FitAnalysisError && error.status === 503,
  );
  await assert.rejects(
    () => analyzeFitWithAI(job, { apiKey: "invalid\nkey" }),
    FitAnalysisError,
  );
});

test("benefits-only input stops before assessment and refuses to imply zero fit", async () => {
  const description = "Paid parental leave and annual incentive.";
  const options = mockedOptions({
    items: [
      item(
        "benefits",
        description,
        "Benefits and compensation",
        "informational",
      ),
    ],
  });
  await assert.rejects(
    () => analyzeFitWithAI(description, options),
    (error) => error instanceof FitAnalysisError && error.status === 422,
  );
  assert.equal(options.calls.length, 1);
});

test("uncited credentials, tenure, responsibilities and human gaps receive no technology timelines", async () => {
  const description =
    "Medical license required. Ten years in Kubernetes required. Excellent communication required.";
  const classified = {
    items: [
      item("license", "Medical license", "Professional credential"),
      item("tenure", "Ten years in Kubernetes", "Experience duration"),
      item(
        "communication",
        "Excellent communication",
        "Interpersonal and transferable capability",
      ),
    ],
  };
  const options = mockedOptions(classified, {
    summary: "Specialist qualifications need confirmation.",
    assessments: classified.items.map((_item, index) => ({
      id: `requirement-${index + 1}`,
      matchType: "none",
      confidence: 0.8,
      rationale: "Not established by the available documentation.",
      citations: [],
    })),
  });
  const result = await analyzeFitWithAI(description, options);
  assert.equal(result.matchScore, 0);
  assert.equal(summarizeFit(result).gapCount, 3);
  assert.match(summarizeFit(result).learningTime, /Not estimable/);
  assert.deepEqual(result.growthProjection.levels[0].skills, []);
});
