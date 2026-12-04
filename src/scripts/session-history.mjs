// session-history.mjs - Keeps Guide and Fit results in browser sessionStorage so
// they can be reopened until the browser session ends. Nothing is sent to the
// server and nothing is written to persistent browser storage.

export const SESSION_HISTORY_LIMIT = 10;
export const FIT_HISTORY_KEY = "nico-portfolio:fit-history";
export const GUIDE_HISTORY_KEY = "nico-portfolio:guide-history";

function defaultStorage() {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function defaultId() {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
}

function isEntry(value) {
  return (
    value &&
    typeof value === "object" &&
    typeof value.id === "string" &&
    typeof value.label === "string" &&
    Number.isFinite(value.savedAt) &&
    value.payload &&
    typeof value.payload === "object"
  );
}

export function sessionHistoryLabel(text, maxLength = 80) {
  const line =
    String(text ?? "")
      .split(/\r?\n/)
      .map((part) =>
        part
          .replace(/[#*_`>]+/g, " ")
          .replace(/\s+/g, " ")
          .trim(),
      )
      .find(Boolean) || "";
  return line.length > maxLength
    ? `${line.slice(0, maxLength - 1).trimEnd()}…`
    : line;
}

export function createSessionHistory(
  key,
  {
    storage = defaultStorage(),
    limit = SESSION_HISTORY_LIMIT,
    now = Date.now,
    newId = defaultId,
  } = {},
) {
  function list() {
    if (!storage) return [];
    try {
      const parsed = JSON.parse(storage.getItem(key) || "[]");
      return Array.isArray(parsed)
        ? parsed.filter(isEntry).slice(0, limit)
        : [];
    } catch {
      return [];
    }
  }

  function write(entries) {
    if (!storage) return false;
    // Drop the oldest entries until the list fits the browser's storage quota.
    for (let kept = entries.length; kept > 0; kept -= 1) {
      try {
        storage.setItem(key, JSON.stringify(entries.slice(0, kept)));
        return true;
      } catch {
        // Retry with fewer entries.
      }
    }
    try {
      storage.removeItem(key);
    } catch {
      // Storage is unavailable; the result is still shown for this page view.
    }
    return false;
  }

  return {
    list,
    get(id) {
      return list().find((entry) => entry.id === id) ?? null;
    },
    add(label, payload) {
      const entry = {
        id: newId(),
        savedAt: now(),
        label: sessionHistoryLabel(label) || "Untitled",
        payload,
      };
      write([entry, ...list()].slice(0, limit));
      return entry;
    },
    clear() {
      try {
        storage?.removeItem(key);
      } catch {
        // Nothing to clear.
      }
    },
  };
}

// Renders reopen buttons for each saved entry. `describe` returns the secondary
// text shown after the label (for example a score or source count).
/** @typedef {{ id: string, label: string, savedAt: number, payload: any }} SessionHistoryEntry */
/**
 * @param {HTMLElement} section
 * @param {HTMLElement} list
 * @param {SessionHistoryEntry[]} entries
 * @param {{ describe?: (entry: SessionHistoryEntry) => string, onOpen?: (entry: SessionHistoryEntry) => void, activeId?: string }} [options]
 */
export function renderSessionHistory(
  section,
  list,
  entries,
  { describe = () => "", onOpen, activeId } = {},
) {
  list.replaceChildren();
  for (const entry of entries) {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "session-history-entry";
    if (entry.id === activeId) button.setAttribute("aria-current", "true");
    const title = document.createElement("span");
    title.className = "session-history-label";
    title.textContent = entry.label;
    const meta = document.createElement("span");
    meta.className = "session-history-meta";
    const time = new Date(entry.savedAt).toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
    });
    const detail = describe(entry);
    meta.textContent = detail ? `${time} · ${detail}` : time;
    button.append(title, meta);
    button.addEventListener("click", () => onOpen?.(entry));
    item.append(button);
    list.append(item);
  }
  section.hidden = entries.length === 0;
}
