import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { test } from "node:test";

const scriptUrl = new URL(
  "../public/scripts/interaction-events.js",
  import.meta.url,
);
const source = await readFile(scriptUrl, "utf8");

function runTracker(pathname) {
  const beacons = [];
  const listeners = new Map();
  class Element {
    constructor(anchor = null) {
      this.anchor = anchor;
    }

    closest(selector) {
      assert.equal(selector, "a[href]");
      return this.anchor;
    }
  }
  const context = {
    window: {
      location: {
        pathname,
        origin: "https://portfolio.test",
        href: `https://portfolio.test${pathname}?campaign=ignored`,
      },
    },
    document: {
      addEventListener(name, callback, options) {
        listeners.set(name, { callback, options });
      },
    },
    navigator: {
      sendBeacon(endpoint, blob) {
        beacons.push({ endpoint, blob });
        return true;
      },
    },
    Blob,
    Element,
    URL,
  };
  runInNewContext(source, context);
  return { beacons, listeners, Element };
}

async function decodeBeacon(beacon) {
  return JSON.parse(await beacon.blob.text());
}

test("page-view event contains only an aggregate metric, module, and query-free page key", async () => {
  const { beacons } = runTracker("/resume/software/");
  assert.equal(beacons.length, 1);
  assert.equal(beacons[0].endpoint, "/.netlify/functions/interaction-event");
  assert.deepEqual(await decodeBeacon(beacons[0]), {
    metric: "page_view",
    module: "resume",
    pageKey: "resume-software",
  });
});

function anchor(href, { download = false, category } = {}) {
  return {
    href,
    dataset: category ? { linkCategory: category } : {},
    hasAttribute: (name) => name === "download" && download,
  };
}

test("resume download tracking counts the resume PDF download and its link category", async () => {
  const { beacons, listeners, Element } = runTracker("/resume/software/");
  const listener = listeners.get("click");
  assert.equal(listener.options.capture, true);

  listener.callback({
    target: new Element(
      anchor("https://portfolio.test/evidence/resume-pdf.pdf?download=1", {
        download: true,
      }),
    ),
  });
  assert.deepEqual(await Promise.all(beacons.slice(1).map(decodeBeacon)), [
    { metric: "link_click", module: "site", pageKey: "link-resume-download" },
    {
      metric: "resume_download_link_click",
      module: "resume",
      pageKey: "resume",
    },
  ]);
});

test("every link click is counted by fixed category without its URL", async () => {
  const { beacons, listeners, Element } = runTracker("/projects/");
  const click = (target) => listeners.get("click").callback({ target });
  for (const target of [
    new Element(anchor("https://portfolio.test/about/?from=nav")),
    new Element(anchor("https://portfolio.test/evidence/wes-report.pdf")),
    new Element(anchor("https://www.linkedin.com/in/someone")),
    new Element(anchor("https://github.com/nico-figueroa/private-detail")),
    new Element(anchor("mailto:someone@example.test")),
    new Element(anchor("https://youtu.be/abc")),
    new Element(
      anchor("https://demo.example.test/", { category: "project-demo" }),
    ),
    new Element(anchor("https://example.test/secret-path")),
  ]) {
    click(target);
  }
  click(new Element(anchor("https://portfolio.test/projects/#main")));
  click(new Element(anchor("javascript:void(0)")));
  click(new Element(null));

  const events = await Promise.all(beacons.slice(1).map(decodeBeacon));
  assert.deepEqual(
    events.map((event) => event.pageKey),
    [
      "link-internal-navigation",
      "link-evidence-download",
      "link-linkedin",
      "link-github",
      "link-email",
      "link-youtube",
      "link-project-demo",
      "link-external-other",
    ],
  );
  assert.ok(
    events.every(
      (event) => event.metric === "link_click" && event.module === "site",
    ),
  );
  assert.doesNotMatch(
    JSON.stringify(events),
    /secret-path|someone|private-detail|example/,
  );
});
