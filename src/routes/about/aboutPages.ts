// src/routes/about/aboutPages.ts
// Issue #161 — the about pages: the privacy policy, the terms of use and
// the support contact (CONTEXT.md "About page"). One table owns each page's
// slug, route, link label and document title, so the route grammar
// (App.parseHash), the links in the settings panel and the page heading
// cannot drift apart.
//
// Issue #163 (the accessibility statement) joins this table as one more
// entry, which puts its link beside the legal pages automatically.
//
// Routes are closed literals compared with ===; no route value is ever
// interpolated into the DOM or a URL (the T-15-01 discipline).

export type AboutPageSlug = "privacy" | "terms" | "support";

export interface AboutPageEntry {
  slug: AboutPageSlug;
  /** The hash route, a closed literal. */
  href: `#/${AboutPageSlug}`;
  /** The page's h1 and document title. */
  title: string;
  /** The link text in the settings panel's About list. */
  linkLabel: string;
}

export const ABOUT_PAGES: readonly AboutPageEntry[] = [
  { slug: "privacy", href: "#/privacy", title: "Privacy policy", linkLabel: "Privacy" },
  { slug: "terms", href: "#/terms", title: "Terms of use", linkLabel: "Terms" },
  { slug: "support", href: "#/support", title: "Support", linkLabel: "Support" },
];

/** The about page a hash names, or null when it names none. */
export function aboutPageForHash(hash: string): AboutPageSlug | null {
  return ABOUT_PAGES.find((page) => page.href === hash)?.slug ?? null;
}

export function aboutPageEntry(slug: AboutPageSlug): AboutPageEntry {
  // The table covers every member of the union, so the find always hits.
  return ABOUT_PAGES.find((page) => page.slug === slug) as AboutPageEntry;
}
