import { createHash } from 'node:crypto';
import { resolveJsonPointer } from './json-pointer.mjs';
import { canonicalFieldPaths, validateCanonicalExtraction } from './validate-canonical-extraction.mjs';

function observationId(caseId, observation, index) {
  const hash = createHash('sha256').update(JSON.stringify([caseId, observation, index])).digest('hex');
  // RFC 9562 custom UUID version and variant bits.
  const variant = ((parseInt(hash[16], 16) & 3) | 8).toString(16);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-${variant}${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

function declaredTarget(observations) {
  function unanimous(...paths) {
    const values = new Set(observations
      .filter(({ field_path, value_state }) => paths.includes(field_path) && value_state === 'present')
      .map(({ normalized_value }) => normalized_value));
    return values.size === 1 ? [...values][0] : null;
  }
  return {
    product_model: unanimous('product.model'),
    sku: unanimous('variant.sku'),
    garment_batch: unanimous('batch.number', 'supply.garment_batch'),
    material_ref: unanimous('material.reference', 'supply.material_ref'),
    material_lot: unanimous('material.lot', 'supply.material_lot'),
    homogeneous_material_id: unanimous('material.homogeneous_material_id'),
    market: unanimous('product.market')
  };
}

function verifySources(observations, collection) {
  const documents = new Map(collection.documents.map((document) => [document.document_id, document]));
  for (const { field_path: field, source } of observations) {
    const document = documents.get(source.document_id);
    if (document.status !== 'ok') throw new Error(`Unavailable source for ${field}: ${source.filename}`);
    if (document.media_type === 'application/pdf') {
      const page = document.content.find((entry) => entry.page === source.page);
      if (!source.quote.trim() || !page?.text.includes(source.quote)) {
        throw new Error(`PDF quote is absent from the source for ${field}: ${source.filename}, page ${source.page}`);
      }
    } else if (resolveJsonPointer(document.content, source.locator) === undefined) {
      throw new Error(`JSON Pointer is absent from the source for ${field}: ${source.filename}, ${source.locator}`);
    }
  }
}

/**
 * Validate and assemble a canonical result for a synthetic ingestion collection.
 * A provider's extract(collection) returns observation objects without IDs,
 * synchronously or asynchronously. The runner assigns IDs and review state.
 */
export async function extractCanonical(collection, provider, {
  caseId, evaluationAsOf = new Date().toISOString().slice(0, 10)
} = {}) {
  if (typeof caseId !== 'string' || !caseId.trim()) throw new Error('A case ID is required.');
  const documents = collection.documents.map(({ document_id, filename, role, media_type, modality, sha256, pages }) => ({
    document_id, filename, role, media_type, synthetic: true, modality, sha256, pages
  }));
  const candidates = await provider.extract(collection);
  const observations = candidates.map((observation, index) => ({
    ...observation,
    observation_id: observationId(caseId, observation, index),
    review_state: 'unreviewed'
  }));
  const present = new Set(observations.filter(({ value_state }) => value_state === 'present').map(({ field_path }) => field_path));
  const result = {
    schema_version: '1.0.0',
    case_id: caseId,
    synthetic: true,
    evaluation_as_of: evaluationAsOf,
    documents,
    observations,
    missing_fields: canonicalFieldPaths.filter((field) => !present.has(field)),
    context: { declared_target: declaredTarget(observations) }
  };
  const issues = validateCanonicalExtraction(result);
  if (issues.length) throw new Error(issues.map(({ path, message }) => `${path}: ${message}`).join(' '));
  verifySources(observations, collection);
  return result;
}
