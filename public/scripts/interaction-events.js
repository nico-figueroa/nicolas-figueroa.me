(() => {
  const endpoint = "/.netlify/functions/interaction-event";
  const pathname = window.location.pathname.replace(/\/+$/, "") || "/";
  const pathParts = pathname.split("/").filter(Boolean);
  const module = pathname === "/the-guide"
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
      navigator.sendBeacon(endpoint, new Blob([body], { type: "application/json" }));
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

  document.addEventListener("click", (event) => {
    const anchor = event.target instanceof Element
      ? event.target.closest("a[download]")
      : null;
    if (!anchor || new URL(anchor.href, window.location.href).pathname !== "/evidence/resume-pdf.pdf") {
      return;
    }
    record("resume_download_link_click", "resume", "resume");
  }, { capture: true });
})();
