// src/reader/loading/ReaderLoadingCard.tsx
// Issue #205 — the reader's loading card: a small open book whose page
// edges leaf over, drawn in the theme's ink, above one quiet line ("Opening
// Chapter 4: The Long Field" / "Opening article…"). Decorative to assistive
// tech: the host announces the open once, through its own polite region.
// Under reduced motion the pages stay still and only a gentle fade remains.
export function ReaderLoadingCard({ text }: { text: string }) {
  return (
    <div className="reader-loading-card" aria-hidden="true">
      <span className="reader-loading-book">
        <span className="reader-loading-leaf" />
        <span className="reader-loading-leaf" />
        <span className="reader-loading-leaf" />
      </span>
      <p className="reader-loading-label">{text}</p>
    </div>
  );
}
