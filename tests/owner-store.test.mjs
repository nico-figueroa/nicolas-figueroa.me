import assert from "node:assert/strict";
import { test } from "node:test";
import { createOwnerStore } from "../src/server/owner-store.mjs";

function fakeSql({
  otpCounts = { HourCount: 0, DayCount: 0 },
  challenge = null,
  change = null,
  revokeResult = { rowsAffected: [0] },
} = {}) {
  const statements = [];
  const transactions = [];
  class Request {
    constructor(transaction = null) {
      this.transaction = transaction;
      this.parameters = {};
    }

    input(name, type, value) {
      this.parameters[name] = { type, value };
      return this;
    }

    async query(statement) {
      statements.push({ statement, parameters: this.parameters });
      if (/SET RevokedAt = @now/.test(statement)) {
        return typeof revokeResult === "function" ? revokeResult() : revokeResult;
      }
      if (/SELECT\s+SUM\(CASE WHEN CreatedAt/.test(statement)) {
        return { recordset: [otpCounts] };
      }
      if (/SELECT LastSentAt, ExpiresAt, ConsumedAt, FailedAttempts/.test(statement)) {
        return { recordset: challenge ? [challenge] : [] };
      }
      if (/SELECT ChallengeHash, ExpiresAt, ConsumedAt, FailedAttempts/.test(statement)) {
        return { recordset: challenge ? [challenge] : [] };
      }
      if (/SELECT TOP \(1\) NewValue/.test(statement)) {
        return { recordset: change ? [change] : [] };
      }
      if (/SELECT TOP \(1\) SettingKey, PreviousValue, NewValue, ChangeKind/.test(statement)) {
        return { recordset: change ? [change] : [] };
      }
      return { recordset: [] };
    }
  }
  class Transaction {
    constructor(pool) {
      this.pool = pool;
      this.state = "new";
      transactions.push(this);
    }

    async begin(level) {
      this.level = level;
      this.state = "open";
    }

    async commit() {
      this.state = "committed";
    }

    async rollback() {
      this.state = "rolled-back";
    }
  }
  const driver = {
    Request,
    Transaction,
    ISOLATION_LEVEL: { SERIALIZABLE: "serializable" },
    UniqueIdentifier: "uniqueidentifier",
    Binary: (length) => `binary(${length})`,
    DateTime2: (precision) => `datetime2(${precision})`,
    VarChar: (length) => `varchar(${length})`,
  };
  const pool = { request: () => new Request() };
  return {
    statements,
    transactions,
    store: createOwnerStore({ driver, getPool: async () => pool }),
  };
}

test("owner challenge sends are limited and challenge data is hash-only", async () => {
  const now = new Date("2026-12-01T10:00:00.000Z");
  const allowed = fakeSql();
  const challenge = {
    challengeId: "9c2c2e31-5ee4-4f3c-a010-fb60755bc321",
    challengeHash: Buffer.alloc(32, 7),
    now,
  };
  assert.equal(await allowed.store.createChallenge(challenge), true);
  assert.equal(allowed.transactions[0].level, "serializable");
  assert.equal(allowed.transactions[0].state, "committed");
  assert.equal(allowed.statements.length, 3);
  assert.deepEqual(allowed.statements[2].parameters.challengeHash.value, challenge.challengeHash);
  assert.match(allowed.statements[2].statement, /DATEADD\(minute, 5, @now\)/);
  assert.doesNotMatch(allowed.statements[2].statement, /password|email|prompt|answer/i);

  const limited = fakeSql({ otpCounts: { HourCount: 5, DayCount: 5 } });
  assert.equal(await limited.store.createChallenge(challenge), false);
  assert.equal(limited.statements.length, 1);
  assert.equal(limited.transactions[0].state, "committed");
});

test("OTP resend observes challenge expiry, attempt limits, cooldown, and daily quotas", async () => {
  const now = new Date("2026-12-01T10:00:30.000Z");
  const previousChallenge = {
    LastSentAt: new Date("2026-12-01T10:00:00.000Z"),
    ExpiresAt: new Date("2026-12-01T10:05:00.000Z"),
    ConsumedAt: null,
    FailedAttempts: 0,
  };
  const cooldown = fakeSql({ challenge: previousChallenge });
  assert.deepEqual(await cooldown.store.resendChallenge({
    previousChallengeId: "9c2c2e31-5ee4-4f3c-a010-fb60755bc321",
    challengeId: "ae8a282d-0c55-48a5-b44d-1e6344852213",
    challengeHash: Buffer.alloc(32, 3),
    now,
  }), { allowed: false, retryAfter: 30 });
  assert.equal(cooldown.statements.length, 1);

  const elapsedCooldown = fakeSql({
    challenge: { ...previousChallenge, LastSentAt: new Date("2026-12-01T10:00:30.000Z") },
  });
  const afterCooldown = new Date("2026-12-01T10:02:00.000Z");
  assert.deepEqual(await elapsedCooldown.store.resendChallenge({
    previousChallengeId: "9c2c2e31-5ee4-4f3c-a010-fb60755bc321",
    challengeId: "ae8a282d-0c55-48a5-b44d-1e6344852213",
    challengeHash: Buffer.alloc(32, 3),
    now: afterCooldown,
  }), { allowed: true, retryAfter: 0 });
  assert.ok(elapsedCooldown.statements.some(({ statement }) => /SET ConsumedAt = @now/.test(statement)));
});

test("SQL-writer residual: forged challenge metadata and reset send counters authorize a resend", async () => {
  const now = new Date("2026-12-01T10:02:00.000Z");
  // Model attacker-written SQL rows, not a legitimate password-authenticated
  // challenge. Resend currently trusts this metadata and mutable send counts.
  const fake = fakeSql({
    otpCounts: { HourCount: 0, DayCount: 0 },
    challenge: {
      LastSentAt: new Date("2026-12-01T10:00:00.000Z"),
      ExpiresAt: new Date("2026-12-01T10:05:00.000Z"),
      ConsumedAt: null,
      FailedAttempts: 0,
    },
  });
  assert.deepEqual(await fake.store.resendChallenge({
    previousChallengeId: "9c2c2e31-5ee4-4f3c-a010-fb60755bc321",
    challengeId: "ae8a282d-0c55-48a5-b44d-1e6344852213",
    challengeHash: Buffer.alloc(32, 3), // supplied by the application on resend
    now,
  }), { allowed: true, retryAfter: 0 });
  assert.ok(fake.statements.some(({ statement }) => /INSERT INTO dbo.OwnerMfaChallenge/.test(statement)));
  assert.doesNotMatch(fake.statements[0].statement, /ChallengeHash|OwnerPasswordThrottle/);
});

test("SQL-writer residual: resetting OTP attempt state permits further guesses but does not bypass HMAC comparison", async () => {
  const now = new Date("2026-12-01T10:02:00.000Z");
  const fake = fakeSql({
    challenge: {
      ChallengeHash: Buffer.alloc(32, 9),
      ExpiresAt: new Date("2026-12-01T10:05:00.000Z"),
      ConsumedAt: null,
      FailedAttempts: 0,
    },
  });
  // The fake returns zero on every read, modeling repeated SQL counter resets.
  for (let attempt = 0; attempt < 6; attempt += 1) {
    assert.deepEqual(await fake.store.verifyChallengeAndCreateSession({
      challengeId: "9c2c2e31-5ee4-4f3c-a010-fb60755bc321",
      challengeHash: Buffer.alloc(32, 1),
      tokenHash: Buffer.alloc(32, 4),
      now,
    }), { accepted: false, attemptsRemaining: 4 });
  }
  assert.equal(fake.transactions.length, 6);
  assert.ok(fake.transactions.every((transaction) => transaction.state === "committed"));
  assert.ok(!fake.statements.some(({ statement }) => /INSERT INTO dbo.OwnerSession/.test(statement)));
});

test("MFA verification atomically consumes a challenge and stores only a session hash", async () => {
  const challengeHash = Buffer.alloc(32, 9);
  const now = new Date("2026-12-01T10:02:00.000Z");
  const fake = fakeSql({
    challenge: {
      ChallengeHash: challengeHash,
      ExpiresAt: new Date("2026-12-01T10:05:00.000Z"),
      ConsumedAt: null,
      FailedAttempts: 0,
    },
  });
  const verified = await fake.store.verifyChallengeAndCreateSession({
    challengeId: "9c2c2e31-5ee4-4f3c-a010-fb60755bc321",
    challengeHash,
    tokenHash: Buffer.alloc(32, 4),
    now,
  });
  assert.deepEqual(verified, { accepted: true, attemptsRemaining: 5 });
  assert.equal(fake.transactions[0].state, "committed");
  assert.ok(fake.statements.some(({ statement }) => /SET ConsumedAt = @now/.test(statement)));
  const sessionInsert = fake.statements.find(({ statement }) => /INSERT INTO dbo\.OwnerSession/.test(statement));
  assert.equal(sessionInsert.parameters.tokenHash.value.length, 32);
  assert.match(sessionInsert.statement, /DATEADD\(hour, 8, @now\)/);
  assert.doesNotMatch(sessionInsert.statement, /password|email|prompt|answer/i);
});

test("wrong and exhausted OTP attempts never create sessions", async () => {
  const challenge = {
    ChallengeHash: Buffer.alloc(32, 9),
    ExpiresAt: new Date("2026-12-01T10:05:00.000Z"),
    ConsumedAt: null,
    FailedAttempts: 0,
  };
  const wrong = fakeSql({ challenge });
  assert.deepEqual(await wrong.store.verifyChallengeAndCreateSession({
    challengeId: "9c2c2e31-5ee4-4f3c-a010-fb60755bc321",
    challengeHash: Buffer.alloc(32, 1),
    tokenHash: Buffer.alloc(32, 4),
    now: new Date("2026-12-01T10:02:00.000Z"),
  }), { accepted: false, attemptsRemaining: 4 });
  assert.ok(wrong.statements.some(({ statement }) => /FailedAttempts = FailedAttempts \+ 1/.test(statement)));
  assert.equal(wrong.statements.some(({ statement }) => /INSERT INTO dbo\.OwnerSession/.test(statement)), false);

  const locked = fakeSql({
    challenge: { ...challenge, FailedAttempts: 5 },
  });
  assert.deepEqual(await locked.store.verifyChallengeAndCreateSession({
    challengeId: "9c2c2e31-5ee4-4f3c-a010-fb60755bc321",
    challengeHash: challenge.ChallengeHash,
    tokenHash: Buffer.alloc(32, 4),
    now: new Date("2026-12-01T10:02:00.000Z"),
  }), { accepted: false, attemptsRemaining: 0 });
  assert.equal(locked.statements.length, 1);
});

test("owner session validation enforces idle and absolute expiry in SQL", async () => {
  const fake = fakeSql();
  await fake.store.validateSession(Buffer.alloc(32, 2), new Date("2026-12-01T10:00:00.000Z"));
  const statement = fake.statements[0].statement;
  assert.match(statement, /LastSeenAt > DATEADD\(minute, -15, @now\)/);
  assert.match(statement, /AbsoluteExpiresAt > @now/);
  assert.match(statement, /RevokedAt IS NULL/);
});

test("revocation confirms only an exact one-row affected result, never zero or unknown", async () => {
  const hash = Buffer.alloc(32, 2);
  const now = new Date("2026-12-01T10:00:00.000Z");
  for (const result of [
    { rowsAffected: [1] }, { rowsAffected: [0] }, undefined, null, {},
    { rowsAffected: [] }, { rowsAffected: [2] }, { rowsAffected: ["1"] },
    { rowsAffected: [1, 0] }, { rowsAffected: [0, 1] },
    { recordset: [{ Updated: 1 }] },
  ]) {
    const fake = fakeSql({ revokeResult: () => result });
    assert.equal(await fake.store.revokeSession(hash, now),
      Array.isArray(result?.rowsAffected) && result.rowsAffected.length === 1 && result.rowsAffected[0] === 1);
    assert.equal(fake.statements.length, 1);
    assert.deepEqual(fake.statements[0].parameters.tokenHash.value, hash);
    assert.equal(fake.statements[0].parameters.now.value, now);
    assert.match(fake.statements[0].statement, /WHERE TokenHash = @tokenHash\s+AND RevokedAt IS NULL/);
  }
});

test("already-revoked and racing revocations are conservatively unconfirmed; store errors propagate", async () => {
  let revoked = false;
  const fake = fakeSql({
    revokeResult: () => {
      const affected = revoked ? 0 : 1;
      revoked = true;
      return { rowsAffected: [affected] };
    },
  });
  const hash = Buffer.alloc(32, 2);
  assert.deepEqual(await Promise.all([
    fake.store.revokeSession(hash), fake.store.revokeSession(hash),
  ]), [true, false]);
  assert.equal(await fake.store.revokeSession(hash), false);
  const unavailable = fakeSql({ revokeResult: () => { throw new Error("store unavailable"); } });
  await assert.rejects(unavailable.store.revokeSession(hash), /store unavailable/);
});

test("adaptation controls are audited in serializable transactions and revert only a promotion", async () => {
  const implicitDisabled = fakeSql();
  assert.equal(await implicitDisabled.store.disableAdaptation("fit"), false);
  assert.equal(implicitDisabled.statements.length, 1);
  const disabled = fakeSql({ change: { NewValue: "enabled" } });
  assert.equal(await disabled.store.disableAdaptation("fit"), true);
  assert.match(disabled.statements.at(-1).statement, /'disable', 'adaptation_enabled', 'enabled', 'disabled'/);
  assert.equal(disabled.transactions[0].state, "committed");

  const noPromotion = fakeSql({
    change: { SettingKey: "fit_evidence_limit", PreviousValue: "173", NewValue: "128", ChangeKind: "revert" },
  });
  assert.equal(await noPromotion.store.revertLatestPromotion("fit"), false);
  assert.equal(noPromotion.statements.length, 1);

  const promotion = fakeSql({
    change: { SettingKey: "fit_evidence_limit", PreviousValue: "173", NewValue: "128", ChangeKind: "promote" },
  });
  assert.equal(await promotion.store.revertLatestPromotion("fit"), true);
  const revert = promotion.statements.at(-1);
  assert.match(revert.statement, /'revert'/);
  assert.equal(revert.parameters.previousValue.value, "128");
  assert.equal(revert.parameters.newValue.value, "173");
});
