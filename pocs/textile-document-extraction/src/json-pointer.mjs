/**
 * Resolve a JSON Pointer against parsed JSON. Returns undefined for malformed
 * pointers or absent members. A pointer to a JSON null returns null.
 */
export function resolveJsonPointer(document, locator) {
  if (typeof locator !== 'string') return undefined;
  if (locator === '') return document;
  if (!locator.startsWith('/') || /~(?![01])/.test(locator)) return undefined;

  for (const token of locator.slice(1).split('/')) {
    const key = token.replace(/~1/g, '/').replace(/~0/g, '~');
    if (document === null || typeof document !== 'object' ||
        (Array.isArray(document) && !/^(?:0|[1-9][0-9]*)$/.test(key)) ||
        !Object.hasOwn(document, key)) {
      return undefined;
    }
    document = document[key];
  }
  return document;
}
