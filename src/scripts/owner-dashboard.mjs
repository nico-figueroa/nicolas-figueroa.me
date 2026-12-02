import { evaluateAdaptationPromotion } from "../server/adaptation-policy.mjs";

/** @typedef {{ responses: number, votes: number, upVotes: number }} VoteCounts */
/** @typedef {VoteCounts & { halves: VoteCounts[] }} ExperimentArm */
/** @typedef {{ baseline: ExperimentArm, candidate: ExperimentArm, durationDays: number, promotionsInPrevious28Days: number, quality: Record<string, boolean> }} ExperimentEvidence */
/** @typedef {{ status: "not_ready" } | { status: "pending" | "ineligible", experimentId: string, policyVersion: number, currentLimit: number, proposedLimit: number, evidence: ExperimentEvidence, gate: { eligible: boolean, reason: string } }} GuideEvaluation */
/** @typedef {{ Enabled: boolean | number, ActiveLimit: number, PolicyVersion: number, CorpusGeneration: string, ExperimentStart: string | null }} GuidePolicy */
/** @typedef {{ AggregateDate: string, Metric: string, Module: string, PageKey: string, Total: string | number }} AggregateRow */
/** @typedef {{ Module: string, Vote: string, Total: string | number }} FeedbackRow */
/** @typedef {{ ChangedAt: string, Module: string, ChangeKind: string, SettingKey: string, PreviousValue: string | null, NewValue: string | null }} BehaviorRow */
/** @typedef {{ Module: string, AdaptationStatus: string }} AdaptationRow */
/** @typedef {{ authenticated: boolean, aggregates: AggregateRow[], feedback: FeedbackRow[], behaviorChanges: BehaviorRow[], adaptationStatus: AdaptationRow[], guidePolicy: GuidePolicy | null, guideQualityGate: boolean, guideEvaluation: GuideEvaluation | null }} DashboardData */
/** @typedef {{ action: string | undefined, module: string | undefined, experimentId?: string, policyVersion?: number, corpusGeneration?: string | null, qualityReviewed?: boolean }} ControlRequest */

const login = document.querySelector("[data-owner-login]");
const verify = document.querySelector("[data-owner-verify]");
const dashboard = document.querySelector("[data-owner-dashboard]");
const status = document.querySelector("[data-owner-status]");
const logout = document.querySelector("[data-owner-logout]");
const aggregates = document.querySelector("[data-owner-aggregates]");
const feedback = document.querySelector("[data-owner-feedback]");
const changes = document.querySelector("[data-owner-changes]");
const adaptationStatus = document.querySelector("[data-owner-adaptation-status]");
const evaluationArea = document.querySelector("[data-guide-evaluation]");
const approveButton = document.querySelector("[data-guide-approve]");
const confirmDialog = document.querySelector("[data-guide-confirm]");
const confirmApproval = document.querySelector("[data-guide-confirm-approve]");
/** @type {{ experimentId: string, policyVersion: number } | null} */
let pendingCandidate = null;
/** @type {string | null} */
let corpusGeneration = null;
let challengeId = "";
// Page-memory only: after cookie clearing, this UI cannot identify the old
// session. No later current-session success proves that old session revoked.
let authenticationUncertain = false;
let authBusy = false;
let authEpoch = 0;
let dashboardRequest = 0;
let dashboardConfirmed = false;
let controlBusy = false;
let signingOut = false;
const challengePattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const experimentPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function syncControls() {
  const blocked = !dashboardConfirmed || authBusy || signingOut || controlBusy;
  document.querySelectorAll("[data-owner-control], [data-owner-export]").forEach((button) => {
    if (button instanceof HTMLButtonElement) {
      button.disabled = blocked || (button.dataset.ownerControl === "enable"
        && (!corpusGeneration || !dashboardConfirmed));
    }
  });
  if (approveButton instanceof HTMLButtonElement) approveButton.disabled = blocked || !pendingCandidate;
  if (confirmApproval instanceof HTMLButtonElement) confirmApproval.disabled = blocked || !pendingCandidate;
}

function hideDashboard() {
  dashboardConfirmed = false;
  pendingCandidate = null;
  corpusGeneration = null;
  if (dashboard instanceof HTMLElement) dashboard.hidden = true;
  if (confirmDialog instanceof HTMLDialogElement) confirmDialog.close();
  evaluationArea?.replaceChildren();
  syncControls();
}

