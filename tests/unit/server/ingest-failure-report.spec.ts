// Issue #164 — the real pipeline (unmocked) hands its failures to the
// wrapper's `onServerError` and still answers with the calm server-error
// envelope; an honest refusal is not a failure and is not handed over.
import { describe, expect, it, vi } from "vitest";
import { handleIngestBody } from "../../../server/ingestAdapter";

describe("ingest failure hand-off (#164)", () => {
  it("a throw from the pipeline's input check reaches onServerError and answers server-error", async () => {
    const onServerError = vi.fn();
    // Two variants at once: ingest()'s Stage-0 programming-error guard throws.
    const result = await handleIngestBody(
      { html: "<p>x</p>", markdown: "# x" },
      { onServerError },
    );
    expect(result).toEqual({ status: 400, body: { ok: false, reason: "server-error" } });
    expect(onServerError).toHaveBeenCalledTimes(1);
  });

  it("an honest refusal is not reported", async () => {
    const onServerError = vi.fn();
    const result = await handleIngestBody({ url: "http://169.254.169.254/" }, { onServerError });
    expect(result.status).toBe(400);
    expect(result.body.ok).toBe(false);
    expect(result.body).not.toEqual({ ok: false, reason: "server-error" });
    expect(onServerError).not.toHaveBeenCalled();
  });
});
