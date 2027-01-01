// Issue #243 (CONTEXT.md "Library name") — the masthead's rename contract,
// in jsdom: the pencil opens a labelled, prefilled, selected field; Enter
// saves and Escape cancels, each returning focus to the pencil; a blank
// name resets to the default; the save is announced. The e2e library spec
// owns persistence across reloads and the document title in real browsers.
import { beforeEach, describe, expect, it } from "vitest";
import { createRef } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import fakeIndexedDB, { IDBKeyRange } from "fake-indexeddb";
import { Dexie } from "dexie";
Dexie.dependencies.indexedDB = fakeIndexedDB;
Dexie.dependencies.IDBKeyRange = IDBKeyRange;

// Lazy imports after the fake-indexeddb install (the library-snapshot test
// discipline): the Dexie instance captures its IndexedDB at construction.
// renameLibrary (not the bare store write) sets each case up, so the live
// name the masthead reads stays in step with storage between cases.
const { LibraryMasthead } = await import("../../../src/ingestion/library/LibraryMasthead");
const { renameLibrary, useLibraryName } =
  await import("../../../src/ingestion/library/libraryName");
const { loadLibraryName } = await import("../../../src/persistence/libraryNameStore");

function Masthead() {
  const name = useLibraryName();
  return <LibraryMasthead name={name} h1Ref={createRef<HTMLHeadingElement>()} />;
}

async function renderLoaded() {
  render(<Masthead />);
  return await screen.findByRole("button", { name: "Rename library" });
}

describe("LibraryMasthead", () => {
  beforeEach(async () => {
    await act(async () => {
      await renameLibrary("");
    });
  });

  it("names the library with the default and keeps the h1 a focus landing", async () => {
    await renderLoaded();
    const h1 = screen.getByRole("heading", { level: 1, name: "My library" });
    expect(h1.getAttribute("tabindex")).toBe("-1");
  });

  it("opens a labelled, prefilled, selected field; Enter saves, trims and announces", async () => {
    const pencil = await renderLoaded();
    fireEvent.click(pencil);
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Library name" });
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("My library");
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe("My library".length);
    expect(input.maxLength).toBe(60);
    expect(input.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(input.getAttribute("aria-describedby")!)?.textContent).toMatch(
      /Up to 60 characters/,
    );

    fireEvent.change(input, { target: { value: "  Our shelf  " } });
    fireEvent.submit(input.form!);
    expect(await screen.findByRole("heading", { level: 1, name: "Our shelf" })).toBeTruthy();
    expect(await loadLibraryName()).toBe("Our shelf");
    expect(screen.getByRole("status").textContent).toBe("Library renamed to Our shelf.");
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Rename library" })),
    );
  });

  it("Escape cancels without saving and returns focus to the pencil", async () => {
    const pencil = await renderLoaded();
    fireEvent.click(pencil);
    const input = screen.getByRole("textbox", { name: "Library name" });
    fireEvent.change(input, { target: { value: "Discarded" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.getByRole("heading", { level: 1, name: "My library" })).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Rename library" })),
    );
    expect(await loadLibraryName()).toBeNull();
  });

  it("Cancel closes the field without saving", async () => {
    const pencil = await renderLoaded();
    fireEvent.click(pencil);
    fireEvent.change(screen.getByRole("textbox", { name: "Library name" }), {
      target: { value: "Discarded" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("heading", { level: 1, name: "My library" })).toBeTruthy();
    expect(await loadLibraryName()).toBeNull();
  });

  it("a blank name resets to the default", async () => {
    await act(async () => {
      await renameLibrary("Ours");
    });
    const pencil = await renderLoaded();
    await screen.findByRole("heading", { level: 1, name: "Ours" });
    fireEvent.click(pencil);
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Library name" });
    expect(input.value).toBe("Ours");
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("heading", { level: 1, name: "My library" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Library name reset to My library.");
    expect(await loadLibraryName()).toBeNull();
  });
});
