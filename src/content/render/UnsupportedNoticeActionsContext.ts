// src/content/render/UnsupportedNoticeActionsContext.ts
// Issue #124 — "Hide this notice" on an unsupported-content notice while
// reading. Provided by ArticleView around both reading surfaces; absent
// (null) elsewhere — and never consulted in the Correction view (inert),
// where X hides blocks — so the notice then offers no button.
import { createContext } from "react";
import type { Block } from "../types";

export interface UnsupportedNoticeActions {
  /** Can this rendered block be hidden from reading now? */
  canHide: (block: Block) => boolean;
  /** Hide it (a hide correction — the block becomes a hidden block). */
  hide: (block: Block) => void;
}

export const UnsupportedNoticeActionsContext = createContext<UnsupportedNoticeActions | null>(null);
