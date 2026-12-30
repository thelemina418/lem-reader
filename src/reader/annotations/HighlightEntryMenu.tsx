// src/reader/annotations/HighlightEntryMenu.tsx
// The right-click menu of an entry in Highlights and notes: the entry's own
// actions with their keys, floating at the pointer. Ordinary buttons in a
// list (the OverflowMenu precedent: no ARIA menu roles), with the arrow keys
// moving between them as they do in the panel's list. Escape, a press
// outside or scrolling closes it.
import { useEffect, useLayoutEffect, useRef } from "react";
import { placeOverflowMenu } from "../../ui/OverflowMenu";
import { effectiveZoom } from "./anchorPosition";

export interface EntryMenuItem {
  label: string;
  /** The key that does the same from the entry. */
  shortcut?: string;
  run: () => void;
}

export function HighlightEntryMenu({
  at,
  items,
  onClose,
}: {
  at: { x: number; y: number };
  items: readonly EntryMenuItem[];
  /** `refocus` is false when the reader has already moved on elsewhere. */
  onClose: (refocus: boolean) => void;
}) {
  const ref = useRef<HTMLUListElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    if (!menu.matches(":popover-open")) menu.showPopover();
    menu.style.maxHeight = "";
    const box = menu.getBoundingClientRect();
    // A menu opens from the pointer: its near corner sits on it.
    const placed = placeOverflowMenu(
      { left: at.x, right: at.x + box.width, top: at.y, bottom: at.y },
      { width: box.width, height: box.height },
      { width: document.documentElement.clientWidth, height: window.innerHeight },
    );
    const zoom = effectiveZoom();
    menu.style.left = `${placed.left / zoom}px`;
    menu.style.top = `${placed.top / zoom}px`;
    menu.style.maxHeight = `${placed.maxHeight / zoom}px`;
    menu.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  }, [at]);
  useEffect(() => {
    const outside = (event: Event) => {
      const inside = event.target instanceof Node && ref.current?.contains(event.target);
      if (!inside) closeRef.current(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    // Scrolling away or resizing would leave the menu pointing at nothing.
    window.addEventListener("wheel", outside, { passive: true });
    window.addEventListener("resize", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("wheel", outside);
      window.removeEventListener("resize", outside);
    };
  }, []);
  return (
    <ul
      ref={ref}
      popover="manual"
      tabIndex={-1}
      className="overflow-menu-list hn-menu"
      aria-label="Highlight actions"
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        // The menu is the top surface: no key reaches the list behind it.
        event.stopPropagation();
        if (event.key === "Escape") {
          event.preventDefault();
          onClose(true);
          return;
        }
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>("button")];
        const step = event.key === "ArrowDown" ? 1 : -1;
        const from = buttons.indexOf(document.activeElement as HTMLElement);
        buttons[(from + step + buttons.length) % buttons.length]?.focus();
      }}
    >
      {items.map((item) => (
        <li key={item.label}>
          <button
            type="button"
            className="btn overflow-menu-item"
            onClick={() => {
              onClose(true);
              item.run();
            }}
          >
            <span>{item.label}</span>
            {item.shortcut !== undefined && <kbd aria-hidden="true">{item.shortcut}</kbd>}
          </button>
        </li>
      ))}
    </ul>
  );
}
