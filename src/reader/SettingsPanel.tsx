// src/reader/SettingsPanel.tsx
// The first <dialog> in the codebase. Opened via ref.current.showModal() so the
// browser provides the focus trap, Esc dismissal, ::backdrop, and auto-inert
// of the rest of the document for FREE (A11Y-01/03 — no hand-rolled roving
// tabindex, no manual inert management). Slides over the article from the
// inline end; the article stays mounted behind the scrim (single content tree
// — A11Y-03, no duplication).
//
// CRITICAL — Pitfall 1 (A11Y-02): showModal() does NOT auto-restore focus to
// the trigger on close. We capture document.activeElement (the gear) into
// triggerRef on open, and the dialog `close` event listener calls
// triggerRef.current?.focus(). The CALL SITE (triggerRef.current?.focus()) is
// asserted by tests/component/SettingsPanel.test.tsx; the actual focus-restore
// behavior is proven by tests/e2e/panel-keyboard.spec.ts across Chromium /
// Firefox / WebKit (Pitfall 2 — jsdom cannot replicate the inert/top-layer).
//
// Form controls (UI-SPEC §Interaction 9): Typeface/Spacing/Theme = fieldset +
// legend + radio; Size/Reading-width = input type=range with visible readout.
// Every control calls useSettings().update({...}) — the live-apply happens in
// SettingsContext's effect, NOT in this component (D2-03). Reset restores
// DEFAULT_SETTINGS (D2-04). Copy is verbatim UI-SPEC §Copywriting.
//
// Plan 09-05 (D9-10) — the "Your data" cluster: Export library bundle /
// Import bundle / Export all highlights, plus the import state machine
// (validateBundle → detectImportPreview → ImportPreviewDialog → Proceed).
// Conceptually grouped with the wipe action, but WipeConfirm itself stays
// mounted in App.tsx (recovery-routed via storageState — NOT a settings
// cluster member; see 09-PATTERNS.md correction). Every result and refusal
// announces through the cluster's role="status" live region in calm DOC-06
// voice; applyImport fires ONLY in the dialog Proceed handler (Pitfall 8).
//
// Issue #8 — the panel owns NO library loads of its own: the exports read
// the ONE LibrarySnapshot (the bundle's article count rides its own build;
// the highlights export is one loadLibrarySnapshot() call at action time —
// always the truth at the moment of export), and a landed import calls the
// ONE invalidateLibrarySnapshot() so mounted surfaces re-derive.
import { SPEECH_BROWSER_NOTICE } from "../readaloud/webSpeech";
import { counted, importOutcomeMessage } from "./importOutcomeMessage";
import { RestoreStarterButton } from "./RestoreStarterButton";
// Issue #195 — the highlight slots' editor (its own module: the editor
// is form-heavy and settings-only; the panel stays readable).
import { HighlightSlotSettings } from "./HighlightSlotSettings";
import { ProgressRibbonSettings } from "./ProgressRibbonSettings";
import { SpokenMarkerSettings } from "./SpokenMarkerSettings";
import { DEFAULT_PROGRESS_MEASURE, PROGRESS_MEASURE_OPTIONS } from "./progressMeasure";
import { BOOKS_SHOWN_AS_OPTIONS, booksShownAs } from "../ingestion/library/booksShownAs";
import { READER_BAR_LOOK_OPTIONS, readerBarLook } from "./readerBarLook";
import { BLOCK_STEP_SCROLL_OPTIONS, blockStepScroll } from "./blockStepScroll";
import {
  REVIEW_CONTENTS_OPTIONS,
  reviewContentsChoice,
} from "../ingestion/contents/reviewContentsChoice";
import { lazy, memo, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ChangeEvent, CSSProperties, KeyboardEvent, ReactNode } from "react";
import { useSettings } from "../settings/SettingsContext";
import { formatRate, MEASURE_STEPS, RATE_STEPS, SIZE_STEPS } from "../settings/tokens";
import type { ReaderSettings } from "../content/schema";
// Issue #43 (O8) + #165 — the read-aloud voice picker's probed filtered
// local-voice list lives in the SHARED useVoiceChoices seam (the transport
// bar's Voice popover renders the exact same options).
import { useVoiceChoices } from "./useVoiceChoices";
// Issue #101 — the PORTABILITY STACK is action-time dynamic imports: the
// bundle/zip machinery (ExportImportService → fflate + the manifest +
// zipSlip gates), the conflict planner, the markdown renderer, and the
// preview dialog are needed only when the reader actually presses an
// export/import action — never at panel open (the perf harness's warm
// trigger drives this panel's size slider, so the panel itself must stay
// instantly openable on every network). Type imports stay static (erased
// at runtime); the actions import inside their handlers, riding the
// cluster's existing busy states while the chunk arrives.
import { importRefusalCopy } from "../portability/importRefusalCopy";
import type {
  ImportPreviewData,
  Overrides,
  ValidatedImportAsset,
  ValidatedImportKeptFile,
} from "../portability/conflicts";
import type { ExportBundle } from "../portability/bundle";
import type { HighlightEntry, HighlightSection } from "../portability/markdown";
import { downloadBlob } from "../portability/download";
// Issue #98 (decision #96) — the ONE polite status-region primitive (the
// "Your data" cluster announces through it) + the shared spinner arc for
// the unified in-flight register.
import { CloseIcon } from "../ui/icons";
import {
  currentChannel,
  resolveAppCommit,
  resolveAppVersion,
  versionLine,
} from "../channel/channel";
import { BusyButton } from "../ui/BusyButton";
import { StatusRegion } from "../ui/StatusRegion";
// Issue #86 (decision #73), issue #171 (ADR 0022) — named custom themes:
// the picker lists them after the built-ins, Duplicate makes a new one from
// the theme that shows (customThemes.ts owns the rules), and the builder is
// the disclosure section mounted directly below the Theme fieldset while a
// custom theme is the theme.
// Issue #101 — the builder is a lazy chunk: it renders ONLY while a custom
// theme is active, so its module stays off the every-load critical path.
import {
  BUILT_IN_THEME_NAMES,
  canAddCustomTheme,
  currentThemeSource,
  duplicateTheme,
  themeSourceName,
} from "../settings/customThemes";
import { BUILT_IN_THEMES, MAX_CUSTOM_THEMES } from "../content/schema";
import type { BuiltInTheme, CustomTheme } from "../content/schema";
// The theme picker: the swatch palette behind each theme's chip — presets
// from the byte-matched map, custom themes resolved live from their records.
import { customThemeSwatch, themeSwatch } from "../settings/themeSwatches";
import type { ThemeSwatch } from "../settings/themeSwatches";

const CustomThemeBuilder = lazy(() =>
  import("./CustomThemeBuilder").then((m) => ({ default: m.CustomThemeBuilder })),
);
// Issue #101 — the preview dialog is a lazy chunk too (its runtime deps are
// react-only — the conflicts types are erased). The chunk fetches only when
// the first validated preview arms importDialogArmed; handleImportChange
// prefetches the module in its validation Promise.all so the dialog never
// pops in late. After that first arm the element stays mounted (closed) so
// Cancel/Proceed unmounts can't skip the close-event focus restore (A11Y-02).
const LazyImportPreviewDialog = lazy(() =>
  import("./ImportPreviewDialog").then((m) => ({ default: m.ImportPreviewDialog })),
);
// Issue #8 — the ONE library read model + its invalidation call replace the
// panel's own export-time re-lists (the four-store Promise.all + fixture
// merge) and close the import gap: after applyImport lands, the mounted
// library surfaces re-derive through invalidation. Issue #101 — the read is
// an ACTION-TIME dynamic import (the snapshot graph — books/notes store
// seams the reader never mounts — stays off the every-load import chain),
// while the invalidation call imports statically from the zero-dependency
// bus module (the broadcast without the graph).
import { invalidateLibrarySnapshot } from "../ingestion/library/librarySnapshotBus";

