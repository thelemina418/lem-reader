// src/routes/about/PrivacyPolicy.tsx
// Issue #161 — the privacy policy. The maintainer approved this
// wording on 1 January 2027; changes to it need their approval again.
//
// Every claim here describes what the code does today; keep it that way
// when the code changes (AGENTS.md "Honesty"). The sources:
//   - The library and the reading settings live in IndexedDB ("lem-reader",
//     src/persistence/db.ts). localStorage holds a copy of the settings for
//     first paint (lem-settings-mirror-v1, src/settings/settingsMirror.ts),
//     the back-up reminder record (lem-backup-reminder,
//     src/ingestion/library/backupReminderPolicy.ts), the legacy-notice
//     dismissal (lem-legacy-notice-dismissed) and a debug flag
//     (lem.paginationTrail). No cookies, no accounts, no analytics in the
//     app. Persistent storage is requested after the first save
//     (src/persistence/persistentStorage.ts).
//   - Adding an article posts the request to /api/ingest
//     (src/ingestion/IngestionClient.ts → api-src/ingest.ts →
//     server/ingest.ts). The server is stateless: it fetches the page and
//     its images (server/safeFetch.ts, server/assetStage.ts) and embed
//     previews (server/embedStage.ts), returns the normalized article, and
//     writes nothing to disk, a database, or its logs.
//   - A PDF or EPUB too big for one request (DIRECT_UPLOAD_MAX_BODY_CHARS,
//     about 3 MB of file) goes first to a private Vercel Blob store
//     (src/ingestion/stagedUpload.ts, api-src/ingest-upload.ts). The ingest
//     server deletes it as it reads it (server/stagedUpload.ts), and a
//     one-day TTL covers a file that never gets that far (ADR 0026).
//   - Feed checks go through the same endpoint (feedUrl requests).
//   - Read-aloud uses the browser's Web Speech voices
//     (src/readaloud/webSpeech.ts).
//   - Error reports: docs/error-reports.md (issue #164), quoted in the
//     "Error reports" section.
//   - Abuse protection (issue #157, docs/ingest-limits.md): the rate limit
//     is keyed on the platform-reported IP (server/ingestGuard.ts
//     clientKey), held only in the function instance's memory. The BotID
//     check runs only in builds with KEEPBOOK_BOT_CHECK=1 (ADR 0033).
import { MailLink } from "./MailLink";
import { LEGAL_LAST_UPDATED, PRIVACY_EMAIL } from "./contacts";

