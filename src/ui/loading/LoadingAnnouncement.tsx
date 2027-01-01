// src/ui/loading/LoadingAnnouncement.tsx
// The one announcement a surface makes when its loading card appears (the
// card itself is decorative). A visually hidden polite region, always
// mounted so the announcement is heard, and wrapped so it is not one of the
// surface's own status regions: `main > [role=status]` still names exactly
// the surface's status card.
import { StatusRegion } from "../StatusRegion";

export function LoadingAnnouncement({ text }: { text: string | null }) {
  return (
    <div className="visually-hidden">
      <StatusRegion className="visually-hidden">{text}</StatusRegion>
    </div>
  );
}
