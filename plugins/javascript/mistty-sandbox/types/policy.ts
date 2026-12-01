/**
 * The sandbox's policy contract: what the user configured and what a cwd
 * may write once the sandbox is on.
 */

/** The user's config: off until `enabled = true` in the state folder's config.toml. */
export interface Config {
  readonly enabled: boolean;
  readonly writable_paths: readonly string[];
  readonly network: string;
}

/** What a cwd may write once the sandbox is on. */
export interface Policy {
  readonly enabled: boolean;
  readonly network: string;
  readonly writable: readonly string[];
}
