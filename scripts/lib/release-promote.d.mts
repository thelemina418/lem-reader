// Types for scripts/lib/release-promote.mjs.

export declare const RELEASE_TAG: RegExp;

export interface ReleaseFacts {
  tag: string;
  /** `package.json` `version`, read at the tagged commit. */
  packageVersion: string;
  draft: boolean;
  prerelease: boolean;
}

export type ReleaseDecision = { action: "promote" } | { action: "skip"; reason: string };

/** Throws (with a reader-facing message) on a malformed or mismatched tag. */
export declare function checkRelease(release: ReleaseFacts): ReleaseDecision;

/** A deployment as `GET /v6/deployments` lists it, as far as the gate reads it. */
export interface ListedDeployment {
  uid: string;
  url: string;
  readyState?: string;
  target?: string | null;
  meta?: Record<string, string>;
}

/** The single ready Next deployment whose `gitSha` meta is `sha`; throws on none or several. */
export declare function selectDeployment<D extends ListedDeployment>(
  deployments: D[],
  sha: string,
): D;
