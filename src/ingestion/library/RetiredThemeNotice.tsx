// src/ingestion/library/RetiredThemeNotice.tsx
// Issue #169 (ADR 0022) — the one-time calm notice for a reader whose
// theme was retired: Trans pride / Bi pride left the launch lineup and the
// reader was moved to Reading Room Light / Dark (settingsMigration.ts sets
// `retiredThemeNotice`). The Legacy-domain notice's register: a static
// labelled region (NOT a live region — never announced on load), no focus
// trap, no motion, one visible Dismiss button. Dismissing deletes the
// settings key, so the next save records that it has been seen.
import { useId } from "react";
import type { ReaderSettings } from "../../content/schema";

type RetiredTheme = NonNullable<ReaderSettings["retiredThemeNotice"]>;

/** What the reader called the retired theme, and where they landed. */
const RETIRED_COPY: Record<RetiredTheme, { name: string; landed: string }> = {
  "trans-light": { name: "Trans pride", landed: "Reading Room, Light" },
  "bi-dark": { name: "Bi pride", landed: "Reading Room, Dark" },
};

interface RetiredThemeNoticeProps {
  retired: RetiredTheme;
  /** Hides the notice for good; the caller clears the flag and moves focus. */
  onDismiss: () => void;
}

export function RetiredThemeNotice({ retired, onDismiss }: RetiredThemeNoticeProps) {
  const headingId = useId();
  const copy = RETIRED_COPY[retired];
  return (
    <section className="legacy-notice retired-theme-notice" aria-labelledby={headingId}>
      <h2 id={headingId}>{`The ${copy.name} theme is resting for now`}</h2>
      <p>
        {`Keepbook now shows ${copy.landed}. ${copy.name} will come back with a set of Pride themes. You can choose any theme in Settings.`}
      </p>
      <div className="legacy-notice-actions">
        <button type="button" className="btn btn-quiet" onClick={onDismiss}>
          Dismiss
        </button>
      </div>
    </section>
  );
}
