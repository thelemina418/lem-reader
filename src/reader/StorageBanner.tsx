// src/reader/StorageBanner.tsx
// Dismissible storage-failure status banner (D2-13, UI-SPEC §Interaction 13 +
// §Copywriting lines 325–327 + §Component Inventory line 465). Surfaces
// `storageState === "unavailable"` so the reader knows their changes won't
// be kept this session — reading continues uninterrupted with in-memory
// defaults (D2-13 — non-blocking).
//
// Mirrors the `.status` card pattern from src/routes/ArticleView.tsx lines
// 52–64 (role="status" + aria-live="polite" + .status card styling). NON-
// modal: this banner does NOT trap focus and does NOT block reading. The
// dismiss × button records a session-scoped "don't show again" flag in
// App.tsx (D2-13). Copy started as UI-SPEC §Copywriting lines 325–327 and
// was widened in issue #155: the same storage failure also stops articles,
// highlights and notes from saving, so the banner names them too. It never
// leaks jargon like "database" / "IndexedDB" / "corrupt" (T-02-07).
interface StorageBannerProps {
  /** Invoked when the reader dismisses the banner (× button). */
  onDismiss: () => void;
}

import { CloseIcon } from "../ui/icons";
// Issue #98 (decision #96) — the ONE polite status-region primitive; the
// banner composes its own class over the shared .status card.
import { StatusRegion } from "../ui/StatusRegion";
export function StorageBanner({ onDismiss }: StorageBannerProps) {
  return (
    <StatusRegion className="storage-banner">
      <div className="storage-banner-main">
        <h2>Your changes can&apos;t be saved right now.</h2>
        <p>
          Local storage is unavailable. New articles, highlights, notes and reading settings may not
          be kept after you close this tab. You can keep reading.
        </p>
      </div>
      <button
        type="button"
        className="btn btn-icon storage-banner-dismiss"
        aria-label="Dismiss"
        onClick={onDismiss}
      >
        {/* aria-label carries the accessible name; the × glyph is decorative. */}
        <CloseIcon />
      </button>
    </StatusRegion>
  );
}
