// src/routes/about/contacts.ts
// Issue #161 — the contact addresses and dates the about pages quote.
//
// TODO(maintainer): every value below is a PLACEHOLDER. Replace each
// address with a real, monitored mailbox and set the dates when you sign
// off the legal text. The `.invalid` top-level domain is reserved (RFC
// 2606), so a placeholder can never deliver mail to a stranger if it ships
// by mistake. `grep -rn "TODO(maintainer)" src/routes/about` lists every
// decision the drafts leave open.

/** Where readers ask for help or report a bug. */
export const SUPPORT_EMAIL = "support-address-todo@keepbook.invalid";

/** Where rights holders send takedown and copyright notices. */
export const TAKEDOWN_EMAIL = "takedown-address-todo@keepbook.invalid";

/** Where readers send privacy questions and requests. */
export const PRIVACY_EMAIL = "privacy-address-todo@keepbook.invalid";

/**
 * The date the privacy policy and terms were last changed, shown on both.
 * TODO(maintainer): set to the sign-off date (and update on every change).
 */
export const LEGAL_LAST_UPDATED = "5 December 2026";
