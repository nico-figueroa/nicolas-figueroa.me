import {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  randomUUID,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import sql from "mssql";
import { getPool } from "./db.js";
import { allowedOrigins } from "./http.js";

const COOKIE_NAME = "__Host-portfolio-owner";
const OTP_HOURLY_LIMIT = 5;
const OTP_DAILY_LIMIT = 20;
const EMAIL_PATTERN = /^[^@\s]{1,128}@[^@\s]{1,190}\.[^@\s]{2,63}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SCRYPT_OPTIONS = { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

interface OwnerConfiguration {
  username: string;
  passwordHash: { salt: Buffer; hash: Buffer };
  ownerEmail: string;
  authSecret: string;
  brevoApiKey: string;
  senderEmail: string;
  senderName: string;
}

function decodeBase64Url(value: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const result = Buffer.from(value, "base64url");
  return result.toString("base64url") === value ? result : null;
}

function parsePasswordHash(value: string | undefined) {
  if (!value) return null;
  const [scheme, encodedSalt, encodedHash, ...extra] = value.split("$");
  if (scheme !== "scrypt" || extra.length || !encodedSalt || !encodedHash) return null;
  const salt = decodeBase64Url(encodedSalt);
  const hash = decodeBase64Url(encodedHash);
  return salt && salt.length >= 16 && hash?.length === 32 ? { salt, hash } : null;
}

function configuration(environment: NodeJS.ProcessEnv): OwnerConfiguration | null {
  const passwordHash = parsePasswordHash(environment.OWNER_PASSWORD_HASH);
  if (
    !environment.OWNER_USERNAME?.trim()
    || environment.OWNER_USERNAME.length > 128
    || !passwordHash
    || !EMAIL_PATTERN.test(environment.OWNER_EMAIL ?? "")
    || !environment.OWNER_AUTH_SECRET
    || Buffer.byteLength(environment.OWNER_AUTH_SECRET, "utf8") < 32
    || !environment.BREVO_API_KEY?.trim()
    || !EMAIL_PATTERN.test(environment.BREVO_SENDER_EMAIL ?? "")
    || !environment.BREVO_SENDER_NAME?.trim()
    || environment.BREVO_SENDER_NAME.length > 80
  ) return null;
  return {
    username: environment.OWNER_USERNAME,
    passwordHash,
    ownerEmail: environment.OWNER_EMAIL!,
    authSecret: environment.OWNER_AUTH_SECRET,
    brevoApiKey: environment.BREVO_API_KEY,
    senderEmail: environment.BREVO_SENDER_EMAIL!,
    senderName: environment.BREVO_SENDER_NAME,
  };
}

export function acceptsOwnerOrigin(
  origin: string | null,
  environment: NodeJS.ProcessEnv = process.env,
): boolean {
  return Boolean(origin && allowedOrigins(environment).includes(origin));
}

function exactKeys(payload: Record<string, unknown>, expected: string[]): boolean {
  return Object.keys(payload).sort().join(",") === [...expected].sort().join(",");
}

function secureEqualText(actual: string, expected: string): boolean {
  const left = Buffer.from(actual, "utf8");
  const right = Buffer.from(expected, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

function tokenHash(token: string, secret: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  return createHmac("sha256", secret)
    .update("owner-session:v1\0", "utf8")
    .update(Buffer.from(token, "base64url"))
    .digest();
}

function cookieValue(headers: Headers): string {
  const cookie = headers.get("cookie") ?? "";
  for (const part of cookie.split(";")) {
    const [name, ...valueParts] = part.trim().split("=");
    if (name === COOKIE_NAME) return valueParts.join("=");
  }
  return "";
}

export function ownerSessionCookie(token: string, maxAge = 8 * 60 * 60): string {
  return `${COOKIE_NAME}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
}

function otpHash(challengeId: string, code: string, secret: string): Buffer {
  return createHmac("sha256", secret).update(`${challengeId}:${code}`, "utf8").digest();
}

async function passwordMatches(password: string, stored: OwnerConfiguration["passwordHash"]) {
  const derived = await new Promise<Buffer>((resolve, reject) => {
    scrypt(password, stored.salt, stored.hash.length, SCRYPT_OPTIONS, (error, key) => {
      if (error) reject(error);
      else resolve(Buffer.from(key));
    });
  });
  return timingSafeEqual(derived, stored.hash);
}

async function withTransaction<T>(
  operation: (transaction: sql.Transaction) => Promise<T>,
  poolProvider = getPool,
): Promise<T> {
  const transaction = new sql.Transaction(await poolProvider());
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const result = await operation(transaction);
    await transaction.commit();
    return result;
  } catch (error) {
    await transaction.rollback().catch(() => undefined);
    throw error;
  }
}

async function checkPassword(verify: () => Promise<boolean>, now: Date): Promise<boolean> {
  return withTransaction(async (transaction) => {
    const state = await new sql.Request(transaction).query(`
      SELECT FailedAttempts, LockedUntil
        FROM dbo.OwnerPasswordThrottle WITH (UPDLOCK, SERIALIZABLE)
       WHERE AccountId = 1;
    `);
    const row = state.recordset[0];
    if (!row || (row.LockedUntil && new Date(row.LockedUntil) > now)) return false;
    const valid = await verify();
    const failures = valid ? 0 : Math.min(Number(row.FailedAttempts) + 1, 5);
    const update = new sql.Request(transaction);
    update.input("failures", sql.TinyInt, failures);
    update.input("now", sql.DateTime2(0), now);
    await update.query(`
      UPDATE dbo.OwnerPasswordThrottle
         SET FailedAttempts = @failures,
             LockedUntil = CASE WHEN @failures >= 5 THEN DATEADD(minute, 15, @now) ELSE NULL END
       WHERE AccountId = 1;
    `);
    return valid;
  });
}

async function reserveOtp(transaction: sql.Transaction, now: Date): Promise<boolean> {
  const count = new sql.Request(transaction);
  count.input("now", sql.DateTime2(0), now);
  const result = await count.query(`
    SELECT
      SUM(CASE WHEN CreatedAt >= DATEADD(hour, -1, @now) THEN 1 ELSE 0 END) AS HourCount,
      COUNT_BIG(*) AS DayCount
      FROM dbo.OwnerSecurityEvent WITH (UPDLOCK, SERIALIZABLE)
     WHERE EventCode = 'otp_send' AND CreatedAt >= DATEADD(day, -1, @now);
  `);
  const counts = result.recordset[0] ?? {};
  if (Number(counts.HourCount ?? 0) >= OTP_HOURLY_LIMIT
    || Number(counts.DayCount ?? 0) >= OTP_DAILY_LIMIT) return false;
  const event = new sql.Request(transaction);
  event.input("now", sql.DateTime2(0), now);
  await event.query(`
    INSERT INTO dbo.OwnerSecurityEvent (EventCode, CreatedAt)
    VALUES ('otp_send', @now);
  `);
  return true;
}

async function createChallenge(challengeId: string, challengeHash: Buffer, now: Date) {
  const created = await withTransaction(async (transaction) => {
    if (!await reserveOtp(transaction, now)) return false;
    const insert = new sql.Request(transaction);
    insert.input("challengeId", sql.UniqueIdentifier, challengeId);
    insert.input("challengeHash", sql.Binary, challengeHash);
    insert.input("now", sql.DateTime2(0), now);
    await insert.query(`
      INSERT INTO dbo.OwnerMfaChallenge
        (ChallengeId, ChallengeHash, CreatedAt, ExpiresAt, LastSentAt, FailedAttempts)
      VALUES (@challengeId, @challengeHash, @now, DATEADD(minute, 5, @now), @now, 0);
    `);
    return true;
  });
  return created ? challengeId : null;
}

async function resendChallenge(
  previousId: string,
  challengeId: string,
  challengeHash: Buffer,
  now: Date,
) {
  return withTransaction(async (transaction) => {
    const lookup = new sql.Request(transaction);
    lookup.input("challengeId", sql.UniqueIdentifier, previousId);
    const result = await lookup.query(`
      SELECT LastSentAt, ExpiresAt, ConsumedAt, FailedAttempts
        FROM dbo.OwnerMfaChallenge WITH (UPDLOCK, SERIALIZABLE)
       WHERE ChallengeId = @challengeId;
    `);
    const previous = result.recordset[0];
    if (!previous || previous.ConsumedAt || previous.ExpiresAt <= now || Number(previous.FailedAttempts) >= 5) {
      return { allowed: false, retryAfter: 0, challengeId: null };
    }
    const retryAfter = Math.max(0, Math.ceil((new Date(previous.LastSentAt).getTime() + 60_000 - now.getTime()) / 1_000));
    if (retryAfter > 0) return { allowed: false, retryAfter, challengeId: null };
    if (!await reserveOtp(transaction, now)) return { allowed: false, retryAfter: 3_600, challengeId: null };
    const consume = new sql.Request(transaction);
    consume.input("challengeId", sql.UniqueIdentifier, previousId);
    consume.input("now", sql.DateTime2(0), now);
    await consume.query(`
      UPDATE dbo.OwnerMfaChallenge
         SET ConsumedAt = @now
       WHERE ChallengeId = @challengeId AND ConsumedAt IS NULL;
    `);
    const insert = new sql.Request(transaction);
    insert.input("challengeId", sql.UniqueIdentifier, challengeId);
    insert.input("challengeHash", sql.Binary, challengeHash);
    insert.input("now", sql.DateTime2(0), now);
    await insert.query(`
      INSERT INTO dbo.OwnerMfaChallenge
        (ChallengeId, ChallengeHash, CreatedAt, ExpiresAt, LastSentAt, FailedAttempts)
      VALUES (@challengeId, @challengeHash, @now, DATEADD(minute, 5, @now), @now, 0);
    `);
    return { allowed: true, retryAfter: 0, challengeId };
  });
}

async function sendOtp(config: OwnerConfiguration, code: string): Promise<boolean> {
  try {
    const response = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": config.brevoApiKey, "content-type": "application/json" },
      body: JSON.stringify({
        sender: { email: config.senderEmail, name: config.senderName },
        to: [{ email: config.ownerEmail }],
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

export async function loginOwner(payload: Record<string, unknown>, now = new Date()) {
  const config = configuration(process.env);
  if (!config) return { status: 503, body: { error: "Owner sign-in is not configured." } };
  if (!exactKeys(payload, ["action", "username", "password"])
    || typeof payload.username !== "string" || payload.username.length > 128
    || typeof payload.password !== "string" || !payload.password || payload.password.length > 256) {
    return { status: 400, body: { error: "Invalid sign-in credentials." } };
  }
  const valid = await checkPassword(async () => (
    secureEqualText(payload.username as string, config.username)
    && await passwordMatches(payload.password as string, config.passwordHash)
  ), now);
  if (!valid) return { status: 401, body: { error: "Sign-in failed." } };
  const code = String(randomInt(100_000, 1_000_000));
  const challengeId = randomUUID();
  const created = await createChallenge(
    challengeId,
    otpHash(challengeId, code, config.authSecret),
    now,
  );
  if (!created) return { status: 429, body: { error: "Sign-in code limit reached. Try again later." }, retryAfter: "3600" };
  if (!await sendOtp(config, code)) {
    return { status: 503, body: { error: "Sign-in code delivery is unavailable. Try again later." } };
  }
  return { status: 200, body: { challengeId, codeSent: true } };
}

export async function resendOwnerCode(payload: Record<string, unknown>, now = new Date()) {
  const config = configuration(process.env);
  if (!config || !exactKeys(payload, ["action", "challengeId"])
    || typeof payload.challengeId !== "string" || !UUID_PATTERN.test(payload.challengeId)) {
    return { status: config ? 400 : 503, body: { error: config ? "A valid challenge is required." : "Owner sign-in is not configured." } };
  }
  const code = String(randomInt(100_000, 1_000_000));
  const challengeId = randomUUID();
  const result = await resendChallenge(
    payload.challengeId,
    challengeId,
    otpHash(challengeId, code, config.authSecret),
    now,
  );
  if (!result.allowed || !result.challengeId) {
    return { status: 429, body: { error: "A new sign-in code is unavailable yet." }, retryAfter: String(result.retryAfter || 60) };
  }
  if (!await sendOtp(config, code)) {
    return { status: 503, body: { error: "Sign-in code delivery is unavailable. Try again later." } };
  }
  return { status: 200, body: { challengeId: result.challengeId, codeSent: true } };
}

export async function verifyOwnerCode(payload: Record<string, unknown>, now = new Date()) {
  const config = configuration(process.env);
  if (!config) return { status: 503, body: { error: "Owner sign-in is not configured." } };
  if (!exactKeys(payload, ["action", "challengeId", "code"])
    || typeof payload.challengeId !== "string" || !UUID_PATTERN.test(payload.challengeId)
    || typeof payload.code !== "string" || !/^\d{6}$/.test(payload.code)) {
    return { status: 400, body: { error: "A valid challenge and six-digit code are required." } };
  }
  const tokenBytes = randomBytes(32);
  const tokenString = tokenBytes.toString("base64url");
  const accepted = await withTransaction(async (transaction) => {
    const lookup = new sql.Request(transaction);
    lookup.input("challengeId", sql.UniqueIdentifier, payload.challengeId);
    const result = await lookup.query(`
      SELECT ChallengeHash, ExpiresAt, ConsumedAt, FailedAttempts
        FROM dbo.OwnerMfaChallenge WITH (UPDLOCK, SERIALIZABLE)
       WHERE ChallengeId = @challengeId;
    `);
    const challenge = result.recordset[0];
    if (!challenge || challenge.ConsumedAt || challenge.ExpiresAt <= now || Number(challenge.FailedAttempts) >= 5) return false;
    const candidate = otpHash(payload.challengeId as string, payload.code as string, config.authSecret);
    const stored = Buffer.from(challenge.ChallengeHash);
    if (stored.length !== candidate.length || !timingSafeEqual(stored, candidate)) {
      const failure = new sql.Request(transaction);
      failure.input("challengeId", sql.UniqueIdentifier, payload.challengeId);
      await failure.query(`
        UPDATE dbo.OwnerMfaChallenge
           SET FailedAttempts = FailedAttempts + 1
         WHERE ChallengeId = @challengeId;
      `);
      return false;
    }
    const consume = new sql.Request(transaction);
    consume.input("challengeId", sql.UniqueIdentifier, payload.challengeId);
    consume.input("now", sql.DateTime2(0), now);
    const consumed = await consume.query(`
      UPDATE dbo.OwnerMfaChallenge SET ConsumedAt = @now
       WHERE ChallengeId = @challengeId
         AND ConsumedAt IS NULL AND FailedAttempts < 5 AND ExpiresAt > @now;
      SELECT @@ROWCOUNT AS affected;
    `);
    if (consumed.recordset[0]?.affected !== 1) return false;
    const session = new sql.Request(transaction);
    session.input("tokenHash", sql.Binary, tokenHash(tokenString, config.authSecret));
    session.input("now", sql.DateTime2(0), now);
    await session.query(`
      INSERT INTO dbo.OwnerSession (TokenHash, CreatedAt, LastSeenAt, AbsoluteExpiresAt)
      VALUES (@tokenHash, @now, @now, DATEADD(hour, 8, @now));
    `);
    return true;
  });
  if (!accepted) return { status: 401, body: { error: "Sign-in code is invalid or expired." } };
  return {
    status: 200,
    body: { authenticated: true },
    cookie: ownerSessionCookie(tokenString),
  };
}

export async function validateOwnerSession(headers: Headers, now = new Date()): Promise<boolean> {
  const secret = process.env.OWNER_AUTH_SECRET;
  if (!secret || Buffer.byteLength(secret, "utf8") < 32) return false;
  const hash = tokenHash(cookieValue(headers), secret);
  if (!hash) return false;
  const pool = await getPool();
  const request = pool.request();
  request.input("tokenHash", sql.Binary, hash);
  request.input("now", sql.DateTime2(0), now);
  const result = await request.query(`
    UPDATE dbo.OwnerSession
       SET LastSeenAt = @now
     WHERE TokenHash = @tokenHash
       AND RevokedAt IS NULL
       AND AbsoluteExpiresAt > @now
       AND LastSeenAt > DATEADD(minute, -15, @now);
    SELECT @@ROWCOUNT AS affected;
  `);
  return result.recordset[0]?.affected === 1;
}

export async function revokeOwnerSession(headers: Headers, now = new Date()): Promise<boolean | null> {
  const secret = process.env.OWNER_AUTH_SECRET;
  if (!secret || Buffer.byteLength(secret, "utf8") < 32) return null;
  const hash = tokenHash(cookieValue(headers), secret);
  if (!hash) return false;
  const pool = await getPool();
  const request = pool.request();
  request.input("tokenHash", sql.Binary, hash);
  request.input("now", sql.DateTime2(0), now);
  const result = await request.query(`
    UPDATE dbo.OwnerSession SET RevokedAt = @now
     WHERE TokenHash = @tokenHash AND RevokedAt IS NULL;
  `);
  return result.rowsAffected[0] === 1;
}
