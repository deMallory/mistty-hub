/**
 * Manifest reading: the name field of one plugin.json, parsed defensively so
 * a damaged manifest reads as absent instead of crashing the listing.
 */

/** The manifest's name field, or null when the JSON holds no string there. */
export const manifestName = (text: string): string | null => {
  let raw: unknown;

  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }

  if ('object' !== typeof raw || null === raw || Array.isArray(raw)) {
    return null;
  }
  const name = (raw as Record<string, unknown>).name;

  return 'string' === typeof name && '' !== name ? name : null;
};
