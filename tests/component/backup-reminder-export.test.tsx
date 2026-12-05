// tests/component/backup-reminder-export.test.tsx
// Issue #156 — a successful library export resets the back-up reminder; a
// failed one leaves it as it was. The export itself is mocked (its bundle is
// proven by the portability round-trip specs); this pins only the reminder's
// call site in the existing export action.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const buildBundle = vi.fn();
vi.mock("../../src/portability/ExportImportService", () => ({ buildBundle }));
vi.mock("../../src/portability/download", () => ({ downloadBlob: vi.fn() }));

import { downloadBlob } from "../../src/portability/download";
import { SettingsProvider } from "../../src/settings/SettingsContext";
import { SettingsPanel } from "../../src/reader/SettingsPanel";
import {
  isBackupReminderDue,
  resetBackupReminderSessionForTests,
} from "../../src/ingestion/library/backupReminderPolicy";

beforeEach(() => {
  localStorage.clear();
  resetBackupReminderSessionForTests();
  buildBundle.mockReset();
  vi.mocked(downloadBlob).mockReset();
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
    this.open = true;
  });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
    this.open = false;
  });
});

function renderPanel() {
  render(
    <SettingsProvider>
      <SettingsPanel open={true} onClose={() => undefined} initialFocus="export-bundle" />
    </SettingsProvider>,
  );
}

const DAY = 24 * 60 * 60 * 1000;

/** A reader who first saw their library over a week ago and never exported. */
function seedWeekOldLibrary(): void {
  isBackupReminderDue(12, Date.now() - 8 * DAY);
}

describe("export resets the back-up reminder", () => {
  it("a successful export stops the reminder", async () => {
    seedWeekOldLibrary();
    expect(isBackupReminderDue(12)).toBe(true);
    buildBundle.mockResolvedValue({
      bytes: new Uint8Array(1),
      articleCount: 12,
      backupItemCount: 12,
    });
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /Export library bundle/ }));
    await screen.findByText(/Exported 12 articles/);
    expect(isBackupReminderDue(12)).toBe(false);
  });

  // Review P7 — the reset waits until the file has been handed to the
  // browser. An <a download> gives no later completion signal, so a
  // download that fails to start is the last failure the app can see.
  it("a download that fails to start leaves the reminder due", async () => {
    seedWeekOldLibrary();
    buildBundle.mockResolvedValue({
      bytes: new Uint8Array(1),
      articleCount: 12,
      backupItemCount: 12,
    });
    vi.mocked(downloadBlob).mockImplementation(() => {
      throw new Error("blocked");
    });
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /Export library bundle/ }));
    await waitFor(() => expect(screen.getByText(/Export didn't complete/)).toBeTruthy());
    expect(isBackupReminderDue(12)).toBe(true);
  });

  it("a failed export leaves the reminder due", async () => {
    seedWeekOldLibrary();
    expect(isBackupReminderDue(12)).toBe(true);
    buildBundle.mockRejectedValue(new Error("disk"));
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /Export library bundle/ }));
    await waitFor(() => expect(screen.getByText(/Export didn't complete/)).toBeTruthy());
    seedWeekOldLibrary();
    expect(isBackupReminderDue(12)).toBe(true);
  });
});
