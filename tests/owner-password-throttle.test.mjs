// Tests for the owner password throttle mechanism, ensuring independent SQL store instances share the account lock and recover after expiry
import assert from "node:assert/strict";
import { test } from "node:test";
import { scryptSync } from "node:crypto";
import { createOwnerStore } from "../src/server/owner-store.mjs";
import { handleOwnerAuth } from "../src/server/owner-auth.mjs";

test("independent SQL store instances share the account lock and recover after expiry", async () => {
  const state = { FailedAttempts: 0, LockedUntil: null };
  class Request {
    constructor() { this.values = {}; }
    input(name, type, value) { this.values[name] = value; return this; }
    async query(statement) {
      if (statement.includes("SELECT FailedAttempts")) return { recordset: [{ ...state }] };
      if (statement.includes("UPDATE dbo.OwnerPasswordThrottle")) {
        state.FailedAttempts = this.values.failures;
        state.LockedUntil = state.FailedAttempts === 5
          ? new Date(this.values.now.getTime() + 15 * 60_000) : null;
      }
      return { recordset: [] };
    }
  }
  class Transaction {
    async begin() {}
    async commit() {}
    async rollback() {}
  }
  const driver = { Request, Transaction, Int: "int", DateTime2: () => "datetime2",
    ISOLATION_LEVEL: { SERIALIZABLE: "serializable" } };
  const first = createOwnerStore({ driver, getPool: async () => ({}) });
  const second = createOwnerStore({ driver, getPool: async () => ({}) });
  const now = new Date("2026-12-01T10:00:00Z");
  for (let i = 0; i < 5; i += 1) {
    assert.equal(await (i % 2 ? first : second).checkPassword(async () => false, now), false);
  }
  assert.equal(state.FailedAttempts, 5);
  assert.equal(await first.checkPassword(async () => assert.fail("locked"), now), false);
  assert.equal(await second.checkPassword(async () => true, new Date(now.getTime() + 15 * 60_000)), true);
  assert.equal(state.FailedAttempts, 0);

  const salt = Buffer.from("0123456789abcdef");
  const hash = scryptSync("correct-password", salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const env = {
    OWNER_USERNAME: "owner",
    OWNER_PASSWORD_HASH: `scrypt$${salt.toString("base64url")}$${hash.toString("base64url")}`,
    OWNER_EMAIL: "owner@example.test",
    OWNER_AUTH_SECRET: "synthetic-secret-at-least-32-bytes-long",
    BREVO_API_KEY: "synthetic",
    BREVO_SENDER_EMAIL: "sender@example.test",
    BREVO_SENDER_NAME: "Test",
  };
  const login = (value) => new globalThis.Request("https://portfolio.test/auth", {
    method: "POST",
    headers: { origin: "https://portfolio.test", "content-type": "application/json" },
    body: JSON.stringify({ action: "login", username: "owner", password: value }),
  });
  const later = new Date(now.getTime() + 16 * 60_000);
  for (let i = 0; i < 5; i += 1) {
    const response = await handleOwnerAuth(login("wrong-password"), { ip: `independent-${i}` }, {
      env, store: i % 2 ? first : second, now: () => later,
      fetchImpl: async () => assert.fail("Invalid login must not send OTP"),
    });
    assert.equal(response.status, 401);
  }
  const blocked = await handleOwnerAuth(login("correct-password"), { ip: "independent-valid" }, {
    env, store: first, now: () => later,
    fetchImpl: async () => assert.fail("Locked login must not send OTP"),
  });
  assert.equal(blocked.status, 401);
});
