// src/ui/loading/LoadingCard.tsx
// Issue #205 — the loading card (CONTEXT.md): a small open book whose page
// edges leaf over, drawn in the theme's ink, above one quiet line ("Opening
// Chapter 4: The Long Field" / "Opening your library…"). Shared by the
// reader and the library surfaces (Library, Book, Notebook). Decorative to
// assistive tech: the host announces the open once, through its own polite
// region. Under reduced motion the pages stay still and only a gentle fade
// remains. (The `reader-loading-*` class names predate the move out of the
// reader and are kept: styles and specs address them.)
export function LoadingCard({ text }: { text: string }) {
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
