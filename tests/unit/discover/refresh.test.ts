// tests/unit/discover/refresh.test.ts
// Issue #123 — the ONE refresh-and-persist policy: a successful fetch
// merges into the bounded cache and advances `lastFetchedAt` (the honest
// last-known-good stamp); a failed fetch persists NOTHING — the cached
// previews and the stamp survive untouched (the offline/failed-refresh
// contract). The row's identity (id, feedUrl, subscribedAt) never changes
// at refresh time.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/ingestion/IngestionClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/ingestion/IngestionClient")>()),
  discoverFeed: vi.fn(),
}));
vi.mock("../../../src/persistence/subscriptionsStore", () => ({
  updateSubscription: vi.fn(),
}));

import { discoverFeed, IngestionError } from "../../../src/ingestion/IngestionClient";
import { updateSubscription } from "../../../src/persistence/subscriptionsStore";
import {
  REFRESH_CONCURRENCY,
  refreshSubscription,
  refreshSubscriptions,
} from "../../../src/discover/refresh";
import type { FeedPreview } from "../../../src/ingestion/types";
import type { SubscriptionRecord } from "../../../src/content/schema";

const RECORD: SubscriptionRecord = {
  schemaVersion: 1,
  id: "sub-1",
  feedUrl: "https://a.example.com/feed.xml",
  title: "Feed A",
  description: "The old description",
  items: [{ title: "cached", datePublished: "2026-08-01T00:00:00.000Z" }],
  subscribedAt: "2026-09-01T00:00:00.000Z",
  lastFetchedAt: "2026-09-01T00:00:00.000Z",
};

function feedPreview(partial: Partial<FeedPreview>): FeedPreview {
  return {
    url: RECORD.feedUrl,
    title: "Feed A",
    items: [],
    ...partial,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(updateSubscription).mockResolvedValue(true);
});

describe("refreshSubscription (issue #123)", () => {
  it("fetches the stored (already-normalized) feed URL", async () => {
    vi.mocked(discoverFeed).mockResolvedValue(feedPreview({}));
    await refreshSubscription(RECORD);
    expect(discoverFeed).toHaveBeenCalledWith("https://a.example.com/feed.xml");
  });

  it("persists the merged cache under the SAME identity and advances lastFetchedAt", async () => {
    vi.mocked(discoverFeed).mockResolvedValue(
      feedPreview({
        items: [{ title: "fresh", datePublished: "2026-09-25T00:00:00.000Z" }],
      }),
    );
    const result = await refreshSubscription(RECORD);
    expect(result.outcome).toBe("refreshed");
    if (result.outcome !== "refreshed") return;
    expect(updateSubscription).toHaveBeenCalledTimes(1);
    const saved = vi.mocked(updateSubscription).mock.calls[0]![0]!;
    expect(saved.id).toBe(RECORD.id);
    expect(saved.feedUrl).toBe(RECORD.feedUrl);
    expect(saved.subscribedAt).toBe(RECORD.subscribedAt);
    expect(saved.items.map((item) => item.title)).toEqual(["fresh", "cached"]);
    expect(new Date(saved.lastFetchedAt!).toString()).not.toBe("Invalid Date");
    expect(result.subscription).toEqual(saved);
  });

  it("updates the feed's own name and drops a description the feed no longer supplies", async () => {
    vi.mocked(discoverFeed).mockResolvedValue(feedPreview({ title: "Feed A (renamed)" }));
    const result = await refreshSubscription(RECORD);
    if (result.outcome !== "refreshed") throw new Error("expected refreshed");
    expect(result.subscription.title).toBe("Feed A (renamed)");
    expect("description" in result.subscription).toBe(false);
  });

  it("keeps the description when the feed still supplies one", async () => {
    vi.mocked(discoverFeed).mockResolvedValue(feedPreview({ description: "The new description" }));
    const result = await refreshSubscription(RECORD);
    if (result.outcome !== "refreshed") throw new Error("expected refreshed");
    expect(result.subscription.description).toBe("The new description");
  });

  it("persists NOTHING on a refused fetch — the cache and stamp survive untouched", async () => {
    vi.mocked(discoverFeed).mockRejectedValue(new IngestionError("fetch-failed", "offline"));
    const result = await refreshSubscription(RECORD);
    expect(result).toEqual({ outcome: "failed", reason: "fetch-failed" });
    expect(updateSubscription).not.toHaveBeenCalled();
  });

  it("routes an unexpected throw to the calm server-error arm, still writing nothing", async () => {
    vi.mocked(discoverFeed).mockRejectedValue(new Error("boom"));
    const result = await refreshSubscription(RECORD);
    expect(result).toEqual({ outcome: "failed", reason: "server-error" });
    expect(updateSubscription).not.toHaveBeenCalled();
  });
});

