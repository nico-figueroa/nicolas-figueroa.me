// Handles the owner dashboard functionality, including authentication, control synchronization, and guide evaluation.

import { evaluateAdaptationPromotion } from "../server/adaptation-policy.mjs";
import {
  acceptInvite,
  handleAuthCallback,
  login as identityLogin,
  logout as identityLogout,
  requestPasswordRecovery,
  updateUser,
} from "@netlify/identity"; // Handles authentication and user management via Netlify Identity.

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
const invite = document.querySelector("[data-owner-invite]");
const recovery = document.querySelector("[data-owner-recovery]");
const dashboard = document.querySelector("[data-owner-dashboard]");
const status = document.querySelector("[data-owner-status]");
const logout = document.querySelector("[data-owner-logout]");
const aggregates = document.querySelector("[data-owner-aggregates]");
const feedback = document.querySelector("[data-owner-feedback]");
const changes = document.querySelector("[data-owner-changes]");
const adaptationStatus = document.querySelector(
  "[data-owner-adaptation-status]",
);
const evaluationArea = document.querySelector("[data-guide-evaluation]");
const approveButton = document.querySelector("[data-guide-approve]");
const confirmDialog = document.querySelector("[data-guide-confirm]");
const confirmApproval = document.querySelector("[data-guide-confirm-approve]");
/** @type {Record<string, string>} */
const METRIC_LABELS = {
  page_view: "Page view",
  ai_request: "AI request",
  resume_download_link_click: "Resume download link click",
  link_click: "Link click",
};
/** @type {Record<string, string>} */
const LINK_CATEGORY_LABELS = {
  "internal-navigation": "Internal navigation",
  "evidence-download": "Evidence document",
  "resume-download": "Resume PDF",
  linkedin: "LinkedIn",
  github: "GitHub",
  email: "Email",
  youtube: "YouTube",
  "project-demo": "Project demo",
  "external-other": "Other external site",
};
/** @type {{ experimentId: string, policyVersion: number } | null} */
let pendingCandidate = null;
/** @type {string | null} */
let corpusGeneration = null;
let inviteToken = null;
let authBusy = false;
let authEpoch = 0;
let dashboardRequest = 0;
let dashboardConfirmed = false;
let controlBusy = false;
let signingOut = false;
const experimentPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Synchronizes the state of dashboard controls based on authentication and dashboard status.
function syncControls() {
  const blocked = !dashboardConfirmed || authBusy || signingOut || controlBusy;
  document
    .querySelectorAll("[data-owner-control], [data-owner-export]")
    .forEach((button) => {
      if (button instanceof HTMLButtonElement) {
        button.disabled =
          blocked ||
          (button.dataset.ownerControl === "enable" &&
            (!corpusGeneration || !dashboardConfirmed));
      }
    });
  if (approveButton instanceof HTMLButtonElement)
    approveButton.disabled = blocked || !pendingCandidate;
  if (confirmApproval instanceof HTMLButtonElement)
    confirmApproval.disabled = blocked || !pendingCandidate;
}
// Hides the dashboard and resets relevant state variables.
function hideDashboard() {
  dashboardConfirmed = false;
  pendingCandidate = null;
  corpusGeneration = null;
  if (dashboard instanceof HTMLElement) dashboard.hidden = true;
  if (confirmDialog instanceof HTMLDialogElement) confirmDialog.close();
  evaluationArea?.replaceChildren();
  syncControls();
}

// Sets the status message in the dashboard.
/** @param {string} message */
function setStatus(message) {
  if (status instanceof HTMLElement) {
    status.textContent = message;
  }
}

// Generates a user-friendly error message for identity-related errors.
function identityErrorMessage(error, fallback) {
  if (
    error instanceof Error &&
    /invalid_grant/i.test(error.message) &&
    /email not confirmed/i.test(error.message)
  ) {
    return "This Netlify Identity email is not confirmed. Confirm it from the Identity email or dashboard, then retry sign-in or request a password reset. For first-time setup, use a fresh invitation link.";
  }
  return error instanceof Error ? error.message : fallback;
}

