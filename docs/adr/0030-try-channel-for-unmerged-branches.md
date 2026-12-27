# A Try channel shows an unmerged branch without waiting for the heavy gate

ADR 0013 gave Lem Reader two channels, Next and Production, and said there are no per-change deploys. That leaves one way to use a change in the real reader: merge it. Merging waits on `e2e-reference`, which takes about two hours on one machine (ADR 0029). The owner wants to try a change in the reader long before that. We decided to add a third channel, **Try** (`try.reader.thelemina.dev`), which serves whichever branch was last sent to it. Anyone can send a branch, agents included, once that branch's fast `checks` job is green. Try never waits for `e2e-reference` or `factory-validation`, and nothing on it can be promoted.

The build and deploy run on a GitHub-hosted runner, like Next's, so trying a change adds no load to Lemcentre. This supersedes ADR 0013's statement that Lem Reader has no per-change deploys. Everything else in ADR 0013 still holds.

## Considered options

- **A preview URL per pull request** (rejected): the library lives in IndexedDB for each origin, so every preview would open with an empty library, and the point is to try a change on your real reading. One stable origin keeps one library that lasts.
- **Deploy to Next before the gate passes** (rejected): Next promises that it ran what Production will get. If it could serve unmerged code, that promise would break, and promotion would be unsafe.
- **Only a dev server over the tailnet** (kept as a complement, not the answer): it is the fastest way to edit live, but it runs on whatever machine hosts it, only works while a session keeps it alive, and can't be reached away from the tailnet.
- **Only the owner may send a branch** (rejected): Try is a scratch space. When an agent can put its work there, "it's on Try" becomes the way to hand work over. Promoting to Next or Production stays human-only, as before.

## Consequences

- The channel is still read from the hostname at runtime. The Try host shows a persistent channel marker with the branch name and commit SHA, so it is never mistaken for Next or Production.
- Try has its own library, settings and annotations, separate from Next and Production. Export and import move content between them, the same as for any two channels.
- Try sends `X-Robots-Tag: noindex`, like Next.
- The last branch sent wins. Try shows one branch at a time, and sending a new one replaces whatever was there, with no queue and no lock. Check the marker before trusting what you see.
- A Try deploy is never evidence for a required check, and its builds can never be promoted. Try builds go to Vercel's preview target and are then aliased to the Try domain. Next builds go to the production target, so `promote` never sees a Try build. This matters because a branch's head commit can later become `main`'s commit (with a fast-forward or rebase merge), and `promote` refuses to choose when two builds share a commit SHA.
