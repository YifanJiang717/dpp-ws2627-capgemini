import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { extractPdfText } from '../src/extract-pdf-text.mjs';
import { validateStructuredExtraction } from '../src/validate-structured-extraction.mjs';

const fixtures = new URL('../fixtures/', import.meta.url);
const example = JSON.parse(await readFile(new URL('expected-structured-extraction.json', fixtures), 'utf8'));
const text = await extractPdfText(await readFile(new URL('synthetic-textile-supplier.pdf', fixtures)));

function expectIssue(path, mutate) {
  const result = structuredClone(example);
  mutate(result);
  const issues = validateStructuredExtraction(result, text);
  assert.ok(issues.some((issue) => issue.path === path), JSON.stringify(issues));
}

test('validates the full supplier example against text extracted from the PDF', () => {
  assert.deepEqual(validateStructuredExtraction(example, text), []);
  assert.deepEqual(example.fields.carbonFootprint, { status: 'missing', value: null, evidence: [] });
});

test('accepts an unresolved field with evidence and no chosen value', () => {
  const result = structuredClone(example);
  result.fields.countryOfOrigin.status = 'ambiguous';
  result.fields.countryOfOrigin.value = null;
  assert.deepEqual(validateStructuredExtraction(result, text), []);
});

test('requires the supported version and an explicit record for every field', () => {
  expectIssue('$.schemaVersion', (result) => { result.schemaVersion = '9.0.0'; });
  expectIssue('$.fields.carbonFootprint', (result) => { delete result.fields.carbonFootprint; });
  expectIssue('$.fields.sku', (result) => { result.fields.sku = result.fields.supplierArticleCode; });
  expectIssue('$.fields.productName.status', (result) => { result.fields.productName.status = 'unknown'; });
});

test('enforces value and evidence rules for extracted, missing, and ambiguous fields', () => {
  expectIssue('$.fields.productName.value', (result) => { result.fields.productName.value = null; });
  expectIssue('$.fields.productName.evidence', (result) => { result.fields.productName.evidence = []; });
  expectIssue('$.fields.carbonFootprint.value', (result) => { result.fields.carbonFootprint.value = 0; });
  expectIssue('$.fields.carbonFootprint.evidence', (result) => {
    result.fields.carbonFootprint.evidence = result.fields.recycledContent.evidence;
  });
  expectIssue('$.fields.productName.value', (result) => { result.fields.productName.status = 'ambiguous'; });
  expectIssue('$.fields.carbonFootprint.evidence', (result) => { result.fields.carbonFootprint.status = 'ambiguous'; });
});

test('rejects invalid units, percentage, scope, and calendar date', () => {
  expectIssue('$.fields.fabricMassPerArea.value.unit', (result) => { result.fields.fabricMassPerArea.value.unit = 'g'; });
  expectIssue('$.fields.recycledContent.value.amount', (result) => { result.fields.recycledContent.value.amount = 101; });
  expectIssue('$.fields.recycledContent.value.basis', (result) => { delete result.fields.recycledContent.value.basis; });
  expectIssue('$.fields.fibreComposition.value.scope', (result) => { result.fields.fibreComposition.value.scope = ' '; });
  expectIssue('$.fields.productionDate.value', (result) => { result.fields.productionDate.value = '2026-02-30'; });
});

test('rejects wrong pages, altered quotes, and incorrect source labels', () => {
  const base = '$.fields.colour.evidence[0]';
  expectIssue(`${base}.page`, (result) => { result.fields.colour.evidence[0].page = 0; });
  expectIssue(`${base}.page`, (result) => { result.fields.colour.evidence[0].page = 3; });
  expectIssue(`${base}.quote`, (result) => { result.fields.colour.evidence[0].page = 2; });
  expectIssue(`${base}.quote`, (result) => { result.fields.colour.evidence[0].quote = 'Colour Ecru'; });
  expectIssue(`${base}.sourceLabel`, (result) => { result.fields.colour.evidence[0].sourceLabel = 'Color'; });
});

test('rejects unavailable text and malformed page indexing', () => {
  assert.equal(validateStructuredExtraction(example, { status: 'no_text', pages: [] })[0].path, '$.text');
  const reversed = { ...text, pages: [...text.pages].reverse() };
  assert.equal(validateStructuredExtraction(example, reversed)[0].path, '$.text');
});