/** @param {boolean} busy */
function setAuthBusy(busy) {
  authBusy = busy;
  syncControls();
  for (const form of [login, invite, recovery]) {
    form?.querySelectorAll("input, button").forEach((control) => {
      if (control instanceof HTMLElement && "disabled" in control)
        control.disabled = busy;
    });
  }
  for (const button of [
    logout,
    document.querySelector("[data-owner-resend]"),
    document.querySelector("[data-owner-restart]"),
  ]) {
    if (button instanceof HTMLButtonElement) button.disabled = busy;
  }
  if (!busy && login instanceof HTMLFormElement && !login.hidden) {
    const email = document.querySelector("#owner-email");
    if (email instanceof HTMLElement) email.focus();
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
          response = await fetch(url, {
            ...options,
            signal: controller.signal,
          });
        } catch {
          throw new Error(
            "Request could not be confirmed. Retry or use Sign out; server completion is unknown.",
          );
        }
        // Include body consumption: headers alone do not settle verification.
        let payload = null;
        if (!(response.status === 401 && url.endsWith("owner-dashboard"))) {
          try {
            payload = await response.json();
          } catch {
            throw new Error(
              "Response could not be read. Retry or use Sign out.",
            );
          }
        }
        return { response, payload };
      })(),
      /** @type {Promise<never>} */ (
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(
              new Error(
                "Request timed out. Server completion is unknown; abort does not cancel server work.",
              ),
            );
          }, 15_000);
        })
      ),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// Validates the structure and content of the dashboard data object.
/** @param {DashboardData | null} data */
function validDashboard(data) {
  if (!data || data.authenticated !== true) return false;
  const fields = {
    aggregates: ["AggregateDate", "Metric", "Module", "PageKey"],
    feedback: ["Module", "Vote"],
    behaviorChanges: ["ChangedAt", "Module", "ChangeKind", "SettingKey"],
    adaptationStatus: ["Module", "AdaptationStatus"],
  };
  const validRows = Object.entries(fields).every(
    ([key, names]) =>
      Array.isArray(data[key]) &&
      data[key].every((item) => {
        if (!item || !names.every((name) => typeof item[name] === "string"))
          return false;
        if (key === "aggregates" || key === "feedback") {
          return (
            (Number.isSafeInteger(item.Total) && item.Total >= 0) ||
            (typeof item.Total === "string" && /^\d+$/.test(item.Total))
          );
        }
        if (key === "behaviorChanges") {
          return ["PreviousValue", "NewValue"].every(
            (name) => item[name] === null || typeof item[name] === "string",
          );
        }
        return (
          ["guide", "fit"].includes(item.Module) &&
          ["enabled", "disabled", "unavailable"].includes(item.AdaptationStatus)
        );
      }),
  );
  if (
    !validRows ||
    typeof data.guideQualityGate !== "boolean" ||
    !validGuidePolicy(data.guidePolicy) ||
    !validEvaluation(data.guideEvaluation)
  )
    return false;
  const evaluation = data.guideEvaluation;
  // An approval must refer to the same enabled experiment policy shown here.
  return (
    !evaluation ||
    evaluation.status !== "pending" ||
    (data.guidePolicy !== null &&
      data.guidePolicy.Enabled &&
      data.guidePolicy.ActiveLimit === evaluation.currentLimit &&
      data.guidePolicy.ExperimentStart !== null &&
      data.guidePolicy.PolicyVersion === evaluation.policyVersion &&
      data.guideQualityGate)
  );
}

