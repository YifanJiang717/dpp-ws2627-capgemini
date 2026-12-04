import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { extractCanonical } from '../src/extract-canonical.mjs';
import { ingestCase } from '../src/ingest-case.mjs';
import { ruleBasedCanonicalProvider } from '../src/rule-based-canonical-provider.mjs';
import { canonicalFieldPaths } from '../src/validate-canonical-extraction.mjs';

const root = new URL('../', import.meta.url);
const samples = new URL('fixtures/team-samples/Sample_Cases/', root);
const testOptions = { caseId: 'regression', evaluationAsOf: '2026-12-02' };
const cases = await Promise.all(['01', '02', '03', '04', '05', '06'].map(async (number) => {
  const directory = new URL('Case_' + number + '/', samples);
  const uploads = fileURLToPath(new URL('Uploaded_Documents/', directory));
  const expected = JSON.parse(await readFile(new URL('Expected_Results/Expected_Extraction.json', directory), 'utf8'));
  const result = await extractCanonical(await ingestCase(uploads), ruleBasedCanonicalProvider, {
    ...testOptions, caseId: 'case_' + number
  });
  return { number, expected, result, uploads };
}));

const observationKey = ({ field_path, scope, source }) =>
  [field_path, scope, source.document_id, source.filename, source.page, source.locator];

function compareObservations(expected, generated) {
  const missing = [...expected];
  const additional = [...generated];
  const incorrect = [];
  let matched = 0;
  for (const exact of [true, false]) {
    for (let index = missing.length - 1; index >= 0; index--) {
      const target = missing[index];
      const found = additional.findIndex((actual) =>
        isDeepStrictEqual(observationKey(actual), observationKey(target)) &&
        (!exact || (actual.value_state === target.value_state &&
          isDeepStrictEqual(actual.normalized_value, target.normalized_value))));
      if (found === -1) continue;
      const [actual] = additional.splice(found, 1);
      missing.splice(index, 1);
      if (exact) matched++;
      else incorrect.push({ expected: target, actual });
    }
  }
  return { matched, missing, incorrect, additional };
}

for (const { number, expected, result } of cases) {
  test('canonical case ' + number + ' matches expected source-linked observations with documented differences', (t) => {
    const report = compareObservations(expected.observations, result.observations);
    t.diagnostic(JSON.stringify({
      matched: report.matched,
      missing: report.missing.map(({ field_path }) => field_path),
      incorrect: report.incorrect.map(({ actual }) => actual.field_path),
      additional: report.additional.map(({ field_path }) => field_path)
    }));

    assert.deepEqual(result.context, expected.context);
    const expectedMetadata = expected.documents.map((document) => {
      const actual = result.documents.find(({ filename }) => filename === document.filename);
      if (number !== '06' || document.role !== 'quality_certificate') return document;
      assert.match(actual.document_id, /^generated:/);
      return { ...document, document_id: actual.document_id };
    });
    assert.deepEqual(result.documents, expectedMetadata);
    assert.deepEqual(result.observations.filter(({ review_state }) => review_state !== 'unreviewed'), []);

    const covered = new Set(result.observations.filter(({ value_state }) => value_state === 'present').map(({ field_path }) => field_path));
    assert.deepEqual(result.missing_fields, canonicalFieldPaths.filter((field) => !covered.has(field)));
    assert.deepEqual(report.missing.map(({ field_path }) => field_path).sort(), number === '06'
      ? canonicalFieldPaths.filter((field) => field.startsWith('certificate.')).sort()
      : []);
    assert.equal(report.incorrect.length, number === '06' ? 0 : 1);
    for (const { expected, actual } of report.incorrect) {
      assert.equal(actual.field_path, 'label.animal_origin_statement');
      assert.equal(expected.normalized_value, false);
      assert.equal(actual.normalized_value, null);
      assert.equal(actual.value_state, 'not_supplied');
    }
    assert.deepEqual(report.additional.map(({ field_path }) => field_path).sort(), [
      'batch.number', 'bom.complete', 'bom.has_non_textile_animal_part', 'material.reference',
      'product.finished_weight', 'product.model', 'variant.sku'
    ]);
    assert.equal(report.matched, expected.observations.length - report.missing.length - report.incorrect.length);
  });
}

const field = (result, path) => result.observations.filter(({ field_path }) => field_path === path);

test('all catalog fields are extracted somewhere, including the six case-specific outcomes', () => {
  const [complete, conflicting, measurement, incomplete, animal, scanned] = cases.map(({ result }) => result);
  const supported = new Set(cases.flatMap(({ result }) => result.observations
    .filter(({ value_state }) => value_state === 'present').map(({ field_path }) => field_path)));
  assert.deepEqual([...supported].sort(), [...canonicalFieldPaths].sort());
  const compositions = (result) => field(result, 'material.composition').map(({ normalized_value }) => normalized_value);
  assert.deepEqual(compositions(complete)[0], compositions(complete)[1]);
  assert.notDeepEqual(compositions(conflicting)[0], compositions(conflicting)[1]);
  assert.deepEqual(compositions(incomplete).map((parts) => parts.map(({ weight_pct }) => weight_pct)), [['95', '5'], ['95', '4']]);
  const [result] = field(measurement, 'lab.result');
  assert.equal(result.source.page, 2);
  assert.match(result.source.quote, /Expanded uncertainty \+\/- 0\.002 g\/kg/);
  assert.deepEqual(result.normalized_value, { qualifier: 'eq', value: '0.080', unit: 'g/kg', uncertainty: '0.002' });
  assert.equal(field(measurement, 'label.composition')[0].value_state, 'not_supplied');
  assert.equal(incomplete.observations.some(({ field_path }) => field_path.startsWith('lab.')), false);
  assert.equal(field(incomplete, 'product.care_instructions')[0].value_state, 'not_supplied');
  assert.equal(field(animal, 'label.pure_fibre_claim')[0].normalized_value, 'cotton');
  assert.ok(field(animal, 'bom.has_non_textile_animal_part').every(({ normalized_value }) => normalized_value));
  assert.equal(field(animal, 'label.animal_origin_statement')[0].value_state, 'not_supplied');
  const certificate = scanned.documents.find(({ role }) => role === 'quality_certificate');
  assert.equal(certificate.modality, 'scanned_image');
  assert.equal(scanned.observations.some(({ source }) => source.document_id === certificate.document_id), false);
  assert.deepEqual(field(scanned, 'lab.result')[0].normalized_value, { qualifier: 'lt', value: '10', unit: 'mg/kg', uncertainty: null });
});

