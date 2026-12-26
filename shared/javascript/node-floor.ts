/**
 * The Node floor for hub hook twins: Node 24.1.0, the oldest Node that reads
 * TypeScript at run time. Below it an entry answers with its own failure mode
 * instead
 * of crashing before any check runs, so an old Node never fails open on a
 * strict pre_tool hook.
 */

/** The oldest Node a hook twin runs on, as `major.minor.patch`. */
export const NODE_FLOOR = '24.1.0';

/** Whether a Node version meets the floor, compared field by field as numbers. */
export const nodeFloorMet = (version: string): boolean => {
  const fields = (v: string): number[] => v.replace(/^v/, '').split('.').map(Number);
  const want = fields(NODE_FLOOR);
  const got = fields(version);

  for (let index = 0; index < want.length; index += 1) {
    const expected = want[index] ?? 0;
    const actual = got[index] ?? 0;

    if (actual !== expected) {
      return actual > expected;
    }
  }

  return true;
};
