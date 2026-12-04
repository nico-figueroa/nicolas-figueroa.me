import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ADAPTATION_POLICY,
  evaluateAdaptationPromotion,
} from "../src/server/adaptation-policy.mjs";

function arm(
  upVotes = 250,
  {
    responses = 1_000,
    votes = 500,
    halfUpVotes = Math.floor(upVotes / 2),
    halfResponses = Math.floor(responses / 2),
    halfVotes = Math.floor(votes / 2),
  } = {},
) {
  const secondResponses = responses - halfResponses;
  const secondVotes = votes - halfVotes;
  return {
    responses,
    votes,
    upVotes,
    halves: [
      { responses: halfResponses, votes: halfVotes, upVotes: halfUpVotes },
      {
        responses: secondResponses,
        votes: secondVotes,
        upVotes: upVotes - halfUpVotes,
      },
    ],
  };
}

function experiment(overrides = {}) {
  return {
    baseline: arm(250),
    candidate: arm(350),
    durationDays: 28,
    promotionsInPrevious28Days: 0,
    quality: {
      boundedCandidate: true,
      factsUnchanged: true,
      provenanceValid: true,
      retrievalQualityPassed: true,
    },
    ...overrides,
  };
}

test("the promotion gate encodes the approved sample, coverage, effect and retention cadence", () => {
  assert.equal(ADAPTATION_POLICY.windowDays, 28);
  assert.equal(ADAPTATION_POLICY.minimumResponsesPerArm, 600);
  assert.equal(ADAPTATION_POLICY.minimumVotesPerArm, 200);
  assert.equal(ADAPTATION_POLICY.minimumResponsesPerHalfPerArm, 300);
  assert.equal(ADAPTATION_POLICY.minimumVotesPerHalfPerArm, 100);
  assert.equal(ADAPTATION_POLICY.minimumVoteCoverage, 0.1);
  assert.equal(ADAPTATION_POLICY.maximumArmCoverageDifference, 0.05);
  assert.equal(ADAPTATION_POLICY.minimumPositiveVoteDifference, 0.1);
  assert.equal(ADAPTATION_POLICY.confidenceLevel, 0.995);
  assert.equal(ADAPTATION_POLICY.maximumPromotionsPerModulePerWindow, 1);
});

test("promotion is eligible only with sufficient balanced data, consistent effect and provenance checks", () => {
  assert.deepEqual(evaluateAdaptationPromotion(experiment()), {
    eligible: true,
    reason: "all_promotion_gates_passed",
  });
});

test("insufficient volume, incomplete windows, and promotion cooldown fail closed", () => {
  assert.equal(
    evaluateAdaptationPromotion(
      experiment({
        baseline: arm(100, { responses: 300, votes: 200 }),
      }),
    ).reason,
    "insufficient_sample",
  );
  assert.equal(
    evaluateAdaptationPromotion(experiment({ durationDays: 27 })).reason,
    "experiment_window_incomplete",
  );
  assert.equal(
    evaluateAdaptationPromotion(experiment({ promotionsInPrevious28Days: 1 }))
      .reason,
    "promotion_cooldown_active",
  );
});

test("low vote coverage and unequal arm coverage are not promoted", () => {
  assert.equal(
    evaluateAdaptationPromotion(
      experiment({
        baseline: arm(250, { responses: 6_000, votes: 500 }),
        candidate: arm(350, { responses: 6_000, votes: 500 }),
      }),
    ).reason,
    "vote_coverage_unbalanced",
  );
  assert.equal(
    evaluateAdaptationPromotion(
      experiment({
        candidate: arm(350, {
          responses: 1_200,
          votes: 500,
          halfResponses: 600,
        }),
      }),
    ).reason,
    "vote_coverage_unbalanced",
  );
});

test("small or statistically uncertain effects and failed quality checks are rejected", () => {
  assert.equal(
    evaluateAdaptationPromotion(
      experiment({
        candidate: arm(299),
      }),
    ).reason,
    "improvement_below_threshold",
  );
  assert.equal(
    evaluateAdaptationPromotion(
      experiment({
        baseline: arm(550, { votes: 1_000, halfVotes: 500, halfUpVotes: 275 }),
        candidate: arm(650, { votes: 1_000, halfVotes: 500, halfUpVotes: 325 }),
      }),
    ).reason,
    "confidence_or_consistency_gate_failed",
  );
  assert.equal(
    evaluateAdaptationPromotion(
      experiment({
        quality: {
          boundedCandidate: true,
          factsUnchanged: true,
          provenanceValid: false,
          retrievalQualityPassed: true,
        },
      }),
    ).reason,
    "quality_or_provenance_gate_failed",
  );
});

test("malformed evidence shape is rejected rather than throwing or promoting", () => {
  assert.equal(
    evaluateAdaptationPromotion(
      experiment({
        baseline: {
          responses: 1_000,
          votes: 500,
          upVotes: 250,
          halves: "not-an-array",
        },
      }),
    ).reason,
    "invalid_aggregate_evidence",
  );
  assert.equal(
    evaluateAdaptationPromotion(experiment({ unexpected: "not accepted" }))
      .reason,
    "invalid_aggregate_evidence",
  );
});
