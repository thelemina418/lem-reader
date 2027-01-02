// @vitest-environment node
// Issue #160 — Web Share Target. The manifest declares a GET share target
// whose action is the app root, and readSharedLink turns the landing's
// query string into one of three outcomes: no share, a usable link, or a
// share with no usable link.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  readSharedLink,
  SHARE_PARAMS,
  sharedLinkCleanUrl,
} from "../../../src/ingestion/shareTarget";

const root = new URL("../../../", import.meta.url);

type ShareTarget = {
  action: string;
  method?: string;
  enctype?: string;
  params: { title?: string; text?: string; url?: string };
};
const manifest = JSON.parse(
  readFileSync(new URL("public/manifest.webmanifest", root), "utf-8"),
) as { scope: string; share_target?: ShareTarget };

describe("manifest share target", () => {
  it("declares a GET share target at the app root (no service worker needed)", () => {
    const target = manifest.share_target;
    expect(target).toBeDefined();
    expect(target!.action).toBe("/");
    expect(target!.action.startsWith(manifest.scope)).toBe(true);
    // GET is the default method; it must not be POST, which only a
    // service worker can receive.
    expect(target!.method ?? "GET").toBe("GET");
    // Chromium warns when enctype is left to its default.
    expect(target!.enctype).toBe("application/x-www-form-urlencoded");
  });

  it("names the same query parameters the app reads", () => {
    expect(manifest.share_target!.params).toEqual(SHARE_PARAMS);
  });
});

const q = (params: Record<string, string>) => `?${new URLSearchParams(params).toString()}`;

describe("readSharedLink", () => {
  it("is not a share when no share parameter is present", () => {
    expect(readSharedLink("")).toEqual({ kind: "none" });
    expect(readSharedLink("?utm_source=x")).toEqual({ kind: "none" });
  });

  it("takes the shared url field", () => {
    expect(readSharedLink(q({ "share-url": "https://example.com/a" }))).toEqual({
      kind: "url",
      url: "https://example.com/a",
    });
  });

  it("finds a link inside shared text (Android often puts it there)", () => {
    expect(
      readSharedLink(
        q({ "share-title": "A read", "share-text": "Worth a look: https://example.com/b?x=1." }),
      ),
    ).toEqual({ kind: "url", url: "https://example.com/b?x=1" });
  });

  it("keeps a closing bracket that is part of the link (balanced in the URL)", () => {
    expect(
      readSharedLink(q({ "share-text": "See https://en.wikipedia.org/wiki/Foo_(bar)" })),
    ).toEqual({ kind: "url", url: "https://en.wikipedia.org/wiki/Foo_(bar)" });
    expect(
      readSharedLink(q({ "share-text": "See https://en.wikipedia.org/wiki/Foo_(bar)." })),
    ).toEqual({ kind: "url", url: "https://en.wikipedia.org/wiki/Foo_(bar)" });
  });

  it("strips a closing bracket that wraps the link (unbalanced in the URL)", () => {
    expect(readSharedLink(q({ "share-text": "(https://example.com/a)" }))).toEqual({
      kind: "url",
      url: "https://example.com/a",
    });
    expect(
      readSharedLink(q({ "share-text": "(see https://en.wikipedia.org/wiki/Foo_(bar))." })),
    ).toEqual({ kind: "url", url: "https://en.wikipedia.org/wiki/Foo_(bar)" });
    expect(readSharedLink(q({ "share-text": "[https://example.com/x[1]]" }))).toEqual({
      kind: "url",
      url: "https://example.com/x[1]",
    });
  });

  it("prefers the url field over text and title", () => {
    expect(
      readSharedLink(
        q({
          "share-url": "https://example.com/url",
          "share-text": "https://example.com/text",
          "share-title": "https://example.com/title",
        }),
      ),
    ).toEqual({ kind: "url", url: "https://example.com/url" });
  });

  it("falls back to the title when only the title carries a link", () => {
    expect(readSharedLink(q({ "share-title": "see (https://example.com/t)" }))).toEqual({
      kind: "url",
      url: "https://example.com/t",
    });
  });

  it("has no usable link when the share is text only", () => {
    expect(readSharedLink(q({ "share-text": "just some words" }))).toEqual({ kind: "no-url" });
    expect(readSharedLink(q({ "share-url": "" }))).toEqual({ kind: "no-url" });
  });

  it("refuses non-web schemes", () => {
    expect(readSharedLink(q({ "share-url": "javascript:alert(1)" }))).toEqual({ kind: "no-url" });
    expect(readSharedLink(q({ "share-text": "file:///etc/passwd" }))).toEqual({ kind: "no-url" });
    expect(readSharedLink(q({ "share-url": "ftp://example.com/x" }))).toEqual({ kind: "no-url" });
  });
});

describe("sharedLinkCleanUrl", () => {
  it("drops the share parameters and keeps everything else", () => {
    expect(
      sharedLinkCleanUrl("/", "?share-url=https%3A%2F%2Fexample.com&keep=1&share-text=x", "#/"),
    ).toBe("/?keep=1#/");
    expect(sharedLinkCleanUrl("/", "?share-title=t", "")).toBe("/");
  });
});