it("returns a per-feed failure when cache persistence fails", async () => {
  vi.mocked(discoverFeed).mockResolvedValue(feedPreview({}));
  vi.mocked(updateSubscription).mockRejectedValueOnce(new Error("storage full"));
  expect(await refreshSubscription(RECORD)).toEqual({ outcome: "failed", reason: "server-error" });
});

it("does not report a deleted subscription as refreshed", async () => {
  vi.mocked(discoverFeed).mockResolvedValue(feedPreview({}));
  vi.mocked(updateSubscription).mockResolvedValueOnce(false);
  expect(await refreshSubscription(RECORD)).toEqual({ outcome: "removed" });
});

// Review P2 — opening Discover must never hammer /api/ingest: refreshes run a
// few at a time, and once the server says "slow down" the rest of the run
// is not sent; each unsent feed reports the same wait.
describe("refreshSubscriptions (review P2)", () => {
  const records = (n: number): SubscriptionRecord[] =>
    Array.from({ length: n }, (_, i) => ({
      ...RECORD,
      id: `sub-${i}`,
      feedUrl: `https://f${i}.example.com/feed.xml`,
    }));

  it("carries the server's wait on a rate-limited refresh", async () => {
    vi.mocked(discoverFeed).mockRejectedValue(
      new IngestionError("rate-limited", undefined, { retryAfterSeconds: 30 }),
    );
    expect(await refreshSubscription(RECORD)).toEqual({
      outcome: "failed",
      reason: "rate-limited",
      retryAfterSeconds: 30,
    });
  });

  it("refreshes at most REFRESH_CONCURRENCY feeds at once, outcomes in order", async () => {
    let inFlight = 0;
    let peak = 0;
    vi.mocked(discoverFeed).mockImplementation(async (url) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 1));
      inFlight--;
      return feedPreview({ url, title: url });
    });

    const outcomes = await refreshSubscriptions(records(10));

    expect(REFRESH_CONCURRENCY).toBe(4);
    expect(peak).toBeLessThanOrEqual(REFRESH_CONCURRENCY);
    expect(discoverFeed).toHaveBeenCalledTimes(10);
    expect(
      outcomes.map((o) => (o.outcome === "refreshed" ? o.subscription.title : o.outcome)),
    ).toEqual(Array.from({ length: 10 }, (_, i) => `https://f${i}.example.com/feed.xml`));
  });

  it("stops sending once the server rate-limits the run", async () => {
    vi.mocked(discoverFeed).mockImplementation(async (url) => {
      if (url === "https://f1.example.com/feed.xml") {
        throw new IngestionError("rate-limited", undefined, { retryAfterSeconds: 50 });
      }
      await new Promise((r) => setTimeout(r, 1));
      return feedPreview({ url });
    });

    const outcomes = await refreshSubscriptions(records(12));

    // The first wave of four was already in flight; nothing after it is sent.
    expect(discoverFeed).toHaveBeenCalledTimes(REFRESH_CONCURRENCY);
    expect(outcomes[1]).toEqual({
      outcome: "failed",
      reason: "rate-limited",
      retryAfterSeconds: 50,
    });
    for (const outcome of outcomes.slice(REFRESH_CONCURRENCY)) {
      expect(outcome).toEqual({ outcome: "failed", reason: "rate-limited", retryAfterSeconds: 50 });
    }
  });
});
