// src/ingestion/library/LibrarySection.tsx
// Issue #241 (CONTEXT.md "Library section") — one headed, collapsible part
// of the library page. The heading is a real h2 whose only content is the
// disclosure button (the standard pattern: aria-expanded + aria-controls),
// so heading navigation lands on it and the count stays in view while the
// section is collapsed. The body region is always in the DOM (aria-controls
// must resolve) but holds nothing while collapsed. The header's controls
// (the section's sort) show only while it is open: they act on what the
// body shows.
import type { ReactNode } from "react";
import type { LibrarySectionId } from "../../content/schema";

/**
 * A name with its count: "Books · 8" on screen, "Books 8" to a screen
 * reader (a spoken "dot" between them would be noise).
 */
export function CountedName({ name, count }: { name: string; count: number }) {
  return (
    <>
      {name}{" "}
      <span className="library-count">
        <span aria-hidden="true">·</span> {count}
      </span>
    </>
  );
}

interface LibrarySectionProps {
  id: LibrarySectionId;
  title: string;
  /** The readings the section shows under the current view and filters. */
  count: number;
  collapsed: boolean;
  onToggle: () => void;
  /** The header's controls (the section's sort). */
  controls?: ReactNode;
  children: ReactNode;
}

export function LibrarySection({
  id,
  title,
  count,
  collapsed,
  onToggle,
  controls,
  children,
}: LibrarySectionProps) {
  const headingId = `library-section-${id}-heading`;
  const bodyId = `library-section-${id}-body`;
  return (
    <section className={`library-section library-section-${id}`} aria-labelledby={headingId}>
      <div className="library-section-head">
        <h2 id={headingId} className="library-section-heading">
          <button
            type="button"
            className="library-section-toggle"
            aria-expanded={!collapsed}
            aria-controls={bodyId}
            onClick={onToggle}
          >
            <span className="library-section-chevron" aria-hidden="true">
              ▸
            </span>
            <span>
              <CountedName name={title} count={count} />
            </span>
          </button>
        </h2>
        {!collapsed && controls !== undefined && (
          <div className="library-section-controls">{controls}</div>
        )}
      </div>
      <div id={bodyId} className="library-section-body" hidden={collapsed}>
        {!collapsed && children}
      </div>
    </section>
  );
}

/**
 * A section's filtered miss (CONTEXT.md "Filtered miss"): the section has
 * readings in this view, but the search or tag hides them all.
 */
export function SectionFilteredMiss({ onClear }: { onClear: () => void }) {
  return (
    <p className="library-no-matches">
      Nothing in this section matches your filters.{" "}
      <button type="button" className="btn btn-quiet library-clear-filters" onClick={onClear}>
        Clear search and filters
      </button>
    </p>
  );
}
