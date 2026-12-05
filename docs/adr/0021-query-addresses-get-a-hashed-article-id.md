# Query addresses get a hashed article id; old ids are not migrated

A URL article's id is a readable slug of its host and path. The query string never reached it, so `example.com/post?id=1` and `example.com/post?id=2` shared the id `example-com-post`, and the second save was refused as already in the library (issue #143). Sync needs distinct addresses to stay distinct ([ADR 0018](0018-sync-carries-the-whole-library.md)).

We decided that an address whose cleaned form still has a query gets the id `<readable slug>-q-<12 hex>`. The hex is a SHA-256 prefix of the cleaned address: tracking parameters removed and the rest sorted. Addresses without a query keep the id they always had.

We do not migrate existing rows. Positions, highlights, notes, assets, collections and completions are all keyed by article id, and re-keying them is risky for a bug that only affects query addresses. A row saved before this change keeps its bare readable id. When the same address is added again, `addToLibrary` finds the old row by removing the suffix. It refuses the add only when one of the row's addresses (its source URL or a remembered alias) hashes to the suffix. That proves the row came from the exact same address. A source URL is often the page's declared canonical, which several `?id=` pages can share, so declared addresses are never compared directly. When the row's addresses don't prove the match, the add saves a second row. A visible duplicate is an honest failure; merging two articles is not.

Consequences that remain:

- A row saved before this change from `/post?id=1` holds `example-com-post`, so adding plain `/post` later is refused against it.
- The readable slug folds `.`, `_` and `/` to `-` and lowercases the path, so `/a.b` and `/a-b` still share an id.
- Export/import matches rows by id only. One address saved before this change on one device and after it on another becomes two readings after import. Sync must reconcile this before launch.
