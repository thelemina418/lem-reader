// tests/unit/library/backup-reminder-notice.test.tsx
// Issue #156 — the back-up reminder's surface. Contracts pinned:
//   1. one always-mounted polite status region (a live region must exist
//      before its content arrives to be announced — the StatusRegion law),
//      empty while the reminder isn't due;
//   2. when due: a heading, one sentence of why, and two real buttons
//      (keyboard-reachable by construction) — export and "Not now";
//   3. the eviction sentence appears only when the browser has NOT promised
//      to keep this site's storage (#155's persist outcome).
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { BackupReminder } from "../../../src/ingestion/library/BackupReminder";

const EVICTION = /may clear/i;

describe("BackupReminder", () => {
  it("keeps an empty polite status region while not due", () => {
    render(<BackupReminder due={false} persisted={false} onExport={vi.fn()} onDismiss={vi.fn()} />);
    const region = screen.getByRole("status");
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.textContent).toBe("");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("when due, announces a heading and offers export and Not now inside the region", () => {
    const onExport = vi.fn();
    const onDismiss = vi.fn();
    render(
      <BackupReminder due={true} persisted={true} onExport={onExport} onDismiss={onDismiss} />,
    );
    const region = screen.getByRole("status");
    expect(region.querySelector("h2")?.textContent).toBe("Back up your library");
    expect(region.textContent).toMatch(/only in this browser/);

    fireEvent.click(screen.getByRole("button", { name: "Export a backup" }));
    expect(onExport).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("names the eviction risk only when storage isn't persisted", () => {
    const { rerender } = render(
      <BackupReminder due={true} persisted={false} onExport={vi.fn()} onDismiss={vi.fn()} />,
    );
    expect(screen.getByRole("status").textContent).toMatch(EVICTION);
    rerender(<BackupReminder due={true} persisted={true} onExport={vi.fn()} onDismiss={vi.fn()} />);
    expect(screen.getByRole("status").textContent).not.toMatch(EVICTION);
  });
});
