# Coding standards

The reviewer reads this file when it looks at a diff. It holds **judgement calls**: rules that no linter, typecheck or test can enforce. Mechanical rules belong in `npm run lint` (`eslint.config.js` and `scripts/check-*`) or `tsc`, not here.

Also apply the product rules in [`CONTRIBUTING.md` § Project guardrails](CONTRIBUTING.md#project-guardrails) and the domain-docs rules in [`docs/agents/domain.md`](docs/agents/domain.md).

Report each violation with its file and line, and quote the rule it breaks.

## One shape, one source

- A persisted or cross-module data shape is declared once. When a zod schema exists, derive the TypeScript type from it with `z.infer`, export it under a name, and import that name at every site, both server (`server/`) and client (`src/`). The same object literal type written inline in several places is a violation, even when the copies match today.
- When a local type is repeated in one file (a return type, a local variable and a sibling function), give it a name.

## Citations stay true

- A comment that cites an ADR, spec or issue must point to the one that actually makes the decision. Open the cited ADR and check it. If the change makes a new decision that no ADR records, the PR must say so, and preferably add or amend an ADR.
- If the change makes an ADR's consequence only partly true, that ADR gets amended in the same PR, or the PR flags it as an ADR conflict (see `docs/agents/domain.md`).
- When the diff adds a field or behaviour next to a comment, check that the comment still describes its own scope accurately. A comment that was true before can mislead once new code sits beside it, for example "never persisted" beside a field that is persisted.

## Stored-article fields

- A diff that adds or changes a field on `ArticleSchema` (including `ingestionMeta`) is checked against [`docs/stored-article-fields.md`](docs/stored-article-fields.md): every path listed there either has a test pinning the field or the PR says why the path does not apply.

## Domain vocabulary

- A new domain term in code, test names or UI copy (a new kind of evidence, destination or correction, for example) either uses a term from `CONTEXT.md` or adds an entry for it in the same PR. Leaving the glossary out because a section "doesn't exist yet" is a violation: start the section.

## Honest drops

- Code that deliberately discards input (truncates a title, skips an entry that points backwards or out of range, ignores a duplicate) carries a comment saying the drop is intended and what the reader sees instead. This is the code-level form of the "no silent garbage" rule. Without the comment, the reviewer cannot tell a deliberate drop from a bug.

## Scope

- New UI copy, new preview or result fields, and new user-visible states that the issue doesn't ask for are named in the PR description as scope additions, with the reason they were needed.
