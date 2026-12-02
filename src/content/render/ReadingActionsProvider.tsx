// src/content/render/ReadingActionsProvider.tsx
// The reader's actions the rendered article can call, provided together
// around both reading surfaces by ArticleView: an embed card's (#88) and an
// unsupported notice's "Hide this notice" (#124).
import type { ReactNode } from "react";
import { EmbedCardActionsContext, type EmbedCardActions } from "./EmbedCardActionsContext";
import {
  UnsupportedNoticeActionsContext,
  type UnsupportedNoticeActions,
} from "./UnsupportedNoticeActionsContext";

export function ReadingActionsProvider({
  embedCard,
  unsupportedNotice,
  children,
}: {
  embedCard: EmbedCardActions;
  unsupportedNotice: UnsupportedNoticeActions;
  children: ReactNode;
}) {
  return (
    <EmbedCardActionsContext.Provider value={embedCard}>
      <UnsupportedNoticeActionsContext.Provider value={unsupportedNotice}>
        {children}
      </UnsupportedNoticeActionsContext.Provider>
    </EmbedCardActionsContext.Provider>
  );
}
