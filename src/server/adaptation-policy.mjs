// Adaptation policy and evaluation logic for experiment promotion decisions
// This module defines the adaptation policy and provides functions to evaluate
// whether an experiment meets the criteria for promotion based on the policy.

export const ADAPTATION_POLICY = Object.freeze({
  windowDays: 28,
  minimumResponsesPerArm: 600,
  minimumVotesPerArm: 200,
  minimumResponsesPerHalfPerArm: 300,
  minimumVotesPerHalfPerArm: 100,
  minimumVoteCoverage: 0.1,
  maximumArmCoverageDifference: 0.05,
  minimumPositiveVoteDifference: 0.1,
  confidenceLevel: 0.995,
  maximumPromotionsPerModulePerWindow: 1,
});

const WILSON_Z_995 = 2.807033768343804; // Z-score for 99.5% confidence level
const ARM_KEYS = ["responses", "votes", "upVotes", "halves"]; // Expected keys for an arm object
const HALF_KEYS = ["responses", "votes", "upVotes"]; // Expected keys for a half object
const QUALITY_KEYS = [
  "boundedCandidate",
  "factsUnchanged",
  "provenanceValid",
  "retrievalQualityPassed",
]; // Expected keys for the quality object of an experiment

// Utility functions for validating the structure and counts of experiment data
function hasExactKeys(value, expected) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join(",") === [...expected].sort().join(",")
  );
}

// Utility function for computing the Wilson score interval for a given number of successes and trials
function validCounts(counts, keys) {
  return (
    hasExactKeys(counts, keys) &&
    keys.every((key) => Number.isSafeInteger(counts[key]) && counts[key] >= 0)
  );
}

// Utility function for validating an arm object against the expected structure and counts of responses, votes, and upVotes within each half
function wilsonInterval(successes, trials) {
  const proportion = successes / trials;
  const zSquared = WILSON_Z_995 ** 2;
  const denominator = 1 + zSquared / trials;
  const center = (proportion + zSquared / (2 * trials)) / denominator;
  const margin =
    (WILSON_Z_995 / denominator) *
    Math.sqrt(
      (proportion * (1 - proportion)) / trials + zSquared / (4 * trials ** 2),
    );
  return { lower: center - margin, upper: center + margin };
}

// Utility function for validating the structure and counts of an experiment's quality object
function validArm(arm) {
  if (
    !hasExactKeys(arm, ARM_KEYS) ||
    !validCounts(
      {
        responses: arm.responses,
        votes: arm.votes,
        upVotes: arm.upVotes,
      },
      ["responses", "votes", "upVotes"],
    ) ||
    !Array.isArray(arm.halves) ||
    arm.halves.length !== 2
  )
    return false;
  if (
    arm.responses < arm.votes ||
    arm.upVotes > arm.votes ||
    arm.halves.some(
      (half) =>
        !validCounts(half, HALF_KEYS) ||
        half.responses < half.votes ||
        half.upVotes > half.votes,
    )
  ) {
    return false;
  }
  return (
    arm.halves.reduce((sum, half) => sum + half.responses, 0) ===
      arm.responses &&
    arm.halves.reduce((sum, half) => sum + half.votes, 0) === arm.votes &&
    arm.halves.reduce((sum, half) => sum + half.upVotes, 0) === arm.upVotes
  );
}

// Utility function for generating a rejection result with a specified reason
function rejection(reason) {
  return { eligible: false, reason };
}

// Main function for evaluating whether an experiment meets the adaptation promotion criteria
export function evaluateAdaptationPromotion(experiment) {
  if (
    !hasExactKeys(experiment, [
      "baseline",
      "candidate",
      "durationDays",
      "promotionsInPrevious28Days",
      "quality",
    ]) ||
    !validArm(experiment.baseline) ||
    !validArm(experiment.candidate) ||
    !Number.isSafeInteger(experiment.durationDays) ||
    !Number.isSafeInteger(experiment.promotionsInPrevious28Days) ||
    experiment.promotionsInPrevious28Days < 0 ||
    !hasExactKeys(experiment.quality, QUALITY_KEYS)
  ) {
    return rejection("invalid_aggregate_evidence");
  }

  if (experiment.durationDays !== ADAPTATION_POLICY.windowDays) {
    return rejection("experiment_window_incomplete");
  }
  if (
    experiment.promotionsInPrevious28Days >=
    ADAPTATION_POLICY.maximumPromotionsPerModulePerWindow
  ) {
    return rejection("promotion_cooldown_active");
  }
  if (QUALITY_KEYS.some((key) => experiment.quality[key] !== true)) {
    return rejection("quality_or_provenance_gate_failed");
  }

  const arms = [experiment.baseline, experiment.candidate];
  if (
    arms.some(
      (arm) =>
        arm.responses < ADAPTATION_POLICY.minimumResponsesPerArm ||
        arm.votes < ADAPTATION_POLICY.minimumVotesPerArm ||
        arm.halves.some(
          (half) =>
            half.responses < ADAPTATION_POLICY.minimumResponsesPerHalfPerArm ||
            half.votes < ADAPTATION_POLICY.minimumVotesPerHalfPerArm,
        ),
    )
  ) {
    return rejection("insufficient_sample");
  }

  const coverage = arms.map((arm) => arm.votes / arm.responses);
  if (
    coverage.some((value) => value < ADAPTATION_POLICY.minimumVoteCoverage) ||
    Math.abs(coverage[0] - coverage[1]) >
      ADAPTATION_POLICY.maximumArmCoverageDifference
  ) {
    return rejection("vote_coverage_unbalanced");
  }

  const baselineRate = experiment.baseline.upVotes / experiment.baseline.votes;
  const candidateRate =
    experiment.candidate.upVotes / experiment.candidate.votes;
  const improvement = candidateRate - baselineRate;
  if (
    improvement < ADAPTATION_POLICY.minimumPositiveVoteDifference &&
    ADAPTATION_POLICY.minimumPositiveVoteDifference - improvement >
      Number.EPSILON
  ) {
    return rejection("improvement_below_threshold");
  }

  const comparisons = [
    [
      experiment.baseline.upVotes,
      experiment.baseline.votes,
      experiment.candidate.upVotes,
      experiment.candidate.votes,
    ],
    ...experiment.baseline.halves.map((half, index) => [
      half.upVotes,
      half.votes,
      experiment.candidate.halves[index].upVotes,
      experiment.candidate.halves[index].votes,
    ]),
  ];
  for (const [
    baselineUp,
    baselineVotes,
    candidateUp,
    candidateVotes,
  ] of comparisons) {
    if (
      candidateUp / candidateVotes <= baselineUp / baselineVotes ||
      wilsonInterval(baselineUp, baselineVotes).upper >=
        wilsonInterval(candidateUp, candidateVotes).lower
    ) {
      return rejection("confidence_or_consistency_gate_failed");
    }
  }

  return { eligible: true, reason: "all_promotion_gates_passed" };
}
