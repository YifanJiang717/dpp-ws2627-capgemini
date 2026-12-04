import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';

const teamContract = new URL('../fixtures/team-samples/Sample_Cases/', import.meta.url);
const schema = JSON.parse(readFileSync(new URL('Extraction_Schema.json', teamContract), 'utf8'));
const catalog = JSON.parse(readFileSync(new URL('Extraction_Fields.json', teamContract), 'utf8'));
const fields = new Map(catalog.map((field) => [field.field_path, field]));
const ajv = new Ajv({ allErrors: true, strictTypes: false });
addFormats(ajv);
const validateSchema = ajv.compile(schema);

function resolvesPointer(document, locator) {
  if (locator === '') return true;
  for (const token of locator.slice(1).split('/')) {
    const key = token.replace(/~1/g, '/').replace(/~0/g, '~');
    if (document === null || typeof document !== 'object' ||
        (Array.isArray(document) && !/^(?:0|[1-9][0-9]*)$/.test(key)) ||
        !Object.hasOwn(document, key)) {
      return false;
    }
    document = document[key];
  }
  return true;
}

/**
 * Validate a canonical extraction without changing it. If provided,
 * sourceBytes maps every declared document ID to its original byte buffer.
 * Returns an array of { path, message } issues.
 */
export function validateCanonicalExtraction(result, { sourceBytes } = {}) {
  if (!validateSchema(result)) {
    return validateSchema.errors.map(({ instancePath, message }) => ({
      path: `$${instancePath}`, message
    }));
  }

  const issues = [];
  const addIssue = (path, message) => issues.push({ path, message });
  const documents = new Map();
  const jsonDocuments = new Map();
  for (const [index, document] of result.documents.entries()) {
    const { document_id: id, media_type: mediaType, pages, sha256 } = document;
    const path = `$/documents/${index}`;
    if (documents.has(id)) {
      addIssue(`${path}/document_id`, 'Document ID is already declared.');
      continue;
    }
    documents.set(id, document);
    if ((mediaType === 'application/pdf') !== (pages !== null)) {
      addIssue(`${path}/pages`, 'PDFs require a page count and JSON documents require null.');
    }
    if (sourceBytes === undefined) continue;

    const bytes = sourceBytes.get(id);
    if (!(bytes instanceof Uint8Array)) {
      addIssue(`${path}/sha256`, 'Original bytes are required for this document.');
      continue;
    }
    if (createHash('sha256').update(bytes).digest('hex') !== sha256) {
      addIssue(`${path}/sha256`, 'SHA-256 does not match the original bytes.');
    }
    if (mediaType === 'application/json') {
      try {
        jsonDocuments.set(id, JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
      } catch {
        addIssue(path, 'Source bytes do not contain valid UTF-8 JSON.');
      }
    }
  }

  const observationIds = new Set();
  for (const [index, observation] of result.observations.entries()) {
    const { observation_id: id, field_path: fieldPath, normalized_value: value, scope, source } = observation;
    const path = `$/observations/${index}`;
    if (observationIds.has(id.toLowerCase())) {
      addIssue(`${path}/observation_id`, 'Observation ID is already declared.');
    }
    observationIds.add(id.toLowerCase());

    const field = fields.get(fieldPath);
    const valueType = Array.isArray(value) ? 'array' : typeof value;
    if (value !== null && valueType !== field.value_type) {
      addIssue(`${path}/normalized_value`, `Expected ${field.value_type} for ${fieldPath}.`);
    }
    if (!field.scope_levels.includes(scope.level)) {
      addIssue(`${path}/scope/level`, `Expected a catalog scope for ${fieldPath}: ${field.scope_levels.join(', ')}.`);
    }

    const { document_id: documentId, filename, page, locator } = source;
    const document = documents.get(documentId);
    if (!document) {
      addIssue(`${path}/source/document_id`, 'Source document is absent from the document list.');
      continue;
    }
    if (filename !== document.filename) {
      addIssue(`${path}/source/filename`, 'Source filename differs from the declared document filename.');
    }
    if (document.media_type === 'application/pdf') {
      if (page === null || page > document.pages) {
        addIssue(`${path}/source/page`, 'Expected a page within the declared PDF page count.');
      }
      if (locator !== null) addIssue(`${path}/source/locator`, 'PDF sources require a null locator.');
    } else {
      if (page !== null) addIssue(`${path}/source/page`, 'JSON sources require a null page.');
      if (locator === null || (locator !== '' && !locator.startsWith('/')) || /~(?![01])/.test(locator)) {
        addIssue(`${path}/source/locator`, 'Expected a JSON Pointer.');
      } else if (jsonDocuments.has(documentId) && !resolvesPointer(jsonDocuments.get(documentId), locator)) {
        addIssue(`${path}/source/locator`, 'JSON Pointer does not resolve in the source document.');
      }
    }
  }

  return issues;
}