// Validates the structure and content of a guide policy object.
/** @param {GuidePolicy | null} policy */
function validGuidePolicy(policy) {
  if (policy === null) return true; // Storage unavailable is a legitimate fallback.
  if (
    !policy ||
    typeof policy !== "object" ||
    Array.isArray(policy) ||
    ![true, false, 0, 1].includes(policy.Enabled) ||
    ![5, 3].includes(policy.ActiveLimit) ||
    !Number.isSafeInteger(policy.PolicyVersion) ||
    policy.PolicyVersion < 1 ||
    typeof policy.CorpusGeneration !== "string" ||
    !/^(0|[1-9][0-9]{0,18})$/.test(policy.CorpusGeneration) ||
    !(
      policy.ExperimentStart === null ||
      (typeof policy.ExperimentStart === "string" &&
        Number.isFinite(Date.parse(policy.ExperimentStart)))
    )
  )
    return false;
  return policy.Enabled
    ? policy.ActiveLimit === 5
      ? policy.ExperimentStart !== null
      : policy.ExperimentStart === null
    : policy.ActiveLimit === 5 && policy.ExperimentStart === null;
}

// Validates the structure and content of a guide evaluation object.
/** @param {GuideEvaluation | null} evaluation */
function validEvaluation(evaluation) {
  if (evaluation === null) return true;
  if (
    !evaluation ||
    typeof evaluation !== "object" ||
    Array.isArray(evaluation)
  )
    return false;
  if (evaluation.status === "not_ready")
    return Object.keys(evaluation).length === 1;
  if (
    !["pending", "ineligible"].includes(evaluation.status) ||
    typeof evaluation.experimentId !== "string" ||
    !experimentPattern.test(evaluation.experimentId) ||
    !Number.isSafeInteger(evaluation.policyVersion) ||
    evaluation.policyVersion < 1 ||
    evaluation.currentLimit !== 5 ||
    evaluation.proposedLimit !== 3 ||
    !evaluation.evidence?.quality ||
    !Object.values(evaluation.evidence.quality).every(
      (value) => typeof value === "boolean",
    ) ||
    !Number.isSafeInteger(evaluation.evidence.durationDays) ||
    evaluation.evidence.durationDays < 1 ||
    !evaluation.gate ||
    typeof evaluation.gate.eligible !== "boolean" ||
    typeof evaluation.gate.reason !== "string" ||
    Object.keys(evaluation.gate).sort().join(",") !== "eligible,reason"
  )
    return false;
  // Reuse the server's pure validator/gates, not truthiness or UI-only thresholds.
  const gate = evaluateAdaptationPromotion(evaluation.evidence);
  return (
    gate.reason !== "invalid_aggregate_evidence" &&
    gate.eligible === evaluation.gate.eligible &&
    gate.reason === evaluation.gate.reason &&
    (evaluation.status === "pending") === gate.eligible
  );
}

// Restores the login form and resets relevant state variables.
function restoreLogin() {
  controlBusy = false;
  inviteToken = null;
  pendingCandidate = null;
  corpusGeneration = null;
  if (login instanceof HTMLFormElement) {
    login.reset();
    login.hidden = false;
  }
  if (invite instanceof HTMLFormElement) {
    invite.reset();
    invite.hidden = true;
  }
  if (recovery instanceof HTMLFormElement) {
    recovery.reset();
    recovery.hidden = true;
  }
  hideDashboard();
  const email = document.querySelector("#owner-email");
  if (email instanceof HTMLElement) email.focus();
}

// Appends table cells to a row based on the provided values.
/** @param {HTMLTableRowElement} row @param {(string | number | null)[]} values */
function appendCells(row, values) {
  for (const value of values) {
    const cell = document.createElement("td");
    cell.className = "p-3";
    cell.textContent = String(value ?? "");
    row.append(cell);
  }
}

