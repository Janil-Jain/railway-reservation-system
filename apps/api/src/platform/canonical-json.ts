/** Deterministic JSON: object keys sorted recursively, so equal payloads hash identically. */
export function canonicalJson(value: unknown): string {
  // JSON.stringify returns undefined for undefined (and functions) despite its declared type.
  const json = JSON.stringify(sortKeys(value)) as string | undefined;
  return json ?? 'null';
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, sortKeys((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
}