async function temporaryDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), 'canonical-provider-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('mutating uploaded JSON changes values and hashes without preferring the PDF or JSON claim', async (t) => {
  const directory = await temporaryDirectory(t);
  const [{ uploads }] = cases;
  for (const filename of ['01_product_specification.pdf', '06_bom_and_delivery.json']) {
    await copyFile(join(uploads, filename), join(directory, filename));
  }
  const extract = async () => extractCanonical(await ingestCase(directory), ruleBasedCanonicalProvider, testOptions);
  const before = await extract();
  const jsonPath = join(directory, '06_bom_and_delivery.json');
  const json = JSON.parse(await readFile(jsonPath, 'utf8'));
  json.finished_garment_mass.value = '219';
  json.sku = 'NEW-VARIANT';
  json.components[0].homogeneous_material_id = 'CHANGED-FABRIC';
  await writeFile(jsonPath, JSON.stringify(json));
  const after = await extract();
  assert.deepEqual(field(after, 'product.finished_weight').map((item) => item.normalized_value.value), ['200', '219']);
  assert.deepEqual(field(after, 'variant.sku').map((item) => item.normalized_value), [before.context.declared_target.sku, 'NEW-VARIANT']);
  assert.equal(after.context.declared_target.sku, null);
  assert.equal(field(after, 'material.homogeneous_material_id')[0].source.locator, '/components/0/homogeneous_material_id');
  assert.equal(after.context.declared_target.homogeneous_material_id, 'CHANGED-FABRIC');
  assert.notEqual(after.documents[1].sha256, before.documents[1].sha256);
  assert.equal(after.documents[0].sha256, before.documents[0].sha256);
  assert.deepEqual(after, await extract());
});

function pdfWithLines(lines) {
  const stream = ['BT /F1 11 Tf 60 730 Td 14 TL', ...lines.map((line) => '(' + line + ') Tj T*'), 'ET'].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + Buffer.byteLength(stream) + ' >>\nstream\n' + stream + '\nendstream'
  ];
  let file = '%PDF-1.4\n';
  const offsets = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(file));
    file += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  const xref = Buffer.byteLength(file);
  file += 'xref\n0 6\n0000000000 65535 f \n' + offsets.map((offset) => String(offset).padStart(10, '0') + ' 00000 n \n').join('');
  return file + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
}

test('mutating uploaded PDF text changes evidence and distinguishes a negative claim from silence', async (t) => {
  const directory = await temporaryDirectory(t);
  const path = join(directory, 'label.pdf');
  const extract = async (composition, ...statements) => {
    await writeFile(path, pdfWithLines([
      'Label artwork and component list', 'Artwork reference ART-TEST',
      'Label text - complete proof Textile component: ' + composition, ...statements, 'BOM scope Complete component list'
    ]));
    return extractCanonical(await ingestCase(directory), ruleBasedCanonicalProvider, testOptions);
  };
  const silent = await extract('100% Cotton');
  const negative = await extract('95% Cotton, 4% Elastane', 'Does not contain non-textile parts of animal origin');
  assert.equal(field(silent, 'label.animal_origin_statement')[0].value_state, 'not_supplied');
  assert.equal(field(negative, 'label.animal_origin_statement')[0].normalized_value, false);
  const [composition] = field(negative, 'label.composition');
  assert.deepEqual(composition.normalized_value.map(({ weight_pct }) => weight_pct), ['95', '4']);
  assert.equal(composition.source.quote, 'Textile component: 95% Cotton, 4% Elastane');
  assert.notEqual(negative.documents[0].sha256, silent.documents[0].sha256);
});

test('canonical runner awaits a provider and rejects fabricated PDF quotes', async () => {
  const collection = await ingestCase(cases[0].uploads);
  const fakeProvider = {
    async extract(input) {
      const [first] = ruleBasedCanonicalProvider.extract(input);
      return [{ ...first, source: { ...first.source, quote: 'fabricated' } }];
    }
  };
  await assert.rejects(extractCanonical(collection, fakeProvider, testOptions), /PDF quote is absent/);
});

test('case structured CLI emits canonical JSON and accepts a reproducible evaluation date', () => {
  const stdout = execFileSync(process.execPath, [
    'src/cli.mjs', '--case-structured', cases[0].uploads, '--as-of', '2026-12-02'
  ], { cwd: root, encoding: 'utf8' });
  const result = JSON.parse(stdout);
  assert.equal(result.case_id, 'Case_01');
  assert.equal(result.evaluation_as_of, '2026-12-02');
  assert.deepEqual(result.documents, cases[0].result.documents);
  assert.deepEqual(result.observations.map(observationKey), cases[0].result.observations.map(observationKey));
});