// Displays the dashboard with the provided data, populating aggregates, feedback, and behavior changes.
/** @param {DashboardData} data */
function showDashboard(data) {
  if (
    !(dashboard instanceof HTMLElement) ||
    !(login instanceof HTMLFormElement) ||
    !(invite instanceof HTMLFormElement) ||
    !(recovery instanceof HTMLFormElement) ||
    !(aggregates instanceof HTMLElement) ||
    !(feedback instanceof HTMLElement) ||
    !(changes instanceof HTMLElement)
  )
    return;
  aggregates.replaceChildren();
  feedback.replaceChildren();
  changes.replaceChildren();
  for (const item of data.aggregates || []) {
    const row = document.createElement("tr");
    const linkClick = item.Metric === "link_click";
    appendCells(row, [
      String(item.AggregateDate || "").slice(0, 10),
      METRIC_LABELS[item.Metric] || item.Metric,
      item.Module,
      linkClick
        ? LINK_CATEGORY_LABELS[item.PageKey.replace(/^link-/, "")] ||
          item.PageKey
        : item.PageKey,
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
    corpusGeneration =
      typeof data.guidePolicy?.CorpusGeneration === "string"
        ? data.guidePolicy.CorpusGeneration
        : null;
    const modules = (data.adaptationStatus || [])
      .map((item) => `${item.Module}: ${item.AdaptationStatus}`)
      .join("; ");
    adaptationStatus.textContent = modules
      ? `Adaptation status — ${modules}. ${
          !data.guidePolicy
            ? "Guide policy storage is unavailable; baseline is used."
            : data.guidePolicy.Enabled && !data.guideQualityGate
              ? "Guide quality gate is off; baseline is used."
              : `Guide corpus generation ${corpusGeneration ?? "unavailable"}; policy version ${data.guidePolicy.PolicyVersion}; stable evidence limit ${data.guidePolicy.ActiveLimit}${data.guidePolicy.Enabled && data.guidePolicy.ExperimentStart ? "; experiment compares limits 5 and 3" : ""}.`
        }`
      : "Adaptation status is unavailable.";
  }
  if (
    evaluationArea instanceof HTMLElement &&
    approveButton instanceof HTMLButtonElement
  ) {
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
      addLine(
        `Current limit: ${evaluation.currentLimit}; proposed limit: ${evaluation.proposedLimit}. Gate: ${evaluation.gate.reason}.`,
      );
      for (const [label, arm] of [
        ["Baseline", evaluation.evidence.baseline],
        ["Candidate", evaluation.evidence.candidate],
      ]) {
        addLine(
          `${label}: ${arm.responses} responses, ${arm.votes} votes, ${arm.upVotes} positive; halves: ${arm.halves.map((half) => `${half.responses} responses / ${half.votes} votes / ${half.upVotes} positive`).join("; ")}.`,
        );
      }
      addLine(
        `Quality checks: ${Object.entries(evaluation.evidence.quality)
          .map(
            ([key, value]) =>
              `${key === "provenanceValid" ? "corpus self-consistency (not independent provenance)" : key}: ${value ? "passed" : "failed"}`,
          )
          .join("; ")}.`,
      );
      if (evaluation.status === "pending") {
        pendingCandidate = {
          experimentId: evaluation.experimentId,
          policyVersion: evaluation.policyVersion,
        };
        approveButton.disabled = false;
      }
    }
  }
  login.hidden = true;
  invite.hidden = true;
  recovery.hidden = true;
  dashboard.hidden = false;
  dashboardConfirmed = true;
  syncControls();
  if (logout instanceof HTMLButtonElement) logout.hidden = false;
}

async function loadDashboard(epoch = authEpoch) {
  const requestId = ++dashboardRequest;
  const { response, payload } = await boundedFetch(
    "/.netlify/functions/owner-dashboard",
    {
      credentials: "same-origin",
      cache: "no-store",
    },
  );
  if (epoch !== authEpoch || signingOut || requestId !== dashboardRequest)
    return null;
  if (response.status === 401) {
    hideDashboard();
    return false;
  }
  if (response.status === 403) {
    hideDashboard();
    if (logout instanceof HTMLButtonElement) logout.hidden = false;
    throw new Error("This Netlify Identity account is missing the owner role.");
  }
  if (!response.ok) {
    hideDashboard();
    throw new Error("Dashboard is unavailable; state was not confirmed.");
  }
  if (!validDashboard(payload)) {
    hideDashboard();
    throw new Error(
      "Dashboard response was not confirmed. Sign out or start a fresh sign-in.",
    );
  }
  showDashboard(payload);
  return true;
}

login?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!(login instanceof HTMLFormElement) || authBusy) return;
  const formData = new FormData(login);
  ++authEpoch;
  setAuthBusy(true);
  setStatus("Signing in with Netlify Identity…");
  try {
    await identityLogin(
      String(formData.get("email") || ""),
      String(formData.get("password") || ""),
    );
    const epoch = authEpoch;
    if (!(await loadDashboard(epoch)))
      throw new Error("Sign-in did not authorize the owner dashboard.");
    setStatus("Signed in.");
  } catch (error) {
    setStatus(identityErrorMessage(error, "Sign-in failed."));
  } finally {
    setAuthBusy(false);
  }
});

