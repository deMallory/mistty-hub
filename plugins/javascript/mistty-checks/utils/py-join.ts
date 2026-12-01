/**
 * Joins a base and a target like Python's pathlib `/`, used by the check-edit
 * entry to resolve the edited path against the project folder.
 */

/** Joins a base and a target like pathlib's `/`: absolute wins, '.' and empty segments collapse, '..' stays. */
export const pyJoin = (base: string, target: string): string => {
  let raw = target;

  if (!raw.startsWith('/')) {
    raw = base.endsWith('/') ? base + raw : `${base}/${raw}`;
  }
  const parts = raw.split('/').filter(part => '' !== part && '.' !== part);
  const joined = `${raw.startsWith('/') ? '/' : ''}${parts.join('/')}`;

  if ('' !== joined) {
    return joined;
  }

  return raw.startsWith('/') ? '/' : '.';
};
