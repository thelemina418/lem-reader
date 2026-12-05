// src/routes/about/PrivacyPolicy.tsx
// Issue #161 — the privacy policy. DRAFT: the maintainer signs off the final
// wording before merge.
//
// Every claim here describes what the code does today; keep it that way
// when the code changes (AGENTS.md "Honesty"). The sources:
//   - The library lives in IndexedDB ("lem-reader", src/persistence/db.ts)
//     plus two localStorage keys (lem-settings-mirror-v1,
//     lem-legacy-notice-dismissed). No cookies, no accounts, no analytics
//     in the app.
//   - Adding an article posts the request to /api/ingest
//     (src/ingestion/IngestionClient.ts → api-src/ingest.ts →
//     server/ingest.ts). The server is stateless: it fetches the page and
//     its images (server/safeFetch.ts, server/assetStage.ts) and embed
//     previews (server/embedStage.ts), returns the normalized article, and
//     writes nothing to disk, a database, or its logs.
//   - Discover feed checks go through the same endpoint (feedUrl requests).
//   - Read-aloud uses the browser's Web Speech voices
//     (src/readaloud/webSpeech.ts).
//   - Error reports: docs/error-reports.md (issue #164), quoted in the
//     "Error reports" section. Abuse protection: issue #157.
import { MailLink } from "./MailLink";
import { LEGAL_LAST_UPDATED, PRIVACY_EMAIL } from "./contacts";

