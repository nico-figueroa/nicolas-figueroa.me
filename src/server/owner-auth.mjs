import {
  createHmac,
  randomBytes,
  randomInt,
  randomUUID,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import {
  createOwnerChallenge,
  checkOwnerPassword,
  recordOwnerSecurityEvent,
  resendOwnerChallenge,
  revokeOwnerSession,
  validateOwnerSession,
  verifyOwnerChallengeAndCreateSession,
} from "./owner-store.mjs";
import {
  consumeRateLimit,
  jsonResponse,
  readJsonBody,
  requestIdentifier,
} from "./http.mjs";

const scryptAsync = promisify(scrypt);
const COOKIE_NAME = "__Host-portfolio-owner";
const SCRYPT_OPTIONS = { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const EMAIL_PATTERN = /^[^@\s]{1,128}@[^@\s]{1,190}\.[^@\s]{2,63}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function decodeBase64Url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const result = Buffer.from(value, "base64url");
  return result.toString("base64url") === value ? result : null;
}

function parsePasswordHash(value) {
  if (typeof value !== "string") return null;
  const [scheme, encodedSalt, encodedHash, ...extra] = value.split("$");
  if (scheme !== "scrypt" || extra.length) return null;
  const salt = decodeBase64Url(encodedSalt);
  const hash = decodeBase64Url(encodedHash);
  return salt?.length >= 16 && hash?.length === 32 ? { salt, hash } : null;
}

function authConfiguration(env = process.env) {
  const passwordHash = parsePasswordHash(env.OWNER_PASSWORD_HASH);
  if (
    typeof env.OWNER_USERNAME !== "string"
    || !env.OWNER_USERNAME.trim()
    || env.OWNER_USERNAME.length > 128
    || !passwordHash
    || !EMAIL_PATTERN.test(env.OWNER_EMAIL || "")
    || !validAuthSecret(env)
    || typeof env.BREVO_API_KEY !== "string"
    || !env.BREVO_API_KEY.trim()
    || !EMAIL_PATTERN.test(env.BREVO_SENDER_EMAIL || "")
    || typeof env.BREVO_SENDER_NAME !== "string"
    || !env.BREVO_SENDER_NAME.trim()
    || env.BREVO_SENDER_NAME.length > 80
  ) {
    return null;
  }
  return {
    username: env.OWNER_USERNAME,
    passwordHash,
    ownerEmail: env.OWNER_EMAIL,
    authSecret: env.OWNER_AUTH_SECRET,
    brevoApiKey: env.BREVO_API_KEY,
    senderEmail: env.BREVO_SENDER_EMAIL,
    senderName: env.BREVO_SENDER_NAME,
  };
}

function validAuthSecret(env) {
  return typeof env.OWNER_AUTH_SECRET === "string"
    && Buffer.byteLength(env.OWNER_AUTH_SECRET, "utf8") >= 32;
}

function sameOrigin(request) {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

function exactKeys(payload, expected) {
  return Object.keys(payload).sort().join(",") === [...expected].sort().join(",");
}

function secureEqualText(actual, expected) {
  const actualBytes = Buffer.from(actual, "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");
  return actualBytes.length === expectedBytes.length
    && timingSafeEqual(actualBytes, expectedBytes);
}

async function passwordMatches(password, storedHash) {
  const derived = Buffer.from(await scryptAsync(
    password,
    storedHash.salt,
    storedHash.hash.length,
    SCRYPT_OPTIONS,
  ));
  return timingSafeEqual(derived, storedHash.hash);
}

function hashOtp(challengeId, code, secret) {
  return createHmac("sha256", secret)
    .update(`${challengeId}:${code}`, "utf8")
    .digest();
}

async function sendOtpEmail(configuration, code, fetchImpl) {
  try {
    const response = await fetchImpl("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "api-key": configuration.brevoApiKey,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        sender: {
          email: configuration.senderEmail,
          name: configuration.senderName,
        },
        to: [{ email: configuration.ownerEmail }],
        subject: "Your portfolio dashboard sign-in code",
        textContent: `Your one-time sign-in code is ${code}. It expires in five minutes.`,
      }),
      signal: AbortSignal.timeout(8_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

function cookieValue(request) {
  const cookie = request.headers.get("cookie") || "";
  for (const part of cookie.split(";")) {
    const [name, ...valueParts] = part.trim().split("=");
    if (name === COOKIE_NAME) return valueParts.join("=");
  }
  return "";
}

export function ownerSessionCookie(token, maxAge = 8 * 60 * 60) {
  return `${COOKIE_NAME}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
}

export function ownerSessionTokenHash(token, env = process.env) {
  if (!validAuthSecret(env)) return null;
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  // Separate session lookup from the OTP HMAC, which uses challengeId:code.
  return createHmac("sha256", env.OWNER_AUTH_SECRET)
    .update("owner-session:v1\0", "utf8")
    .update(token, "base64url")
    .digest();
}

export function ownerSessionFromRequest(request, env = process.env) {
  return ownerSessionTokenHash(cookieValue(request), env);
}

export async function requireOwnerSession(request, store = {}, env = process.env) {
  const tokenHash = ownerSessionFromRequest(request, env);
  if (!tokenHash || typeof store.validateSession !== "function") return null;
  try {
    return await store.validateSession(tokenHash, new Date()) ? tokenHash : null;
  } catch {
    return null;
  }
}

export async function handleOwnerAuth(
  request,
  context = {},
  {
    store = {
      createChallenge: createOwnerChallenge,
      checkPassword: checkOwnerPassword,
      resendChallenge: resendOwnerChallenge,
      verifyChallengeAndCreateSession: verifyOwnerChallengeAndCreateSession,
      revokeSession: revokeOwnerSession,
      recordSecurityEvent: recordOwnerSecurityEvent,
    },
    fetchImpl = fetch,
    env = process.env,
    now = () => new Date(),
    logger = console,
  } = {},
) {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405, { allow: "POST" });
  }
  if (!sameOrigin(request)) return jsonResponse({ error: "Request origin was rejected." }, 403);

  const limit = consumeRateLimit(requestIdentifier(request, context), Date.now(), "owner-auth");
  // Bounded parsing lets us clear a recognized logout's local cookie even
  // when throttled, without permitting any additional database requests.
  const parsed = await readJsonBody(request, 1_024);
  const payload = parsed.payload;
  const isLogout = !parsed.error && payload.action === "logout" && exactKeys(payload, ["action"]);
  if (!limit.allowed) {
    const headers = { "retry-after": String(limit.retryAfter) };
    if (isLogout) {
      headers["set-cookie"] = ownerSessionCookie("", 0);
      if (!cookieValue(request)) return jsonResponse({ authenticated: false }, 200, headers);
      return jsonResponse({
        authenticated: false,
        revocation: "unconfirmed",
        error: "Local sign-out requested, but server-side session revocation was rate-limited. A copied session cookie may still work.",
      }, 429, headers);
    }
    return jsonResponse(
      { error: "Too many sign-in requests. Please try again later." },
      429,
      headers,
    );
  }

  if (parsed.error) return jsonResponse({ error: parsed.error }, parsed.status);
  if (isLogout) {
    const currentTime = now();
    const headers = { "set-cookie": ownerSessionCookie("", 0) };
    // No presented session needs revoking. Do not report a revocation event.
    if (!cookieValue(request)) return jsonResponse({ authenticated: false }, 200, headers);
    const tokenHash = ownerSessionFromRequest(request, env);
    let unconfirmedReason = null;
    if (!tokenHash) unconfirmedReason = "session_key_or_cookie_unavailable";
    else if (typeof store.revokeSession !== "function") unconfirmedReason = "revocation_store_unavailable";
    else {
      try {
        if (await store.revokeSession(tokenHash, currentTime) !== true) {
          unconfirmedReason = "revocation_not_confirmed";
        }
      } catch {
        unconfirmedReason = "revocation_store_failure";
      }
    }
    if (unconfirmedReason) {
      // Never log the cookie, digest, configuration, or raw database error.
      logger.warn("owner_logout_revocation_unconfirmed", { reason: unconfirmedReason });
      return jsonResponse({
        authenticated: false,
        revocation: "unconfirmed",
        error: "Local sign-out requested, but server-side session revocation could not be confirmed. A copied session cookie may still work.",
      }, 503, headers);
    }
    if (typeof store.recordSecurityEvent === "function") {
      try {
        await store.recordSecurityEvent("owner_session_revoked", currentTime);
      } catch {
        logger.warn("owner_logout_audit_unavailable");
      }
    }
    return jsonResponse(
      { authenticated: false },
      200,
      headers,
    );
  }
  const configuration = authConfiguration(env);
  if (!configuration) {
    return jsonResponse({ error: "Owner sign-in is not configured." }, 503);
  }
  const currentTime = now();

  if (payload.action === "login" && exactKeys(payload, ["action", "username", "password"])) {
    if (
      typeof payload.username !== "string"
      || payload.username.length > 128
      || typeof payload.password !== "string"
      || payload.password.length < 1
      || payload.password.length > 256
    ) {
      return jsonResponse({ error: "Invalid sign-in credentials." }, 400);
    }
    let credentialsValid = false;
    try {
      if (typeof store.checkPassword !== "function") throw new Error("Shared throttle unavailable.");
      credentialsValid = await store.checkPassword(async () => {
        const passwordValid = await passwordMatches(payload.password, configuration.passwordHash);
        return secureEqualText(payload.username, configuration.username) && passwordValid;
      }, currentTime);
    } catch {
      return jsonResponse({ error: "Owner sign-in is temporarily unavailable." }, 503);
    }
    if (!credentialsValid) {
      await store.recordSecurityEvent?.("owner_login_failure", currentTime).catch(() => {});
      return jsonResponse({ error: "Sign-in failed." }, 401);
    }
    const challengeId = randomUUID();
    const code = String(randomInt(100_000, 1_000_000));
    let created;
    try {
      created = await store.createChallenge?.({
        challengeId,
        challengeHash: hashOtp(challengeId, code, configuration.authSecret),
        now: currentTime,
      });
    } catch {
      return jsonResponse({ error: "Owner sign-in is temporarily unavailable." }, 503);
    }
    if (!created) {
      return jsonResponse(
        { error: "Sign-in code limit reached. Try again later." },
        429,
        { "retry-after": "3600" },
      );
    }
    if (!await sendOtpEmail(configuration, code, fetchImpl)) {
      return jsonResponse({ error: "Sign-in code delivery is unavailable. Try again later." }, 503);
    }
    return jsonResponse({ challengeId, codeSent: true });
  }

  if (payload.action === "resend" && exactKeys(payload, ["action", "challengeId"])) {
    if (!UUID_PATTERN.test(payload.challengeId || "")) {
      return jsonResponse({ error: "A valid challenge is required." }, 400);
    }
    const challengeId = randomUUID();
    const code = String(randomInt(100_000, 1_000_000));
    let result;
    try {
      result = await store.resendChallenge?.({
        previousChallengeId: payload.challengeId,
        challengeId,
        challengeHash: hashOtp(challengeId, code, configuration.authSecret),
        now: currentTime,
      });
    } catch {
      return jsonResponse({ error: "Owner sign-in is temporarily unavailable." }, 503);
    }
    if (!result?.allowed) {
      return jsonResponse(
        { error: "A new sign-in code is unavailable yet." },
        429,
        { "retry-after": String(result?.retryAfter || 60) },
      );
    }
    if (!await sendOtpEmail(configuration, code, fetchImpl)) {
      return jsonResponse({ error: "Sign-in code delivery is unavailable. Try again later." }, 503);
    }
    return jsonResponse({ challengeId, codeSent: true });
  }

  if (payload.action === "verify" && exactKeys(payload, ["action", "challengeId", "code"])) {
    if (!UUID_PATTERN.test(payload.challengeId || "") || !/^\d{6}$/.test(payload.code || "")) {
      return jsonResponse({ error: "A valid challenge and six-digit code are required." }, 400);
    }
    const tokenString = cryptoRandomToken();
    let verified;
    try {
      verified = await store.verifyChallengeAndCreateSession?.({
        challengeId: payload.challengeId,
        challengeHash: hashOtp(payload.challengeId, payload.code, configuration.authSecret),
        tokenHash: ownerSessionTokenHash(tokenString, env),
        now: currentTime,
      });
    } catch {
      return jsonResponse({ error: "Owner sign-in is temporarily unavailable." }, 503);
    }
    if (!verified?.accepted) {
      await store.recordSecurityEvent?.("otp_verify_failure", currentTime).catch(() => {});
      return jsonResponse({ error: "Sign-in code is invalid or expired." }, 401);
    }
    return jsonResponse(
      { authenticated: true },
      200,
      { "set-cookie": ownerSessionCookie(tokenString) },
    );
  }

  return jsonResponse({ error: "Invalid sign-in request." }, 400);
}

function cryptoRandomToken() {
  return randomBytes(32).toString("base64url");
}

export function ownerAuthConfigurationAvailable(env = process.env) {
  return authConfiguration(env) !== null;
}

export default function ownerAuthHandler(request, context) {
  return handleOwnerAuth(request, context);
}
