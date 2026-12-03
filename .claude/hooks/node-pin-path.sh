#!/usr/bin/env bash
# SessionStart hook: put the repo's mise-pinned Node 22 first on PATH for
# every Bash command of a Claude Code session (docs/setup.md "Node runtime").
# Agent shells otherwise resolve the machine's global Node, and targeted
# `npx vitest` / `npx tsc` runs bypass scripts/preflight.mjs.
#
# Silent no-op when the harness gives no env file or mise/the pin is missing;
# the vitest.config.ts runtime check is the backstop.
[ -n "${CLAUDE_ENV_FILE:-}" ] || exit 0
cd "${CLAUDE_PROJECT_DIR:-.}" || exit 0
command -v mise >/dev/null 2>&1 || exit 0
node_dir="$(mise where node 2>/dev/null)" || exit 0
[ -x "$node_dir/bin/node" ] || exit 0
printf 'export PATH="%s/bin:$PATH"\n' "$node_dir" >>"$CLAUDE_ENV_FILE"
exit 0
