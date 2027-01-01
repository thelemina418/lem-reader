// src/ingestion/library/LibrarySortSelect.tsx
// Issue #115 — a library sort control; since issue #241 each library
// section (Books, Articles) carries its own in its header, offering that
// section's orders (librarySections.ts). A controlled native <select>:
// LibraryView owns the value and writes the choice through
// SettingsContext.update, so it survives visits and travels in the
// export/import bundle's preferences block.
//
// Accessibility: a visually-hidden <label> names the select ("Sort books
// by"); the native select owns keyboard operation and the announcement of
// its value — no custom listbox. Changing the value reorders the section in
// place (no focus move, no announcement — the value change IS the feedback,
// the D14-09 focus-landing discipline).

interface LibrarySortSelectProps<T extends string> {
  /** The select's id (unique on the page — one control per section). */
  id: string;
  /** The visually-hidden label, e.g. "Sort books by". */
  label: string;
  options: ReadonlyArray<{ id: T; label: string }>;
  sort: T;
  onSortChange: (next: T) => void;
}

export function LibrarySortSelect<T extends string>({
  id,
  label,
  options,
  sort,
  onSortChange,
}: LibrarySortSelectProps<T>) {
  return (
    <div className="library-sort">
      <label htmlFor={id} className="visually-hidden">
        {label}
      </label>
      <select
        id={id}
        value={sort}
        onChange={(e) => {
          // The value can only be one of the options rendered below.
          const next = options.find((option) => option.id === e.target.value);
          if (next !== undefined) onSortChange(next.id);
        }}
      >
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}
