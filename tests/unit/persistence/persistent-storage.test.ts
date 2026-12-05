// Issue #155 — the app asks the browser to keep the local library through
// storage pressure. Granted, denied, unsupported and a failing API are all
// silent: the request reports an outcome and never throws.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  readPersistentStorage,
  requestPersistentStorage,
} from "../../../src/persistence/persistentStorage";

function fakeStorage({ persisted = false, grant = false, reject = false } = {}) {
  return {
    persisted: vi.fn(async () => persisted),
    persist: vi.fn(async () => {
      if (reject) throw new Error("SecurityError");
      return grant;
    }),
  };
}

describe("requestPersistentStorage", () => {
  it("reports granted when the browser agrees to persist", async () => {
    const storage = fakeStorage({ grant: true });
    await expect(requestPersistentStorage(storage)).resolves.toBe("granted");
    expect(storage.persist).toHaveBeenCalledTimes(1);
  });

  it("reports denied when the browser refuses", async () => {
    const storage = fakeStorage({ grant: false });
    await expect(requestPersistentStorage(storage)).resolves.toBe("denied");
  });

  it("does not ask again when storage is already persistent", async () => {
    const storage = fakeStorage({ persisted: true });
    await expect(requestPersistentStorage(storage)).resolves.toBe("granted");
    expect(storage.persist).not.toHaveBeenCalled();
  });

  it("reports unsupported when the API is missing", async () => {
    await expect(requestPersistentStorage(undefined)).resolves.toBe("unsupported");
    await expect(requestPersistentStorage({})).resolves.toBe("unsupported");
  });

  it("treats a throwing API as denied rather than failing", async () => {
    const storage = fakeStorage({ reject: true });
    await expect(requestPersistentStorage(storage)).resolves.toBe("denied");
  });
});

describe("requestPersistentStorageOnce", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("asks the browser only once per page load and shares the outcome", async () => {
    const storage = fakeStorage({ grant: true });
    vi.stubGlobal("navigator", { storage });
    vi.resetModules();
    const { requestPersistentStorageOnce } =
      await import("../../../src/persistence/persistentStorage");
    const outcomes = await Promise.all([
      requestPersistentStorageOnce(),
      requestPersistentStorageOnce(),
    ]);
    expect(outcomes).toEqual(["granted", "granted"]);
    expect(storage.persist).toHaveBeenCalledTimes(1);
  });
});

// Review P6 — the back-up reminder (#156) only READS whether storage is
// persistent; it must never be the thing that triggers the browser prompt.
describe("readPersistentStorage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("reports whether storage is persistent without ever asking", async () => {
    const yes = fakeStorage({ persisted: true });
    const no = fakeStorage({ persisted: false });
    await expect(readPersistentStorage(yes)).resolves.toBe(true);
    await expect(readPersistentStorage(no)).resolves.toBe(false);
    expect(yes.persist).not.toHaveBeenCalled();
    expect(no.persist).not.toHaveBeenCalled();
  });

  it("is false when the API is missing or throws", async () => {
    await expect(readPersistentStorage(undefined)).resolves.toBe(false);
    await expect(readPersistentStorage({})).resolves.toBe(false);
    await expect(
      readPersistentStorage({
        persisted: async () => {
          throw new Error("SecurityError");
        },
      }),
    ).resolves.toBe(false);
  });

  it("waits for a request already in flight, so it reads the settled answer", async () => {
    let granted = false;
    let resolvePersist: (value: boolean) => void = () => {};
    const storage = {
      persisted: vi.fn(async () => granted),
      persist: vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            resolvePersist = (value) => {
              granted = value;
              resolve(value);
            };
          }),
      ),
    };
    vi.stubGlobal("navigator", { storage });
    vi.resetModules();
    const module = await import("../../../src/persistence/persistentStorage");
    const request = module.requestPersistentStorageOnce();
    const read = module.readPersistentStorage();
    await Promise.resolve();
    await Promise.resolve();
    resolvePersist(true);
    await request;
    await expect(read).resolves.toBe(true);
    expect(storage.persist).toHaveBeenCalledTimes(1);
  });
});