// Issue #198 — the ONE Settings-launch seam owns the focus-target vocabulary
// (issue #46's "export-bundle" plus the highlight-slot targets).
import { settingsFocusSelector, type SettingsFocusTarget } from "./settingsLaunch";
import { useShortcutsOpener } from "./shortcutsLauncher";
import {
  groupForFocus,
  groupForKey,
  lastSettingsGroup,
  matchesTerms,
  rememberSettingsGroup,
  searchTerms,
  SETTINGS_GROUPS,
  type SettingsGroupId,
} from "./settingsGroups";

interface SettingsPanelProps {
  open: boolean;
  onClose: () => void;
  /** Issue #46 — where focus lands on open: the first control by default;
   * "export-bundle" shows "Your data" and focuses "Export library bundle"
   * (the Legacy-domain notice's action — it never starts the export).
   * Issue #198 — "highlight-slots" shows Highlights and focuses the slot
   * editor's heading; { slotName } also expands that slot's editor and
   * focuses its name field. */
  initialFocus?: SettingsFocusTarget;
}

/** The locked download filename for the combined highlights .md export
 * (mirrors bundle.ts's BUNDLE_FILENAME discipline — one constant, no inline
 * copies for the 09-06 e2e to drift against). */
const HIGHLIGHTS_FILENAME = "keepbook-highlights.md";

/**
 * Issue #169 (ADR 0022) — the Theme picker lists theme FAMILIES, each of
 * which ships a Light and a Dark version; the Appearance control below picks
 * the version. One native radio group (`name="theme"`). Labels are verbatim
 * (the component + e2e suites pin them by exact name). Launch order (issue
 * #170): Reading Room, Paper, Marxism, High Contrast, then the reader's
 * named custom themes (issue #171) in the order they were made.
 */
const BUILT_IN_OPTIONS: ReadonlyArray<{ value: BuiltInTheme; label: string }> = BUILT_IN_THEMES.map(
  (value) => ({ value, label: BUILT_IN_THEME_NAMES[value] }),
);

/** Issue #169 — the Appearance choices (versions are plainly "Light" and
 * "Dark" in every theme). */
const APPEARANCE_OPTIONS: ReadonlyArray<{ value: ReaderSettings["appearance"]; label: string }> = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "Match system" },
];

/** A swatch chip's inline custom properties — the four equal palette blocks
 * (surface / accent / band / metal). The chip is decorative: the row's
 * visible label carries the name (A11Y-05, the builder's rule); the colors
 * only ever reach the DOM as CSS custom property values on the chip span. */
function swatchVars(swatch: ThemeSwatch): CSSProperties {
  return {
    "--swatch-surface": swatch.surface,
    "--swatch-accent": swatch.accent,
    "--swatch-board": swatch.board,
    "--swatch-metal": swatch.metal,
  } as CSSProperties;
}

/**
 * One theme choice row (#164): name, decorative palette chip (the version
 * the current appearance shows), native radio. The radio glyph + the
 * shared :checked tint carry the selection state. A custom theme's radio
 * value is its identity (issue #171).
 */
function ThemeRow({
  value,
  label,
  checked,
  swatch,
  onSelect,
}: {
  value: string;
  label: string;
  checked: boolean;
  swatch: ThemeSwatch;
  onSelect: () => void;
}) {
  return (
    <label className="settings-row theme-row">
      <input type="radio" name="theme" value={value} checked={checked} onChange={onSelect} />
      <span>{label}</span>
      <span className="theme-swatch" aria-hidden="true" style={swatchVars(swatch)}>
        <i />
        <i />
        <i />
        <i />
      </span>
    </label>
  );
}

/**
 * Web Crypto availability (RESEARCH Pitfall 6 / T-9-18). On an insecure
 * context crypto.subtle is undefined and manifest hashing would throw a
 * TypeError on digest — the three data actions disable with a calm status
 * message instead (mirrors StorageBanner's graceful-degradation posture;
 * dev localhost and HTTPS hosting are both secure contexts, so this is the
 * defensive surface).
 */
