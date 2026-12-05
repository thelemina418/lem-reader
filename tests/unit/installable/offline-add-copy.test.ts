// Issue #159 — adding an article needs the network. Offline, the Add dialog
// says so calmly instead of the generic "Something went wrong" catch-all.
import { describe, expect, it } from "vitest";
import { addRefusalCopy } from "../../../src/ingestion/ingestCopy";

const OFFLINE =
  "You're offline. Adding an article needs a connection; your library and saved articles still open.";

describe("Add dialog refusal copy", () => {
  it("names being offline when the request never reached the server", () => {
    expect(addRefusalCopy("server-error", false)).toBe(OFFLINE);
    expect(addRefusalCopy("fetch-failed", false)).toBe(OFFLINE);
  });

  it("keeps the usual copy online", () => {
    expect(addRefusalCopy("server-error", true)).toBe("Something went wrong. Try again.");
    expect(addRefusalCopy("fetch-failed", true)).toBe("Couldn't reach this page.");
  });

  it("keeps a refusal that is not about the network, even offline", () => {
    expect(addRefusalCopy("already-in-library", false)).toBe("Already in your library.");
  });
});
