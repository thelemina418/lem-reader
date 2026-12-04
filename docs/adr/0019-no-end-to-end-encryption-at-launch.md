# No end-to-end encryption for Sync at launch

A local-first reader might be expected to sync with end-to-end encryption. We decided Sync launches without it. Libraries are encrypted at rest and in transit, and the service can read them. The privacy policy promises:

- no analytics on article content
- no selling or sharing of data
- deleting the account deletes its data

End-to-end encryption would need key management across devices and a recovery-key flow, and it would generate lost-key support cases where a reader permanently loses their library. That lockout risk is a poor fit for an accessibility-first audience. It would also complicate server-side saving into a library (iOS Shortcut, share links) and the Obsidian plugin, both of which read or write a library on the server.

Retrofitting end-to-end encryption later is a large change, so revisit this only on clear demand. Saving from anywhere would then need an encrypt-to-the-reader's-public-key inbox.
