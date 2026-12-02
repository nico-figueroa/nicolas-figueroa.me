import { timingSafeEqual } from "node:crypto";
import { getInteractionDashboardData } from "./interactions-store.mjs";
import { getSqlPool, sql } from "./sql.mjs";
import { createGuideAdaptationStore } from "./guide-adaptation.mjs";

const SECURITY_CODES = new Set([
  "owner_login_failure",
  "otp_send",
  "otp_verify_failure",
  "owner_session_revoked",
  "behavior_change",
]);
const OTP_HOURLY_LIMIT = 5;
const OTP_DAILY_LIMIT = 20;
const ADAPTATION_MODULES = new Set(["guide", "fit"]);

export function createOwnerStore({
  getPool = getSqlPool,
  driver = sql,
  getDashboardData = getInteractionDashboardData,
} = {}) {
  const guideAdaptation = createGuideAdaptationStore({ getPool, driver });
  async function withTransaction(operation) {
    const pool = await getPool();
    const transaction = new driver.Transaction(pool);
    await transaction.begin(driver.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const result = await operation(transaction);
      await transaction.commit();
      return result;
    } catch (error) {
      await transaction.rollback().catch(() => {});
      throw error;
    }
  }

  async function reserveOtpSend(transaction, now) {
    const count = new driver.Request(transaction);
    count.input("now", driver.DateTime2(0), now);
    const result = await count.query(`
      SELECT
        SUM(CASE WHEN CreatedAt >= DATEADD(hour, -1, @now) THEN 1 ELSE 0 END) AS HourCount,
        COUNT_BIG(*) AS DayCount
        FROM dbo.OwnerSecurityEvent WITH (UPDLOCK, SERIALIZABLE)
       WHERE EventCode = 'otp_send'
         AND CreatedAt >= DATEADD(day, -1, @now);
    `);
    const counts = result.recordset[0] || {};
    if (
      Number(counts.HourCount || 0) >= OTP_HOURLY_LIMIT
      || Number(counts.DayCount || 0) >= OTP_DAILY_LIMIT
    ) {
      return false;
    }
    const event = new driver.Request(transaction);
    event.input("now", driver.DateTime2(0), now);
    await event.query(`
      INSERT INTO dbo.OwnerSecurityEvent (EventCode, CreatedAt)
      VALUES ('otp_send', @now);
    `);
    return true;
  }

  async function insertChallenge(transaction, { challengeId, challengeHash, now }) {
    const request = new driver.Request(transaction);
    request.input("challengeId", driver.UniqueIdentifier, challengeId);
    request.input("challengeHash", driver.Binary(32), challengeHash);
    request.input("now", driver.DateTime2(0), now);
    await request.query(`
      INSERT INTO dbo.OwnerMfaChallenge
        (ChallengeId, ChallengeHash, CreatedAt, ExpiresAt, LastSentAt, FailedAttempts)
      VALUES
        (@challengeId, @challengeHash, @now, DATEADD(minute, 5, @now), @now, 0);
    `);
  }

  async function createChallenge(challenge) {
    return withTransaction(async (transaction) => {
      if (!await reserveOtpSend(transaction, challenge.now)) return false;
      await insertChallenge(transaction, challenge);
      return true;
    });
  }

  // The account row remains locked through verification, so concurrent
  // instances cannot race past the shared failure limit.
  async function checkPassword(verify, now = new Date()) {
    return withTransaction(async (transaction) => {
      const lookup = new driver.Request(transaction);
      const result = await lookup.query(`
        SELECT FailedAttempts, LockedUntil
          FROM dbo.OwnerPasswordThrottle WITH (UPDLOCK, HOLDLOCK)
         WHERE AccountId = 1;
      `);
      const state = result.recordset[0];
      if (!state) throw new Error("Owner throttle is unavailable.");
      if (state.LockedUntil && state.LockedUntil > now) return false;
      const valid = await verify();
      const failures = state.LockedUntil ? 0 : Number(state.FailedAttempts);
      if (!Number.isInteger(failures) || failures < 0 || failures >= 5) {
        throw new Error("Owner throttle state is invalid.");
      }
      const update = new driver.Request(transaction);
      update.input("failures", driver.Int, valid ? 0 : Math.min(failures + 1, 5));
      update.input("now", driver.DateTime2(0), now);
      await update.query(`
        UPDATE dbo.OwnerPasswordThrottle
           SET FailedAttempts = @failures,
               LockedUntil = CASE WHEN @failures >= 5 THEN DATEADD(minute, 15, @now) ELSE NULL END
         WHERE AccountId = 1;
      `);
      return valid;
    });
  }

  async function resendChallenge({ previousChallengeId, challengeId, challengeHash, now }) {
    return withTransaction(async (transaction) => {
      const lookup = new driver.Request(transaction);
      lookup.input("challengeId", driver.UniqueIdentifier, previousChallengeId);
      lookup.input("now", driver.DateTime2(0), now);
      const result = await lookup.query(`
        SELECT LastSentAt, ExpiresAt, ConsumedAt, FailedAttempts
          FROM dbo.OwnerMfaChallenge WITH (UPDLOCK, SERIALIZABLE)
         WHERE ChallengeId = @challengeId;
      `);
      const previous = result.recordset[0];
      if (
        !previous
        || previous.ConsumedAt
        || previous.ExpiresAt <= now
        || previous.FailedAttempts >= 5
      ) {
        return { allowed: false, retryAfter: 0 };
      }
      const retryAfter = Math.max(
        0,
        Math.ceil((previous.LastSentAt.getTime() + 60_000 - now.getTime()) / 1_000),
      );
      if (retryAfter > 0) return { allowed: false, retryAfter };
      if (!await reserveOtpSend(transaction, now)) return { allowed: false, retryAfter: 3_600 };

      const consume = new driver.Request(transaction);
      consume.input("challengeId", driver.UniqueIdentifier, previousChallengeId);
      consume.input("now", driver.DateTime2(0), now);
      await consume.query(`
        UPDATE dbo.OwnerMfaChallenge
           SET ConsumedAt = @now
         WHERE ChallengeId = @challengeId
           AND ConsumedAt IS NULL;
      `);
      await insertChallenge(transaction, { challengeId, challengeHash, now });
      return { allowed: true, retryAfter: 0 };
    });
  }

  async function verifyChallengeAndCreateSession({
    challengeId,
    challengeHash,
    tokenHash,
    now,
  }) {
    return withTransaction(async (transaction) => {
      const lookup = new driver.Request(transaction);
      lookup.input("challengeId", driver.UniqueIdentifier, challengeId);
      lookup.input("now", driver.DateTime2(0), now);
      const result = await lookup.query(`
        SELECT ChallengeHash, ExpiresAt, ConsumedAt, FailedAttempts
          FROM dbo.OwnerMfaChallenge WITH (UPDLOCK, SERIALIZABLE)
         WHERE ChallengeId = @challengeId;
      `);
      const challenge = result.recordset[0];
      if (
        !challenge
        || challenge.ConsumedAt
        || challenge.ExpiresAt <= now
        || challenge.FailedAttempts >= 5
      ) {
        return { accepted: false, attemptsRemaining: 0 };
      }

      const storedHash = Buffer.from(challenge.ChallengeHash);
      const candidateHash = Buffer.from(challengeHash);
      const matches = storedHash.length === candidateHash.length
        && timingSafeEqual(storedHash, candidateHash);
      if (!matches) {
        const failed = new driver.Request(transaction);
        failed.input("challengeId", driver.UniqueIdentifier, challengeId);
        await failed.query(`
          UPDATE dbo.OwnerMfaChallenge
             SET FailedAttempts = FailedAttempts + 1
           WHERE ChallengeId = @challengeId
             AND FailedAttempts < 5
             AND ConsumedAt IS NULL;
        `);
        const remaining = Math.max(0, 4 - Number(challenge.FailedAttempts || 0));
        return { accepted: false, attemptsRemaining: remaining };
      }

      const consume = new driver.Request(transaction);
      consume.input("challengeId", driver.UniqueIdentifier, challengeId);
      consume.input("now", driver.DateTime2(0), now);
      await consume.query(`
        UPDATE dbo.OwnerMfaChallenge
           SET ConsumedAt = @now
         WHERE ChallengeId = @challengeId
           AND ConsumedAt IS NULL;
      `);
      const session = new driver.Request(transaction);
      session.input("tokenHash", driver.Binary(32), tokenHash);
      session.input("now", driver.DateTime2(0), now);
      await session.query(`
        INSERT INTO dbo.OwnerSession (TokenHash, CreatedAt, LastSeenAt, AbsoluteExpiresAt)
        VALUES (@tokenHash, @now, @now, DATEADD(hour, 8, @now));
      `);
      return { accepted: true, attemptsRemaining: 5 };
    });
  }

  async function validateSession(tokenHash, now = new Date()) {
    const pool = await getPool();
    const request = pool.request();
    request.input("tokenHash", driver.Binary(32), tokenHash);
    request.input("now", driver.DateTime2(0), now);
    const result = await request.query(`
      UPDATE dbo.OwnerSession WITH (UPDLOCK, ROWLOCK)
         SET LastSeenAt = @now
       WHERE TokenHash = @tokenHash
         AND RevokedAt IS NULL
         AND LastSeenAt > DATEADD(minute, -15, @now)
         AND AbsoluteExpiresAt > @now;
      SELECT @@ROWCOUNT AS Updated;
    `);
    return Number(result.recordset?.[0]?.Updated || 0) === 1;
  }

  async function revokeSession(tokenHash, now = new Date()) {
    const pool = await getPool();
    const request = pool.request();
    request.input("tokenHash", driver.Binary(32), tokenHash);
    request.input("now", driver.DateTime2(0), now);
    const result = await request.query(`
      UPDATE dbo.OwnerSession
         SET RevokedAt = @now
       WHERE TokenHash = @tokenHash
         AND RevokedAt IS NULL;
    `);
    // Only this single UPDATE's exact one-row result confirms revocation.
    // Zero includes missing/wrong-key and already-revoked rows; do not infer
    // their state with a separate lookup that could race another request.
    return Array.isArray(result?.rowsAffected)
      && result.rowsAffected.length === 1
      && result.rowsAffected[0] === 1;
  }

  async function recordSecurityEvent(code, now = new Date()) {
    if (!SECURITY_CODES.has(code)) throw new TypeError("Unsupported security event.");
    const pool = await getPool();
    const request = pool.request();
    request.input("eventCode", driver.VarChar(32), code);
    request.input("now", driver.DateTime2(0), now);
    await request.query(`
      INSERT INTO dbo.OwnerSecurityEvent (EventCode, CreatedAt)
      VALUES (@eventCode, @now);
    `);
  }

  async function disableAdaptation(module, now = new Date()) {
    if (!ADAPTATION_MODULES.has(module)) throw new TypeError("Unsupported adaptation module.");
    if (module === "guide") return guideAdaptation.disable(now);
    return withTransaction(async (transaction) => {
      const lookup = new driver.Request(transaction);
      lookup.input("module", driver.VarChar(8), module);
      const result = await lookup.query(`
        SELECT TOP (1) NewValue
          FROM dbo.BehaviorChange WITH (UPDLOCK, SERIALIZABLE)
         WHERE Module = @module
           AND SettingKey = 'adaptation_enabled'
         ORDER BY ChangedAt DESC, ChangeId DESC;
      `);
      if ((result.recordset[0]?.NewValue || "disabled") !== "enabled") return false;
      const insert = new driver.Request(transaction);
      insert.input("module", driver.VarChar(8), module);
      insert.input("now", driver.DateTime2(0), now);
      await insert.query(`
        INSERT INTO dbo.BehaviorChange
          (Module, ChangeKind, SettingKey, PreviousValue, NewValue, ChangedAt)
        VALUES (@module, 'disable', 'adaptation_enabled', 'enabled', 'disabled', @now);
      `);
      return true;
    });
  }

  async function revertLatestPromotion(module, now = new Date()) {
    if (!ADAPTATION_MODULES.has(module)) throw new TypeError("Unsupported adaptation module.");
    if (module === "guide") return guideAdaptation.revert(now);
    return withTransaction(async (transaction) => {
      const lookup = new driver.Request(transaction);
      lookup.input("module", driver.VarChar(8), module);
      const result = await lookup.query(`
        SELECT TOP (1) SettingKey, PreviousValue, NewValue, ChangeKind
          FROM dbo.BehaviorChange WITH (UPDLOCK, SERIALIZABLE)
         WHERE Module = @module
           AND SettingKey <> 'adaptation_enabled'
         ORDER BY ChangedAt DESC, ChangeId DESC;
      `);
      const promotion = result.recordset[0];
      if (!promotion || promotion.ChangeKind !== "promote") return false;
      const insert = new driver.Request(transaction);
      insert.input("module", driver.VarChar(8), module);
      insert.input("settingKey", driver.VarChar(48), promotion.SettingKey);
      insert.input("previousValue", driver.VarChar(48), promotion.NewValue);
      insert.input("newValue", driver.VarChar(48), promotion.PreviousValue);
      insert.input("now", driver.DateTime2(0), now);
      await insert.query(`
        INSERT INTO dbo.BehaviorChange
          (Module, ChangeKind, SettingKey, PreviousValue, NewValue, ChangedAt)
        VALUES (@module, 'revert', @settingKey, @previousValue, @newValue, @now);
      `);
      return true;
    });
  }

  return {
    createChallenge,
    checkPassword,
    resendChallenge,
    verifyChallengeAndCreateSession,
    validateSession,
    revokeSession,
    recordSecurityEvent,
    enableAdaptation: (module, generation, now) => module === "guide"
      ? guideAdaptation.enable(generation, now) : Promise.resolve(false),
    disableAdaptation,
    revertLatestPromotion,
    getDashboardData: async (options) => {
      const data = await getDashboardData(options);
      if (options?.exportAll) return data;
      try {
        return { ...data, guideEvaluation: await guideAdaptation.evaluation() };
      } catch {
        return { ...data, guideEvaluation: null };
      }
    },
    approveGuideCandidate: guideAdaptation.approve,
  };
}

const ownerStore = createOwnerStore();

export const createOwnerChallenge = ownerStore.createChallenge;
export const checkOwnerPassword = ownerStore.checkPassword;
export const resendOwnerChallenge = ownerStore.resendChallenge;
export const verifyOwnerChallengeAndCreateSession =
  ownerStore.verifyChallengeAndCreateSession;
export const validateOwnerSession = ownerStore.validateSession;
export const revokeOwnerSession = ownerStore.revokeSession;
export const recordOwnerSecurityEvent = ownerStore.recordSecurityEvent;
export const disableOwnerAdaptation = ownerStore.disableAdaptation;
export const enableOwnerAdaptation = ownerStore.enableAdaptation;
export const approveOwnerGuideCandidate = ownerStore.approveGuideCandidate;
export const revertOwnerPromotion = ownerStore.revertLatestPromotion;
export const getOwnerDashboardData = ownerStore.getDashboardData;
