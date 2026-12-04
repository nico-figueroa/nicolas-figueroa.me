// Interactions module for handling interaction IDs and claims verification

import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { isInteractionTokenShape } from "../shared/interaction-token.mjs";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// A 32-byte base64url value has 42 full characters and four significant
// bits in the last character; the remaining two bits must be zero.
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/; // Pattern for validating interaction ID signatures
export const RESPONSE_ID_TTL_SECONDS = 30 * 60; // Time-to-live for response IDs in seconds

// Helper function to compute HMAC for interaction ID payloads
function hmac(payload, secret) {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

// Function to generate a new interaction ID with optional adaptation data
export function newInteractionId(
  module,
  secret = process.env.INTERACTION_ID_SECRET,
  now = Date.now(),
  adaptation = null,
) {
  if (module !== "guide" && module !== "fit") return null;
  if (typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < 32)
    return null;
  if (adaptation && (module !== "guide" || !validAdaptation(adaptation)))
    return null;
  const issuedAt = Math.floor(now / 1_000);
  const payload = Buffer.from(
    JSON.stringify({
      responseId: randomUUID(),
      module,
      issuedAt,
      expiresAt: issuedAt + RESPONSE_ID_TTL_SECONDS,
      ...(adaptation ? { adaptation } : {}),
    }),
  ).toString("base64url");
  return `${payload}.${hmac(payload, secret)}`;
}

function validAdaptation(value) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join(",") ===
      "arm,experimentId,half,policyVersion" &&
    UUID_PATTERN.test(value.experimentId || "") &&
    ["B", "C"].includes(value.arm) &&
    [0, 1].includes(value.half) &&
    Number.isSafeInteger(value.policyVersion) &&
    value.policyVersion > 0
  );
}

export function verifyInteractionClaims(
  token,
  module,
  secret = process.env.INTERACTION_ID_SECRET,
  now = Date.now(),
) {
  if (module !== "guide" && module !== "fit") return null;
  if (typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < 32)
    return null;
  if (!isInteractionTokenShape(token)) return null;
  const [encodedPayload, signature, ...rest] = token.split(".");
  if (
    rest.length ||
    typeof signature !== "string" ||
    signature.length !== 43 ||
    !SIGNATURE_PATTERN.test(signature || "") ||
    !encodedPayload
  ) {
    return null;
  }
  const payloadBytes = Buffer.from(encodedPayload, "base64url");
  if (payloadBytes.toString("base64url") !== encodedPayload) return null;
  let payload;
  try {
    payload = JSON.parse(payloadBytes.toString("utf8"));
  } catch {
    return null;
  }
  const expectedKeys = ["expiresAt", "issuedAt", "module", "responseId"];
  if (
    !payload ||
    typeof payload !== "object" ||
    Array.isArray(payload) ||
    (Object.keys(payload).sort().join(",") !== expectedKeys.join(",") &&
      (Object.keys(payload).sort().join(",") !==
        ["adaptation", ...expectedKeys].join(",") ||
        module !== "guide" ||
        !validAdaptation(payload.adaptation))) ||
    payload.module !== module ||
    !UUID_PATTERN.test(payload.responseId || "") ||
    !Number.isSafeInteger(payload.issuedAt) ||
    !Number.isSafeInteger(payload.expiresAt) ||
    payload.expiresAt !== payload.issuedAt + RESPONSE_ID_TTL_SECONDS ||
    payload.issuedAt > Math.floor(now / 1_000) + 60 ||
    payload.expiresAt <= Math.floor(now / 1_000)
  ) {
    return null;
  }
  const actual = Buffer.from(signature, "base64url");
  if (actual.length !== 32) return null;
  const expected = createHmac("sha256", secret).update(encodedPayload).digest();
  return timingSafeEqual(expected, actual) ? payload : null;
}

export function verifyInteractionId(
  token,
  module,
  secret = process.env.INTERACTION_ID_SECRET,
  now = Date.now(),
) {
  return (
    verifyInteractionClaims(token, module, secret, now)?.responseId || null
  );
}