/** @param {string} message */
function setStatus(message) {
  if (status instanceof HTMLElement) {
    status.textContent = authenticationUncertain
      ? `An earlier session's server-side revocation remains unconfirmed. This browser may remain authenticated, and copied sessions may remain active. Use Sign out to request revocation of the current browser session; a cookie-less retry or new sign-in cannot resolve the earlier session. Contact the operator to revoke that specific session or establish its expiry; it may remain usable up to its eight-hour absolute expiry from creation. Closing or reloading this page does not revoke it. ${message}`
      : message;
  }
}

/** @param {boolean} busy */
function setAuthBusy(busy) {
  authBusy = busy;
  syncControls();
  for (const form of [login, verify]) {
    form?.querySelectorAll("input, button").forEach((control) => {
      if (control instanceof HTMLElement && "disabled" in control) control.disabled = busy;
    });
  }
  for (const button of [logout, document.querySelector("[data-owner-resend]"), document.querySelector("[data-owner-restart]")]) {
    if (button instanceof HTMLButtonElement) button.disabled = busy;
  }
  if (!busy && login instanceof HTMLFormElement && !login.hidden) {
    const username = document.querySelector("#owner-username");
    if (username instanceof HTMLElement) username.focus();
  }
}

/** @param {string} url @param {RequestInit} options */
async function boundedFetch(url, options) {
  const controller = new AbortController();
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  try {
    return await Promise.race([
      (async () => {
        let response;
        try {
          response = await fetch(url, { ...options, signal: controller.signal });
        } catch {
          throw new Error("Request could not be confirmed. Retry or use Sign out; server completion is unknown.");
        }
        // Include body consumption: headers alone do not settle verification.
        let payload = null;
        if (!(response.status === 401 && url.endsWith("owner-dashboard"))) {
          try {
            payload = await response.json();
          } catch {
            throw new Error("Response could not be read. Retry or use Sign out.");
          }
        }
        return { response, payload };
      })(),
      /** @type {Promise<never>} */ (new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error("Request timed out. Server completion is unknown; abort does not cancel server work."));
        }, 15_000);
      })),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** @param {{ codeSent?: boolean, challengeId?: string } | null} result
 * @returns {result is { codeSent: true, challengeId: string }} */
function validChallenge(result) {
  return result && result.codeSent === true
    && typeof result.challengeId === "string" && challengePattern.test(result.challengeId)
    && Object.keys(result).length === 2;
}

/** @param {DashboardData | null} data */
function validDashboard(data) {
  if (!data || data.authenticated !== true) return false;
  const fields = {
    aggregates: ["AggregateDate", "Metric", "Module", "PageKey"],
    feedback: ["Module", "Vote"],
    behaviorChanges: ["ChangedAt", "Module", "ChangeKind", "SettingKey"],
    adaptationStatus: ["Module", "AdaptationStatus"],
  };
  const validRows = Object.entries(fields).every(([key, names]) =>
    Array.isArray(data[key]) && data[key].every((item) => {
      if (!item || !names.every((name) => typeof item[name] === "string")) return false;
      if (key === "aggregates" || key === "feedback") {
        return (Number.isSafeInteger(item.Total) && item.Total >= 0)
          || (typeof item.Total === "string" && /^\d+$/.test(item.Total));
      }
      if (key === "behaviorChanges") {
        return ["PreviousValue", "NewValue"].every((name) =>
          item[name] === null || typeof item[name] === "string");
      }
      return ["guide", "fit"].includes(item.Module)
        && ["enabled", "disabled", "unavailable"].includes(item.AdaptationStatus);
    }));
  if (!validRows || typeof data.guideQualityGate !== "boolean"
    || !validGuidePolicy(data.guidePolicy) || !validEvaluation(data.guideEvaluation)) return false;
  const evaluation = data.guideEvaluation;
  // An approval must refer to the same enabled experiment policy shown here.
  return !evaluation || evaluation.status !== "pending"
    || (data.guidePolicy !== null && data.guidePolicy.Enabled
      && data.guidePolicy.ActiveLimit === evaluation.currentLimit
      && data.guidePolicy.ExperimentStart !== null
      && data.guidePolicy.PolicyVersion === evaluation.policyVersion
      && data.guideQualityGate);
}

