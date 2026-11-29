// Type declarations for scripts/lib/commit-sha.mjs (consumed by
// vite.config.ts and unit tests; the .mjs implementation is the single truth).
export declare function resolveCommitSha(sources?: {
  env?: Record<string, string | undefined>;
  gitShortHead?: () => string;
}): string;
