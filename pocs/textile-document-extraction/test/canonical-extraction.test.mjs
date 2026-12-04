import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { extractPdfText } from '../src/extract-pdf-text.mjs';
import { validateCanonicalExtraction } from '../src/validate-canonical-extraction.mjs';

const root = new URL('../fixtures/team-samples/Sample_Cases/', import.meta.url);
const readJson = async (path) => JSON.parse(await readFile(new URL(path, root), 'utf8'));
const cases = await Promise.all(['01', '02', '03', '04', '05', '06'].map(async (number) => {
  const directory = `Case_${number}/`;
  const result = await readJson(`${directory}Expected_Results/Expected_Extraction.json`);
  const sourceBytes = new Map(await Promise.all(result.documents.map(async (document) => [
    document.document_id,
    await readFile(new URL(`${directory}Uploaded_Documents/${document.filename}`, root))
  ])));
  return { number, result, sourceBytes };
}));

for (const { number, result, sourceBytes } of cases) {
  test(`canonical Case ${number} validates against the team schema and original source bytes`, async () => {
    assert.deepEqual(validateCanonicalExtraction(result, { sourceBytes }), []);

    for (const document of result.documents.filter(({ media_type }) => media_type === 'application/pdf')) {
      const text = await extractPdfText(sourceBytes.get(document.document_id));
      assert.equal(text.pages.length, document.pages, document.filename);
      if (document.modality === 'scanned_image') continue;
      assert.equal(text.status, 'ok', document.filename);
      for (const { source } of result.observations.filter(({ source }) => source.document_id === document.document_id)) {
        assert.ok(text.pages[source.page - 1].text.includes(source.quote), `${source.filename}: ${source.quote}`);
      }
    }
  });
}

test('all 52 catalog fields match the schema enum and occur in the team cases', async () => {
  const catalog = await readJson('Extraction_Fields.json');
  const schema = await readJson('Extraction_Schema.json');
  const paths = catalog.map(({ field_path }) => field_path).sort();
  assert.equal(new Set(paths).size, 52);
  assert.deepEqual([...schema.properties.observations.items.properties.field_path.enum].sort(), paths);
  const observed = cases.flatMap(({ result }) => result.observations.map(({ field_path }) => field_path));
  assert.deepEqual([...new Set(observed)].sort(), paths);
});

test('contradictory claims for the same field and scope remain unreviewed and unchanged', () => {
  for (const index of [1, 3]) {
    const result = structuredClone(cases[index].result);
    const claims = result.observations.filter(({ field_path }) => field_path === 'material.composition');
    assert.equal(claims.length, 2);
    assert.deepEqual(claims[0].scope, claims[1].scope);
    assert.notDeepEqual(claims[0].normalized_value, claims[1].normalized_value);
    assert.ok(claims.every(({ review_state }) => review_state === 'unreviewed'));
    assert.deepEqual(validateCanonicalExtraction(result), []);
    assert.deepEqual(result, cases[index].result);
  }
});

const [{ result: sample, sourceBytes }] = cases;
const pdfIndex = sample.observations.findIndex(({ source }) => source.page !== null);
const jsonIndex = sample.observations.findIndex(({ source }) => source.locator !== null);

test('rejects invalid schema structure, field paths, values, evidence, and review state', () => {
  const invalidCases = [
    ['$/schema_version', (x) => { x.schema_version = '0.1.0'; }],
    ['$/evaluation_as_of', (x) => { x.evaluation_as_of = '2026-02-31'; }],
    ['$/documents/0/sha256', (x) => { x.documents[0].sha256 = 'bad-hash'; }],
    ['$/documents/0/role', (x) => { x.documents[0].role = 'unknown'; }],
    ['$/missing_fields', (x) => { x.missing_fields.push(x.missing_fields[0]); }],
    ['$/observations/0/observation_id', (x) => { x.observations[0].observation_id = 'invalid'; }],
    ['$/observations/0/field_path', (x) => { x.observations[0].field_path = 'product.gtin'; }],
    ['$/observations/0/normalized_value', (x) => { x.observations[0].normalized_value = null; }],
    ['$/observations/0/normalized_value', (x) => { x.observations[0].value_state = 'not_supplied'; }],
    ['$/observations/0/normalized_value', (x) => { x.observations[0].normalized_value = 123; }],
    ['$/observations/0/raw_value', (x) => { x.observations[0].raw_value = 123; }],
    ['$/observations/0/evidence_kind', (x) => { x.observations[0].evidence_kind = 'inferred'; }],
    ['$/observations/0/scope/level', (x) => { x.observations[0].scope.level = 'batch'; }],
    ['$/observations/0/review_state', (x) => { x.observations[0].review_state = 'approved'; }]
  ];
  assertInvalidCases(invalidCases);
});

test('rejects invalid document references, PDF pages, and JSON Pointer locators', () => {
  const invalidCases = [
    ['$/documents/1/document_id', (x) => { x.documents[1].document_id = x.documents[0].document_id; }],
    ['$/observations/1/observation_id', (x) => { x.observations[1].observation_id = x.observations[0].observation_id; }],
    [`$/observations/${pdfIndex}/source/document_id`, (x) => { x.observations[pdfIndex].source.document_id = 'absent'; }],
    [`$/observations/${pdfIndex}/source/filename`, (x) => { x.observations[pdfIndex].source.filename = 'other.pdf'; }],
    [`$/observations/${pdfIndex}/source/page`, (x) => { x.observations[pdfIndex].source.page = 0; }],
    [`$/observations/${pdfIndex}/source/page`, (x) => { x.observations[pdfIndex].source.page = 2; }],
    [`$/observations/${pdfIndex}/source/locator`, (x) => { x.observations[pdfIndex].source.locator = '/wrong'; }],
    [`$/observations/${jsonIndex}/source/page`, (x) => { x.observations[jsonIndex].source.page = 1; }],
    [`$/observations/${jsonIndex}/source/locator`, (x) => { x.observations[jsonIndex].source.locator = '/bad~2'; }],
    [`$/observations/${jsonIndex}/source/locator`, (x) => { x.observations[jsonIndex].source.locator = '/components/999'; }],
    ['$/documents/0/sha256', (x) => { x.documents[0].sha256 = '0'.repeat(64); }]
  ];
  assertInvalidCases(invalidCases);
});

function assertInvalidCases(invalidCases) {
  for (const [path, mutate] of invalidCases) {
    const result = structuredClone(sample);
    mutate(result);
    const issues = validateCanonicalExtraction(result, { sourceBytes });
    assert.ok(issues.some((issue) => issue.path === path), `Expected ${path}, got ${JSON.stringify(issues)}`);
  }
}