/** @param {GuidePolicy | null} policy */
function validGuidePolicy(policy) {
  if (policy === null) return true; // Storage unavailable is a legitimate fallback.
  if (!policy || typeof policy !== "object" || Array.isArray(policy)
    || ![true, false, 0, 1].includes(policy.Enabled)
    || ![5, 3].includes(policy.ActiveLimit)
    || !Number.isSafeInteger(policy.PolicyVersion) || policy.PolicyVersion < 1
    || typeof policy.CorpusGeneration !== "string"
    || !/^(0|[1-9][0-9]{0,18})$/.test(policy.CorpusGeneration)
    || !(policy.ExperimentStart === null
      || (typeof policy.ExperimentStart === "string"
        && Number.isFinite(Date.parse(policy.ExperimentStart))))) return false;
  return policy.Enabled
    ? (policy.ActiveLimit === 5 ? policy.ExperimentStart !== null : policy.ExperimentStart === null)
    : policy.ActiveLimit === 5 && policy.ExperimentStart === null;
}

/** @param {GuideEvaluation | null} evaluation */
function validEvaluation(evaluation) {
  if (evaluation === null) return true;
  if (!evaluation || typeof evaluation !== "object" || Array.isArray(evaluation)) return false;
  if (evaluation.status === "not_ready") return Object.keys(evaluation).length === 1;
  if (!["pending", "ineligible"].includes(evaluation.status)
    || typeof evaluation.experimentId !== "string" || !experimentPattern.test(evaluation.experimentId)
    || !Number.isSafeInteger(evaluation.policyVersion) || evaluation.policyVersion < 1
    || evaluation.currentLimit !== 5 || evaluation.proposedLimit !== 3
    || !evaluation.evidence?.quality
    || !Object.values(evaluation.evidence.quality).every((value) => typeof value === "boolean")
    || !Number.isSafeInteger(evaluation.evidence.durationDays) || evaluation.evidence.durationDays < 1
    || !evaluation.gate || typeof evaluation.gate.eligible !== "boolean"
    || typeof evaluation.gate.reason !== "string"
    || Object.keys(evaluation.gate).sort().join(",") !== "eligible,reason") return false;
  // Reuse the server's pure validator/gates, not truthiness or UI-only thresholds.
  const gate = evaluateAdaptationPromotion(evaluation.evidence);
  return gate.reason !== "invalid_aggregate_evidence"
    && gate.eligible === evaluation.gate.eligible && gate.reason === evaluation.gate.reason
    && (evaluation.status === "pending") === gate.eligible;
}

function restoreLogin() {
  controlBusy = false;
  challengeId = "";
  pendingCandidate = null;
  corpusGeneration = null;
  if (login instanceof HTMLFormElement) {
    login.reset();
    login.hidden = false;
  }
  if (verify instanceof HTMLFormElement) {
    verify.reset();
    verify.hidden = true;
  }
  hideDashboard();
  const username = document.querySelector("#owner-username");
  if (username instanceof HTMLElement) username.focus();
}

/** @param {string} message */
function recoverUnconfirmedSignIn(message) {
  authenticationUncertain = true;
  if (logout instanceof HTMLButtonElement) logout.hidden = false;
  restoreLogin();
  setStatus(`${message} If a request stalled or failed in transport, it may still complete and set a cookie; abort does not mean the server cancelled it. Sign out or start a fresh sign-in below.`);
}

/** @param {HTMLTableRowElement} row @param {(string | number | null)[]} values */
function appendCells(row, values) {
  for (const value of values) {
    const cell = document.createElement("td");
    cell.className = "p-3";
    cell.textContent = String(value ?? "");
    row.append(cell);
  }
}

