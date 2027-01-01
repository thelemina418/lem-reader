// src/routes/about/contacts.ts
// Issue #161 — the contact addresses and dates the about pages quote.
//
// One monitored mailbox serves all three purposes. Each keeps its own name
// here, so one can move to its own address later without touching the pages.
const KEEPBOOK_EMAIL = "keepbook@thelemina.dev";

/** Where readers ask for help or report a bug. */
export const SUPPORT_EMAIL = KEEPBOOK_EMAIL;

/** Where rights holders send takedown and copyright notices. */
export const TAKEDOWN_EMAIL = KEEPBOOK_EMAIL;

/** Where readers send privacy questions and requests. */
export const PRIVACY_EMAIL = KEEPBOOK_EMAIL;

/**
 * The date the privacy policy and terms were last changed, shown on both.
 * TODO(maintainer): set to the sign-off date (and update on every change).
 */
export const LEGAL_LAST_UPDATED = "5 December 2026";
