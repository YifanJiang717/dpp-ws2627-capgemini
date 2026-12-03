import { validateStructuredExtraction } from './validate-structured-extraction.mjs';

/**
 * Run a provider against the raw envelope's text object. A provider implements
 * extract(text) and returns the v0.1.0 result, directly or as a promise.
 */
export async function extractStructured(text, provider) {
  const result = await provider.extract(text);
  const issues = validateStructuredExtraction(result, text);
  if (issues.length) {
    throw new Error(issues.map(({ path, message }) => `${path}: ${message}`).join(' '));
  }
  return result;
}