/** @param {DashboardData} data */
function showDashboard(data) {
  if (!(dashboard instanceof HTMLElement) || !(login instanceof HTMLFormElement)
    || !(verify instanceof HTMLFormElement) || !(aggregates instanceof HTMLElement)
    || !(feedback instanceof HTMLElement) || !(changes instanceof HTMLElement)) return;
  aggregates.replaceChildren();
  feedback.replaceChildren();
  changes.replaceChildren();
  for (const item of data.aggregates || []) {
    const row = document.createElement("tr");
    appendCells(row, [
      String(item.AggregateDate || "").slice(0, 10),
      item.Metric === "resume_download_link_click"
        ? "Resume download link click"
        : item.Metric,
      item.Module,
      item.PageKey,
      item.Total,
    ]);
    row.lastElementChild?.classList.add("text-right");
    aggregates.append(row);
  }
  for (const item of data.feedback || []) {
    const row = document.createElement("tr");
    appendCells(row, [item.Module, item.Vote, item.Total]);
    row.lastElementChild?.classList.add("text-right");
    feedback.append(row);
  }
  for (const item of data.behaviorChanges || []) {
    const entry = document.createElement("li");
    entry.textContent = `${item.ChangedAt}: ${item.Module} ${item.ChangeKind} ${item.SettingKey} (${item.PreviousValue} → ${item.NewValue})`;
    changes.append(entry);
  }
  if (adaptationStatus instanceof HTMLElement) {
    corpusGeneration = typeof data.guidePolicy?.CorpusGeneration === "string"
      ? data.guidePolicy.CorpusGeneration : null;
    const modules = (data.adaptationStatus || [])
      .map((item) => `${item.Module}: ${item.AdaptationStatus}`)
      .join("; ");
    adaptationStatus.textContent = modules
      ? `Adaptation status — ${modules}. ${!data.guidePolicy
        ? "Guide policy storage is unavailable; baseline is used."
        : data.guidePolicy.Enabled && !data.guideQualityGate
          ? "Guide quality gate is off; baseline is used."
          : `Guide corpus generation ${corpusGeneration ?? "unavailable"}; policy version ${data.guidePolicy.PolicyVersion}; stable evidence limit ${data.guidePolicy.ActiveLimit}${data.guidePolicy.Enabled && data.guidePolicy.ExperimentStart ? "; experiment compares limits 5 and 3" : ""}.`}`
      : "Adaptation status is unavailable.";
  }
  if (evaluationArea instanceof HTMLElement && approveButton instanceof HTMLButtonElement) {
    evaluationArea.replaceChildren();
    pendingCandidate = null;
    approveButton.disabled = true;
    const evaluation = data.guideEvaluation;
    /** @param {string} text */
    const addLine = (text) => {
      const line = document.createElement("p");
      line.textContent = text;
      evaluationArea.append(line);
    };
    if (!evaluation) {
      addLine("Candidate evaluation is unavailable.");
    } else if (evaluation.status === "not_ready") {
      addLine("No completed candidate evaluation is available.");
    } else {
      addLine(`Current limit: ${evaluation.currentLimit}; proposed limit: ${evaluation.proposedLimit}. Gate: ${evaluation.gate.reason}.`);
      for (const [label, arm] of [["Baseline", evaluation.evidence.baseline], ["Candidate", evaluation.evidence.candidate]]) {
        addLine(`${label}: ${arm.responses} responses, ${arm.votes} votes, ${arm.upVotes} positive; halves: ${arm.halves.map((half) => `${half.responses} responses / ${half.votes} votes / ${half.upVotes} positive`).join("; ")}.`);
      }
      addLine(`Quality checks: ${Object.entries(evaluation.evidence.quality).map(([key, value]) => `${key === "provenanceValid" ? "corpus self-consistency (not independent provenance)" : key}: ${value ? "passed" : "failed"}`).join("; ")}.`);
      if (evaluation.status === "pending") {
        pendingCandidate = { experimentId: evaluation.experimentId, policyVersion: evaluation.policyVersion };
        approveButton.disabled = false;
      }
    }
  }
  login.hidden = true;
  verify.hidden = true;
  dashboard.hidden = false;
  dashboardConfirmed = true;
  syncControls();
  if (logout instanceof HTMLButtonElement) logout.hidden = false;
}

async function loadDashboard(epoch = authEpoch) {
  const requestId = ++dashboardRequest;
  const { response, payload } = await boundedFetch("/.netlify/functions/owner-dashboard", {
    credentials: "same-origin",
    cache: "no-store",
  });
  if (epoch !== authEpoch || signingOut || requestId !== dashboardRequest) return null;
  if (response.status === 401) {
    hideDashboard();
    return false;
  }
  if (!response.ok) {
    hideDashboard();
    throw new Error("Dashboard is unavailable; state was not confirmed.");
  }
  if (!validDashboard(payload)) {
    hideDashboard();
    throw new Error("Dashboard response was not confirmed. Sign out or start a fresh sign-in.");
  }
  showDashboard(payload);
  return true;
}