document
  .querySelector("[data-owner-recover]")
  ?.addEventListener("click", async () => {
    if (!(login instanceof HTMLFormElement) || authBusy) return;
    const email = String(new FormData(login).get("email") || "").trim();
    if (!email) {
      setStatus("Enter the owner email first.");
      document.querySelector("#owner-email")?.focus();
      return;
    }
    setAuthBusy(true);
    setStatus("Sending a Netlify Identity password reset email…");
    try {
      await requestPasswordRecovery(email);
      setStatus(
        "If that Identity account exists, Netlify sent a password reset email.",
      );
    } catch (error) {
      setStatus(
        identityErrorMessage(
          error,
          "The password reset email could not be sent.",
        ),
      );
    } finally {
      setAuthBusy(false);
    }
  });

invite?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!(invite instanceof HTMLFormElement) || authBusy || !inviteToken) return;
  const password = String(new FormData(invite).get("password") || "");
  const epoch = ++authEpoch;
  setAuthBusy(true);
  setStatus("Creating your Netlify Identity account…");
  try {
    await acceptInvite(inviteToken, password);
    inviteToken = null;
    if (!(await loadDashboard(epoch)))
      throw new Error("The account is not authorized as an owner yet.");
    setStatus("Account created and signed in.");
  } catch (error) {
    setStatus(
      identityErrorMessage(error, "The invitation could not be accepted."),
    );
  } finally {
    setAuthBusy(false);
  }
});

recovery?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!(recovery instanceof HTMLFormElement) || authBusy) return;
  const password = String(new FormData(recovery).get("password") || "");
  const epoch = ++authEpoch;
  setAuthBusy(true);
  setStatus("Saving your new Netlify Identity password…");
  try {
    await updateUser({ password });
    if (!(await loadDashboard(epoch))) {
      throw new Error(
        "The password was saved, but the account is not authorized as an owner yet.",
      );
    }
    setStatus("Password updated. Signed in.");
  } catch (error) {
    setStatus(
      identityErrorMessage(error, "The password could not be updated."),
    );
  } finally {
    setAuthBusy(false);
  }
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
    await identityLogout();
    if (logout instanceof HTMLButtonElement) logout.hidden = true;
    setStatus("Signed out.");
  } catch {
    setStatus(
      "Sign-out could not be confirmed. Try signing out again before leaving this device.",
    );
  } finally {
    restoreLogin();
    signingOut = false;
    setAuthBusy(false);
  }
});

