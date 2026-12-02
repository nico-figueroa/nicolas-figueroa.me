import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import { evaluateAdaptationPromotion } from "../src/server/adaptation-policy.mjs";
import { load } from "cheerio";

const tick = () => new Promise((resolve) => setImmediate(resolve));
const challenge = "12345678-1234-4123-8123-123456789abc";
const freshChallenge = "abcdefab-1234-4123-8123-123456789abc";
const dashboardData = {
  authenticated: true, aggregates: [], feedback: [], behaviorChanges: [], adaptationStatus: [],
  guidePolicy: null, guideQualityGate: false, guideEvaluation: null,
};

class Element extends EventTarget {
  constructor(hidden = false) {
    super();
    this.hidden = hidden;
    this.textContent = "";
    this.children = [];
    this.classList = { add() {} };
    this.focused = false;
    this.disabled = false;
    this.dataset = {};
    this.open = false;
  }
  showModal() { this.open = true; }
  close() { this.open = false; }
  focus() { this.focused = true; }
  append(child) { this.children.push(child); }
  replaceChildren() { this.children = []; }
  get lastElementChild() { return this.children.at(-1); }
}
class Form extends Element {
  constructor(hidden) {
    super(hidden);
    this.values = {};
  }
  reset() { this.values = {}; }
  querySelectorAll() { return this.controls ??= [new Element(), new Element()]; }
}

async function ownerHarness() {
  const source = await readFile(new URL("../src/pages/owner.astro", import.meta.url), "utf8");
  // Visibility must not remain pinned by Tailwind's display:none class.
  assert.doesNotMatch(source, /class="[^"]*\bhidden\b[^"]*" data-owner-(?:verify|dashboard)/);
  assert.match(source, /<button[^>]*type="button" data-owner-restart>Start a fresh sign-in<\/button>/);
  assert.match(source, /data-owner-status aria-live="polite"/);
  assert.ok(source.indexOf("data-owner-logout") < source.indexOf("data-owner-dashboard"));
  const script = (await readFile(new URL("../src/scripts/owner-dashboard.mjs", import.meta.url), "utf8"))
    .replace(/import \{ evaluateAdaptationPromotion \} from "[^"]+";/, "");
  const elements = new Map();
  for (const name of ["login", "verify", "dashboard", "status", "aggregates", "feedback", "changes", "logout", "resend", "restart", "adaptation-status", "export"]) {
    elements.set(`[data-owner-${name}]`, name === "login" || name === "verify"
      ? new Form(name === "verify") : new Element(name === "dashboard" || name === "logout"));
  }
  // Populate the actual evaluation, approval, dialog and control selectors from
  // the page markup; these must not be missing/null as in the old harness.
  const markup = load(source);
  for (const name of ["evaluation", "approve", "confirm", "cancel", "confirm-approve"]) {
    const selector = `[data-guide-${name}]`;
    assert.equal(markup(selector).length, 1);
    const element = new Element();
    element.disabled = markup(selector).attr("disabled") !== undefined;
    elements.set(selector, element);
  }
  const controls = markup("[data-owner-control]").toArray().map((node) => {
    const button = new Element();
    button.dataset = { ownerControl: markup(node).attr("data-owner-control"), module: markup(node).attr("data-module") };
    return button;
  });
  elements.set("#owner-username", new Element());
  const requests = [];
  const timers = new Map();
  let timerId = 0;
  runInNewContext(script, {
    document: {
      querySelector: (selector) => elements.get(selector) ?? null,
      querySelectorAll: (selector) => selector.includes("data-owner-control")
        ? [...controls, ...(selector.includes("data-owner-export") ? [elements.get("[data-owner-export]")] : [])] : [],
      createElement: () => new Element(),
    },
    HTMLElement: Element,
    HTMLFormElement: Form,
    HTMLButtonElement: Element,
    HTMLDialogElement: Element,
    FormData: class {
      constructor(form) { this.values = form.values; }
      get(key) { return this.values[key] ?? null; }
    },
    Error,
    evaluateAdaptationPromotion,
    window: { confirm: () => true },
    AbortController,
    setTimeout: (callback) => { timers.set(++timerId, callback); return timerId; },
    clearTimeout: (id) => timers.delete(id),
    fetch: (url, options) => new Promise((resolve, reject) => {
      requests.push({ url, options, body: options?.body ? JSON.parse(options.body) : null, resolve, reject });
    }),
  });
  return {
    get: (name) => elements.get(`[data-owner-${name}]`),
    requests,
    timeout: () => { for (const callback of [...timers.values()]) callback(); },
    username: elements.get("#owner-username"),
    submit: (name) => elements.get(`[data-owner-${name}]`).dispatchEvent(new Event("submit", { cancelable: true })),
    click: (name) => elements.get(`[data-owner-${name}]`).dispatchEvent(new Event("click")),
    guide: (name) => elements.get(`[data-guide-${name}]`),
    clickGuide: (name) => elements.get(`[data-guide-${name}]`).dispatchEvent(new Event("click")),
    controls,
    control: (action, module) => controls.find((button) => button.dataset.ownerControl === action && button.dataset.module === module)
      .dispatchEvent(new Event("click")),
  };
}

async function readyToVerify() {
  const ui = await ownerHarness();
  ui.requests[0].resolve(new Response(null, { status: 401 }));
  await tick();
  ui.get("login").values = { username: "owner", password: "synthetic-password" };
  ui.submit("login");
  ui.requests[1].resolve(Response.json({ challengeId: challenge, codeSent: true }));
  await tick();
  assert.equal(ui.get("verify").hidden, false);
  ui.get("verify").values = { code: "123456" };
  ui.submit("verify");
  assert.deepEqual(ui.requests[2].body, { action: "verify", challengeId: challenge, code: "123456" });
  return ui;
}

