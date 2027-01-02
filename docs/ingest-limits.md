# Ingest limits and abuse protection

`POST /api/ingest` turns a URL, a paste or an uploaded file into an article. One request can use about 30 seconds of server time. Readers add articles without an account, so the endpoint is protected without a login wall or a visible challenge (issue #157). There are three checks, applied in this order:

| Check            | What it refuses                                                                                                                                                                                    | Response                                                                                   |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Origin           | Requests that don't come from Keepbook's own page. The `Origin` header must name the host the request was sent to, and the browser's `Sec-Fetch-Site` header, when present, must be `same-origin`. | `403 { ok: false, reason: "request-unverified" }`                                          |
| Per-client limit | Clients over the limits below. A client is the IP address the platform reports in `x-real-ip`. Article adds and Discover's feed lookups count against separate allowances.                         | `429 { ok: false, reason: "rate-limited", retryAfterSeconds }` with a `Retry-After` header |
| Bot check        | Requests that [Vercel BotID](https://vercel.com/docs/botid) classifies as scripted. It runs only when the build turns it on (see below).                                                           | `403 { ok: false, reason: "request-unverified" }`                                          |

The add-article flow shows each refusal as a calm message that says when to try again:

- **rate-limited**: "You've added a lot in a short time. Try again in a minute." The wait comes from the server: up to a minute reads as "a minute", longer waits as whole minutes and then hours.
- **rate-limited, in Discover**: "Feeds have been checked a lot in a short time. Try again in a minute." It uses the same wait wording.
- **Any other `429`** (for example from the WAF rule in step 2, whose body isn't Keepbook's JSON) is still shown as rate-limited. The wait comes from its `Retry-After` header (seconds or a date). Without one, the copy says "a few minutes".
- **request-unverified**: "Keepbook couldn't confirm this request came from the app. Reload Keepbook, then try again."

The SSRF guards and the size caps in `server/limits.ts` run after these checks and are unchanged.

## The rate limit

Each client gets two separate allowances.

**Article adds** (every request except a feed lookup):

- **30 requests a minute.** That's enough for a burst of adds.
- **300 requests an hour.** That's far beyond normal reading habits, and it stops a steady drip of scripted requests.

**Feed lookups** (Discover's subscribe and refresh, sent with the header `x-ingest-kind: feed`):

- **120 requests a minute.** Opening Discover refreshes every subscribed feed, so this covers 120 subscriptions.
- **1,200 requests an hour.**

**Upload tokens** (`POST /api/ingest-upload`, needed only for a PDF or EPUB over about 3 MB, [ADR 0026](adr/0026-large-uploads-are-staged-in-private-blob-storage.md)):

- **10 requests a minute** and **30 requests an hour.** Each token lets its holder store one file of up to 100 MB for up to a day, so this allowance is tighter. The route also runs the origin check. It has no bot check of its own, because the stored file can only be read through `/api/ingest`, which has one.

Opening Discover never spends the reader's article adds. A feed lookup is one bounded fetch and parse, with no article extraction. Once the body is read, the function refuses a request that used the feed allowance but isn't a feed lookup (`403 request-unverified`), so the header can't buy extra adds. Discover refreshes four feeds at a time. If the server rate-limits a refresh, Discover sends nothing more in that run, and each feed that wasn't refreshed says when to try again. A reader with more than 120 subscriptions sees some feeds marked as not refreshed on opening, and Retry works after the wait.

All these limits use a sliding window. A refused request doesn't count against the client, and the refusal says how many seconds remain until a slot frees up. The limits live in `INGEST_RATE_LIMITS`, `FEED_RATE_LIMITS` and `UPLOAD_RATE_LIMITS` in [`server/ingestGuard.ts`](../server/ingestGuard.ts). Change this page whenever you change those limits.

The limiter keeps its counts in memory, separately on each function instance. Vercel reuses instances across requests, so it does bound a single client. Requests that land on several instances at once can still get past it, so the platform-wide limit is a Vercel WAF rule (step 2 below).

## What runs where

- **Production and Next (Vercel):** all three checks, in `api-src/ingest.ts`. The bot check runs only when the build sets `KEEPBOOK_BOT_CHECK=1`.
- **Local dev and e2e (the Vite middleware in `dev-server/ingest-middleware.ts`):** none of the checks. The e2e suites add many articles from a single address, and BotID can only run on Vercel.
- **The browser:** in a build with the bot check on, the BotID client loads lazily, on the first request to `/api/ingest` in a tab (`src/ingestion/botCheckClient.ts`). Nothing loads at app start, so a reader who only reads never loads it. Once loaded it stays until the tab is reloaded: BotID wraps `fetch` (other requests pass through unchanged) and its challenge script stays in the page. [ADR 0033](adr/0033-bot-check-loads-on-first-add-and-stays-for-the-tab.md) records why that is acceptable. When the bot check is off, the BotID code isn't included in the build at all.
- **The BotID proxy:** the challenge script and BotID's signals use a fixed path on Keepbook's own origin (`/149e9513-…/2d206a39-…/`). The `rewrites` in `vercel.json` proxy that path to Vercel. Without them every add would be refused as `request-unverified`. They're harmless when the bot check is off, because nothing requests that path. `tests/unit/vercel-botid-rewrites.test.ts` checks them against the installed `botid` version.
- **Failing open:** if BotID can't give a verdict (for example, because OIDC isn't available), the function logs the error and lets the request through. The origin check and the rate limit still apply. A misconfigured check must never lock every reader out.

## Steps for a person

Agents do not change Vercel or GitHub settings. Do these by hand, in this order:

1. **Check that OIDC federation is on** for the Vercel project: Settings → Security → Secure backend access with OIDC federation. New projects have it on by default. BotID's server check needs it.
2. **Add a WAF rate-limit rule** as the platform-wide backstop: Vercel dashboard → the project → Firewall → Configure → New Rule.
   - Condition: Request Path _starts with_ `/api/`. One rule covers `/api/ingest`, `/api/ingest-upload` and `/api/report`, because the Hobby plan allows [one rate-limit rule per project](https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting).
   - Action: Rate Limit, fixed window of 60 seconds, 180 requests, keyed by IP, with the follow-up action Deny (429).
   - Publish the rule.

   This rule counts every API request together. 180 is above the code's allowances combined (30 adds, 120 feed lookups and 10 uploads a minute), so the in-code limits, with their precise retry times, are normally the ones readers meet. Rate-limit rules depend on the plan; check what the project's plan allows.

3. **Turn on the bot check, on Next first:**
   1. In GitHub → Settings → Secrets and variables → Actions → Variables, add the repository variable `KEEPBOOK_BOT_CHECK` with the value `1`.
   2. Push to `main` (or re-run the **Deploy** workflow) so Next is rebuilt with the check on.
   3. On `https://next.reader.thelemina.dev`, add an article by URL. It should save normally, with no challenge. In the browser's network panel, the request to `/149e9513-…/a-4-a/c.js` should return JavaScript (200), not the app's page. If it doesn't, the `vercel.json` rewrites aren't in effect.
   4. Run `curl -si -X POST https://next.reader.thelemina.dev/api/ingest -H 'origin: https://next.reader.thelemina.dev' -H 'content-type: application/json' -d '{"url":"https://example.com"}'`. It should get `403` with `request-unverified`, because curl doesn't carry the BotID headers.
   5. In the Vercel Firewall traffic view, filtered to BotID, confirm that both requests appear.
   6. If step 3 fails, delete the variable and redeploy. The check is then off again in both bundles.
4. **Optional:** BotID Deep Analysis (Firewall → Rules → Vercel BotID Deep Analysis) is billed for each check. Turn it on only after deciding the cost is worth it.

Production gets the bot check when a release promotes a Next build that was made with it. See [`ops/release/README.md`](../ops/release/README.md).
