// src/ingestion/library/BackupReminder.tsx
// Issue #156 — the calm back-up reminder at the top of Library (never in
// the Reader). Unlike the #46 Legacy-domain notice (a static region, never
// announced), this one IS announced politely: it rides the ONE StatusRegion
// primitive, always mounted and empty until due, so its arrival is heard
// once without moving focus. No motion of its own (it simply appears), no
// focus trap, two visible text buttons. The caller decides `due` (see
// backupReminderPolicy.ts) and stores the dismissal.
import { useId } from "react";
import { StatusRegion } from "../../ui/StatusRegion";

interface BackupReminderProps {
  /** Show the reminder (the region stays mounted either way). */
  due: boolean;
  /** Whether the browser promised to keep this site's storage (#155). */
  persisted: boolean;
  /** Opens Settings with focus on "Export library bundle" — the existing
   * versioned export, one keypress away. */
  onExport: () => void;
  /** Snoozes the reminder; the caller stores it and moves focus. */
  onDismiss: () => void;
}

export function BackupReminder({ due, persisted, onExport, onDismiss }: BackupReminderProps) {
  const headingId = useId();
  return (
    // The wrapper keeps the region off `main#main > .status` (the library's
    // load-status region and its layout rules own that selector).
    <div className="backup-reminder">
      <StatusRegion>
        {due && (
          <section aria-labelledby={headingId}>
            <h2 id={headingId}>Back up your library</h2>
            <p>
              {
                "Your library is kept only in this browser. Export a copy now and then, so you can restore it or move it to another device."
              }
              {!persisted && " This browser may clear it if your device runs low on space."}
            </p>
            <div className="backup-reminder-actions">
              <button type="button" className="btn btn-primary" onClick={onExport}>
                Export a backup
              </button>
              <button type="button" className="btn btn-quiet" onClick={onDismiss}>
                Not now
              </button>
            </div>
          </section>
        )}
      </StatusRegion>
    </div>
  );
}
