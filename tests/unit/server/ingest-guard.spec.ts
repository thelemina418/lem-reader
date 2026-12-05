// tests/unit/server/ingest-guard.spec.ts
// Issue #157 — the abuse guard in front of POST /api/ingest: an origin
// check, a per-client rate limit and a bot verdict, each refusing with a
// typed IngestionResponse the add-article flow can turn into calm copy.
import { describe, expect, it } from "vitest";
import {
  FEED_RATE_LIMITS,
  INGEST_RATE_LIMITS,
  bodyFitsBucket,
  createIngestLimiters,
  guardIngestRequest,
  ingestBucketOf,
  type BotVerdict,
} from "../../../server/ingestGuard";

const APP = "https://reader.example.com";

function request(headers: Record<string, string> = {}, url = `${APP}/api/ingest`): Request {
  return new Request(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: APP,
      "sec-fetch-site": "same-origin",
      "x-real-ip": "203.0.113.7",
      ...headers,
    },
    body: "{}",
  });
}

const human = async (): Promise<BotVerdict> => ({ isBot: false });

function deps(overrides: Partial<Parameters<typeof guardIngestRequest>[1]> = {}) {
  return { limiters: createIngestLimiters(), now: () => 0, botCheck: human, ...overrides };
}

describe("guardIngestRequest — origin", () => {
  it("lets the app's own same-origin request through", async () => {
    expect(await guardIngestRequest(request(), deps())).toBeNull();
  });

  it("refuses a request from another site", async () => {
    const refusal = await guardIngestRequest(
      request({ origin: "https://evil.example", "sec-fetch-site": "cross-site" }),
      deps(),
    );
    expect(refusal?.status).toBe(403);
    expect(refusal?.body).toEqual({ ok: false, reason: "request-unverified" });
  });

  it("refuses a request with no Origin header (a script, not the app)", async () => {
    const r = new Request(`${APP}/api/ingest`, { method: "POST", body: "{}" });
    const refusal = await guardIngestRequest(r, deps());
    expect(refusal?.body).toEqual({ ok: false, reason: "request-unverified" });
  });

  it("refuses a matching Origin when the browser says the call was cross-site", async () => {
    const refusal = await guardIngestRequest(request({ "sec-fetch-site": "cross-site" }), deps());
    expect(refusal?.status).toBe(403);
  });

  it("accepts the origin the platform forwarded the request for", async () => {
    const r = request(
      { origin: "https://next.reader.example.com", "x-forwarded-host": "next.reader.example.com" },
      "https://internal-host.vercel.app/api/ingest",
    );
    expect(await guardIngestRequest(r, deps())).toBeNull();
  });
});

describe("guardIngestRequest — per-client rate limit", () => {
  it("documents a burst limit roomy enough for a few adds", () => {
    expect(INGEST_RATE_LIMITS).toEqual([
      { limit: 30, windowMs: 60_000 },
      { limit: 300, windowMs: 60 * 60_000 },
    ]);
  });

  it("allows 30 requests in a minute, then refuses with the seconds until a slot frees", async () => {
    const d = deps();
    for (let i = 0; i < 30; i++) {
      expect(await guardIngestRequest(request(), d)).toBeNull();
    }
    const refusal = await guardIngestRequest(request(), { ...d, now: () => 15_000 });
    expect(refusal?.status).toBe(429);
    expect(refusal?.headers["retry-after"]).toBe("45");
    expect(refusal?.body).toEqual({ ok: false, reason: "rate-limited", retryAfterSeconds: 45 });
  });

  it("frees the client once the minute has passed", async () => {
    const d = deps();
    for (let i = 0; i < 30; i++) await guardIngestRequest(request(), d);
    expect(await guardIngestRequest(request(), { ...d, now: () => 60_000 })).toBeNull();
  });

  it("caps a steady stream at 300 an hour", async () => {
    let t = 0;
    const d = deps({ now: () => t });
    for (let i = 0; i < 300; i++) {
      t = i * 10_000; // one every 10 s never trips the minute limit
      expect(await guardIngestRequest(request(), d)).toBeNull();
    }
    t = 300 * 10_000; // 50 minutes in: the first request ages out at 60 minutes
    const refusal = await guardIngestRequest(request(), d);
    expect(refusal?.body).toEqual({ ok: false, reason: "rate-limited", retryAfterSeconds: 600 });
  });

  it("counts each client separately", async () => {
    const d = deps();
    for (let i = 0; i < 30; i++) await guardIngestRequest(request(), d);
    expect(await guardIngestRequest(request({ "x-real-ip": "198.51.100.2" }), d)).toBeNull();
  });

  it("does not spend a client's allowance on refused cross-site requests", async () => {
    const d = deps();
    for (let i = 0; i < 40; i++) {
      await guardIngestRequest(request({ origin: "https://evil.example" }), d);
    }
    expect(await guardIngestRequest(request(), d)).toBeNull();
  });
});

