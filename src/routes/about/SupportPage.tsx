// src/routes/about/SupportPage.tsx
// Issue #161 — the support contact. The version line it points at is the
// one SettingsPanel renders (issue #45); "Your data" and "Export library
// bundle" are the panel's own labels.
import { MailLink } from "./MailLink";
import { SUPPORT_EMAIL } from "./contacts";

export function SupportPage() {
  return (
    <>
      <p>
        For help with Keepbook, to report a bug, or to tell us about a barrier that makes Keepbook
        hard to use, write to <MailLink address={SUPPORT_EMAIL} />.
      </p>
      {/* TODO(maintainer): set a reply-time expectation if you want to
          commit to one. */}

      <section aria-labelledby="support-include">
        <h2 id="support-include">What helps us help you</h2>
        <ul>
          <li>what you were doing, and what happened instead;</li>
          <li>your browser and device;</li>
          <li>
            the Keepbook version, shown at the bottom of <strong>Reading settings</strong>.
          </li>
        </ul>
        <p>
          We can&rsquo;t see your library, so mention the article&rsquo;s address only if you want
          us to look at it.
        </p>
      </section>

      <section aria-labelledby="support-data">
        <h2 id="support-data">Keeping your library safe</h2>
        <p>
          Your library is stored only in this browser, and we have no copy of it, so we can&rsquo;t
          restore it if it is lost. To keep a backup, or to move your library to another device,
          open <strong>Reading settings → Your data</strong> and choose{" "}
          <strong>Export library bundle</strong>.
        </p>
      </section>
    </>
  );
}
