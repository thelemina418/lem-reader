// src/measurement/measurementInputs.ts
// Issue #205 — prepare a chapter's measured inputs BEFORE its first
// measurement pass, so a late font or image cannot trigger a second full
// pass (and a second pagination) after page 1 is already showing.
//
// Two inputs move line boxes after mount:
//   - web fonts: a face is requested only once text using it is laid out.
//     Forcing one layout of the measured subtree first lets
//     `document.fonts.ready` see those requests (awaiting it before any
//     layout can resolve too early);
//   - images: the figure box is model-determined (stored dims), but the
//     `load` event of an image that finishes after the pass is still a
//     measurement trigger. Decoding every image in the subtree first means
//     no load arrives after the pass.
//
// Bounded: preparation never holds a chapter behind a slow asset. Past
// `timeoutMs` the pass runs with whatever has settled; the ordinary
// triggers still correct a late change.

/** Default bound on the wait (the reveal ceiling is about 2 s overall). */
export const MEASUREMENT_INPUTS_TIMEOUT_MS = 1_500;

function pendingImages(root: HTMLElement): HTMLImageElement[] {
  return Array.from(root.querySelectorAll("img")).filter(
    (img) => !(img.complete && img.naturalWidth > 0),
  );
}

function fontsSettled(): boolean {
  const fonts = typeof document !== "undefined" ? document.fonts : undefined;
  return (
    fonts === undefined || typeof fonts.ready?.then !== "function" || fonts.status === "loaded"
  );
}

/**
 * True when the subtree's measured inputs are already final: fonts loaded
 * and every image decoded (or none). Forces one layout read so pending
 * font requests are issued before `document.fonts.status` is consulted.
 */
export function measurementInputsSettled(root: HTMLElement): boolean {
  root.getBoundingClientRect();
  return fontsSettled() && pendingImages(root).length === 0;
}

/**
 * Resolve once fonts are ready and every image under `root` has decoded,
 * or after `timeoutMs`, whichever comes first. Never rejects: a broken
 * image or font is the renderer's concern, not a reason to skip measuring.
 */
export function whenMeasurementInputsReady(
  root: HTMLElement,
  timeoutMs: number = MEASUREMENT_INPUTS_TIMEOUT_MS,
): Promise<void> {
  // Layout first: font faces are requested by laid-out text.
  root.getBoundingClientRect();
  const waits: Promise<unknown>[] = [];
  const fonts = typeof document !== "undefined" ? document.fonts : undefined;
  if (fonts !== undefined && typeof fonts.ready?.then === "function") waits.push(fonts.ready);
  for (const img of pendingImages(root)) {
    waits.push(
      typeof img.decode === "function" ? img.decode().catch(() => undefined) : Promise.resolve(),
    );
  }
  if (waits.length === 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, Math.max(0, timeoutMs));
    void Promise.all(waits).then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}