describe("guardIngestRequest — feed requests have their own allowance (Discover)", () => {
  const feed = (headers: Record<string, string> = {}) =>
    request({ "x-ingest-kind": "feed", ...headers });

  it("documents a feed allowance roomy enough to refresh many subscriptions", () => {
    expect(FEED_RATE_LIMITS).toEqual([
      { limit: 120, windowMs: 60_000 },
      { limit: 1200, windowMs: 60 * 60_000 },
    ]);
  });

  it("reads the bucket from the x-ingest-kind header", () => {
    expect(ingestBucketOf(request())).toBe("add");
    expect(ingestBucketOf(feed())).toBe("feed");
    expect(ingestBucketOf(request({ "x-ingest-kind": "something-else" }))).toBe("add");
  });

  it("never spends the reader's add allowance on feed refreshes", async () => {
    const d = deps();
    for (let i = 0; i < 100; i++) {
      expect(await guardIngestRequest(feed(), d)).toBeNull();
    }
    expect(await guardIngestRequest(request(), d)).toBeNull();
  });

  it("refuses feed requests past the feed limit, with the wait", async () => {
    const d = deps();
    for (let i = 0; i < 120; i++) await guardIngestRequest(feed(), d);
    const refusal = await guardIngestRequest(feed(), { ...d, now: () => 20_000 });
    expect(refusal?.status).toBe(429);
    expect(refusal?.body).toEqual({ ok: false, reason: "rate-limited", retryAfterSeconds: 40 });
  });

  it("only lets feed lookups use the feed allowance", () => {
    expect(bodyFitsBucket("feed", { feedUrl: "https://example.com/feed.xml" })).toBe(true);
    expect(bodyFitsBucket("feed", { url: "https://example.com/a" })).toBe(false);
    expect(bodyFitsBucket("feed", { feedUrl: "https://e.com/f", url: "https://e.com/a" })).toBe(
      false,
    );
    expect(bodyFitsBucket("feed", null)).toBe(false);
    expect(bodyFitsBucket("add", { url: "https://example.com/a" })).toBe(true);
    expect(bodyFitsBucket("add", { feedUrl: "https://example.com/feed.xml" })).toBe(true);
  });
});

describe("guardIngestRequest — bot check", () => {
  it("refuses a request the bot check calls a bot", async () => {
    const refusal = await guardIngestRequest(
      request(),
      deps({ botCheck: async () => ({ isBot: true }) }),
    );
    expect(refusal?.status).toBe(403);
    expect(refusal?.body).toEqual({ ok: false, reason: "request-unverified" });
  });

  it("lets the reader through when the bot check itself fails (the other guards still hold)", async () => {
    const refusal = await guardIngestRequest(
      request(),
      deps({
        botCheck: async () => {
          throw new Error("OIDC token missing");
        },
      }),
    );
    expect(refusal).toBeNull();
  });

  it("never asks the bot check about a request the origin check already refused", async () => {
    let asked = false;
    await guardIngestRequest(
      request({ origin: "https://evil.example" }),
      deps({
        botCheck: async () => {
          asked = true;
          return { isBot: false };
        },
      }),
    );
    expect(asked).toBe(false);
  });
});
