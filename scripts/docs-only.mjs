#!/usr/bin/env node
// Reads changed paths (one per line, as `git diff --name-only` prints them)
// on stdin and prints `true` when the change is docs-only, else `false`.
// Used by the `classify` job in ci.yml and factory-validation.yml.
import { isDocsOnly } from "./lib/docs-only.mjs";

let input = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) input += chunk;
process.stdout.write(`${isDocsOnly(input.split("\n"))}\n`);
