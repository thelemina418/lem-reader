import type { MouseEvent, ReactNode, Ref } from "react";
import { useActionInspection } from "../reader/annotations/useActionInspection";
import { withShortcutLetter } from "./ShortcutLetter";

/**
 * The ONE note/annotation action treatment (the annotation panel footer, the
 * highlights drawer entries, and the Annotations page rows share it).
 *
 * Anatomy: a 44px quiet button carrying a drawn icon plus a short visible
 * caption. From 600px up the caption shows beside the icon; below 600px the
 * caption folds away and the control is the 44px icon square, named by its
 * accessible name, with the same words floating on hover, keyboard focus,
 * and touch-and-hold (a hold inspects without activating).
 *
 * `label` is the accessible name. `text` is the visible caption and must be
 * contained in `label` (WCAG 2.5.3 label-in-name); it defaults to `label`.
 * `href` renders a real link (navigation keeps link semantics). `align`
 * keeps the floating caption inside its container for controls pinned to
 * an inline end. `compact` keeps the icon-square form at every width, for a
 * header row that has no room for captions (the floating name still
 * applies). `shortcut` (issue #261) names the control's single-letter key:
 * it rides `aria-keyshortcuts`, and its letter is underlined in the caption
 * and the floating name. `keyshortcuts` overrides the announced keys when
 * the control answers to more than its letter (Delete: "D Delete"). `tip`
 * shows words of its own in the floating name's place while set (Copy's
 * "Copied"): feedback that takes no room in the row. It is decorative; the
 * host announces the outcome.
 */
export function ActionButton({
  label,
  text = label,
  icon,
  onActivate,
  href,
  align = "start",
  compact = false,
  disabled = false,
  className,
  buttonRef,
  shortcut,
  keyshortcuts = shortcut,
  tip,
}: {
  label: string;
  text?: string;
  icon: ReactNode;
  onActivate?: (event: MouseEvent<HTMLElement>) => void;
  href?: string;
  align?: "start" | "end";
  compact?: boolean;
  disabled?: boolean;
  className?: string;
  buttonRef?: Ref<HTMLButtonElement>;
  shortcut?: string;
  keyshortcuts?: string;
  tip?: string;
}) {
  const { activeLabel, inspectionProps } = useActionInspection({ keyboardFocusOnly: true });
  const classes = `btn btn-quiet action-button${compact ? " action-button-compact" : ""}${
    className ? ` ${className}` : ""
  }`;
  const body = (
    <>
      {icon}
      <span className="action-button-text" aria-hidden="true">
        {shortcut ? withShortcutLetter(text, shortcut) : text}
      </span>
    </>
  );
  // The inspection handlers own the click (a completed hold must not
  // activate); the native event rides through to the caller.
  let lastEvent: MouseEvent<HTMLElement> | null = null;
  const handlers = inspectionProps(label, () => {
    if (lastEvent) onActivate?.(lastEvent);
  });
  const onClick = (event: MouseEvent<HTMLElement>) => {
    lastEvent = event;
    handlers.onClick(event);
    lastEvent = null;
  };
  return (
    <span className={`action-button-wrap action-button-wrap-${align}`}>
      {href !== undefined ? (
        <a className={classes} href={href} aria-label={label} {...handlers} onClick={onClick}>
          {body}
        </a>
      ) : (
        <button
          ref={buttonRef}
          type="button"
          className={classes}
          aria-label={label}
          aria-keyshortcuts={keyshortcuts}
          disabled={disabled}
          {...handlers}
          onClick={onClick}
        >
          {body}
        </button>
      )}
      <span className="action-button-tip" aria-hidden="true" hidden={!tip && !activeLabel}>
        {tip ?? (shortcut && activeLabel ? withShortcutLetter(activeLabel, shortcut) : activeLabel)}
      </span>
    </span>
  );
}