function hasWebCrypto(): boolean {
  const subtle = (globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle;
  return subtle !== undefined;
}

/** One group of settings, shown on its own or, while searching, with its name
 * above whatever in it matches. Every group stays mounted, so a half-finished
 * edit survives a look at another group. */
function SettingsGroup({
  id,
  shown,
  searching,
  children,
}: {
  id: SettingsGroupId;
  shown: boolean;
  searching: boolean;
  children: ReactNode;
}) {
  return (
    <section
      className="settings-group"
      role="tabpanel"
      id={`settings-group-${id}`}
      aria-labelledby={`settings-tab-${id}`}
      hidden={!shown}
    >
      <h3 className="settings-group-title" hidden={!searching}>
        {SETTINGS_GROUPS.find((group) => group.id === id)?.title}
      </h3>
      {children}
    </section>
  );
}

type SettingsPanelBodyProps = SettingsPanelProps & { context: ReturnType<typeof useSettings> };

/** Every setting stays mounted while the dialog is closed (a half-finished edit
 * survives), but a setting changed from the reading must not re-render all of
 * them unseen: they catch up when the dialog opens. */
const SettingsPanelBody = memo(SettingsPanelContent, (prev, next) => !prev.open && !next.open);

export function SettingsPanel(props: SettingsPanelProps) {
  return <SettingsPanelBody {...props} context={useSettings()} />;
}

function SettingsPanelContent({ open, onClose, initialFocus, context }: SettingsPanelBodyProps) {
  const ref = useRef<HTMLDialogElement>(null);
  // The trigger that opened the dialog — captured on open so the close handler
  // can restore focus (Pitfall 1 / A11Y-02). HTMLElement, not HTMLButton,
  // because document.activeElement is typed as Element | null.
  const triggerRef = useRef<HTMLElement | null>(null);

  const { settings, resolvedAppearance, update, reset, flushPendingSave, reloadFromStorage } =
    context;
  // Issue #323 — the reader's Keyboard shortcuts, offered while a reading is
  // open (it lists the reader's keys). Settings closes first, so the list
  // opens over the reading and focus returns to the gear after it.
  const openShortcuts = useShortcutsOpener();

  // ── The groups and the search ───────────────────────────────────────────
  const [group, setGroup] = useState<SettingsGroupId>(lastSettingsGroup);
  const [query, setQuery] = useState("");
  const [nothingFound, setNothingFound] = useState(false);
  const tabsRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const searching = searchTerms(query).length > 0;
  const groupShown = (id: SettingsGroupId) => searching || group === id;

  function showGroup(id: SettingsGroupId) {
    setQuery("");
    setGroup(id);
    rememberSettingsGroup(id);
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }
  function onTabKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    const next = groupForKey(e.key, group);
    if (next === null) return;
    e.preventDefault();
    showGroup(next);
    document.getElementById(`settings-tab-${next}`)?.focus();
  }
  // Escape clears the search first, then closes; Enter goes to the first
  // setting found.
  function onSearchKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Escape" && query !== "") {
      e.preventDefault();
      e.stopPropagation();
      setQuery("");
    } else if (e.key === "Enter" && searching) {
      e.preventDefault();
      Array.from(
        bodyRef.current?.querySelectorAll<HTMLElement>(
          ".settings-group :is(button, input, select, textarea)",
        ) ?? [],
      )
        .find((el) => el.tabIndex >= 0 && el.closest("[data-search-miss]") === null)
        ?.focus();
    }
  }
  // The search reads what each setting says, so new settings are found without
  // a second list of words to keep. Changing a setting can add or remove others,
  // so the search looks again then too.
  const searchedRef = useRef(false);
  useLayoutEffect(() => {
    if (!searching && !searchedRef.current) return;
    searchedRef.current = searching;
    const terms = searchTerms(query);
    let found = false;
    for (const panel of bodyRef.current?.querySelectorAll(":scope > .settings-group") ?? []) {
      const [title, ...items] = panel.children;
      const wholeGroup = matchesTerms(title?.textContent ?? "", terms);
      let groupFound = false;
      for (const item of items) {
        const hit = wholeGroup || matchesTerms(item.textContent ?? "", terms);
        item.toggleAttribute("data-search-miss", !hit);
        groupFound ||= hit;
      }
      panel.toggleAttribute("data-search-miss", !groupFound);
      found ||= groupFound;
    }
    setNothingFound(!found);
  }, [searching, query, settings]);
  // On a phone the groups are a scrolling row: keep the chosen one in sight.
  useEffect(() => {
    if (!open) return;
    tabsRef.current
      ?.querySelector<HTMLElement>('[tabindex="0"]')
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [open, group]);

  // Sync the `open` prop with the underlying <dialog> state. showModal()/close
  // are idempotent guards — only flip when state actually differs.
  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      // Pitfall 1: capture the focused element BEFORE showModal moves focus
      // into the dialog. document.activeElement is the gear (the trigger).
      triggerRef.current = document.activeElement as HTMLElement | null;
      dlg.showModal(); // browser: focus→first focusable, trap, inert backdrop, Esc closes
      // Cross-engine focus management (Pitfall 1 + WebKit quirk): Chromium
      // auto-focuses the first focusable control on showModal, but WebKit
      // leaves focus on <body> (cycling body↔dialog without reaching controls).
      // Explicitly focus the first focusable control so the focus trap and the
      // initial reading position are predictable everywhere.
      // Issue #46 — a named target (the Legacy-domain notice's "Export
      // library bundle") wins: its group is shown so it can take focus. A disabled target (busy, insecure context)
      // falls back to the default.
      const found = initialFocus
        ? dlg.querySelector<HTMLElement>(settingsFocusSelector(initialFocus))
        : null;
      const target = found && !(found as HTMLButtonElement).disabled ? found : null;
      if (target) {
        // Unhide the group now so the target can take focus; the state
        // catches up in the render this schedules.
        const id = groupForFocus(initialFocus!);
        const panel = target.closest<HTMLElement>(".settings-group");
        if (panel) panel.hidden = false;
        setGroup(id);
        rememberSettingsGroup(id);
      }
      // Default: the first focusable control — the .settings-close button
      // (panel header) in DOM order.
      const first =
        target ??
        dlg.querySelector<HTMLElement>(
          "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])",
        ) ??
        dlg;
      first.focus();
    } else if (!open && dlg.open) {
      dlg.close(); // fires the `close` event → the listener below runs
    }
  }, [open, initialFocus]);

  // Register the `close` event listener (with cleanup). On close: flip React
  // state via onClose() and restore focus to the captured trigger (Pitfall 1).
  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    const handleClose = () => {
      setQuery("");
      onClose();
      // A11Y-02: restore focus to the trigger. showModal does not do this for us.
      triggerRef.current?.focus();
    };
    // A click whose target IS the dialog element itself is the dimmed
    // ::backdrop (padding: 0 + the .settings-panel-inner wrapper mean the
    // dialog border box == the visible sheet, so clicks on visible content
    // always target descendants). Route it through the SAME onClose path
    // as the × / Esc controls — the parent's open-prop flip owns every
    // close (never dlg.close() here; the 09-06 wedge lesson).
    const handleScrimClick = (e: MouseEvent) => {
      if (e.target === dlg) onClose();
    };
    dlg.addEventListener("close", handleClose);
    dlg.addEventListener("click", handleScrimClick);
    return () => {
      dlg.removeEventListener("close", handleClose);
      dlg.removeEventListener("click", handleScrimClick);
    };
  }, [onClose]);

  // Form-change dispatchers — call update() with the typed patch. The
  // SettingsContext live-applies each change via applyTheme (D2-03).
  const onFont = (font: ReaderSettings["font"]) => update({ font });
  const onSize = (size: ReaderSettings["size"]) => update({ size });
  const onMeasure = (measure: ReaderSettings["measure"]) => update({ measure });
  const onSpacing = (spacing: ReaderSettings["spacing"]) => update({ spacing });
  const [justDuplicated, setJustDuplicated] = useState<string | null>(null);
  // Issues #169/#171 — choosing a theme never changes the appearance. A
  // custom theme is chosen by its identity (the device setting
  // customThemeId); choosing a built-in keeps every custom theme intact.
  const onBuiltInTheme = (theme: BuiltInTheme) => {
    setJustDuplicated(null);
    update({ theme });
  };
  const onCustomTheme = (theme: CustomTheme) => {
    setJustDuplicated(null);
    update({ theme: "custom", customThemeId: theme.id });
  };
  // Issue #171 — Duplicate makes a new custom theme from the theme that
  // shows (both versions), selects it, and opens its editor with focus in
  // the name field. `justDuplicated` names that theme until another one is
  // chosen, so only the fresh duplicate opens itself.
  const themeRowsRef = useRef<HTMLDivElement>(null);
  // Issue #296 — the editor's module loads on its own time. Once the reader
  // has pressed or typed anything since Duplicate, the late editor must not
  // take focus: that scrolls the panel, and mid-press it slid the theme being
  // chosen out from under the pointer, so the choice was lost.
  const actedSinceDuplicateRef = useRef(false);
  useEffect(() => {
    if (justDuplicated === null) return;
    const onAct = () => {
      actedSinceDuplicateRef.current = true;
    };
    window.addEventListener("pointerdown", onAct, true);
    window.addEventListener("keydown", onAct, true);
    return () => {
      window.removeEventListener("pointerdown", onAct, true);
      window.removeEventListener("keydown", onAct, true);
    };
  }, [justDuplicated]);
  const onDuplicate = () => {
    const patch = duplicateTheme(settings, currentThemeSource(settings));
    if (patch === undefined) return;
    actedSinceDuplicateRef.current = false;
    setJustDuplicated(patch.customThemeId ?? null);
    update(patch);
  };
  // After Delete the builder may unmount (the device landed on a built-in)
  // — focus moves to the theme the device landed on, never to <body>.
  const [focusCheckedTheme, setFocusCheckedTheme] = useState(false);
  useEffect(() => {
    if (!focusCheckedTheme) return;
    setFocusCheckedTheme(false);
    themeRowsRef.current?.querySelector<HTMLInputElement>('input[name="theme"]:checked')?.focus();
  }, [focusCheckedTheme]);
  const onAppearance = (appearance: ReaderSettings["appearance"]) => update({ appearance });
  const onRate = (rate: number) => update({ rate });
  const onVoice = (voiceURI: string) => update({ voice: voiceURI === "" ? undefined : voiceURI });
  const onReset = () => reset(); // D2-04 — restores DEFAULT_SETTINGS

  // ── Issue #43 (O8): the read-aloud voice/rate controls ──────────────────
  // The voice list is PROBED each open through the SHARED useVoiceChoices
  // seam (issue #165 — the transport bar's Voice popover renders the exact
  // same filtered list, with the stored-but-hidden voice appended so the
  // control always shows the live truth).
  const { speechAvailable, voiceOptions, storedVoiceMissing, storedVoiceLabel } = useVoiceChoices(
    open,
    settings.voice,
  );

  // ── Plan 09-05 (D9-10): the "Your data" cluster state machine ───────────
  // One busy kind at a time (all three buttons disable while any data action
  // runs — calm single-flight); dataMessage carries every progress/result/
  // refusal line through the cluster's role="status" live region.
  type DataBusy = "idle" | "export-bundle" | "export-highlights" | "import";
  const [dataBusy, setDataBusy] = useState<DataBusy>("idle");
  const [dataMessage, setDataMessage] = useState<string | null>(null);
  // The validated bundle + its dry-run preview — set together on validation
  // success, cleared together on Proceed/Cancel. The preview dialog opens
  // while importPreview !== null.
  const [importBundle, setImportBundle] = useState<ExportBundle | null>(null);
  const [importPreview, setImportPreview] = useState<ImportPreviewData | null>(null);
  // Issue #101 — one-way latch: flips true on the first validated preview and
  // never back. It decides MOUNT, while importPreview decides OPEN. The split
  // is the A11Y-02 focus guarantee: removing a showModal()-OPEN <dialog> from
  // the DOM fires no `close` event, so unmounting on Cancel/Proceed would skip
  // the dialog's triggerRef focus restore and drop focus to <body>. After the
  // first arm, the element stays mounted (closed) and every close flows
  // through open:false → dlg.close() → `close` → focus restored. The MODULE
  // still stays off the cold path: the lazy chunk fetches only when this latch
  // first flips, never at panel mount.
  const [importDialogArmed, setImportDialogArmed] = useState(false);
  // Phase 20 (20-05): the per-asset rows validateBundle verified against
  // their zip entries — carried from the file-pick stage to the Proceed
  // handler so resolveImportPlan can run the no-broken-refs gate + attach
  // the riding assets (the same set-then-clear trio discipline).
  const [importAssets, setImportAssets] = useState<readonly ValidatedImportAsset[] | null>(null);
  // Issue #234 — the kept PDFs validateBundle verified, consumed by the plan.
  const [importKeptFiles, setImportKeptFiles] = useState<readonly ValidatedImportKeptFile[]>([]);
  // Ref-based file picker (the add-dialog discipline) triggered by the
  // "Import bundle" button.
  const importFileRef = useRef<HTMLInputElement>(null);
  // Computed ONCE per mount (Pitfall 6 / T-9-18 — see hasWebCrypto above).
  const [secureContext] = useState(hasWebCrypto);

  // Insecure context: disable the three actions with the calm status line
  // instead of letting crypto.subtle.digest throw a TypeError mid-export.
  useEffect(() => {
    if (!secureContext) {
      setDataMessage("Export and import need a secure connection (HTTPS).");
    }
  }, [secureContext]);

  const dataActionsDisabled = !secureContext || dataBusy !== "idle";

  /** Export the whole-library .zip bundle (PORT-01). */
  const handleExportBundle = async () => {
    setDataBusy("export-bundle");
    setDataMessage("Building your bundle…");
    try {
      // Issue #101 — the portability chunk loads HERE (action time), not at
      // panel mount; the cluster's busy state covers the fetch.
      const [{ buildBundle }, { BUNDLE_FILENAME }] = await Promise.all([
        import("../portability/ExportImportService"),
        import("../portability/bundle"),
      ]);
      // Issue #8 — the summary count is the EXACT article set the bundle
      // serialized (the build's own Dexie-only read; fixtures never ride),
      // so the status line can never disagree with the exported file.
      // The bundle reads preferences from the stored row — land any edit
      // still inside the settings debounce first so it rides the export.
      await flushPendingSave();
      const { bytes, articleCount } = await buildBundle();
      downloadBlob([bytes], BUNDLE_FILENAME, "application/zip");
      // Terminal-granularity summary (RESEARCH A6).
      setDataMessage(
        `Exported ${counted(articleCount, "article", "articles")} to ${BUNDLE_FILENAME}.`,
      );
    } catch {
      setDataMessage("Export didn't complete. Nothing was exported.");
    } finally {
      setDataBusy("idle");
    }
  };

  /** Export all highlights as one combined .md (PORT-03). */
  const handleExportHighlights = async () => {
    setDataBusy("export-highlights");
    setDataMessage("Collecting highlights…");
    try {
      // Issue #8 — ONE whole-library read model instead of the panel's own
      // four-store Promise.all + fixture-merge fold: the snapshot's
      // composite article list already carries the same first-seen-wins
      // precedence (ingested shadows same-id fixtures), and
      // highlights/notes/locations arrive settled together with it.
      // Issue #101 — the markdown fold + the snapshot read load together,
      // at action time.
      const [
        { collectHighlightEntries, orderSectionsByRecency, renderLibraryHighlights },
        snapshot,
      ] = await Promise.all([
        import("../portability/markdown"),
        import("../ingestion/library/librarySnapshot").then((m) => m.loadLibrarySnapshot()),
      ]);
      const entries = collectHighlightEntries(
        snapshot.articles,
        snapshot.highlights,
        snapshot.notes,
      );
      // Group into per-article sections (only articles with ≥1 entry get a
      // section — an empty `## title` block would be noise, not calm).
      // D9-09 never-drop: entries whose article exists NOWHERE in the export
      // set (vanished article — removed-with-corrupt-row or fixture skew)
      // become the combined file's trailing unmatched section instead of
      // being silently dropped; their notes ride along.
      const articleById = new Map(snapshot.articles.map((a) => [a.id, a] as const));
      const entriesByArticle = new Map<string, HighlightEntry[]>();
      for (const entry of entries) {
        const list = entriesByArticle.get(entry.highlight.articleId) ?? [];
        list.push(entry);
        entriesByArticle.set(entry.highlight.articleId, list);
      }
      const sections: HighlightSection[] = [];
      const unmatched: HighlightEntry[] = [];
      for (const [articleId, list] of entriesByArticle) {
        const article = articleById.get(articleId);
        if (article !== undefined) {
          sections.push({ article, entries: list });
        } else {
          unmatched.push(...list);
        }
      }
      const md = renderLibraryHighlights(
        orderSectionsByRecency(sections, snapshot.locations),
        unmatched,
      );
      downloadBlob([md], HIGHLIGHTS_FILENAME, "text/markdown");
      setDataMessage(
        `Exported ${counted(snapshot.highlights.length, "highlight", "highlights")} to ${HIGHLIGHTS_FILENAME}.`,
      );
    } catch {
      setDataMessage("Export didn't complete. Nothing was exported.");
    } finally {
      setDataBusy("idle");
    }
  };

  /** The import state machine's file-pick stage: validate → refuse calmly,
   * or open the preview dialog. NEVER writes (Pitfall 8 — the write lives
   * only in the dialog's Proceed handler below). */
  const handleImportChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file === undefined) return;
    setDataBusy("import");
    setDataMessage("Reading bundle…");
    try {
      // Issue #101 — the portability chunk (validate + plan) AND the preview
      // dialog module load HERE, inside the cluster's busy state — so the
      // dialog never pops in late when the preview mounts it.
      const [{ validateBundle }, { detectImportPreview }] = await Promise.all([
        import("../portability/ExportImportService"),
        import("../portability/conflicts"),
        import("./ImportPreviewDialog"),
      ]);
      const result = await validateBundle(file);
      if (!result.ok) {
        setDataMessage(importRefusalCopy(result.refusal));
        // Reset so re-picking the SAME refused file re-fires onChange —
        // the retry path must never be a silent no-op.
        e.target.value = "";
        return;
      }
      const preview = await detectImportPreview(result.bundle, result.assets);
      setImportBundle(result.bundle);
      setImportPreview(preview);
      // Issue #101 — arm the lazy dialog's mount alongside the preview (the
      // awaited Promise.all above already landed the chunk, so the Suspense
      // fallback never shows).
      setImportDialogArmed(true);
      setImportAssets(result.assets);
      setImportKeptFiles(result.keptFiles);
      setDataMessage(null);
    } catch {
      // validateBundle never throws by contract (09-04); this guards the
      // preview's local reads. Nothing has been written either way.
      setDataMessage("Import didn't complete. Nothing was changed.");
      e.target.value = "";
    } finally {
      setDataBusy("idle");
    }
  };

  // ── PITFALL 8 LOAD-BEARING HANDLER ──────────────────────────────────────
  // The ONLY call site for applyImport in this component. It lives in the
  // preview dialog's Proceed handler — never in a catch block, effect, or
  // the file-pick handler above. The reader must click "Import" in the
  // ImportPreviewDialog to fire this; nothing else triggers it.
  // Phase 17 (17-04, D17-11): the dialog's per-item take-incoming id set
  // rides the third argument and threads into resolveImportPlan as
  // itemChoices (keep-local default when the set is empty). Issue #249:
  // the per-collection choice sets ride arguments four and five — ids
  // resolved use-imported / keep-both; an id in neither keeps local.
  const handleImportProceed = async (
    overrides: Overrides,
    applyPreferences: boolean,
    metadataTakeIncoming: ReadonlySet<string>,
    collectionUseImported: ReadonlySet<string>,
    collectionKeepBoth: ReadonlySet<string>,
  ) => {
    if (importBundle === null || importPreview === null) return;
    setDataBusy("import");
    setDataMessage("Importing…");
    try {
      // Issue #101 — the plan/write machinery loads at action time (the
      // file-pick stage above already landed the chunk in practice; this
      // own-import keeps the Proceed handler correct standalone).
      const [{ resolveImportPlan }, { applyImport }] = await Promise.all([
        import("../portability/conflicts"),
        import("../portability/ExportImportService"),
      ]);
      const plan = await resolveImportPlan(
        importBundle,
        importPreview,
        overrides,
        applyPreferences,
        { metadataTakeIncoming, collectionUseImported, collectionKeepBoth },
        // Phase 20 (20-05): the validated asset rows from the file-pick
        // stage — the no-broken-refs gate + assetsToWrite attach consume
        // exactly what validateBundle verified (never re-derived).
        importAssets ?? [],
        importKeptFiles,
      );
      await applyImport(plan); // atomic 7-store transaction — rolls back on throw
      // Issue #8 — the ONE write-followup call: mounted library surfaces
      // (ArticleView's chapter context, the library view, the review panel)
      // re-derive from the imported rows; nothing stays stale behind the
      // panel.
      invalidateLibrarySnapshot();
      // applyImport replaced the stored reader-prefs row; the live settings
      // (highlight slots, theme, typography…) must re-hydrate from it, or
      // the app keeps the pre-import values and the next settings change
      // writes them back over the import.
      if (plan.applyPreferences) await reloadFromStorage();
      setDataMessage(importOutcomeMessage(plan));
    } catch {
      // The Dexie transaction rolled back — local data is unchanged.
      setDataMessage("Import didn't complete. Nothing was changed.");
    } finally {
      setImportPreview(null);
      setImportBundle(null);
      setImportAssets(null);
      setImportKeptFiles([]);
      // Reset so re-picking the same bundle file re-fires onChange.
      if (importFileRef.current !== null) importFileRef.current.value = "";
      setDataBusy("idle");
    }
  };

  /** Cancel import — nothing is written; IndexedDB is untouched. */
  const handleImportCancel = () => {
    setImportPreview(null);
    setImportBundle(null);
    setImportAssets(null);
    setImportKeptFiles([]);
    if (importFileRef.current !== null) importFileRef.current.value = "";
    setDataMessage(null);
  };

  // The panel renders a <div> wrapper, NOT a <form method="dialog">. The
  // earlier form-wrapped variant caused a focus-trap edge case in Chromium
  // (focus briefly escaped to <body> during the wrap-around). Every control
  // here is type="button" with a React onChange/onClick handler, so no form
  // submission behavior is needed.
  return (
    <>
      <dialog ref={ref} className="settings-panel" aria-labelledby="settings-title">
        <div className="settings-panel-inner">
          <div className="settings-panel-header">
            <h2 id="settings-title">Reading settings</h2>
            <button
              type="button"
              className="btn btn-icon settings-close"
              aria-label="Close reading settings"
              onClick={onClose}
            >
              <CloseIcon />
            </button>
          </div>

          <input
            type="search"
            className="settings-search"
            placeholder="Search settings"
            aria-label="Search settings"
            autoComplete="off"
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={onSearchKeyDown}
          />
          <div
            className="settings-tabs"
            role="tablist"
            aria-label="Settings groups"
            aria-orientation="vertical"
            ref={tabsRef}
          >
            {SETTINGS_GROUPS.map(({ id, title }) => (
              <button
                key={id}
                type="button"
                role="tab"
                id={`settings-tab-${id}`}
                className="settings-tab"
                aria-selected={group === id && !searching}
                aria-controls={`settings-group-${id}`}
                tabIndex={group === id ? 0 : -1}
                onClick={() => showGroup(id)}
                onKeyDown={onTabKeyDown}
              >
                {title}
              </button>
            ))}
          </div>
          <div className="settings-body" ref={bodyRef}>
            <StatusRegion>
              {searching && nothingFound && <p>No settings match “{query.trim()}”.</p>}
            </StatusRegion>
            <SettingsGroup id="text" shown={groupShown("text")} searching={searching}>
              <fieldset className="settings-section">
                <legend>Typeface</legend>
                <label className="settings-row">
                  <input
                    type="radio"
                    name="font"
                    value="serif"
                    checked={settings.font === "serif"}
                    onChange={() => onFont("serif")}
                  />
                  <span>Serif</span>
                </label>
                <label className="settings-row">
                  <input
                    type="radio"
                    name="font"
                    value="sans"
                    checked={settings.font === "sans"}
                    onChange={() => onFont("sans")}
                  />
                  <span>Sans</span>
                </label>
                <label className="settings-row">
                  <input
                    type="radio"
                    name="font"
                    value="dyslexic"
                    checked={settings.font === "dyslexic"}
                    onChange={() => onFont("dyslexic")}
                  />
                  <span>Dyslexia-friendly</span>
                </label>
              </fieldset>

              <fieldset className="settings-section">
                <legend>
                  Text size <span className="settings-value">{settings.size} px</span>
                </legend>
                {/* Stepped range over SIZE_STEPS — min/max bound the slider, step
              matches the gap between consecutive steps so arrow keys land on a
              valid value. aria-valuenow carries the current value for AT. */}
                <input
                  type="range"
                  name="size"
                  min={SIZE_STEPS[0]}
                  max={SIZE_STEPS[SIZE_STEPS.length - 1]}
                  step={SIZE_STEPS[1] - SIZE_STEPS[0]}
                  value={settings.size}
                  aria-label="Text size"
                  aria-valuenow={settings.size}
                  aria-valuemin={SIZE_STEPS[0]}
                  aria-valuemax={SIZE_STEPS[SIZE_STEPS.length - 1]}
                  onChange={(e) => {
                    const next = Number(e.currentTarget.value);
                    if (SIZE_STEPS.includes(next as (typeof SIZE_STEPS)[number])) {
                      onSize(next as ReaderSettings["size"]);
                    }
                  }}
                />
              </fieldset>

              <fieldset className="settings-section">
                <legend>
                  Reading width <span className="settings-value">{settings.measure} ch</span>
                </legend>
                <input
                  type="range"
                  name="measure"
                  min={MEASURE_STEPS[0]}
                  max={MEASURE_STEPS[MEASURE_STEPS.length - 1]}
                  step={MEASURE_STEPS[1] - MEASURE_STEPS[0]}
                  value={settings.measure}
                  aria-label="Reading width"
                  aria-valuenow={settings.measure}
                  aria-valuemin={MEASURE_STEPS[0]}
                  aria-valuemax={MEASURE_STEPS[MEASURE_STEPS.length - 1]}
                  onChange={(e) => {
                    const next = Number(e.currentTarget.value);
                    if (MEASURE_STEPS.includes(next as (typeof MEASURE_STEPS)[number])) {
                      onMeasure(next as ReaderSettings["measure"]);
                    }
                  }}
                />
              </fieldset>

              <fieldset className="settings-section">
                <legend>Spacing</legend>
                <label className="settings-row">
                  <input
                    type="radio"
                    name="spacing"
                    value="compact"
                    checked={settings.spacing === "compact"}
                    onChange={() => onSpacing("compact")}
                  />
                  <span>Compact</span>
                </label>
                <label className="settings-row">
                  <input
                    type="radio"
                    name="spacing"
                    value="comfortable"
                    checked={settings.spacing === "comfortable"}
                    onChange={() => onSpacing("comfortable")}
                  />
                  <span>Comfortable</span>
                </label>
                <label className="settings-row">
                  <input
                    type="radio"
                    name="spacing"
                    value="spacious"
                    checked={settings.spacing === "spacious"}
                    onChange={() => onSpacing("spacious")}
                  />
                  <span>Spacious</span>
                </label>
              </fieldset>
            </SettingsGroup>
            <SettingsGroup id="theme" shown={groupShown("theme")} searching={searching}>
              <fieldset className="settings-section">
                <legend>Theme</legend>
                {/* Issue #169 — theme FAMILIES, one native radio group; each
                row's chip shows the version the current appearance paints
                (themeSwatch — presets byte-matched to app.css; issue #171's
                custom themes resolved live from their records). */}
                <div className="theme-rows" ref={themeRowsRef}>
                  {BUILT_IN_OPTIONS.map((option) => (
                    <ThemeRow
                      key={option.value}
                      value={option.value}
                      label={option.label}
                      checked={settings.theme === option.value}
                      swatch={themeSwatch(option.value, resolvedAppearance)}
                      onSelect={() => onBuiltInTheme(option.value)}
                    />
                  ))}
                  {(settings.customThemes ?? []).map((theme) => (
                    <ThemeRow
                      key={theme.id}
                      value={theme.id}
                      label={theme.name}
                      checked={settings.theme === "custom" && settings.customThemeId === theme.id}
                      swatch={customThemeSwatch(theme, resolvedAppearance)}
                      onSelect={() => onCustomTheme(theme)}
                    />
                  ))}
                </div>
                {/* Issue #171 — a new custom theme always starts as a copy of
                the theme that shows, so both versions exist from the start. */}
                <div className="theme-actions">
                  <button
                    type="button"
                    className="btn btn-quiet"
                    onClick={onDuplicate}
                    disabled={!canAddCustomTheme(settings)}
                    aria-describedby="duplicate-theme-help"
                  >
                    {`Duplicate ${themeSourceName(settings, currentThemeSource(settings))}`}
                  </button>
                  <p id="duplicate-theme-help" className="settings-help">
                    {canAddCustomTheme(settings)
                      ? "Make your own theme from this one, with its Light and Dark versions."
                      : `You have ${MAX_CUSTOM_THEMES} custom themes, the most Keepbook keeps. Delete one to make another.`}
                  </p>
                </div>
              </fieldset>

              {/* Issue #169 — Appearance: which version of the theme shows.
              "Match system" follows the device live. D flips Light/Dark while
              reading (the shortcut pins the flipped version). */}
              <fieldset className="settings-section">
                <legend>Light or dark</legend>
                {APPEARANCE_OPTIONS.map((option) => (
                  <label className="settings-row" key={option.value}>
                    <input
                      type="radio"
                      name="appearance"
                      value={option.value}
                      checked={settings.appearance === option.value}
                      onChange={() => onAppearance(option.value)}
                      aria-describedby="appearance-help"
                    />
                    <span>{option.label}</span>
                  </label>
                ))}
                <p id="appearance-help" className="settings-help">
                  Every theme has a Light and a Dark version. Press D while reading to switch.
                </p>
              </fieldset>

              {/* Issues #86/#120/#171 — the builder: ONLY while a custom theme
              is the theme, directly below the theme controls (inside the
              shared sheet — no nested dialog). It edits the device's custom
              theme: its name, both versions side by side, and Delete. Keyed
              by the theme so drafts never carry between themes. */}
              {settings.theme === "custom" && settings.customThemeId !== undefined && (
                <Suspense
                  fallback={
                    justDuplicated === settings.customThemeId ? (
                      <div className="custom-theme-loading" />
                    ) : null
                  }
                >
                  <CustomThemeBuilder
                    key={settings.customThemeId}
                    startOpen={justDuplicated === settings.customThemeId}
                    focusName={justDuplicated === settings.customThemeId}
                    readerActedRef={actedSinceDuplicateRef}
                    onDeleted={() => {
                      setJustDuplicated(null);
                      setFocusCheckedTheme(true);
                    }}
                  />
                </Suspense>
              )}
            </SettingsGroup>
            <SettingsGroup id="pages" shown={groupShown("pages")} searching={searching}>
              {/* Issue #206 — the page indicator's progress measure (CONTEXT.md
                "Progress measure"), the same per-device choice a press on the
                indicator steps through. Each option shows what the
                indicator would read. */}
              <fieldset className="settings-section" aria-describedby="progress-measure-help">
                <legend>Page indicator shows</legend>
                {PROGRESS_MEASURE_OPTIONS.map((option) => (
                  <label className="settings-row" key={option.id}>
                    <input
                      type="radio"
                      name="progress-measure"
                      value={option.id}
                      checked={(settings.progressMeasure ?? DEFAULT_PROGRESS_MEASURE) === option.id}
                      onChange={() => update({ progressMeasure: option.id })}
                    />
                    <span>
                      {option.label}
                      <span className="settings-value">{option.example}</span>
                    </span>
                  </label>
                ))}
                <p id="progress-measure-help" className="settings-help">
                  Press the page indicator while reading to switch. Where a choice doesn't apply,
                  such as chapters in an article that isn't part of a book, it shows the page
                  number. For an article, book progress is how far through the article you are.
                </p>
              </fieldset>
              {/* Issue #168 — the progress ribbon (device settings: shown,
              thickness, color). */}
              <ProgressRibbonSettings />

              <fieldset className="settings-section">
                <legend>Motion</legend>
                <label className="settings-row">
                  <input
                    type="checkbox"
                    checked={settings.animatePageTurns ?? false}
                    onChange={(e) => update({ animatePageTurns: e.currentTarget.checked })}
                    aria-describedby="page-turn-motion-help"
                  />
                  <span>Animate page turns</span>
                </label>
                <p id="page-turn-motion-help" className="settings-help">
                  A gentle fade between pages. Follows your device's reduced-motion setting.
                </p>
              </fieldset>
              {/* The reader bar's look (CONTEXT.md "Reader bar"), a device
                setting stored with the other reader preferences: the reading
                tools on the page beside the title, or on a band under the
                header. */}
              <fieldset className="settings-section" aria-describedby="reader-bar-look-help">
                <legend>Reader bar</legend>
                {READER_BAR_LOOK_OPTIONS.map((option) => (
                  <label className="settings-row" key={option.id}>
                    <input
                      type="radio"
                      name="reader-bar-look"
                      value={option.id}
                      checked={readerBarLook(settings.readerBarLook) === option.id}
                      onChange={() => update({ readerBarLook: option.id })}
                    />
                    <span>{option.label}</span>
                  </label>
                ))}
                <p id="reader-bar-look-help" className="settings-help">
                  On the page lines the title and reading tools up with the text, on the same
                  background as the text. On a bar puts them on a bar that matches the header.
                </p>
              </fieldset>
              {/* The reader-menu consolidation: the Correction view's header
                button is opt-in. The C shortcut works with or without it,
                and the help line says so — the setting is where a reader
                looking for corrections learns the key. */}
              <fieldset className="settings-section">
                <legend>Corrections</legend>
                <label className="settings-row">
                  <input
                    type="checkbox"
                    checked={settings.showCorrectionButton ?? false}
                    onChange={(e) => update({ showCorrectionButton: e.currentTarget.checked })}
                    aria-describedby="show-correction-button-help"
                  />
                  <span>Show the correction button</span>
                </label>
                <p id="show-correction-button-help" className="settings-help">
                  Adds a button to the reader for fixing parts of an article the import got wrong.
                  Press C to correct an article's layout any time, with or without the button.
                </p>
              </fieldset>
            </SettingsGroup>
            <SettingsGroup id="keyboard" shown={groupShown("keyboard")} searching={searching}>
              {openShortcuts && (
                <fieldset className="settings-section">
                  <legend>Keyboard shortcuts</legend>
                  <div>
                    <button
                      type="button"
                      className="btn btn-quiet"
                      aria-keyshortcuts="?"
                      onClick={() => {
                        // The parent's open-prop flip owns every close; the
                        // list opens once Settings has gone and focus is back
                        // on its trigger (the list returns focus there).
                        onClose();
                        requestAnimationFrame(() => requestAnimationFrame(openShortcuts));
                      }}
                    >
                      Show keyboard shortcuts
                    </button>
                  </div>
                  <p className="settings-help">
                    Every key the reader answers to. Press ? while reading to see them.
                  </p>
                </fieldset>
              )}
              {/* Issue #211 — Block stepping (CONTEXT.md "Block stepping"), a
                device setting; B toggles the same value while reading. */}
              <fieldset className="settings-section">
                <legend>Block stepping</legend>
                <label className="settings-row">
                  <input
                    type="checkbox"
                    checked={settings.blockStepping ?? false}
                    onChange={(e) => update({ blockStepping: e.currentTarget.checked })}
                    aria-describedby="block-stepping-help"
                  />
                  <span>Step through blocks with the keyboard</span>
                </label>
                <p id="block-stepping-help" className="settings-help">
                  Up and Down, or K and J, move a marker from one paragraph, heading or list item to
                  the next. With nothing selected, a slot number, H or N highlights the marked
                  block; if it already has a highlight, N opens its note. Press B while reading to
                  turn it on or off.
                </p>
              </fieldset>
              <fieldset className="settings-section" aria-describedby="block-step-scroll-help">
                <legend>Block stepping in scrolling</legend>
                {BLOCK_STEP_SCROLL_OPTIONS.map((option) => (
                  <label className="settings-row" key={option.id}>
                    <input
                      type="radio"
                      name="block-step-scroll"
                      value={option.id}
                      checked={blockStepScroll(settings.blockStepScroll) === option.id}
                      onChange={() => update({ blockStepScroll: option.id })}
                    />
                    <span>{option.label}</span>
                  </label>
                ))}
                <p id="block-step-scroll-help" className="settings-help">
                  Scroll a screenful at a time: stepping past the bottom of the screen brings the
                  next block in near the top, and stepping past the top brings it in near the
                  bottom. Keep the marked block in the middle: every step scrolls it to the middle
                  of the screen.
                </p>
              </fieldset>
            </SettingsGroup>
            {/* Issue #195 — the highlight slots (#41: an ordered 1..10 list): name/color/tags per slot
              plus the explicit default-slot choice, in their own collapsible
              group (the form-heavy editor lives in HighlightSlotSettings).
              Issue #196 — the editors mount ONLY while the panel is open:
              each slot now carries a LIVE PREVIEW <mark> (the literal mark
              anatomy), and the annotation specs' document-wide
              `mark.highlight` locators must resolve the READER's marks — a
              hidden always-mounted preview would shadow them (the settings
              dialog stays mounted while closed). The editors hold no
              cross-visit state (every value lives in the settings record;
              the debounced write-through), so a remount per open is free. */}
            <SettingsGroup id="highlights" shown={groupShown("highlights")} searching={searching}>
              {/* Issue #127 — margin notes (CONTEXT.md "Margin note"). */}
              <fieldset className="settings-section">
                <legend>Notes</legend>
                <label className="settings-row">
                  <input
                    type="checkbox"
                    checked={settings.showMarginNotes}
                    onChange={(e) => update({ showMarginNotes: e.currentTarget.checked })}
                    aria-describedby="show-margin-notes-help"
                  />
                  <span>Show notes in the margin</span>
                </label>
                <p id="show-margin-notes-help" className="settings-help">
                  Shows each highlight's note beside its passage when the screen is wide enough.
                </p>
              </fieldset>
              {open && (
                <HighlightSlotSettings
                  // Issue #198 — a New slot launch opens Settings on that
                  // slot's editor (its name field takes focus on open).
                  initialOpenSlotId={
                    typeof initialFocus === "object" ? initialFocus.slotName : undefined
                  }
                />
              )}
            </SettingsGroup>
            <SettingsGroup id="read-aloud" shown={groupShown("read-aloud")} searching={searching}>
              {/* Issue #43 (O8) — the read-aloud voice control: the probed,
              filtered local-voice list (system default first; a stored voice
              the filter hid is appended so the control always shows the live
              truth). Native <select>: keyboard/SR operable, role + name +
              value announced by the platform. */}
              <fieldset className="settings-section">
                <legend>Reading space</legend>
                <label className="settings-row">
                  <input
                    type="checkbox"
                    checked={settings.showReadAloud}
                    onChange={(e) => update({ showReadAloud: e.currentTarget.checked })}
                    aria-describedby="show-read-aloud-help"
                  />
                  <span>Show read-aloud controls</span>
                </label>
                <p id="show-read-aloud-help" className="settings-help">
                  Turn off for a cleaner reading space.
                </p>
              </fieldset>
              {speechAvailable && settings.showReadAloud ? (
                <>
                  <fieldset className="settings-section">
                    <legend>Read-aloud voice</legend>
                    <select
                      aria-label="Read-aloud voice"
                      className="settings-select"
                      value={settings.voice ?? ""}
                      onChange={(e) => onVoice(e.currentTarget.value)}
                    >
                      <option value="">System default voice</option>
                      {voiceOptions.map((v) => (
                        <option key={v.voiceURI} value={v.voiceURI}>
                          {v.name} ({v.lang})
                        </option>
                      ))}
                      {storedVoiceMissing && (
                        <option value={settings.voice}>{storedVoiceLabel}</option>
                      )}
                    </select>
                    <p className="settings-help">
                      Voices installed on this device. Reading aloud falls back to the system
                      default when a saved voice is missing.
                    </p>
                  </fieldset>

                  {/* Issue #43 (O8) — the read-aloud rate: stepped 0.5–3
                  (RATE_STEPS, arrow keys land on a valid step), the same
                  stepped-range pattern as Text size. Issue #165: applies
                  immediately — the live session re-tunes at the current
                  passage; the help line says so. */}
                  <fieldset className="settings-section">
                    <legend>
                      Read-aloud rate{" "}
                      <span className="settings-value">{formatRate(settings.rate)}×</span>
                    </legend>
                    <input
                      type="range"
                      name="readaloud-rate"
                      min={RATE_STEPS[0]}
                      max={RATE_STEPS[RATE_STEPS.length - 1]}
                      step={RATE_STEPS[1] - RATE_STEPS[0]}
                      value={settings.rate}
                      aria-label="Read-aloud rate"
                      aria-valuenow={settings.rate}
                      aria-valuemin={RATE_STEPS[0]}
                      aria-valuemax={RATE_STEPS[RATE_STEPS.length - 1]}
                      aria-valuetext={`${formatRate(settings.rate)} times`}
                      onChange={(e) => {
                        const next = Number(e.currentTarget.value);
                        if (RATE_STEPS.includes(next as (typeof RATE_STEPS)[number])) {
                          onRate(next);
                        }
                      }}
                    />
                    <p className="settings-help">
                      Changes apply right away — even while reading aloud.
                    </p>
                  </fieldset>
                  {/* Issue #197 — how the spoken word and the spoken sentence
                  look (device settings). */}
                  <SpokenMarkerSettings />
                </>
              ) : !speechAvailable ? (
                <p className="settings-help">{SPEECH_BROWSER_NOTICE}</p>
              ) : null}
            </SettingsGroup>
            <SettingsGroup id="library" shown={groupShown("library")} searching={searching}>
              {/* Issue #207 — how the library shows books (CONTEXT.md "Shelf"),
                a device setting stored with the other reader preferences:
                the Books section as a shelf of covers, or as rows. */}
              <fieldset className="settings-section" aria-describedby="books-shown-as-help">
                <legend>Books shown as</legend>
                {BOOKS_SHOWN_AS_OPTIONS.map((option) => (
                  <label className="settings-row" key={option.id}>
                    <input
                      type="radio"
                      name="books-shown-as"
                      value={option.id}
                      checked={booksShownAs(settings.booksShownAs) === option.id}
                      onChange={() => update({ booksShownAs: option.id })}
                    />
                    <span>{option.label}</span>
                  </label>
                ))}
                <p id="books-shown-as-help" className="settings-help">
                  Covers puts your books on a shelf of covers. Rows lists them one per row, like
                  your articles.
                </p>
              </fieldset>
              {/* Issue #208 (CONTEXT.md "Contents review") — when adding a PDF
                or EPUB opens Contents review first, on this device. */}
              <fieldset className="settings-section" aria-describedby="review-contents-help">
                <legend>Review contents before adding</legend>
                {REVIEW_CONTENTS_OPTIONS.map((option) => (
                  <label className="settings-row" key={option.id}>
                    <input
                      type="radio"
                      name="review-contents"
                      value={option.id}
                      checked={reviewContentsChoice(settings.reviewContents) === option.id}
                      onChange={() => update({ reviewContents: option.id })}
                    />
                    <span>{option.label}</span>
                  </label>
                ))}
                <p id="review-contents-help" className="settings-help">
                  Before a PDF or EPUB is saved, check its contents: headings, levels and chapters.
                  When uncertain opens the review for a PDF with no outline or an unsure reading
                  order. You can always review from the Add dialog.
                </p>
              </fieldset>
            </SettingsGroup>
            <SettingsGroup id="data" shown={groupShown("data")} searching={searching}>
              {/* Plan 09-05 (D9-10) — the "Your data" cluster: the three
            whole-library data actions + the import file picker + the status
            live region. Conceptually grouped with the wipe action (which
            stays recovery-routed in App.tsx — 09-PATTERNS.md correction).
            All buttons type="button" (the panel avoids form submission). */}
              <fieldset className="settings-section settings-data">
                <legend>Your data</legend>
                <RestoreStarterButton />
                <div className="settings-data-actions">
                  {/* Issue #98 — the unified in-flight register via the shared
                BusyButton primitive: the active action's button carries the
                spinner arc (aria-hidden — the accessible name stays the
                action) + aria-busy; all three disable together (the calm
                single-flight rule above). */}
                  <BusyButton
                    className="btn btn-quiet settings-data-action"
                    data-settings-focus="export-bundle"
                    onClick={handleExportBundle}
                    busy={dataBusy === "export-bundle"}
                    disabled={dataActionsDisabled}
                  >
                    Export library bundle
                  </BusyButton>
                  <BusyButton
                    className="btn btn-quiet settings-data-action"
                    onClick={() => importFileRef.current?.click()}
                    busy={dataBusy === "import"}
                    disabled={dataActionsDisabled}
                  >
                    Import bundle
                  </BusyButton>
                  <BusyButton
                    className="btn btn-quiet settings-data-action"
                    onClick={handleExportHighlights}
                    busy={dataBusy === "export-highlights"}
                    disabled={dataActionsDisabled}
                  >
                    Export all highlights
                  </BusyButton>
                </div>
                {/* Visually-hidden file picker (the add-dialog ref discipline) —
              triggered by the Import bundle button; disabled together with
              it. tabIndex -1 keeps the hidden input off the Tab ring (the
              button is the keyboard path). */}
                <input
                  ref={importFileRef}
                  type="file"
                  accept=".zip"
                  className="visually-hidden"
                  aria-label="Bundle file"
                  tabIndex={-1}
                  disabled={dataActionsDisabled}
                  onChange={handleImportChange}
                />
                {/* The D2-13 pattern: polite/atomic status region carrying every
              progress, result, and refusal line in calm DOC-06 voice — the
              ONE StatusRegion primitive (issue #98). */}
                <StatusRegion>{dataMessage !== null && <p>{dataMessage}</p>}</StatusRegion>
              </fieldset>
            </SettingsGroup>
            <div className="settings-footer">
              {/* The Reset button's accessible name conveys the consequence (D2-04,
              UI-SPEC §Copywriting line 317); applyTheme + SettingsContext state
              flip together the moment it's clicked. */}
              <button type="button" className="btn btn-quiet settings-reset" onClick={onReset}>
                Reset to defaults
              </button>
            </div>
            {/* Issue #45 — the static version line (not a control): the
            version alone on Production; channel + version + commit on Next. */}
            <p className="settings-version">
              {versionLine(currentChannel(), resolveAppVersion(), resolveAppCommit())}
            </p>
          </div>
        </div>
      </dialog>

      {/* Plan 09-05 (D9-11) — the import preview + confirm dialog. Opens on
        validation success (importPreview !== null); Proceed is the ONLY path
        to applyImport (see the Pitfall 8 handler above). Mounted OUTSIDE the
        settings dialog so the native top layer stacks cleanly and the DOM
        reading order stays un-nested. Issue #101 — the chunk prefetches
        during validation (handleImportChange's Promise.all), so the Suspense
        fallback never shows in practice; the module stays off the panel-mount
        graph until the FIRST validated preview arms importDialogArmed. From
        then on the dialog element stays mounted (closed) for the panel's
        lifetime — mount decides nothing visible, so this is NOT the old
        always-loaded graph; it is the A11Y-02 focus guarantee: an unmount
        while showModal()-open fires no `close` event and would strand focus
        on <body> (the PR-104 review finding). Every close now routes through
        the open:false → dlg.close() → `close` → triggerRef focus-restore
        path. The prefetch is also the honesty guard: EVERY setImportPreview
        call site sits downstream of that awaited Promise.all, so a chunk
        fetch failure lands in the handler's catch ("Import didn't complete.
        Nothing was changed.") BEFORE any preview state exists — a render-time
        lazy rejection is unreachable, and no preview can ever open silently
        half-loaded. */}
      {importDialogArmed ? (
        <Suspense fallback={null}>
          <LazyImportPreviewDialog
            open={importPreview !== null}
            preview={importPreview}
            onProceed={handleImportProceed}
            onCancel={handleImportCancel}
          />
        </Suspense>
      ) : null}
    </>
  );
}