function assertLoginRestored(ui) {
  assert.equal(ui.get("login").hidden, false);
  assert.equal(ui.get("verify").hidden, true);
  assert.equal(ui.get("dashboard").hidden, true);
  assert.deepEqual(ui.get("login").values, {});
  assert.deepEqual(ui.get("verify").values, {});
  assert.notEqual(ui.get("status").textContent, "Signed in.");
  assert.equal(ui.username.focused, true);
}

test("verify success followed by dashboard 401 restores a fresh usable login instead of Signed in", async () => {
  const ui = await readyToVerify();
  ui.requests[2].resolve(Response.json({ authenticated: true }));
  await tick();
  ui.requests[3].resolve(new Response(null, { status: 401 }));
  await tick();
  assertLoginRestored(ui);
  assert.equal(ui.get("logout").hidden, false);
  assert.match(ui.get("status").textContent, /Sign-in was not confirmed/);
  assert.match(ui.get("status").textContent, /This browser may remain authenticated/);
  assert.match(ui.get("status").textContent, /copied sessions may remain active/);
  ui.click("resend");
  assert.equal(ui.requests.length, 4);
  ui.get("login").values = { username: "owner", password: "new-password" };
  ui.submit("login");
  assert.equal(ui.requests[4].body.action, "login");
  ui.requests[4].resolve(Response.json({ challengeId: freshChallenge, codeSent: true }));
  await tick();
  assert.equal(ui.get("verify").hidden, false);
});

test("verify success followed by dashboard HTTP, network, or JSON error restores login without leaking details", async () => {
  for (const failure of ["http", "network", "json"]) {
    const ui = await readyToVerify();
    ui.requests[2].resolve(Response.json({ authenticated: true }));
    await tick();
    if (failure === "http") ui.requests[3].resolve(Response.json({ error: "sensitive details" }, { status: 503 }));
    else if (failure === "network") ui.requests[3].reject(new Error("sensitive details"));
    else ui.requests[3].resolve(new Response("sensitive details"));
    await tick();
    assertLoginRestored(ui);
    assert.equal(ui.get("logout").hidden, false);
    assert.match(ui.get("status").textContent, /dashboard could not load/);
    assert.match(ui.get("status").textContent, /This browser may remain authenticated/);
    assert.match(ui.get("status").textContent, /copied sessions may remain active/);
    ui.click("resend");
    assert.equal(ui.requests.length, 4);
    ui.get("login").values = { username: "owner", password: "new-password" };
    ui.submit("login");
    assert.equal(ui.requests[4].body.action, "login");
    ui.requests[4].resolve(Response.json({ challengeId: freshChallenge, codeSent: true }));
    await tick();
    assert.equal(ui.get("verify").hidden, false);
    assert.doesNotMatch(ui.get("status").textContent, /sensitive details/);
  }
});

test("successful verification and dashboard load show Signed in and the visible dashboard", async () => {
  const ui = await readyToVerify();
  ui.requests[2].resolve(Response.json({ authenticated: true }));
  await tick();
  ui.requests[3].resolve(Response.json({
    ...dashboardData,
    aggregates: [{
      AggregateDate: "2026-12-01", Metric: "resume_download_link_click",
      Module: "resume", PageKey: "/", Total: 2,
    }],
    feedback: [{ Module: "guide", Vote: "up", Total: "2" }],
    behaviorChanges: [{
      ChangedAt: "2026-12-01T12:00:00Z", Module: "guide", ChangeKind: "disable",
      SettingKey: "adaptation_enabled", PreviousValue: "enabled", NewValue: "disabled",
    }],
    adaptationStatus: [{ Module: "guide", AdaptationStatus: "disabled" }],
  }));
  await tick();
  assert.equal(ui.get("login").hidden, true);
  assert.equal(ui.get("verify").hidden, true);
  assert.equal(ui.get("dashboard").hidden, false);
  assert.equal(ui.get("logout").hidden, false);
  assert.equal(ui.get("aggregates").children.length, 1);
  assert.equal(ui.get("feedback").children.length, 1);
  assert.equal(ui.get("changes").children.length, 1);
  assert.equal(ui.get("status").textContent, "Signed in.");
});

test("invalid OTP keeps a usable verification form and challenge for retry", async () => {
  const ui = await readyToVerify();
  ui.requests[2].resolve(Response.json({ error: "Sign-in code is invalid or expired." }, { status: 401 }));
  await tick();
  assert.equal(ui.get("verify").hidden, false);
  assert.equal(ui.get("dashboard").hidden, true);
  assert.match(ui.get("status").textContent, /invalid or expired/);
  assert.equal(ui.get("logout").hidden, true);
  ui.get("verify").values = { code: "654321" };
  ui.submit("verify");
  assert.deepEqual(ui.requests[3].body, { action: "verify", challengeId: challenge, code: "654321" });
  ui.requests[3].resolve(Response.json({ authenticated: true }));
  await tick();
  ui.requests[4].resolve(Response.json(dashboardData));
  await tick();
  assert.equal(ui.get("status").textContent, "Signed in.");
});

