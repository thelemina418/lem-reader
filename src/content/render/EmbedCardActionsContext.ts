// src/content/render/EmbedCardActionsContext.ts
// Issue #88 — the reader's actions an embed card can call. Provided by
// ArticleView around both reading surfaces; absent (null) elsewhere, where
// a card's action button still renders (identical geometry in the hidden
// measurement body) but does nothing.
import { createContext } from "react";
import type { EmbedCard } from "../embedCard";

export interface EmbedCardActions {
  /** "Add transcript to library" on a YouTube card. */
  addTranscript: (card: EmbedCard) => void;
}

export const EmbedCardActionsContext = createContext<EmbedCardActions | null>(null);