/** @param {Record<string, FormDataEntryValue | null>} payload */
async function postAuth(payload) {
  const { response, payload: result } = await boundedFetch("/.netlify/functions/owner-auth", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const error = new Error(result?.error || "Sign-in failed.");
    // Only this explicit rejection establishes that verification did not issue a session.
    if (payload.action === "verify" && response.status === 401
      && result?.error === "Sign-in code is invalid or expired.") {
      error.name = "InvalidOtpError";
    }
    throw error;
  }
  return result;
}

login?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!(login instanceof HTMLFormElement) || authBusy) return;
  const formData = new FormData(login);
  ++authEpoch;
  setAuthBusy(true);
  setStatus("Checking credentials and sending a code…");
  try {
    const result = await postAuth({
      action: "login",
      username: formData.get("username"),
      password: formData.get("password"),
    });
    if (!validChallenge(result)) throw new Error("Code delivery was not confirmed. Retry your credentials to request a fresh sign-in code.");
    challengeId = result.challengeId;
    login.hidden = true;
    if (verify instanceof HTMLFormElement) verify.hidden = false;
    setStatus("A sign-in code was sent to the configured owner email address.");
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "Sign-in failed. Retry your credentials.");
  } finally {
    setAuthBusy(false);
  }
});

verify?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!(verify instanceof HTMLFormElement) || authBusy || !challengeId) return;
  const code = new FormData(verify).get("code");
  const epoch = ++authEpoch;
  setAuthBusy(true);
  setStatus("Verifying code…");
  try {
    const result = await postAuth({ action: "verify", challengeId, code });
    if (result?.authenticated !== true || Object.keys(result).length !== 1) {
      throw new Error("Verification was not confirmed.");
    }
    challengeId = "";
    try {
      if (!await loadDashboard(epoch)) {
        recoverUnconfirmedSignIn("Sign-in was not confirmed.");
        return;
      }
      setStatus("Signed in.");
    } catch {
      recoverUnconfirmedSignIn("Sign-in was not confirmed because the dashboard could not load.");
    }
  } catch (error) {
    if (error instanceof Error && error.name === "InvalidOtpError") {
      setStatus(`${error.message} Retry a valid code, send another code, or choose Start a fresh sign-in.`);
    } else {
      recoverUnconfirmedSignIn("Code verification could not be confirmed.");
    }
  } finally {
    setAuthBusy(false);
  }
});

document.querySelector("[data-owner-resend]")?.addEventListener("click", async () => {
  if (!challengeId || authBusy) return;
  const previousChallengeId = challengeId;
  try {
    const result = await postAuth({ action: "resend", challengeId: previousChallengeId });
    if (challengeId !== previousChallengeId) return;
    if (!validChallenge(result)) throw new Error("Code delivery was not confirmed.");
    challengeId = result.challengeId;
    setStatus("A new sign-in code was sent.");
  } catch {
    if (challengeId !== previousChallengeId) return;
    setStatus("A new code could not be sent. Choose Start a fresh sign-in to enter your credentials and request a new challenge.");
  }
});

document.querySelector("[data-owner-restart]")?.addEventListener("click", () => {
  if (authBusy) return;
  ++authEpoch;
  restoreLogin();
  setStatus("Enter the owner credentials to request a fresh email sign-in code.");
});

logout?.addEventListener("click", async () => {
  if (authBusy) return;
  ++authEpoch;
  ++dashboardRequest;
  signingOut = true;
  hideDashboard();
  setAuthBusy(true);
  setStatus("Signing out…");
  try {
    const result = await postAuth({ action: "logout" });
    if (result?.authenticated !== false || Object.keys(result).length !== 1) {
      throw new Error("Sign-out was not confirmed.");
    }
    if (logout instanceof HTMLButtonElement) logout.hidden = !authenticationUncertain;
    setStatus(authenticationUncertain
      ? "The current browser sign-out request succeeded, but it does not establish revocation of the earlier unresolved session."
      : "Signed out.");
  } catch {
    authenticationUncertain = true;
    if (logout instanceof HTMLButtonElement) logout.hidden = false;
    setStatus("Server-side sign-out could not be confirmed. This browser's session may remain active if no response reached it. A copied session cookie may still work. A stalled request may still complete; abort does not cancel server work.");
  } finally {
    restoreLogin();
    signingOut = false;
    setAuthBusy(false);
  }
});

