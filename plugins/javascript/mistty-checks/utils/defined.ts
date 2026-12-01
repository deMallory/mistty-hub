/**
 * Options pruning the record store uses: one definition of the defined-fields
 * drop.
 */

/** Drops undefined fields so exactOptionalPropertyTypes cannot blank a default. */
export const defined = <T extends object>(options: T): Partial<T> => {
  const kept: Record<string, unknown> = {};

  for (const [ key, value ] of Object.entries(options)) {
    if (undefined !== value) {
      kept[key] = value;
    }
  }

  return kept as Partial<T>;
};
