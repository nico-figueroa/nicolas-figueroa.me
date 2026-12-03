import assert from "node:assert/strict";
import { test } from "node:test";
import { getOwnerIdentity, OWNER_ROLE } from "../src/server/owner-identity.mjs";

test("Netlify Identity distinguishes signed-out and non-owner users", async () => {
  assert.deepEqual(await getOwnerIdentity(async () => null), {
    authenticated: false,
    user: null,
  });
  const member = { id: "member", roles: ["member"] };
  assert.deepEqual(await getOwnerIdentity(async () => member), {
    authenticated: true,
    user: null,
  });
});

test("the owner role is required and the resolved Identity user is preserved", async () => {
  const owner = { id: "owner-user", email: "owner@example.test", roles: [OWNER_ROLE] };
  assert.equal(OWNER_ROLE, "owner");
  assert.deepEqual(await getOwnerIdentity(async () => owner), {
    authenticated: true,
    user: owner,
  });
  await assert.rejects(() => getOwnerIdentity(async () => {
    throw new Error("identity unavailable");
  }), /identity unavailable/);
});

test("a configured owner email can authorize an existing account without an owner role claim", async () => {
  const user = { id: "owner-user", email: "Owner@Example.test", roles: [] };
  assert.deepEqual(await getOwnerIdentity(
    async () => user,
    { OWNER_IDENTITY_EMAIL: " owner@example.test " },
  ), { authenticated: true, user });
  assert.deepEqual(await getOwnerIdentity(
    async () => user,
    { OWNER_IDENTITY_EMAIL: "someone-else@example.test" },
  ), { authenticated: true, user: null });
});
