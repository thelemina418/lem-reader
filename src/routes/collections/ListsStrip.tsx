// src/routes/collections/ListsStrip.tsx
// Issue #246 (CONTEXT.md "Lists strip") — the slim row of chips under the
// library's masthead: "All readings", one chip per list (its name and how
// many readings it holds), and "New list". Choosing a list chip opens that
// list in place on the library page (#/lists/<id>); "All readings" goes
// back to the library's sections. The chip for what is showing is marked
// with aria-current.
//
// Spare-chrome silence: with no list the strip is not drawn at all (the
// caller does not mount it) — the first list is made from "Add to list…".
//
// The chips are plain links (destination navigation — they push history,
// so Back returns to where the reader was) inside a labelled nav landmark.
// They wrap onto more lines rather than scroll sideways, so every list
// stays visible and keyboard order follows reading order.
import type { Collection } from "../../content/schema";
import { PlusIcon } from "../../ui/icons";
import { readingCount } from "./lists";

interface ListsStripProps {
  /** Every list, already in display order (orderLists). */
  lists: readonly Collection[];
  /** The list showing in place, or undefined on the library's sections. */
  currentId: string | undefined;
  /** Opens the "New list" name dialog. */
  onNewList: () => void;
}

export function ListsStrip({ lists, currentId, onNewList }: ListsStripProps) {
  return (
    <nav className="lists-strip" aria-label="Lists">
      <ul className="lists-strip-chips">
        <li>
          <a
            className="lists-strip-chip lists-strip-all"
            href="#/"
            // On the sections "All readings" is the current choice within
            // this strip; "page" stays with the view switcher's link.
            aria-current={currentId === undefined ? "true" : undefined}
          >
            All readings
          </a>
        </li>
        {lists.map((list) => (
          <li key={list.id}>
            <a
              className="lists-strip-chip"
              href={`#/lists/${list.id}`}
              aria-current={list.id === currentId ? "page" : undefined}
              // One spoken name ("Winter plan, 2 readings"): the chip lays
              // its parts out as flex items, and browsers join those with
              // a space before the comma when computing the name from
              // content. The label still begins with the visible name.
              aria-label={`${list.name}, ${readingCount(list.entries.length)}`}
            >
              <span className="lists-strip-name">{list.name}</span>
              <span className="lists-strip-count" aria-hidden="true">
                {list.entries.length}
              </span>
            </a>
          </li>
        ))}
        <li>
          <button
            type="button"
            className="lists-strip-chip lists-strip-new"
            onClick={onNewList}
            aria-haspopup="dialog"
          >
            <PlusIcon className="lists-strip-new-icon" />
            New list
          </button>
        </li>
      </ul>
    </nav>
  );
}
