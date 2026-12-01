/**
 * The file-name suffix the way Python's pathlib computes it, shared by the
 * turn checks' needsTests and the edit check's kind dispatch. One
 * definition, not one copy per module.
 */

/** The file-name suffix the way pathlib computes it: empty for a leading dot only. */
export const pySuffix = (path: string): string => {
  const name = path.split('/').pop() ?? '';
  const dot = name.lastIndexOf('.');

  return 0 < dot && dot < name.length - 1 ? name.slice(dot) : '';
};