document
  .querySelector("[data-owner-export]")
  ?.addEventListener("click", async () => {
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
  if (
    dashboardConfirmed &&
    !authBusy &&
    !signingOut &&
    !controlBusy &&
    pendingCandidate &&
    confirmDialog instanceof HTMLDialogElement
  )
    confirmDialog.showModal();
});
document.querySelector("[data-guide-cancel]")?.addEventListener("click", () => {
  if (confirmDialog instanceof HTMLDialogElement) confirmDialog.close();
});
confirmApproval?.addEventListener("click", async () => {
  if (
    !pendingCandidate ||
    !(confirmApproval instanceof HTMLButtonElement) ||
    !dashboardConfirmed ||
    authBusy ||
    signingOut ||
    controlBusy
  )
    return;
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
  const label =
    request.action === "approve" ? "Approval" : "Adaptation control";
  setStatus(`Saving ${label.toLowerCase()}…`);
  let acknowledged = false;
  try {
    const { response, payload } = await boundedFetch(
      "/.netlify/functions/owner-control",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(request),
      },
    );
    if (!current()) return;
    acknowledged =
      response.ok &&
      payload?.updated === true &&
      payload.action === request.action &&
      payload.module === request.module &&
      Object.keys(payload).sort().join(",") === "action,module,updated";
  } catch {
    if (!current()) return;
  }
  if (!current()) return;
  hideDashboard();
  if (!acknowledged) {
    setStatus(
      `${label} was not confirmed; the change may have completed on the server. Reloading authoritative state before any retry…`,
    );
  }
  let reloaded = false;
  try {
    reloaded = (await loadDashboard(epoch)) === true;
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
    setStatus(
      `${label} was not confirmed; the change may have completed on the server. ${
        reloaded
          ? "Review the reloaded authoritative state before retrying."
          : "Dashboard state is unconfirmed. Sign out or sign in again to reload before retrying."
      }`,
    );
  }
}

document.querySelectorAll("[data-owner-control]").forEach((button) => {
  button.addEventListener("click", async () => {
    if (
      !(button instanceof HTMLButtonElement) ||
      button.disabled ||
      !dashboardConfirmed ||
      authBusy ||
      signingOut ||
      controlBusy
    )
      return;
    const isEnable = button.dataset.ownerControl === "enable";
    if (
      isEnable &&
      (!corpusGeneration ||
        !window.confirm(
          `Confirm retrieval-quality review for Guide corpus generation ${corpusGeneration}? A new 28-day experiment will begin.`,
        ))
    )
      return;
    await saveControl({
      action: button.dataset.ownerControl,
      module: button.dataset.module,
      ...(isEnable ? { corpusGeneration, qualityReviewed: true } : {}),
    });
  });
});

async function initializeIdentity() {
  const initialEpoch = authEpoch;
  try {
    const callback = await handleAuthCallback();
    if (initialEpoch !== authEpoch) return;
    if (callback?.type === "invite" && callback.token) {
      inviteToken = callback.token;
      if (login instanceof HTMLFormElement) login.hidden = true;
      if (invite instanceof HTMLFormElement) invite.hidden = false;
      if (recovery instanceof HTMLFormElement) recovery.hidden = true;
      setStatus("Choose a password to accept your owner invitation.");
      return;
    }
    if (callback?.type === "recovery") {
      if (login instanceof HTMLFormElement) login.hidden = true;
      if (invite instanceof HTMLFormElement) invite.hidden = true;
      if (recovery instanceof HTMLFormElement) recovery.hidden = false;
      setStatus("Set a new password for your owner account.");
      return;
    }
    const authenticated = await loadDashboard(initialEpoch);
    if (initialEpoch !== authEpoch || authenticated) return;
    if (login instanceof HTMLFormElement) login.hidden = false;
    if (invite instanceof HTMLFormElement) invite.hidden = true;
    if (recovery instanceof HTMLFormElement) recovery.hidden = true;
    setStatus("Sign in with your Netlify Identity owner account.");
  } catch (error) {
    if (initialEpoch !== authEpoch) return;
    hideDashboard();
    if (login instanceof HTMLFormElement) login.hidden = false;
    setStatus(identityErrorMessage(error, "Dashboard is unavailable."));
  }
}

initializeIdentity();
syncControls();
