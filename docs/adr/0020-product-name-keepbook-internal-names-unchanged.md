# The product is named Keepbook; internal names keep the "lem" prefix

Lem Reader is renamed **Keepbook**, presented as "Keepbook, by Thelemina". A keepbook is what a commonplace book is: the book where a reader keeps the passages worth keeping. That matches what the app is for, which is helping people gather, organize and remember what they read.

The rename changes only what readers see:

- the app title and web app manifest
- headings in the docs
- the landing page
- download filenames
- `package.json`'s description

Stored identifiers keep their "lem" names deliberately: the IndexedDB database `"lem-reader"`, localStorage keys such as `lem-settings-mirror-v1`, and the `LemReaderDB` class. A library is bound to its database name and origin, so renaming them would strand every local-only library. The app address `reader.thelemina.dev` also stays; the landing page moves to `thelemina.dev/keepbook`.

## Considered options

- **Keep "Lem Reader"** (rejected): the name sits among similar reading apps (LeReader, LemoRead, Lex Reader) and borrows other people's associations: Lemmy clients such as Mlem, and Stanisław Lem.
- **Reading-room object names** (rejected): Lectern, Lamplight, Alcove, Stacks, Margin and Quire all collided with live reading or notes apps or registered software trademarks. Carrel was clear of conflicts but failed the name accessibility check: heard aloud, people spell it "Carol".
- **Other gathering and memory names** (rejected): Wordkeep, Engram, Keepsake and Cairn conflict with existing products. Gleanings was clear, but heard aloud it's close to Glean.

Every candidate had to pass a name accessibility check:

- one obvious pronunciation, read correctly by screen readers
- one obvious spelling
- at most three syllables
- a real word or an obvious compound

Keepbook passed, and showed no live US or EU trademark in software classes. The only same-name apps found are a hockey stats tracker and a checkbook register, both in unrelated categories. A native App Store listing would need a suffix, such as "Keepbook: Calm Reader". A US trademark application in Classes 9 and 42 is planned once the legal entity exists, before paid Sync.

Renaming the GitHub repository is optional and cheap later, because GitHub redirects the old address.
