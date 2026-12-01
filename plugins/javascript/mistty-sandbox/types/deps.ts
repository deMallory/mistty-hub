/**
 * The sandbox's collaborator seam: every side-effecting step sits behind
 * SandboxDeps, so tests inject fakes and only the entries read the environment.
 */

/** The side-effecting steps the sandbox calls; tests inject fakes through them. */
export interface SandboxDeps {
  readonly platform: string;
  readonly stateDir: string;
  readonly which: (name: string) => string | null;
  readonly git: (cwd: string, args: readonly string[]) => string | null;
  readonly realpath: (path: string) => string;
  readonly exists: (path: string) => boolean;
  readonly isFile: (path: string) => boolean;
  readonly readText: (path: string) => string;
  readonly mkdirs: (path: string) => void;
  readonly writeNew: (folder: string, suffix: string, text: string) => string;
  readonly rename: (from: string, to: string) => void;
  readonly env: (name: string) => string | undefined;
  readonly homedir: () => string;
  readonly tmpdir: () => string;
}
