// Handles interaction events on the client side, including page views and link clicks.

(() => {
  const endpoint = "/.netlify/functions/interaction-event";
  const pathname = window.location.pathname.replace(/\/+$/, "") || "/";
  const pathParts = pathname.split("/").filter(Boolean);
  const module =
    pathname === "/the-guide"
      ? "guide"
      : pathname === "/check-fit"
        ? "fit"
        : pathParts[0] === "resume"
          ? "resume"
          : "site";
  const pageKey = (pathParts.slice(0, 2).join("-") || "home")
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "")
    .slice(0, 48);

  function record(metric, eventModule, eventPageKey) {
    const body = JSON.stringify({
      metric,
      module: eventModule,
      pageKey: eventPageKey,
    });
    if (navigator.sendBeacon) {
      navigator.sendBeacon(
        endpoint,
        new Blob([body], { type: "application/json" }),
      );
      return;
    }
    fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      credentials: "same-origin",
      keepalive: true,
    }).catch(() => {});
  }

  record("page_view", module, pageKey);

  const hostCategories = [
    [/(^|\.)linkedin\.com$/, "linkedin"],
    [/(^|\.)github\.com$/, "github"],
    [/(^|\.)(youtube\.com|youtu\.be)$/, "youtube"],
  ]; // Defines the host categories for external link classification.

  // Only a fixed category is sent; the clicked URL never leaves the browser.
  function linkCategory(anchor, url) {
    if (anchor.dataset.linkCategory === "project-demo") return "project-demo";
    if (url.protocol === "mailto:") return "email";
    if (url.origin === window.location.origin) {
      if (url.pathname === "/evidence/resume-pdf.pdf") return "resume-download";
      if (url.pathname.startsWith("/evidence/")) return "evidence-download";
      return "internal-navigation";
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    const match = hostCategories.find(([pattern]) =>
      pattern.test(url.hostname),
    );
    return match ? match[1] : "external-other";
  }

  document.addEventListener(
    "click",
    (event) => {
      const anchor =
        event.target instanceof Element
          ? event.target.closest("a[href]")
          : null;
      if (!anchor) return;
      let url;
      try {
        url = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }
      const samePageAnchor =
        url.origin === window.location.origin &&
        url.pathname === window.location.pathname &&
        url.hash;
      const category = samePageAnchor ? null : linkCategory(anchor, url);
      if (category) record("link_click", "site", `link-${category}`);
      if (
        anchor.hasAttribute("download") &&
        url.pathname === "/evidence/resume-pdf.pdf"
      ) {
        record("resume_download_link_click", "resume", "resume");
      }
    },
    { capture: true },
  );
})();
