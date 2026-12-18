// src/ui/OverflowMenu.tsx
// Issue #239 — one quiet ⋯ button that discloses a short list of secondary
// actions in a panel floating over the content below it. Opening it never
// moves the page: the panel is a native popover="manual" in the top layer,
// so no ancestor's overflow can clip it and no later row's stacking can
// paint over it, and it takes no space in the flow.
//
// Semantics follow the repo's disclosure precedent (the Menu and "More
// reading tools" disclosures): a real button with aria-expanded +
// aria-controls over a list of ordinary links and buttons — no ARIA menu
// roles, so no aria-haspopup (which promises role="menu" arrow-key
// behaviour). Tab moves through the actions in DOM order (the panel stays a
// DOM child of the wrapper, right after the button); Escape closes and
// returns focus to the button; a press or focus outside closes it.
//
// Placement is computed, not anchored through CSS anchor positioning (not
// in every engine we ship to): the panel's inline-end edge lines up with the
// button's, it opens below and flips above when there is no room below, and
// it is clamped inside the viewport on narrow screens and at high zoom. It
// follows the button while the page scrolls or resizes. Nothing animates,
// so reduced motion holds trivially.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { MoreIcon } from "./icons";

/** Gap between the button and the panel, and the panel's minimum distance
 *  from every viewport edge (CSS px). */
const GAP = 4;
const EDGE = 8;

export interface OverflowMenuApi {
  /** Close the menu and put focus back on its button BEFORE running the
   *  action, so a dialog the action opens returns focus to a control that
   *  still exists. The action receives the button (the opener). */
  choose: (action: (trigger: HTMLButtonElement) => void) => void;
}

export interface OverflowMenuProps {
  /** The button's accessible name; name it for its subject ("Book actions
   *  for <title>") so a run of menus never reads as identical buttons. */
  label: string;
  /** The panel's items: render <li> elements (the panel is a <ul>). */
  children: (api: OverflowMenuApi) => ReactNode;
  /** Extra class on the wrapper (placement in the host's layout). */
  className?: string;
  /** Extra class on the button. */
  triggerClassName?: string;
  /** Extra class on the panel. */
  menuClassName?: string;
  /** The button's glyph; defaults to the ⋯ icon. */
  icon?: ReactNode;
}

interface Placement {
  left: number;
  top: number;
  maxHeight: number;
}

/** Where the panel goes, given the button's and the panel's boxes and the
 *  viewport. Exported for unit tests (jsdom has no layout). */
export function placeOverflowMenu(
  trigger: Pick<DOMRect, "left" | "right" | "top" | "bottom">,
  menu: { width: number; height: number },
  viewport: { width: number; height: number },
  rtl = false,
): Placement {
  // Inline-end edges line up; then clamp so the panel never crosses a
  // viewport edge (a panel wider than the room pins to the start edge).
  const preferredLeft = rtl ? trigger.left : trigger.right - menu.width;
  const maxLeft = viewport.width - EDGE - menu.width;
  const left = Math.max(EDGE, Math.min(preferredLeft, maxLeft));

  const roomBelow = viewport.height - EDGE - (trigger.bottom + GAP);
  const roomAbove = trigger.top - GAP - EDGE;
  if (menu.height <= roomBelow || roomBelow >= roomAbove) {
    // Below (preferred), or below anyway when that side has more room; a
    // panel taller than the room scrolls inside itself (maxHeight).
    const top = trigger.bottom + GAP;
    return { left, top, maxHeight: Math.max(roomBelow, 0) };
  }
  const height = Math.min(menu.height, roomAbove);
  return { left, top: trigger.top - GAP - height, maxHeight: Math.max(roomAbove, 0) };
}

export function OverflowMenu({
  label,
  children,
  className,
  triggerClassName,
  menuClassName,
  icon,
}: OverflowMenuProps) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLUListElement>(null);

  const place = useCallback(() => {
    const trigger = triggerRef.current;
    const menu = menuRef.current;
    if (!trigger || !menu) return;
    // Measure at natural height: clear the previous clamp first.
    menu.style.maxHeight = "";
    const rect = trigger.getBoundingClientRect();
    const box = menu.getBoundingClientRect();
    const rtl = getComputedStyle(trigger).direction === "rtl";
    const { left, top, maxHeight } = placeOverflowMenu(
      rect,
      { width: box.width, height: box.height },
      { width: document.documentElement.clientWidth, height: window.innerHeight },
      rtl,
    );
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    menu.style.maxHeight = `${maxHeight}px`;
  }, []);

  // Show/hide the top-layer panel and place it before the first paint.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    if (open) {
      if (!menu.matches(":popover-open")) menu.showPopover();
      place();
    } else if (menu.matches(":popover-open")) {
      menu.hidePopover();
    }
  }, [open, place]);

  // While open: follow the button through scrolls and resizes, and close
  // when a press or focus lands outside (a calm panel, never a trap).
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    window.addEventListener("scroll", place, { capture: true, passive: true });
    window.addEventListener("resize", place);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("scroll", place, { capture: true });
      window.removeEventListener("resize", place);
    };
  }, [open, place]);

  const choose = useCallback<OverflowMenuApi["choose"]>((action) => {
    const trigger = triggerRef.current;
    trigger?.focus();
    setOpen(false);
    if (trigger) action(trigger);
  }, []);

  return (
    <div
      className={["overflow-menu", className].filter(Boolean).join(" ")}
      ref={rootRef}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.stopPropagation();
          setOpen(false);
          triggerRef.current?.focus();
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className={["btn btn-icon overflow-menu-trigger", triggerClassName]
          .filter(Boolean)
          .join(" ")}
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={label}
        onClick={(event) => {
          // Safari doesn't focus a clicked button; without focus here,
          // Escape and Tab would never reach this menu after a click.
          event.currentTarget.focus();
          setOpen((prev) => !prev);
        }}
      >
        {icon ?? <MoreIcon />}
      </button>
      <ul
        ref={menuRef}
        id={menuId}
        popover="manual"
        // Not a Tab stop itself: Firefox makes a scroll container focusable,
        // which would put the panel between the button and its first item.
        // The items stay reachable (Tab scrolls a clamped panel to them).
        tabIndex={-1}
        className={["overflow-menu-list", menuClassName].filter(Boolean).join(" ")}
      >
        {open && children({ choose })}
      </ul>
    </div>
  );
}
