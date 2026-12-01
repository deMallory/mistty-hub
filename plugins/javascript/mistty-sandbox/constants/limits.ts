/**
 * The fixed bounds the sandbox runs on: the temp roots every policy allows
 * and the sizes and timeouts of its own machinery.
 */

/** The temp roots every policy allows, beyond the platform's own temp dir. */
export const TEMP_ROOTS = [
  '/tmp',
  '/private/tmp',
  '/var/tmp',
  '/private/var/tmp',
  '/var/folders',
  '/private/var/folders',
  '/dev/shm',
];

/** The random bytes in a temp profile file's name. */
export const TEMP_NAME_BYTES = 8;

/** The longest a git call may run, so a hung git never stalls the wrap. */
export const GIT_TIMEOUT_MS = 2000;
