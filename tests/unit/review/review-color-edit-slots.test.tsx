// tests/unit/review/review-color-edit-slots.test.tsx
// Issue #198 — the review color dialog's "Edit slots…": it closes the
// dialog the normal way (onClose — the parent flips `open`), and only AFTER
// the dialog's close (focus back on the row) does the continuation open
// Settings — never a dialog stacked over another.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ReviewColorDialog } from "../../../src/routes/review/ReviewColorDialog";
import type { HighlightSlot } from "../../../src/content/schema";

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
    this.open = true;
  });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
    this.open = false;
    // The close event is queued as a task in real browsers (never sync).
    setTimeout(() => this.dispatchEvent(new Event("close")), 0);
  });
});

const SLOTS: HighlightSlot[] = [
  { id: "slot-1", name: "Default", color: "default", customColorActive: false, tags: [] },
];

function Harness({ onEditSlots }: { onEditSlots?: () => void }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button">Row trigger</button>
      <ReviewColorDialog
        open={open}
        highlightId="h1"
        slots={SLOTS}
        applySlot={async () => {}}
        excerpt="A passage"
        onClose={() => setOpen(false)}
        onEditSlots={onEditSlots}
      />
    </>
  );
}

describe("ReviewColorDialog — Edit slots… (issue #198)", () => {
  it("closes the dialog first, then continues once", async () => {
    const dialogOpenAtContinuation: boolean[] = [];
    const onEditSlots = vi.fn(() => {
      dialogOpenAtContinuation.push(
        (document.querySelector("dialog.review-color-dialog") as HTMLDialogElement).open,
      );
    });
    render(<Harness onEditSlots={onEditSlots} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit slots…", hidden: true }));
    await waitFor(() => expect(onEditSlots).toHaveBeenCalledTimes(1));
    expect(dialogOpenAtContinuation).toEqual([false]);
  });

  it("is not offered without a Settings to open", () => {
    render(<Harness />);
    expect(screen.queryByRole("button", { name: "Edit slots…", hidden: true })).toBeNull();
  });
});
