// src/ingestion/library/LegacyDomainNotice.tsx
// Issue #46 — the calm Legacy-domain notice at the top of Library. A static
// labelled region (NOT a live region — never announced on load): no focus
// trap, no motion, two visible text buttons. The caller decides whether it
// shows (host rule + content rule + dismissal); this renders the copy.
import { useId } from "react";

interface LegacyDomainNoticeProps {
  /** Opens Settings with focus on "Export library bundle" (never exports). */
  onExport: () => void;
  /** Hides the notice; the caller stores the flag and moves focus. */
  onDismiss: () => void;
}

export function LegacyDomainNotice({ onExport, onDismiss }: LegacyDomainNoticeProps) {
  const headingId = useId();
  return (
    <section className="legacy-notice" aria-labelledby={headingId}>
      <h2 id={headingId}>Lem Reader is now Keepbook, at a new address: reader.thelemina.dev</h2>
      <p>
        {
          "Your library stays here and won't move on its own. To bring it along, export it here, then import the file at the new address."
        }
      </p>
      <div className="legacy-notice-actions">
        <button type="button" className="btn btn-primary" onClick={onExport}>
          Export your library
        </button>
        <button type="button" className="btn btn-quiet" onClick={onDismiss}>
          Dismiss
        </button>
      </div>
    </section>
  );
}
