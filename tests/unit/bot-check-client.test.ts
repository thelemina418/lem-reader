// Issue #157 — the client half of the /api/ingest bot check. BotID's client
// is loaded lazily, on the first ingest request, so nothing bot-check related
// is fetched or run while an article is being read (ADR 0015's spirit), and
// it is never loaded at all in builds where the check is off.
import { describe, expect, it, vi } from "vitest";
import { createBotCheckClient } from "../../src/ingestion/botCheckClient";

describe("createBotCheckClient", () => {
  it("loads nothing until the first ingest request", () => {
    const load = vi.fn();
    createBotCheckClient({ enabled: true, load });
    expect(load).not.toHaveBeenCalled();
  });

  it("protects POST /api/ingest once, however many requests follow", async () => {
    const initBotId = vi.fn();
    const load = vi.fn(async () => ({ initBotId }));
    const client = createBotCheckClient({ enabled: true, load });

    await Promise.all([client.ready(), client.ready()]);
    await client.ready();

    expect(load).toHaveBeenCalledTimes(1);
    expect(initBotId).toHaveBeenCalledTimes(1);
    expect(initBotId).toHaveBeenCalledWith({ protect: [{ path: "/api/ingest", method: "POST" }] });
  });

  it("never loads the bot check when the build has it off", async () => {
    const load = vi.fn();
    await createBotCheckClient({ enabled: false, load }).ready();
    expect(load).not.toHaveBeenCalled();
  });

  it("lets the request go ahead if the bot check cannot load (the server then decides)", async () => {
    const load = vi.fn(async () => {
      throw new Error("chunk failed");
    });
    const client = createBotCheckClient({ enabled: true, load });
    await expect(client.ready()).resolves.toBeUndefined();
  });
});
