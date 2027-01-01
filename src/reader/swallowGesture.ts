// src/reader/swallowGesture.ts
// The pointer gesture that dismisses a reader dropdown only dismisses it.
// Called from a window capture-phase pointerdown listener: it cancels that
// pointerdown and then eats the rest of the same gesture (mouse
// compatibility events, the selection start, pointerup, click) so the page
// underneath never acts on it — no page turn, no link, no selection, no
// selection toolbar, no focus move. The next gesture behaves normally.

/** Events that belong to the dismissing gesture after its pointerdown. */
const GESTURE_TAIL = [
  "mousedown",
  "selectstart",
  "pointerup",
  "mouseup",
  "click",
  "auxclick",
  "contextmenu",
] as const;

/** How long after the gesture ends a trailing click is still eaten. */
const TAIL_GRACE_MS = 400;

export function swallowGesture(down: PointerEvent): void {
  down.preventDefault();
  down.stopPropagation();

  let timer: ReturnType<typeof setTimeout> | undefined;
  const eat = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.type === "click") disarm();
    else if (event.type === "pointerup") timer = setTimeout(disarm, TAIL_GRACE_MS);
  };
  // A pointercancel (the touch became a scroll) ends the gesture: no click
  // follows, so the tail is released.
  const onCancel = () => disarm();
  // A new gesture is never swallowed by an old one.
  const onNextDown = (event: PointerEvent) => {
    if (event !== down) disarm();
  };

  function disarm() {
    if (timer !== undefined) clearTimeout(timer);
    for (const type of GESTURE_TAIL) window.removeEventListener(type, eat, true);
    window.removeEventListener("pointercancel", onCancel, true);
    window.removeEventListener("pointerdown", onNextDown, true);
  }

  for (const type of GESTURE_TAIL) window.addEventListener(type, eat, true);
  window.addEventListener("pointercancel", onCancel, true);
  window.addEventListener("pointerdown", onNextDown, true);
}