test("logout unconfirmed, throttled, network and JSON failures warn about this browser and copied sessions", async () => {
  for (const failure of ["http", "throttled", "network", "json", "empty", "ambiguous", "revocation"]) {
    const ui = await ownerHarness();
    ui.requests[0].resolve(Response.json(dashboardData));
    await tick();
    ui.click("logout");
    if (failure === "http" || failure === "throttled") ui.requests[1].resolve(Response.json({
      authenticated: false, revocation: "unconfirmed", error: "sensitive details",
    }, { status: failure === "throttled" ? 429 : 503 }));
    else if (failure === "json") ui.requests[1].resolve(new Response("sensitive details"));
    else if (failure === "empty") ui.requests[1].resolve(Response.json({}));
    else if (failure === "ambiguous") ui.requests[1].resolve(Response.json({ authenticated: true }));
    else if (failure === "revocation") ui.requests[1].resolve(Response.json({ authenticated: false, revocation: "unconfirmed" }));
    else ui.requests[1].reject(new Error("sensitive details"));
    await tick();
    assertLoginRestored(ui);
    assert.match(ui.get("status").textContent, /Server-side sign-out could not be confirmed/);
    assert.match(ui.get("status").textContent, /copied session cookie may still work/);
    assert.match(ui.get("status").textContent, /This browser's session may remain active if no response reached it/);
    assert.doesNotMatch(ui.get("status").textContent, /sensitive details|Signed out/);
    assert.equal(ui.get("logout").hidden, false);
    ui.click("logout");
    ui.requests[2].resolve(Response.json({ authenticated: false }));
    await tick();
    assert.match(ui.get("status").textContent, /earlier session's server-side revocation remains unconfirmed/);
    assert.doesNotMatch(ui.get("status").textContent, /Signed out/);
    assert.equal(ui.get("logout").hidden, false);
  }
});

test("confirmed logout shows Signed out and restores login", async () => {
  const ui = await ownerHarness();
  ui.requests[0].resolve(Response.json(dashboardData));
  await tick();
  ui.click("logout");
  ui.requests[1].resolve(Response.json({ authenticated: false }));
  await tick();
  assertLoginRestored(ui);
  assert.equal(ui.get("status").textContent, "Signed out.");
  assert.equal(ui.get("logout").hidden, true);
});

test("uncertain OTP transport or success payload restores login with accessible sign-out and a persistent warning", async () => {
  for (const failure of ["network", "json", "null", "empty", "false", "ambiguous", "http", "unknown401", "json401"]) {
    const ui = await readyToVerify();
    if (failure === "network") ui.requests[2].reject(new Error("sensitive details"));
    else if (failure === "json") ui.requests[2].resolve(new Response("sensitive details"));
    else if (failure === "null") ui.requests[2].resolve(Response.json(null));
    else if (failure === "empty") ui.requests[2].resolve(Response.json({}));
    else if (failure === "false") ui.requests[2].resolve(Response.json({ authenticated: false }));
    else if (failure === "ambiguous") ui.requests[2].resolve(Response.json({ authenticated: true, error: "sensitive details" }));
    else if (failure === "unknown401") ui.requests[2].resolve(Response.json({ error: "sensitive details" }, { status: 401 }));
    else if (failure === "json401") ui.requests[2].resolve(new Response("sensitive details", { status: 401 }));
    else ui.requests[2].resolve(Response.json({ error: "sensitive details" }, { status: 503 }));
    await tick();
    assertLoginRestored(ui);
    assert.equal(ui.get("logout").hidden, false);
    assert.match(ui.get("status").textContent, /This browser may remain authenticated/);
    assert.match(ui.get("status").textContent, /Use Sign out/);
    assert.doesNotMatch(ui.get("status").textContent, /sensitive details|Signed in\.|Signed out\./);
    assert.equal(ui.requests.length, 3, "must not load dashboard for unconfirmed verification");
    ui.get("login").values = { username: "owner", password: "new-password" };
    ui.submit("login");
    assert.match(ui.get("status").textContent, /This browser may remain authenticated/);
    ui.requests[3].resolve(Response.json({ challengeId: freshChallenge, codeSent: true }));
    await tick();
    assert.equal(ui.get("verify").hidden, false);
    assert.match(ui.get("status").textContent, /This browser may remain authenticated/);
    ui.click("restart");
    assertLoginRestored(ui);
    assert.match(ui.get("status").textContent, /This browser may remain authenticated/);
    ui.click("logout");
    assert.deepEqual(ui.requests[4].body, { action: "logout" });
    ui.requests[4].reject(new Error("sensitive details"));
    await tick();
    assert.equal(ui.get("logout").hidden, false);
    assert.doesNotMatch(ui.get("status").textContent, /Signed out/);
    ui.click("logout");
    ui.requests[5].resolve(Response.json({ authenticated: false }));
    await tick();
    assert.match(ui.get("status").textContent, /earlier session's server-side revocation remains unconfirmed/);
    assert.doesNotMatch(ui.get("status").textContent, /Signed out/);
    assert.equal(ui.get("logout").hidden, false);
  }
});

test("fresh sign-in ignores a pending old resend result or failure", async () => {
  for (const failure of [false, true]) {
    const ui = await readyToVerify();
    ui.requests[2].resolve(Response.json({ error: "Sign-in code is invalid or expired." }, { status: 401 }));
    await tick();
    ui.click("resend");
    ui.click("restart");
    const resetStatus = ui.get("status").textContent;
    if (failure) ui.requests[3].reject(new Error("sensitive details"));
    else ui.requests[3].resolve(Response.json({ challengeId: freshChallenge, codeSent: true }));
    await tick();
    assertLoginRestored(ui);
    assert.equal(ui.get("status").textContent, resetStatus);
    ui.click("resend");
    assert.equal(ui.requests.length, 4);
  }
});

test("rejected resend after invalid, expired, consumed or exhausted challenge offers functional fresh sign-in", async () => {
  for (const failure of ["rejected", "network", "json"]) {
    const ui = await readyToVerify();
    // The backend intentionally uses the same rejection for these challenge states.
    ui.requests[2].resolve(Response.json({ error: "Sign-in code is invalid or expired." }, { status: 401 }));
    await tick();
    ui.click("resend");
    assert.deepEqual(ui.requests[3].body, { action: "resend", challengeId: challenge });
    if (failure === "rejected") ui.requests[3].resolve(Response.json({ error: "sensitive details" }, { status: 429 }));
    else if (failure === "json") ui.requests[3].resolve(new Response("sensitive details"));
    else ui.requests[3].reject(new Error("sensitive details"));
    await tick();
    assert.equal(ui.get("verify").hidden, false);
    assert.match(ui.get("status").textContent, /Start a fresh sign-in/);
    assert.doesNotMatch(ui.get("status").textContent, /sensitive details|Signed out|authenticated/);
    ui.click("restart");
    assertLoginRestored(ui);
    assert.match(ui.get("status").textContent, /credentials.*fresh email sign-in code/);
    ui.click("resend");
    assert.equal(ui.requests.length, 4, "reset must clear the old challenge");
    ui.get("login").values = { username: "owner", password: "new-password" };
    ui.submit("login");
    ui.requests[4].resolve(Response.json({ challengeId: freshChallenge, codeSent: true }));
    await tick();
    ui.click("resend");
    assert.equal(ui.requests[5].body.challengeId, freshChallenge);
    ui.requests[5].resolve(Response.json({ challengeId: challenge, codeSent: true }));
    await tick();
    ui.get("verify").values = { code: "654321" };
    ui.submit("verify");
    assert.deepEqual(ui.requests[6].body, { action: "verify", challengeId: challenge, code: "654321" });
    ui.requests[6].resolve(Response.json({ authenticated: true }));
    await tick();
    ui.requests[7].resolve(Response.json(dashboardData));
    await tick();
    assert.equal(ui.get("status").textContent, "Signed in.");
  }
});

test("503/429 cookie-clearing logout, cookie-less retry and fresh successful sign-in retain old-session warning", async () => {
  for (const status of [503, 429]) {
    const ui = await ownerHarness();
    ui.requests[0].resolve(Response.json(dashboardData));
    await tick();
    ui.click("logout");
    ui.requests[1].resolve(Response.json({
      authenticated: false, revocation: "unconfirmed",
    }, { status, headers: { "set-cookie": "__Host-portfolio-owner=; Max-Age=0; Path=/" } }));
    await tick();
    ui.click("logout");
    // The browser has no cookie now; 200 only confirms that nothing was presented.
    ui.requests[2].resolve(Response.json({ authenticated: false }));
    await tick();
    assert.doesNotMatch(ui.get("status").textContent, /Signed out/);
    ui.get("login").values = { username: "owner", password: "synthetic-password" };
    ui.submit("login");
    ui.requests[3].resolve(Response.json({ codeSent: true, challengeId: freshChallenge }));
    await tick();
    ui.get("verify").values = { code: "123456" };
    ui.submit("verify");
    ui.requests[4].resolve(Response.json({ authenticated: true }));
    await tick();
    ui.requests[5].resolve(Response.json(dashboardData));
    await tick();
    assert.equal(ui.get("dashboard").hidden, false);
    assert.match(ui.get("status").textContent, /Signed in/);
    assert.match(ui.get("status").textContent, /earlier session's server-side revocation remains unconfirmed/);
    assert.match(ui.get("status").textContent, /operator.*specific session.*eight-hour absolute expiry from creation/);
    assert.equal(ui.get("logout").hidden, false);
    ui.click("logout");
    ui.requests[6].resolve(Response.json({ authenticated: false }));
    await tick();
    assert.doesNotMatch(ui.get("status").textContent, /Signed out/);
    assert.match(ui.get("status").textContent, /earlier session/);
  }
});

test("unsettled verification (including its body) blocks restart, logout and competing authentication", async () => {
  const ui = await readyToVerify();
  let settleBody;
  ui.requests[2].resolve({
    ok: true, status: 200,
    json: () => new Promise((resolve) => { settleBody = resolve; }),
  });
  await tick();
  assert.equal(ui.get("restart").disabled, true);
  assert.equal(ui.get("logout").disabled, true);
  assert.ok(ui.get("verify").querySelectorAll().every((control) => control.disabled));
  for (const name of ["restart", "logout", "resend"]) ui.click(name);
  ui.submit("verify");
  ui.submit("login");
  assert.equal(ui.requests.length, 3);
  assert.equal(ui.get("verify").hidden, false);
  settleBody({ authenticated: true });
  await tick();
  // Also coordinate the dashboard confirmation phase; no stale state after restart/logout.
  ui.click("restart");
  ui.click("logout");
  assert.equal(ui.requests.length, 4);
  ui.requests[3].resolve(Response.json(dashboardData));
  await tick();
  assert.equal(ui.get("restart").disabled, false);
  assert.equal(ui.get("logout").disabled, false);
  ui.click("logout");
  assert.equal(ui.requests[4].body.action, "logout");
  ui.requests[4].resolve(Response.json({ authenticated: false }));
  await tick();
  assertLoginRestored(ui);
  assert.equal(ui.get("status").textContent, "Signed out.");
});

test("stalled verify times out with sign-out recovery and late completion cannot replace a fresh challenge", async () => {
  const ui = await readyToVerify();
  ui.timeout();
  await tick();
  assert.equal(ui.requests[2].options.signal.aborted, true);
  assertLoginRestored(ui);
  assert.equal(ui.get("logout").hidden, false);
  assert.equal(ui.get("logout").disabled, false);
  assert.match(ui.get("status").textContent, /abort does not mean the server cancelled/);
  ui.click("logout");
  ui.requests[3].resolve(Response.json({ authenticated: false }));
  await tick();
  ui.get("login").values = { username: "owner", password: "synthetic-password" };
  ui.submit("login");
  ui.requests[4].resolve(Response.json({ codeSent: true, challengeId: freshChallenge }));
  await tick();
  const currentStatus = ui.get("status").textContent;
  // Simulate a transport that still delivers a response after abort. A real
  // browser may process Set-Cookie regardless of the UI discarding this result.
  ui.requests[2].resolve(Response.json({ authenticated: true }, {
    headers: { "set-cookie": "__Host-portfolio-owner=synthetic; Secure; HttpOnly; Path=/" },
  }));
  await tick();
  assert.equal(ui.requests.length, 5);
  assert.equal(ui.get("verify").hidden, false);
  assert.equal(ui.get("status").textContent, currentStatus);
  assert.match(currentStatus, /revocation remains unconfirmed/);
  ui.get("verify").values = { code: "654321" };
  ui.submit("verify");
  assert.equal(ui.requests[5].body.challengeId, freshChallenge);
  ui.requests[5].resolve(Response.json({ error: "Sign-in code is invalid or expired." }, { status: 401 }));
  await tick();
});

test("stalled dashboard confirmation releases controls and ignores a late dashboard after restart/logout", async () => {
  const ui = await readyToVerify();
  ui.requests[2].resolve(Response.json({ authenticated: true }));
  await tick();
  ui.timeout();
  await tick();
  assertLoginRestored(ui);
  ui.click("restart");
  ui.click("logout");
  ui.requests[4].resolve(Response.json({ authenticated: false }));
  await tick();
  const currentStatus = ui.get("status").textContent;
  ui.requests[3].resolve(Response.json(dashboardData));
  await tick();
  assert.equal(ui.get("dashboard").hidden, true);
  assert.equal(ui.get("status").textContent, currentStatus);
});

test("stale initial dashboard 401, success or failure cannot override a new challenge or logout", async () => {
  for (const result of ["401", "success", "network"]) {
    for (const signOut of [false, true]) {
      const ui = await ownerHarness();
      ui.get("login").values = { username: "owner", password: "synthetic-password" };
      ui.submit("login");
      ui.requests[1].resolve(Response.json({ codeSent: true, challengeId: challenge }));
      await tick();
      if (signOut) {
        ui.click("restart");
        ui.click("logout");
        ui.requests[2].resolve(Response.json({ authenticated: false }));
        await tick();
      }
      const currentStatus = ui.get("status").textContent;
      if (result === "401") ui.requests[0].resolve(new Response(null, { status: 401 }));
      else if (result === "success") ui.requests[0].resolve(Response.json(dashboardData));
      else ui.requests[0].reject(new Error("sensitive details"));
      await tick();
      assert.equal(ui.get("verify").hidden, signOut);
      assert.equal(ui.get("login").hidden, !signOut);
      assert.equal(ui.get("dashboard").hidden, true);
      assert.equal(ui.get("status").textContent, currentStatus);
      assert.equal(ui.get("restart").disabled, false);
    }
  }
});

test("malformed login and resend success never announce code delivery and offer recovery", async () => {
  const malformed = [
    null, {}, { codeSent: false, challengeId: challenge },
    { codeSent: true, challengeId: "" }, { codeSent: true, challengeId: "not-a-uuid" },
    { codeSent: true, challengeId: 123 }, { codeSent: true, challengeId: challenge, extra: true },
  ];
  for (const payload of malformed) {
    const ui = await ownerHarness();
    ui.requests[0].resolve(new Response(null, { status: 401 }));
    await tick();
    ui.get("login").values = { username: "owner", password: "synthetic-password" };
    ui.submit("login");
    ui.requests[1].resolve(Response.json(payload));
    await tick();
    assert.equal(ui.get("login").hidden, false);
    assert.equal(ui.get("verify").hidden, true);
    assert.match(ui.get("status").textContent, /not confirmed.*Retry/);
    assert.doesNotMatch(ui.get("status").textContent, /code was sent/);
    assert.ok(ui.get("login").querySelectorAll().every((control) => !control.disabled));

    const resendUi = await readyToVerify();
    resendUi.requests[2].resolve(Response.json({ error: "Sign-in code is invalid or expired." }, { status: 401 }));
    await tick();
    resendUi.click("resend");
    resendUi.requests[3].resolve(Response.json(payload));
    await tick();
    assert.match(resendUi.get("status").textContent, /Start a fresh sign-in/);
    assert.doesNotMatch(resendUi.get("status").textContent, /code was sent/);
    resendUi.click("restart");
    assertLoginRestored(resendUi);
  }
});

test("malformed dashboard success fails visibly with recovery instead of authentication success", async () => {
  for (const payload of [
    null, {}, { ...dashboardData, authenticated: false },
    { authenticated: true }, { ...dashboardData, aggregates: {} },
    { ...dashboardData, feedback: [null] }, { ...dashboardData, behaviorChanges: "invalid" },
    { ...dashboardData, adaptationStatus: [42] }, { ...dashboardData, aggregates: [{}] },
    { ...dashboardData, feedback: [{ Module: "guide", Vote: "up", Total: -1 }] },
    { ...dashboardData, adaptationStatus: [{ Module: "guide" }] },
  ]) {
    const ui = await readyToVerify();
    ui.requests[2].resolve(Response.json({ authenticated: true }));
    await tick();
    ui.requests[3].resolve(Response.json(payload));
    await tick();
    assertLoginRestored(ui);
    assert.equal(ui.get("logout").hidden, false);
    assert.match(ui.get("status").textContent, /dashboard could not load/);
    assert.equal(ui.get("logout").disabled, false);
  }
});

test("stalled initial dashboard and logout requests leave usable, honest recovery", async () => {
  const ui = await ownerHarness();
  ui.timeout();
  await tick();
  assert.equal(ui.get("login").hidden, false);
  assert.equal(ui.get("logout").hidden, false);
  assert.match(ui.get("status").textContent, /timed out.*Server completion is unknown/);
  ui.click("logout");
  ui.timeout();
  await tick();
  assertLoginRestored(ui);
  assert.equal(ui.get("logout").disabled, false);
  assert.match(ui.get("status").textContent, /revocation remains unconfirmed/);
});

test("login network, JSON and timeout failures offer a usable credential retry without leaking transport details", async () => {
  for (const failure of ["network", "json", "timeout"]) {
    const ui = await ownerHarness();
    ui.requests[0].resolve(new Response(null, { status: 401 }));
    await tick();
    ui.get("login").values = { username: "owner", password: "synthetic-password" };
    ui.submit("login");
    if (failure === "network") ui.requests[1].reject(new Error("sensitive details"));
    else if (failure === "json") ui.requests[1].resolve(new Response("sensitive details"));
    else ui.timeout();
    await tick();
    assert.equal(ui.get("login").hidden, false);
    assert.equal(ui.get("verify").hidden, true);
    assert.ok(ui.get("login").querySelectorAll().every((control) => !control.disabled));
    assert.doesNotMatch(ui.get("status").textContent, /sensitive details|code was sent/);
    assert.match(ui.get("status").textContent, /Retry|timed out/);
    ui.submit("login");
    ui.requests[2].resolve(Response.json({ codeSent: true, challengeId: challenge }));
    await tick();
    assert.equal(ui.get("verify").hidden, false);
  }
});

function candidateDashboard() {
  const arm = (upVotes) => ({
    responses: 1000, votes: 400, upVotes,
    halves: [0, 1].map(() => ({ responses: 500, votes: 200, upVotes: upVotes / 2 })),
  });
  const evidence = {
    baseline: arm(100), candidate: arm(360), durationDays: 28, promotionsInPrevious28Days: 0,
    quality: { boundedCandidate: true, factsUnchanged: true, provenanceValid: true, retrievalQualityPassed: true },
  };
  return {
    ...dashboardData,
    adaptationStatus: [{ Module: "guide", AdaptationStatus: "enabled" }, { Module: "fit", AdaptationStatus: "disabled" }],
    guideQualityGate: true,
    guidePolicy: { Enabled: true, ActiveLimit: 5, PolicyVersion: 2, CorpusGeneration: "12", ExperimentStart: "2026-10-01T00:00:00.000Z" },
    guideEvaluation: {
      status: "pending", experimentId: challenge, policyVersion: 2, currentLimit: 5, proposedLimit: 3,
      evidence, gate: evaluateAdaptationPromotion(evidence),
    },
  };
}

function defaultDashboard() {
  return {
    ...dashboardData, guideQualityGate: true,
    guidePolicy: { Enabled: false, ActiveLimit: 5, PolicyVersion: 3, CorpusGeneration: "12", ExperimentStart: null },
    guideEvaluation: { status: "not_ready" },
  };
}

async function signedIn(data = candidateDashboard()) {
  const ui = await ownerHarness();
  ui.requests[0].resolve(Response.json(data));
  await tick();
  assert.equal(ui.get("dashboard").hidden, false);
  return ui;
}

function assertPrivilegedHidden(ui) {
  assert.equal(ui.get("dashboard").hidden, true);
  assert.ok(ui.controls.every((button) => button.disabled));
  assert.equal(ui.guide("approve").disabled, true);
  assert.equal(ui.guide("confirm-approve").disabled, true);
  assert.equal(ui.guide("confirm").open, false);
  assert.equal(ui.get("export").disabled, true);
}

test("real evaluation DOM renders complete candidate, default, promoted, null and ineligible server variants", async () => {
  const candidate = await signedIn();
  assert.equal(candidate.guide("evaluation").children.length, 4);
  assert.match(candidate.guide("evaluation").children[1].textContent, /1000 responses, 400 votes, 100 positive; halves: 500/);
  assert.match(candidate.guide("evaluation").children[3].textContent, /corpus self-consistency \(not independent provenance\): passed/);
  assert.equal(candidate.guide("approve").disabled, false);
  candidate.clickGuide("approve");
  assert.equal(candidate.guide("confirm").open, true);
  candidate.clickGuide("cancel");
  assert.equal(candidate.guide("confirm").open, false);

  const ineligible = candidateDashboard();
  ineligible.guideEvaluation.evidence.quality.retrievalQualityPassed = false;
  ineligible.guideEvaluation.gate = evaluateAdaptationPromotion(ineligible.guideEvaluation.evidence);
  ineligible.guideEvaluation.status = "ineligible";
  ineligible.guideQualityGate = false;
  const promoted = defaultDashboard();
  promoted.guidePolicy.Enabled = 1; // SQL bit variants remain supported.
  promoted.guidePolicy.ActiveLimit = 3;
  const disabledBit = defaultDashboard();
  disabledBit.guidePolicy.Enabled = 0;
  const unavailablePolicy = { ...ineligible, guidePolicy: null };
  for (const data of [dashboardData, defaultDashboard(), disabledBit, promoted, ineligible, unavailablePolicy]) {
    const ui = await signedIn(data);
    assert.equal(ui.guide("approve").disabled, true);
    assert.ok(ui.guide("evaluation").children.length > 0);
    if (data === ineligible) assert.match(ui.guide("evaluation").children[3].textContent, /retrievalQualityPassed: failed/);
    if (data === dashboardData) assert.equal(ui.controls[0].disabled, true);
  }
});

test("malformed nested dashboard contracts never render quality passes or permit controls", async () => {
  const mutations = [
    (d) => { delete d.guidePolicy; },
    (d) => { delete d.guideEvaluation; },
    (d) => { d.guideQualityGate = "false"; },
    ...["Enabled", "ActiveLimit", "PolicyVersion", "CorpusGeneration", "ExperimentStart"].map((key) =>
      (d) => { delete d.guidePolicy[key]; }),
    ...["false", {}, null, 2].map((value) => (d) => { d.guidePolicy.Enabled = value; }),
    (d) => { d.guidePolicy.PolicyVersion = 0; },
    (d) => { d.guidePolicy.CorpusGeneration = "not-a-generation"; },
    (d) => { d.guidePolicy.ExperimentStart = "not-a-date"; },
    (d) => { d.guidePolicy.ActiveLimit = 3; },
    ...["experimentId", "policyVersion", "evidence", "gate"].map((key) => (d) => { delete d.guideEvaluation[key]; }),
    ...["", "not-a-uuid", 123].map((value) => (d) => { d.guideEvaluation.experimentId = value; }),
    ...[0, -1, "2", 1.5].map((value) => (d) => { d.guideEvaluation.policyVersion = value; }),
    (d) => { d.guideEvaluation.policyVersion = 3; },
    (d) => { d.guideEvaluation.status = "unknown"; },
    (d) => { d.guideEvaluation.currentLimit = "5"; },
    (d) => { d.guideEvaluation.proposedLimit = 4; },
    (d) => { d.guideEvaluation.gate.eligible = "false"; },
    (d) => { d.guideEvaluation.gate.eligible = false; },
    (d) => { d.guideEvaluation.gate.reason = true; },
    (d) => { d.guideEvaluation.gate.reason = "unknown"; },
    (d) => { d.guideEvaluation.evidence.baseline = null; },
    (d) => { d.guideEvaluation.evidence.candidate.halves = []; },
    (d) => { d.guideEvaluation.evidence.baseline.halves[0].responses = -1; },
    (d) => { d.guideEvaluation.evidence.baseline.responses = "1000"; },
    (d) => { d.guideEvaluation.evidence.baseline.votes = Infinity; },
    (d) => { d.guideEvaluation.evidence.baseline.upVotes = 401; },
    (d) => { d.guideEvaluation.evidence.baseline.halves[0].votes = 201; },
    (d) => { d.guideEvaluation.evidence.durationDays = 0; },
    (d) => { d.guideEvaluation.evidence.promotionsInPrevious28Days = -1; },
    (d) => { d.guideEvaluation.evidence.quality = {}; },
    (d) => { d.guideEvaluation.evidence.quality.extra = true; },
    ...["boundedCandidate", "factsUnchanged", "provenanceValid", "retrievalQualityPassed"].flatMap((key) =>
      ["false", 1, null, {}].map((value) => (d) => { d.guideEvaluation.evidence.quality[key] = value; })),
  ];
  for (const mutate of mutations) {
    const data = candidateDashboard();
    mutate(data);
    const ui = await ownerHarness();
    ui.requests[0].resolve(Response.json(data));
    await tick();
    assertPrivilegedHidden(ui);
    assert.equal(ui.guide("evaluation").children.length, 0);
    assert.match(ui.get("status").textContent, /not confirmed/);
    ui.control("disable", "guide");
    ui.clickGuide("confirm-approve");
    assert.equal(ui.requests.length, 1);
  }
});

const actions = [
  ["enable", "guide"], ["revert", "guide"], ["disable", "guide"],
  ["revert", "fit"], ["disable", "fit"], ["approve", "guide"],
];

function invokeControl(ui, action, module) {
  if (action === "approve") {
    ui.clickGuide("approve");
    ui.clickGuide("confirm-approve");
  } else ui.control(action, module);
}

function respondFailure(request, failure) {
  if (failure === "network") request.reject(new Error("sensitive details"));
  else if (failure === "json") request.resolve(new Response("sensitive details"));
  else if (failure === "401") request.resolve(new Response(null, { status: 401 }));
  else if (failure === "http") request.resolve(Response.json({ error: "sensitive details" }, { status: 503 }));
  else if (failure === "malformed") request.resolve(Response.json({ ...dashboardData, guideEvaluation: {} }));
}

test("each control and approval requires exact handler acknowledgement and an authoritative reload for success", async () => {
  for (const [action, module] of actions) {
    const ui = await signedIn(action === "enable" ? defaultDashboard() : candidateDashboard());
    invokeControl(ui, action, module);
    const expected = { action, module, ...(action === "enable" ? { corpusGeneration: "12", qualityReviewed: true }
      : action === "approve" ? { experimentId: challenge, policyVersion: 2 } : {}) };
    assert.deepEqual(ui.requests[1].body, expected);
    assert.ok(ui.controls.every((button) => button.disabled));
    invokeControl(ui, action, module);
    assert.equal(ui.requests.length, 2, "no duplicate writes while pending");
    ui.requests[1].resolve(Response.json({ updated: true, action, module }));
    await tick();
    assertPrivilegedHidden(ui);
    ui.requests[2].resolve(Response.json(defaultDashboard()));
    await tick();
    assert.equal(ui.get("dashboard").hidden, false);
    assert.match(ui.get("status").textContent, /saved; dashboard reloaded/);
    assert.equal(ui.guide("approve").disabled, true);
  }
});

test("each malformed, failed or unauthorized control/approval remains unconfirmed even after a valid reload", async () => {
  for (const [action, module] of actions) {
    for (const failure of ["network", "json", "401", "http", "timeout", null, {}, { updated: false, action, module },
      { updated: "true", action, module }, { updated: true, action: "wrong", module },
      { updated: true, action, module: "wrong" }, { updated: true, action, module, extra: true }]) {
      const ui = await signedIn(action === "enable" ? defaultDashboard() : candidateDashboard());
      invokeControl(ui, action, module);
      if (failure === "timeout") ui.timeout();
      else if (typeof failure === "string") respondFailure(ui.requests[1], failure);
      else ui.requests[1].resolve(Response.json(failure));
      await tick();
      assertPrivilegedHidden(ui);
      ui.requests[2].resolve(Response.json(defaultDashboard()));
      await tick();
      assert.match(ui.get("status").textContent, /not confirmed; the change may have completed/);
      assert.doesNotMatch(ui.get("status").textContent, /saved|sensitive details/);
      assert.equal(ui.get("dashboard").hidden, false);
    }
  }
});

test("each control and approval hides stale controls when reload is unauthorized, malformed or fails", async () => {
  for (const [action, module] of actions) {
    for (const failure of ["401", "http", "network", "json", "malformed", "timeout"]) {
      const ui = await signedIn(action === "enable" ? defaultDashboard() : candidateDashboard());
      invokeControl(ui, action, module);
      ui.requests[1].resolve(Response.json({ updated: true, action, module }));
      await tick();
      if (failure === "timeout") ui.timeout();
      else respondFailure(ui.requests[2], failure);
      await tick();
      assertPrivilegedHidden(ui);
      assert.match(ui.get("status").textContent, /not confirmed.*Dashboard state is unconfirmed/);
      assert.doesNotMatch(ui.get("status").textContent, /saved|sensitive details/);
      ui.control("disable", "guide");
      ui.clickGuide("confirm-approve");
      assert.equal(ui.requests.length, 3);
    }
  }
});

test("late control response/body or reload cannot restore privileged UI during or after logout", async () => {
  for (const [action, module] of actions) {
    for (const phase of ["response", "body", "reload"]) {
      for (const duringLogout of [true, false]) {
        const ui = await signedIn(action === "enable" ? defaultDashboard() : candidateDashboard());
        invokeControl(ui, action, module);
        let settleBody;
        if (phase === "body") {
          ui.requests[1].resolve({ ok: true, status: 200, json: () => new Promise((resolve) => { settleBody = resolve; }) });
          await tick();
        } else if (phase === "reload") {
          ui.requests[1].resolve(Response.json({ updated: true, action, module }));
          await tick();
        }
        ui.click("logout");
        const logoutRequest = ui.requests.at(-1);
        assert.equal(logoutRequest.body.action, "logout");
        assertPrivilegedHidden(ui);
        const count = ui.requests.length;
        if (!duringLogout) {
          logoutRequest.resolve(Response.json({ authenticated: false }));
          await tick();
        }
        const status = ui.get("status").textContent;
        if (phase === "body") settleBody({ updated: true, action, module });
        else ui.requests[phase === "reload" ? 2 : 1].resolve(Response.json(
          phase === "reload" ? candidateDashboard() : { updated: true, action, module }));
        await tick();
        assertPrivilegedHidden(ui);
        assert.equal(ui.requests.length, count, "late control must not initiate a new dashboard request");
        assert.equal(ui.get("status").textContent, status);
        if (duringLogout) {
          logoutRequest.resolve(Response.json({ authenticated: false }));
          await tick();
        }
        assert.equal(ui.get("status").textContent, "Signed out.");
        // A later fresh sign-in must not inherit the old controlBusy flag.
        ui.get("login").values = { username: "owner", password: "synthetic-password" };
        ui.submit("login");
        ui.requests.at(-1).resolve(Response.json({ codeSent: true, challengeId: freshChallenge }));
        await tick();
        ui.get("verify").values = { code: "123456" };
        ui.submit("verify");
        ui.requests.at(-1).resolve(Response.json({ authenticated: true }));
        await tick();
        ui.requests.at(-1).resolve(Response.json(candidateDashboard()));
        await tick();
        assert.equal(ui.guide("approve").disabled, false);
      }
    }
  }
});

test("competing initial dashboard cannot replace freshly confirmed control state or restore it after logout", async () => {
  for (const initialResult of ["success", "401", "network"]) {
    const ui = await ownerHarness();
    // Leave the initial session probe pending while a fresh login completes.
    ui.get("login").values = { username: "owner", password: "synthetic-password" };
    ui.submit("login");
    ui.requests[1].resolve(Response.json({ codeSent: true, challengeId: challenge }));
    await tick();
    ui.get("verify").values = { code: "123456" };
    ui.submit("verify");
    ui.requests[2].resolve(Response.json({ authenticated: true }));
    await tick();
    ui.requests[3].resolve(Response.json(candidateDashboard()));
    await tick();
    invokeControl(ui, "approve", "guide");
    ui.requests[4].resolve(Response.json({ updated: true, action: "approve", module: "guide" }));
    await tick();
    ui.requests[5].resolve(Response.json(defaultDashboard()));
    await tick();
    assert.match(ui.get("status").textContent, /Approval saved; dashboard reloaded/);
    ui.click("logout");
    ui.requests[6].resolve(Response.json({ authenticated: false }));
    await tick();
    if (initialResult === "success") ui.requests[0].resolve(Response.json(candidateDashboard()));
    else respondFailure(ui.requests[0], initialResult);
    await tick();
    assertPrivilegedHidden(ui);
    assert.equal(ui.get("status").textContent, "Signed out.");
    assert.equal(ui.requests.length, 7);
  }
});

test("export cannot start during logout and a late export response/body cannot affect signed-out UI", async () => {
  for (const phase of ["response", "body"]) {
    const ui = await signedIn();
    ui.click("export");
    let settleBody;
    if (phase === "body") {
      ui.requests[1].resolve({ ok: true, blob: () => new Promise((resolve) => { settleBody = resolve; }) });
      await tick();
    }
    ui.click("logout");
    ui.click("export");
    ui.control("disable", "guide");
    ui.clickGuide("confirm-approve");
    assert.equal(ui.requests.length, 3);
    ui.requests[2].resolve(Response.json({ authenticated: false }));
    await tick();
    if (phase === "body") settleBody(new Blob(["synthetic export"]));
    else ui.requests[1].resolve(new Response("synthetic export"));
    await tick();
    assertPrivilegedHidden(ui);
    assert.equal(ui.get("status").textContent, "Signed out.");
  }
});