export function PrivacyPolicy() {
  return (
    <>
      <p className="about-updated">Last updated {LEGAL_LAST_UPDATED}</p>
      <p>
        Keepbook is made by Thelemina. This policy explains what happens to your information when
        you use the Keepbook app. The short version: your library stays on your device. We have no
        accounts, no cookies and no analytics in the app, and our server keeps nothing from the
        articles you add.
      </p>
      {/* TODO(maintainer): name the legal entity (the data controller) and
          its postal address, if the law that applies to you requires it. */}

      <section aria-labelledby="privacy-device">
        <h2 id="privacy-device">What stays on your device</h2>
        <p>
          Everything in your library is stored in your browser on this device, in its IndexedDB
          storage. That includes:
        </p>
        <ul>
          <li>the articles, documents and books you add, with their images,</li>
          <li>your highlights, notes and tags,</li>
          <li>your reading positions, finished marks and reading history,</li>
          <li>your collections and Discover feed subscriptions,</li>
          <li>your reading settings.</li>
        </ul>
        <p>
          We cannot see any of it, and it is never sent to us. Keepbook asks your browser to keep
          this storage rather than clear it when space runs low, but clearing your browser&rsquo;s
          site data for Keepbook deletes it. Moving it to another device works only through a
          library bundle you export yourself, from <strong>Reading settings → Your data</strong>.
          The bundle is a file saved on your device, and we never receive it.
        </p>
      </section>

      <section aria-labelledby="privacy-ingest">
        <h2 id="privacy-ingest">When you add an article</h2>
        <p>
          Turning a web page or file into something Keepbook can show takes work your browser
          can&rsquo;t do on its own, so the app sends it to our ingest server:
        </p>
        <ul>
          <li>
            for a web address or a Discover feed, the address, and the languages your browser
            prefers (used to pick a video transcript&rsquo;s language);
          </li>
          <li>for pasted text, the text;</li>
          <li>for an uploaded Markdown, PDF or EPUB file, the file and its name.</li>
        </ul>
        <p>
          The server fetches the page and its images from the site that publishes them, and short
          previews for any embedded videos or posts. Those sites see a request from our server, not
          from you. The server cleans the content into Keepbook&rsquo;s reading format, sends it
          back to your browser, and forgets it. It does not keep the content, the address or the
          file, and it does not write them to a database or to its logs.
        </p>
        <p>
          Our hosting provider (Vercel) runs the app and the ingest server. Like any web host, it
          handles your IP address and basic request details (such as the time, your browser type and
          which part of the app was requested) to deliver the app and keep the service running.
        </p>
        {/* TODO(maintainer): confirm what Vercel records for this project
            (request logs, their retention period, the region data is
            processed in) and state the retention period here. Confirm
            Vercel Web Analytics and Speed Insights stay disabled for the
            app (the code loads neither). */}
        <p>
          To keep the ingest server available for everyone, it checks that requests come from the
          Keepbook app, limits how many requests each visitor can make in a short time, and checks
          for automated abuse. These checks do not add a challenge step for readers.
        </p>
        {/* TODO(maintainer): issue #157 (ingest abuse protection) is being
            built in parallel. Once it lands, state what identifies a
            "visitor" for the rate limit (for example the IP address), how
            long that is kept, and which provider runs the bot check and
            what it collects. */}
      </section>

      <section aria-labelledby="privacy-errors">
        <h2 id="privacy-errors">Error reports</h2>
        <p>
          When something breaks, Keepbook records that it broke and where in Keepbook&rsquo;s own
          code, so we can find and fix the problem. It never records what you were reading.
        </p>
        <p>
          The app sends a report when an error isn&rsquo;t handled anywhere in its code, at most 5
          per page load. The ingest server records one when adding an article fails because of a
          fault on our side; a refusal, such as a page with no readable text, is never reported.
          Each report contains only:
        </p>
        <ul>
          <li>
            whether the failure happened in the app or on the ingest server, and how it surfaced;
          </li>
          <li>the Keepbook version and the short ID of its build;</li>
          <li>the type of error, from a fixed list of standard names such as TypeError;</li>
          <li>
            up to 10 positions in Keepbook&rsquo;s own code where the error passed: a Keepbook file
            name, a line number and a column number.
          </li>
        </ul>
        <p>
          Reports never contain article addresses, titles, text, highlights, notes, tags, reading
          positions or settings, the error message, or the address of the page you were on or the
          article you were adding. They are sent without cookies or a referrer, only to
          Keepbook&rsquo;s own server, which writes each one as a line in its log on Vercel. No
          third-party error-tracking service or script is involved.
        </p>
        {/* Source: docs/error-reports.md (issue #164), the page this section
            quotes; update both together. TODO(maintainer): state how long
            Vercel keeps function logs on the project's plan, and, if you
            set up a log drain or alert for these reports, name the service
            that receives them. */}
      </section>

      <section aria-labelledby="privacy-read-aloud">
        <h2 id="privacy-read-aloud">Read-aloud</h2>
        <p>
          Read-aloud uses the voices your browser and operating system provide. Keepbook does not
          send the text anywhere itself, but some browsers use online voices that send the text to
          the browser maker&rsquo;s speech service. Voices marked as local in your system settings
          stay on your device.
        </p>
      </section>

      <section aria-labelledby="privacy-links">
        <h2 id="privacy-links">Links and original pages</h2>
        <p>
          While you read, Keepbook loads nothing from other sites: images are stored with the
          article, and embedded videos or posts appear as cards. If you follow a link or open an
          original page, that site&rsquo;s own privacy policy applies.
        </p>
      </section>

      <section aria-labelledby="privacy-rights">
        <h2 id="privacy-rights">Your choices and rights</h2>
        <p>
          Because your library lives only on your device, you control it directly: you can export
          it, remove items from your library, or clear it entirely by clearing Keepbook&rsquo;s site
          data in your browser. We hold no account or library data about you to show, correct or
          delete. For any question or request about the information described here, write to{" "}
          <MailLink address={PRIVACY_EMAIL} />.
        </p>
        {/* TODO(maintainer): add the legal basis for processing and the
            right to complain to a data protection authority, if they apply
            to where Keepbook is offered. */}
      </section>

      <section aria-labelledby="privacy-changes">
        <h2 id="privacy-changes">Changes to this policy</h2>
        <p>
          If what Keepbook collects changes, for example when optional sync arrives, we will update
          this page and its date before the change takes effect.
        </p>
      </section>
    </>
  );
}
