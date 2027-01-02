// src/routes/about/AboutPage.tsx
// Issue #161 — the about-page route view (#/privacy, #/terms, #/support).
// The same page shape as the other destinations (<main id="main"> + one h1
// that takes focus after in-app navigation, the CollectionsView back
// link), rendering the page body as plain semantic HTML in the app's own
// typography. The body is static copy: no stored or foreign string reaches
// this view.
import { useEffect, useRef, type ReactNode } from "react";
import { setDocumentTitle } from "../../ingestion/library/pageMeta";
import { aboutPageEntry, type AboutPageSlug } from "./aboutPages";
import { PrivacyPolicy } from "./PrivacyPolicy";
import { SupportPage } from "./SupportPage";
import { TermsOfUse } from "./TermsOfUse";

const BODIES: Record<AboutPageSlug, () => ReactNode> = {
  privacy: PrivacyPolicy,
  terms: TermsOfUse,
  support: SupportPage,
};

interface AboutPageProps {
  page: AboutPageSlug;
  /** App.tsx's in-app navigation flag: the h1 takes focus only after one. */
  hasAppHistory: boolean;
}

export function AboutPage({ page, hasAppHistory }: AboutPageProps) {
  const { title } = aboutPageEntry(page);
  const Body = BODIES[page];
  const h1Ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    setDocumentTitle(title);
    if (hasAppHistory) h1Ref.current?.focus();
  }, [title, hasAppHistory]);

  return (
    <main id="main">
      <article className="about-page" aria-labelledby="about-title">
        <a className="btn btn-quiet about-back" href="#/">
          Back to library
        </a>
        <h1 id="about-title" ref={h1Ref} tabIndex={-1}>
          {title}
        </h1>
        <Body />
      </article>
    </main>
  );
}
