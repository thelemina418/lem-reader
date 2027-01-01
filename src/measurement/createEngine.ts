// src/measurement/createEngine.ts
// One place that wires a MeasurementEngine the way the reader measures:
// eligibility seeded from the committed calibration fingerprint and a
// runtime drift guard when any kind is Pretext-eligible. Used by
// useMeasurement (the live scope) and, since issue #205, by the next
// chapter's offscreen preparation, so both measure identically.
import type { CanonicalArticle, ReaderSettings } from "../content/schema";
import type { BlockWindow } from "../pagination/blockWindow";
import type { DiagnosticBus } from "./diagnostics";
import { RuntimeDriftGuard } from "./driftGuard";
import { MeasurementEngine } from "./engine";
import { deriveEligibilityFromFingerprint } from "./fingerprint";

/**
 * The runtime drift tolerance bound (D3-08 discretion). Mirrors the
 * committed fingerprint's toleranceBound.heightDriftPx when present, else
 * the conservative 1.0px starting heuristic from RESEARCH §Open Question 2.
 * A defensible bound: a 1px font-size perturbation must cross it; the
 * corpus's clean cells must sit well inside it.
 */
const RUNTIME_DRIFT_TOLERANCE_PX = 1.0;
/** Sample size for the runtime drift guard (RESEARCH Assumption A3). */
const RUNTIME_DRIFT_SAMPLE_SIZE = 5;

export function createMeasurementEngine(opts: {
  article: CanonicalArticle;
  blockWindow?: BlockWindow;
  articleEl: HTMLElement;
  diagnostics: DiagnosticBus;
  getReaderSettings: () => ReaderSettings;
}): MeasurementEngine {
  // Seed eligibility from the committed calibration fingerprint (D3-08).
  // When the fingerprint is empty/malformed this returns all-false → DOM-
  // only measurement, the safe D3-03 fallback. The runtime drift guard
  // further corrects at runtime.
  const eligibility = deriveEligibilityFromFingerprint();
  // The drift guard samples Pretext predictions vs DOM references each pass;
  // on drift it flips pretextEligible → false and emits a runtime-guard-
  // downgrade diagnostic (D3-05). Constructed only when some kind is seeded
  // eligible — otherwise it is dead weight.
  const anyEligible = eligibility.paragraph.pretextEligible || eligibility.heading.pretextEligible;
  const driftGuard = anyEligible
    ? new RuntimeDriftGuard({
        tolerancePx: RUNTIME_DRIFT_TOLERANCE_PX,
        diagnostics: opts.diagnostics,
        sampleSize: RUNTIME_DRIFT_SAMPLE_SIZE,
      })
    : undefined;
  return new MeasurementEngine({
    article: opts.article,
    blockWindow: opts.blockWindow,
    articleEl: opts.articleEl,
    diagnostics: opts.diagnostics,
    eligibility,
    driftGuard,
    getReaderSettings: opts.getReaderSettings,
    // The dispatch's per-block agreement gate shares the guard's bound so
    // "committed the fast result" and "guard tolerates the drift" cannot
    // disagree at the boundary.
    driftTolerancePx: RUNTIME_DRIFT_TOLERANCE_PX,
  });
}
