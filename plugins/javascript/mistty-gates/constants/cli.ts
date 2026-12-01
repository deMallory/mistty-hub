/**
 * The CLI's name and the commands the refusal wording and the banner quote,
 * kept together because they are one surface: what the user types.
 */

/** The CLI the user runs to change the gates; the gate never runs it itself. */
export const CLI = 'mistty-gov';

/** The CLI command that opens a gate, as the refusal wording quotes it. */
export const approveCommand = (gate: string | null = null): string => {
  if ('root-cause' === gate) {
    return `${CLI} root-cause "<text>"`;
  }

  return null === gate ? `${CLI} approve` : `${CLI} approve ${gate}`;
};
