import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { test } from "node:test";

const scriptUrl = new URL("../public/scripts/interaction-events.js", import.meta.url);
const source = await readFile(scriptUrl, "utf8");

function runTracker(pathname) {
  const beacons = [];
  const listeners = new Map();
  class Element {
    constructor(anchor = null) {
      this.anchor = anchor;
    }

    closest(selector) {
      assert.equal(selector, "a[download]");
      return this.anchor;
    }
  }
  const context = {
    window: { location: { pathname, href: `https://portfolio.test${pathname}?campaign=ignored` } },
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

test("resume download tracking counts only an explicit resume PDF link click", async () => {
  const { beacons, listeners, Element } = runTracker("/resume/software/");
  const listener = listeners.get("click");
  assert.equal(listener.options.capture, true);

  listener.callback({
    target: new Element({
      href: "https://portfolio.test/evidence/resume-pdf.pdf?download=1",
    }),
  });
  assert.equal(beacons.length, 2);

  listener.callback({
    target: new Element({
      href: "https://portfolio.test/projects/?from=resume",
    }),
  });
  assert.equal(beacons.length, 2);
  assert.deepEqual(await decodeBeacon(beacons[1]), {
    metric: "resume_download_link_click",
    module: "resume",
    pageKey: "resume",
  });
});