export function PrivacyPolicy() {
  return (
    <>
      <p className="about-updated">Last updated {LEGAL_LAST_UPDATED}</p>
      <p>
        Keepbook is made by Thelemina. This policy explains what happens to your information when
        you use the Keepbook app. The short version: your library stays on your device. We have no
        accounts, no cookies and no analytics in the app, and our server doesn&rsquo;t keep the
        articles and files you add once it has processed them.
      </p>
      {/* The maintainer's choice (January 2027): the pages name Thelemina. When
          a company is registered, name it here and in TermsOfUse.tsx. */}

      <section aria-labelledby="privacy-device">
        <h2 id="privacy-device">What stays on your device</h2>
        <p>
          Everything in your library is stored in your browser on this device, in its IndexedDB
          storage. That includes:
        </p>
        <ul>
          <li>the articles, documents and books you add, with their images,</li>
          <li>a copy of a PDF file itself, if you turn on its printed pages,</li>
          <li>your highlights, notes, bookmarks and tags,</li>
          <li>your reading positions, finished marks and reading history,</li>
          <li>your lists and feed subscriptions,</li>
          <li>your reading settings.</li>
        </ul>
        <p>
          Keepbook also keeps a few small records in your browser&rsquo;s local storage: a copy of
          your reading settings, so pages open in your chosen look straight away; when you last
          exported your library and when you dismissed the back-up reminder, so it knows when to
          remind you; and whether you dismissed a notice about older saved articles.
        </p>
        <p>
          We cannot see any of it, and it is never sent to us. After you first add something,
          Keepbook asks your browser to keep this storage rather than clear it when space runs low,
          but clearing your browser&rsquo;s site data for Keepbook deletes it. Moving it to another
          device works only through a library bundle you export yourself, from{" "}
          <strong>Reading settings → Your data</strong>. The bundle is a file saved on your device,
          and we never receive it.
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
            for a web address or a feed, the address, and the languages your browser prefers (used
            to pick a video transcript&rsquo;s language);
          </li>
          <li>for pasted text, the text;</li>
          <li>for an uploaded Markdown, PDF or EPUB file, the file and its name.</li>
        </ul>
        <p>
          The server fetches the page and its images from the site that publishes them, and short
          previews for any embedded videos or posts. Those sites see a request from our server, not
          from you. The server cleans the content into Keepbook&rsquo;s reading format, sends it
          back to your browser, and forgets it. It does not write the content, the address or the
          file to a database or to its logs.
        </p>
        <p>
          A PDF or EPUB larger than about 3 MB is too big to send in one step. Your browser first
          uploads it to private storage at our hosting provider, and the server deletes it from
          there as soon as it has read it. If something interrupts that, the file is set to be
          deleted automatically after one day. Nobody else is given access to it.
        </p>
        <p>
          Our hosting provider (Vercel) runs the app and the ingest server. Like any web host, it
          handles your IP address and basic request details (such as the time, your browser type and
          which part of the app was requested) to deliver the app and keep the service running.
          Vercel also keeps some of these records for its own purposes, as its{" "}
          <a href="https://vercel.com/legal/privacy-notice">privacy notice</a> explains.
        </p>
        {/* Vercel publishes no fixed period for the records it keeps itself
            (checked January 2027). The app loads neither Vercel Web Analytics
            nor Speed Insights; turning either on changes this page first. */}
        <p>
          To keep the ingest server available for everyone, it checks that requests come from the
          Keepbook app and limits how many requests each visitor can make in a short time. A visitor
          is identified by IP address. The server counts each address&rsquo;s recent requests in its
          memory only, and never writes them to a database or to its logs.
        </p>
        <p>
          The server may also check for automated abuse with Vercel BotID. When this check is on,
          the first time you add something your browser loads Vercel&rsquo;s check script through
          Keepbook&rsquo;s own address. The script gathers signals about your browser that tell a
          person from an automated script, and sends them to Vercel with your add requests. It stays
          loaded until you reload the page. None of these checks adds a challenge step for readers.
        </p>
        {/* The BotID check is off until KEEPBOOK_BOT_CHECK=1 (ADR 0033).
            Vercel publishes no retention period for its signals that we
            could find (January 2027). Recheck before turning it on. */}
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
          Keepbook&rsquo;s own server, which writes each one as a line in its log on Vercel. We can
          read those log lines for up to one day, and we keep no other copy. No third-party
          error-tracking service or script is involved.
        </p>
        {/* Source: docs/error-reports.md (issue #164), the page this section
            quotes; update both together. "Up to one day" covers Vercel's Hobby
            (1 hour) and Pro (1 day) plans. Observability Plus keeps 30 days,
            and a log drain adds a recipient: change this first. */}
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
      </section>

      <section aria-labelledby="privacy-eu-uk">
        <h2 id="privacy-eu-uk">If you are in the EU, the EEA or the UK</h2>
        <p>
          Data protection law where you live asks us to explain a few more things. Thelemina decides
          how the information described on this page is used, and is its &ldquo;controller&rdquo; in
          that law.
        </p>
        <p>Our legal reasons for using it are:</p>
        <ul>
          <li>
            <strong>To do what you ask.</strong> When you add an article or check a feed, we process
            what you send so we can provide the service described in our terms of use (performance
            of a contract).
          </li>
          <li>
            <strong>To keep Keepbook working and safe.</strong> We use your IP address, request
            details, abuse checks and error reports to deliver the app, prevent misuse and fix
            faults (our legitimate interests).
          </li>
        </ul>
        <p>
          You don&rsquo;t have to give us any of this by law, but the app can&rsquo;t load or add
          articles without it. We don&rsquo;t sell it, use it for advertising, or use it to build a
          profile of you. The abuse checks are automatic, and all they can do is refuse a request.
        </p>
        <p>
          Thelemina is in the United States, and Vercel processes information mainly there. Vercel
          says it follows the EU&ndash;US Data Privacy Framework and its UK extension. You can read
          more in its <a href="https://vercel.com/legal/privacy-notice">privacy notice</a>.
        </p>
        <p>
          You can ask us for a copy of the information we hold about you, or ask us to correct it,
          delete it, limit how we use it, or send it to you in a form you can reuse. You can also
          object to uses based on our legitimate interests. We hold very little, and usually
          can&rsquo;t tell which records are yours, so we may not be able to find any.
        </p>
        <p>
          To make a request or a complaint, write to <MailLink address={PRIVACY_EMAIL} />. You can
          also complain to your data protection authority at any time: in the EU and EEA, the{" "}
          <a href="https://www.edpb.europa.eu/about-edpb/about-edpb/members_en">
            authority for your country
          </a>
          , and in the UK, the <a href="https://ico.org.uk/">Information Commissioner</a>.
        </p>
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
