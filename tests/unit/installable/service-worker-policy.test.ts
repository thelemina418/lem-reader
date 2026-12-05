// @vitest-environment node
// Issue #159 — the service worker's routing policy: which requests the app
// shell cache may answer, and which always go to the network.
import { describe, expect, it } from "vitest";
import { routeRequest } from "../../../src/serviceWorker/policy";

const ORIGIN = "https://reader.thelemina.dev";
const precached = new Set(["/", "/assets/index-abc123.js", "/fonts/literata-var.woff2"]);

function route(method: string, path: string, mode: RequestMode = "cors") {
  return routeRequest({ method, url: `${ORIGIN}${path}`, mode }, ORIGIN, precached);
}

describe("service worker routing", () => {
  it("never answers ingest from a cache, whatever the method", () => {
    expect(route("POST", "/api/ingest")).toBe("network");
    expect(route("GET", "/api/ingest")).toBe("network");
    expect(route("GET", "/api/anything-else?x=1")).toBe("network");
  });

  it("sends every non-GET request to the network", () => {
    expect(route("PUT", "/assets/index-abc123.js")).toBe("network");
  });

  it("answers a page load with the cached app shell", () => {
    expect(route("GET", "/", "navigate")).toBe("shell");
    expect(route("GET", "/?share=1", "navigate")).toBe("shell");
  });

  it("does not claim page loads outside the app shell", () => {
    expect(route("GET", "/api/ingest", "navigate")).toBe("network");
    expect(route("GET", "/icons/og-image.png", "navigate")).toBe("network");
  });

  it("answers precached build files and fonts from the cache", () => {
    expect(route("GET", "/assets/index-abc123.js")).toBe("precache");
    expect(route("GET", "/fonts/literata-var.woff2")).toBe("precache");
  });

  it("leaves files outside this build's precache to the network", () => {
    expect(route("GET", "/assets/index-old999.js")).toBe("network");
  });

  it("leaves other origins alone", () => {
    expect(
      routeRequest(
        { method: "GET", url: "https://example.com/assets/index-abc123.js", mode: "cors" },
        ORIGIN,
        precached,
      ),
    ).toBe("network");
  });
});
