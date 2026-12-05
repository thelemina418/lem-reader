// src/routes/about/TermsOfUse.tsx
// Issue #161 — the terms of use. DRAFT: the maintainer signs off the final
// wording before merge.
//
// Claims about stored copies rest on the same facts as the privacy policy
// (PrivacyPolicy.tsx header): copies live only in the reader's IndexedDB,
// and the ingest server keeps nothing. The server's fetches identify
// themselves with the User-Agent in server/safeFetch.ts.
import { MailLink } from "./MailLink";
import { LEGAL_LAST_UPDATED, SUPPORT_EMAIL, TAKEDOWN_EMAIL } from "./contacts";

export function TermsOfUse() {
  return (
    <>
      <p className="about-updated">Last updated {LEGAL_LAST_UPDATED}</p>
      <p>
        These terms cover your use of Keepbook, made by Thelemina. By using Keepbook you agree to
        them. Keepbook is free to use and needs no account.
      </p>
      {/* TODO(maintainer): name the legal entity offering Keepbook. */}

      <section aria-labelledby="terms-copies">
        <h2 id="terms-copies">Saved copies of articles</h2>
        <p>
          When you add an article, Keepbook fetches it once, turns it into a clean reading copy, and
          stores that copy, with its images, on your own device so you can read it later and
          offline. The copy is for your personal reading. For a web article, Keepbook keeps the link
          to the original and shows where it came from.
        </p>
        <p>
          We do not host, publish or share the copies you save. They are not kept on our servers,
          and no one else can see your library. Library bundles you export are for your own backup
          and for moving your library between your devices.
        </p>
        <p>
          The articles you save belong to their authors and publishers. You are responsible for what
          you save and how you use it: respect copyright and the terms of the sites you read, and
          don&rsquo;t use Keepbook or your exported bundles to republish or share other
          people&rsquo;s work without permission.
        </p>
      </section>

      <section aria-labelledby="terms-use">
        <h2 id="terms-use">Using the service fairly</h2>
        <p>
          The ingest server that fetches articles for you is shared by everyone who uses Keepbook.
          Don&rsquo;t use it to:
        </p>
        <ul>
          <li>fetch pages in bulk, scrape sites or run automated scripts against it;</li>
          <li>get around paywalls, logins or other access controls;</li>
          <li>attack, overload or probe other sites or our own systems;</li>
          <li>get around the limits that keep the service available for everyone.</li>
        </ul>
        <p>
          The server refuses some requests, for example private network addresses and files over its
          size limits, and it limits how often each visitor can add articles. We may block traffic
          that breaks these terms.
        </p>
        {/* TODO(maintainer): once issue #157 (ingest abuse protection)
            lands, check this paragraph against its documented limits. */}
      </section>

      <section aria-labelledby="terms-takedown">
        <h2 id="terms-takedown">Takedown and copyright notices</h2>
        <p>
          If you own the rights to content and believe Keepbook is being used to infringe them,
          write to <MailLink address={TAKEDOWN_EMAIL} />. Please include:
        </p>
        <ul>
          <li>the work you believe is affected, and the address where it is published;</li>
          <li>how Keepbook is involved;</li>
          <li>your contact details;</li>
          <li>
            a statement that you believe in good faith that the use is not authorized, and that your
            notice is accurate and you are the rights holder or authorized to act for them.
          </li>
        </ul>
        <p>
          We read every notice and reply. Saved copies live only on readers&rsquo; own devices, so
          we cannot reach into a reader&rsquo;s library to remove one, and we hold no copies to take
          down. Requests our server makes to fetch a page identify themselves with a user agent that
          begins <code>LemReader/</code>, so site owners can recognize them.
        </p>
        {/* TODO(maintainer): decide what Keepbook does for a site that asks
            not to be fetched. No per-site block list exists in the ingest
            server today, so this draft promises none; add the promise here
            only once the server can keep it. Also note the user agent still
            names the legacy domain (server/safeFetch.ts) and set a response
            time if you want to commit to one. If Keepbook will register a
            DMCA agent, add the registered agent's details here. */}
      </section>

      <section aria-labelledby="terms-availability">
        <h2 id="terms-availability">Availability and warranty</h2>
        <p>
          We work to keep Keepbook reliable, but it is provided as it is, without warranties of any
          kind. Some pages can&rsquo;t be fully converted; when that happens Keepbook says so and
          links to the original. Your library lives in your browser&rsquo;s storage, which the
          browser or you can clear, so export a library bundle regularly to keep a backup.
        </p>
        <p>
          To the extent the law allows, Thelemina is not liable for lost data or for indirect or
          consequential losses from using Keepbook.
        </p>
        {/* TODO(maintainer): review the warranty and liability wording, and
            add the governing law and jurisdiction. */}
      </section>

      <section aria-labelledby="terms-changes">
        <h2 id="terms-changes">Changes to these terms</h2>
        <p>
          We may update these terms as Keepbook changes. We will change the date at the top of this
          page when we do, and describe any significant change here before it takes effect.
        </p>
      </section>

      <section aria-labelledby="terms-contact">
        <h2 id="terms-contact">Contact</h2>
        <p>
          For questions about these terms, write to <MailLink address={SUPPORT_EMAIL} />.
        </p>
      </section>
    </>
  );
}
