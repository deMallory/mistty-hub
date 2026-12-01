/**
 * The filesystem seam the pure helpers depend on: two narrow probes, so the
 * walk and the source check run against a real tree or a test double.
 */

/** Answers whether a path is a folder, and whether a path is a file. */
export interface Probe {
  readonly isDir: (path: string) => boolean;
  readonly isFile: (path: string) => boolean;
}
