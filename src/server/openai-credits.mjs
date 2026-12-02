let creditStopForProcess = false;

export function providerLimitConfigured(env = process.env) {
  // Operator assertions, not a provider balance check or a billing guarantee.
  return env.OPENAI_CALLS_ENABLED === "true"
    && env.OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED === "true";
}

export function openAIEnabled() {
  return providerLimitConfigured() && !creditStopForProcess;
}

export function providerCreditStopTripped() {
  return creditStopForProcess;
}

export function stopOpenAIForProcess(status) {
  if (status === 402 || status === 429) creditStopForProcess = true;
}

export function resetOpenAICreditsCircuit() {
  creditStopForProcess = false;
}

export const OPENAI_DISABLED_NOTICE =
  "OpenAI is unavailable until the owner enables calls and confirms the provider spending limit.";
