import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { extractPdfText } from '../src/extract-pdf-text.mjs';

const root = new URL('../', import.meta.url);
const fixture = new URL('fixtures/synthetic-textile-supplier.pdf', root);
const fixturePath = 'fixtures/synthetic-textile-supplier.pdf';
const fixtureHash = '3c27a21b2a2f6af206e77bb4ae56cf82ba83e8c4a6fa72a0cd2686cc41d84b7f';
const expected = JSON.parse(await readFile(new URL('fixtures/expected-text.json', root), 'utf8'));

function runCli(...args) {
  const result = spawnSync(process.execPath, ['src/cli.mjs', ...args], {
    cwd: fileURLToPath(root),
    encoding: 'utf8'
  });
  if (result.error) throw result.error;
  return result;
}

test('parser extracts supplier fields on the expected pages and preserves input bytes', async () => {
  const bytes = await readFile(fixture);
  const original = Buffer.from(bytes);
  const result = await extractPdfText(bytes);

  assert.equal(result.status, 'ok');
  assert.equal(result.method, 'pdf_text_layer');
  assert.deepEqual(result.pages.map(({ page }) => page), [1, 2]);
  for (const { page, phrases } of expected) {
    for (const phrase of phrases) {
      assert.ok(result.pages[page - 1].text.includes(phrase), `Page ${page}: ${phrase}`);
    }
  }
  assert.doesNotMatch(result.pages[0].text, /Batch number|Care instructions/);
  assert.doesNotMatch(result.pages.map(({ text }) => text).join('\n'), /footprint|CO₂e|CO2e/i);
  assert.deepEqual(bytes, original);
});

test('CLI emits only the JSON envelope with the known PDF hash and ordered pages', () => {
  const result = runCli(fixturePath);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.schemaVersion, '0.1.0');
  assert.deepEqual(parsed.document, {
    fileName: 'synthetic-textile-supplier.pdf',
    mediaType: 'application/pdf',
    sha256: fixtureHash,
    capDocumentId: null
  });
  assert.equal(parsed.text.status, 'ok');
  assert.deepEqual(parsed.text.pages.map(({ page }) => page), [1, 2]);
  assert.deepEqual(parsed.fieldExtraction, { status: 'not_run', fields: [] });
});

test('CLI reports no_text and retains the page for a PDF with no text layer', () => {
  const result = runCli('fixtures/no-text.pdf');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  const parsed = JSON.parse(result.stdout);
  assert.deepEqual(parsed.text, {
    status: 'no_text',
    method: 'pdf_text_layer',
    pages: [{ page: 1, text: '' }]
  });
  assert.deepEqual(parsed.fieldExtraction, { status: 'not_run', fields: [] });
});

test('CLI rejects a missing file', () => {
  const result = runCli('fixtures/missing.pdf');
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /File not found: missing\.pdf/);
});

test('CLI rejects invalid PDF bytes', () => {
  const result = runCli('fixtures/expected-text.json');
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Could not extract PDF text/);
});

test('CLI reports usage when the file argument is omitted', () => {
  const result = runCli();
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Usage:/);
});