document.querySelector("[data-owner-export]")?.addEventListener("click", async () => {
  if (!dashboardConfirmed || authBusy || signingOut || controlBusy) return;
  const epoch = authEpoch;
  try {
    const response = await fetch("/.netlify/functions/owner-export", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
    });
    if (epoch !== authEpoch || authBusy || signingOut) return;
    if (!response.ok) throw new Error("Export is unavailable.");
    const blob = await response.blob();
    if (epoch !== authEpoch || authBusy || signingOut) return;
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "portfolio-activity.json";
    link.click();
    URL.revokeObjectURL(url);
    setStatus("Activity export downloaded.");
  } catch {
    if (epoch !== authEpoch || authBusy || signingOut) return;
    setStatus("Export is unavailable.");
  }
});

approveButton?.addEventListener("click", () => {
  if (dashboardConfirmed && !authBusy && !signingOut && !controlBusy
    && pendingCandidate && confirmDialog instanceof HTMLDialogElement) confirmDialog.showModal();
});
document.querySelector("[data-guide-cancel]")?.addEventListener("click", () => {
  if (confirmDialog instanceof HTMLDialogElement) confirmDialog.close();
});
confirmApproval?.addEventListener("click", async () => {
  if (!pendingCandidate || !(confirmApproval instanceof HTMLButtonElement)
    || !dashboardConfirmed || authBusy || signingOut || controlBusy) return;
  const candidate = pendingCandidate;
  await saveControl({ action: "approve", module: "guide", ...candidate });
});

/** @param {ControlRequest} request */
async function saveControl(request) {
  // Capture at invocation, never after a control response (logout may intervene).
  const epoch = ++authEpoch;
  ++dashboardRequest;
  controlBusy = true;
  syncControls();
  const current = () => epoch === authEpoch && !authBusy && !signingOut;
  const label = request.action === "approve" ? "Approval" : "Adaptation control";
  setStatus(`Saving ${label.toLowerCase()}…`);
  let acknowledged = false;
  try {
    const { response, payload } = await boundedFetch("/.netlify/functions/owner-control", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(request),
    });
    if (!current()) return;
    acknowledged = response.ok && payload?.updated === true
      && payload.action === request.action && payload.module === request.module
      && Object.keys(payload).sort().join(",") === "action,module,updated";
  } catch {
    if (!current()) return;
  }
  if (!current()) return;
  hideDashboard();
  if (!acknowledged) {
    setStatus(`${label} was not confirmed; the change may have completed on the server. Reloading authoritative state before any retry…`);
  }
  let reloaded = false;
  try {
    reloaded = await loadDashboard(epoch) === true;
    if (!current()) return;
  } catch {
    if (!current()) return;
  } finally {
    // Do not let an old request alter controls in a newer authenticated epoch.
    if (current()) {
      controlBusy = false;
      syncControls();
    }
  }
  if (!current()) return;
  if (acknowledged && reloaded) {
    setStatus(`${label} saved; dashboard reloaded.`);
  } else {
    if (!reloaded) hideDashboard();
    setStatus(`${label} was not confirmed; the change may have completed on the server. ${reloaded
      ? "Review the reloaded authoritative state before retrying."
      : "Dashboard state is unconfirmed. Sign out or sign in again to reload before retrying."}`);
  }
}

document.querySelectorAll("[data-owner-control]").forEach((button) => {
  button.addEventListener("click", async () => {
    if (!(button instanceof HTMLButtonElement) || button.disabled
      || !dashboardConfirmed || authBusy || signingOut || controlBusy) return;
    const isEnable = button.dataset.ownerControl === "enable";
    if (isEnable && (!corpusGeneration || !window.confirm(`Confirm retrieval-quality review for Guide corpus generation ${corpusGeneration}? A new 28-day experiment will begin.`))) return;
    await saveControl({
      action: button.dataset.ownerControl,
      module: button.dataset.module,
      ...(isEnable ? { corpusGeneration, qualityReviewed: true } : {}),
    });
  });
});

const initialEpoch = authEpoch;
loadDashboard(initialEpoch)
  .then((authenticated) => {
    if (initialEpoch !== authEpoch) return;
    if (!authenticated) {
      if (login instanceof HTMLFormElement) login.hidden = false;
      if (verify instanceof HTMLFormElement) verify.hidden = true;
      setStatus("Enter the owner credentials to receive an email sign-in code.");
    }
  })
  .catch((error) => {
    if (initialEpoch !== authEpoch) return;
    hideDashboard();
    if (logout instanceof HTMLButtonElement) logout.hidden = false;
    setStatus(error instanceof Error ? error.message : "Dashboard is unavailable.");
  });
syncControls();
