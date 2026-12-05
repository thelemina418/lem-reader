// Issue #157 — the add-article flow's copy for the /api/ingest abuse guard's
// two refusals. Calm DOC-06 voice, pinned byte-for-byte, and each one tells
// the reader when to try again (the "refuse calmly" honesty constraint).
import { describe, expect, it } from "vitest";
import { mapFeedReasonToCopy, mapReasonToCopy } from "../../src/ingestion/ingestCopy";

describe("mapReasonToCopy — rate-limited (issue #157)", () => {
  it("says to try again in a minute when the wait is under a minute", () => {
    expect(mapReasonToCopy("rate-limited", 45)).toBe(
      "You've added a lot in a short time. Try again in a minute.",
    );
    expect(mapReasonToCopy("rate-limited", 60)).toBe(
      "You've added a lot in a short time. Try again in a minute.",
    );
  });

  it("rounds a longer wait up to whole minutes", () => {
    expect(mapReasonToCopy("rate-limited", 61)).toBe(
      "You've added a lot in a short time. Try again in 2 minutes.",
    );
    expect(mapReasonToCopy("rate-limited", 600)).toBe(
      "You've added a lot in a short time. Try again in 10 minutes.",
    );
  });

  it("says an hour once the wait reaches an hour", () => {
    expect(mapReasonToCopy("rate-limited", 3600)).toBe(
      "You've added a lot in a short time. Try again in an hour.",
    );
  });

  it("falls back to a few minutes when the server gave no wait", () => {
    expect(mapReasonToCopy("rate-limited")).toBe(
      "You've added a lot in a short time. Try again in a few minutes.",
    );
  });
});

describe("mapReasonToCopy — request-unverified (issue #157)", () => {
  it("asks the reader to reload, then try again — no challenge, no jargon", () => {
    expect(mapReasonToCopy("request-unverified")).toBe(
      "Keepbook couldn't confirm this request came from the app. Reload Keepbook, then try again.",
    );
  });
});

// Review P2 — Discover's feed lookups have their own allowance, so its
// rate-limit copy talks about feeds (not adds) and still says when.
describe("mapFeedReasonToCopy — rate-limited (review P2)", () => {
  it("says the feeds were checked a lot and when to try again", () => {
    expect(mapFeedReasonToCopy("rate-limited", 40)).toBe(
      "Feeds have been checked a lot in a short time. Try again in a minute.",
    );
    expect(mapFeedReasonToCopy("rate-limited", 600)).toBe(
      "Feeds have been checked a lot in a short time. Try again in 10 minutes.",
    );
    expect(mapFeedReasonToCopy("rate-limited")).toBe(
      "Feeds have been checked a lot in a short time. Try again in a few minutes.",
    );
  });
});
