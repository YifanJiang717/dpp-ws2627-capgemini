import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { extractPdfText } from '../src/extract-pdf-text.mjs';
import { extractStructured } from '../src/extract-structured.mjs';
import { mockExtractionProvider } from '../src/mock-extraction-provider.mjs';

const root = new URL('../', import.meta.url);
const fixture = 'fixtures/synthetic-textile-supplier.pdf';
const expected = JSON.parse(await readFile(new URL('fixtures/expected-structured-extraction.json', root), 'utf8'));
const pdfText = await extractPdfText(await readFile(new URL(fixture, root)));

function documentText(...pages) {
  return {
    status: 'ok',
    method: 'pdf_text_layer',
    pages: pages.map((text, index) => ({ page: index + 1, text }))
  };
}

test('structured CLI extracts the expected fields and evidence from the PDF', () => {
  const result = runStructuredCli(fixture);
  assert.deepEqual(result.text, pdfText);
  assert.deepEqual(result.fieldExtraction, { status: 'completed', fields: expected.fields });
  assert.equal(result.schemaVersion, expected.schemaVersion);
});

function runStructuredCli(path) {
  return JSON.parse(execFileSync(process.execPath, ['src/cli.mjs', '--structured', path], {
    cwd: root,
    encoding: 'utf8'
  }));
}

test('changed PDF text controls values, scopes, units, and carbon footprint evidence', async () => {
  const text = documentText(
    pdfText.pages[0].text
      .replace('Product name Alpine Loop Jersey', 'Product name Slate Twill')
      .replace('Country of origin Portugal', 'Country of origin (lining): Spain')
      .replace('180 g/m²', '0,215 kg/m²')
      .replace('30% by total fabric mass', '42.5% by dry fibre mass'),
    pdfText.pages[1].text
      .replace('12 November 2026', '2025-02-28')
      .replace('30 °C', '40 °C') + '\nCarbon footprint (batch): 2.4 kg CO₂e per kg fabric'
  );
  const { fields } = await extractStructured(text, mockExtractionProvider);
  assert.equal(fields.productName.value, 'Slate Twill');
  assert.deepEqual(fields.countryOfOrigin.value, { country: 'Spain', scope: 'lining' });
  assert.deepEqual(fields.fabricMassPerArea.value, { amount: 0.215, unit: 'kg/m²', scope: 'Slate Twill fabric' });
  assert.deepEqual(fields.recycledContent.value, {
    amount: 42.5, unit: '%', basis: 'dry fibre mass', scope: 'Slate Twill fabric'
  });
  assert.equal(fields.productionDate.value, '2025-02-28');
  assert.match(fields.careInstructions.value, /40 °C/);
  assert.deepEqual(fields.carbonFootprint, {
    status: 'extracted',
    value: { amount: 2.4, unit: 'kg CO₂e', basis: 'per kg fabric', scope: 'batch' },
    evidence: [{
      page: 2,
      quote: 'Carbon footprint (batch): 2.4 kg CO₂e per kg fabric',
      sourceLabel: 'Carbon footprint'
    }]
  });
});

test('absent labels are missing and incomplete declarations retain ambiguous evidence', async () => {
  const text = documentText('Product name Jersey\nFabric mass per area 180\nProduction date 31 February 2026');
  const { fields } = await extractStructured(text, mockExtractionProvider);
  assert.equal(Object.keys(fields).length, 13);
  assert.equal(Object.values(fields).filter(({ status }) => status === 'missing').length, 10);
  assert.deepEqual(fields.batchNumber, { status: 'missing', value: null, evidence: [] });
  for (const [field, quote] of [
    ['fabricMassPerArea', 'Fabric mass per area 180'],
    ['productionDate', 'Production date 31 February 2026']
  ]) {
    assert.equal(fields[field].status, 'ambiguous');
    assert.equal(fields[field].value, null);
    assert.equal(fields[field].evidence[0].quote, quote);
  }
});

test('conflicts across pages retain both declarations and repeated values agree', async () => {
  const text = documentText(
    'Product name Jersey\nColour Blue\nFibre composition (shell): 100% cotton',
    'Product name: Jersey\nColour Green\nFibre composition (lining): 100% cotton'
  );
  const { fields } = await extractStructured(text, mockExtractionProvider);
  assert.deepEqual(fields.colour, {
    status: 'ambiguous',
    value: null,
    evidence: [
      { page: 1, quote: 'Colour Blue', sourceLabel: 'Colour' },
      { page: 2, quote: 'Colour Green', sourceLabel: 'Colour' }
    ]
  });
  assert.equal(fields.fibreComposition.status, 'ambiguous');
  assert.equal(fields.fibreComposition.evidence.length, 2);
  assert.equal(fields.productName.status, 'extracted');
  assert.equal(fields.productName.evidence.length, 2);
});

test('the provider interface awaits results and rejects evidence absent from the source', async () => {
  const provider = {
    async extract(text) {
      assert.equal(text, pdfText);
      const result = structuredClone(expected);
      result.fields.colour.evidence[0].quote = 'Colour Purple';
      return result;
    }
  };
  await assert.rejects(extractStructured(pdfText, provider), /Quote is absent/);
});

test('structured CLI skips extraction for a PDF without text', () => {
  const result = runStructuredCli('fixtures/no-text.pdf');
  assert.equal(result.text.status, 'no_text');
  assert.deepEqual(result.fieldExtraction, { status: 'not_run', fields: [] });
});
