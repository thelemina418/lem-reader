// Issue #45 — the short commit SHA built into the app (the Next channel's
// Settings version line). First that works: the LEM_COMMIT_SHA build
// variable (set by .github/workflows/deploy.yml), then
// `git rev-parse --short HEAD`, then "dev". Reading it must NEVER fail the
// build, so every source failure falls through to the next.
import { execFileSync } from "node:child_process";

const SHA = /^[0-9a-f]{7,40}$/i;

/** @param {string | undefined} value */
function shortSha(value) {
  const trimmed = (value ?? "").trim();
  return SHA.test(trimmed) ? trimmed.slice(0, 7).toLowerCase() : null;
}

function gitShortHead() {
  return execFileSync("git", ["rev-parse", "--short", "HEAD"], {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "ignore"],
  });
}

/**
 * @param {{ env?: Record<string, string | undefined>, gitShortHead?: () => string }} [sources]
 * @returns {string}
 */
export function resolveCommitSha(sources = {}) {
  const env = sources.env ?? process.env;
  const fromEnv = shortSha(env.LEM_COMMIT_SHA);
  if (fromEnv) return fromEnv;
  try {
    const fromGit = shortSha((sources.gitShortHead ?? gitShortHead)());
    if (fromGit) return fromGit;
  } catch {
    // Not a git checkout, or git is missing — fall through to "dev".
  }
  return "dev";
}
