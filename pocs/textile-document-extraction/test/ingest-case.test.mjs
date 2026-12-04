import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ingestCase } from '../src/ingest-case.mjs';
import { resolveJsonPointer } from '../src/json-pointer.mjs';

const root = new URL('../', import.meta.url);
const samples = new URL('fixtures/team-samples/Sample_Cases/', root);
const uploadPath = (number) => fileURLToPath(new URL(`Case_${number}/Uploaded_Documents/`, samples));

async function temporaryDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), 'textile-ingest-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

for (const number of ['01', '02', '03', '04', '05', '06']) {
  test(`ingests Case ${number} with original hashes and independent source boundaries`, async () => {
    const result = await ingestCase(uploadPath(number));
    const expected = JSON.parse(await readFile(new URL(`Case_${number}/Expected_Results/Expected_Extraction.json`, samples), 'utf8'));
    assert.equal(result.kind, 'document_ingestion');
    assert.equal(result.ingestion_version, '1.0.0');
    assert.equal(Object.hasOwn(result, 'observations'), false);
    assert.equal(result.documents.length, number === '04' ? 5 : 6);
    assert.deepEqual(result.documents.map(({ filename }) => filename), expected.documents.map(({ filename }) => filename));
    assert.deepEqual(result.missing_roles, number === '04' ? ['laboratory_report'] : []);

    for (const [index, document] of result.documents.entries()) {
      const source = expected.documents[index];
      for (const key of ['sha256', 'media_type', 'role', 'modality', 'pages']) {
        assert.equal(document[key], source[key], `${document.filename} ${key}`);
      }
      if (number === '06' && document.role === 'quality_certificate') {
        assert.equal(document.status, 'ocr_required');
        assert.equal(document.id_origin, 'generated');
        assert.match(document.document_id, /^generated:/);
        assert.equal(document.source_id, null);
        assert.deepEqual(document.content, [{ page: 1, text: '' }]);
        continue;
      }
      assert.equal(document.status, 'ok');
      assert.equal(document.id_origin, 'source');
      assert.equal(document.document_id, source.document_id);
      if (document.media_type === 'application/pdf') {
        assert.deepEqual(document.content.map(({ page }) => page), Array.from({ length: source.pages }, (_, page) => page + 1));
        assert.ok(document.content[document.source_id.page - 1].text.includes(document.source_id.quote));
        for (const observation of expected.observations.filter((item) => item.source.document_id === source.document_id)) {
          assert.ok(document.content[observation.source.page - 1].text.includes(observation.source.quote));
        }
      } else {
        assert.equal(resolveJsonPointer(document.content, document.source_id.locator), document.document_id);
        assert.equal(
          resolveJsonPointer(document.content, '/components/0/homogeneous_material_id'),
          document.content.components[0].homogeneous_material_id
        );
        assert.deepEqual(document.content, JSON.parse(await readFile(join(uploadPath(number), document.filename), 'utf8')));
      }
    }
  });
}

test('handles invalid files per document, detects content roles, and ignores nested files', async (t) => {
  const directory = await temporaryDirectory(t);
  await writeFile(join(directory, 'z.json'), '{broken');
  await writeFile(join(directory, 'c.pdf'), 'invalid PDF');
  await writeFile(join(directory, 'b.json'), '{"document_id":"supplier-record","components":[]}');
  await copyFile(join(uploadPath('01'), '01_product_specification.pdf'), join(directory, 'A.PDF'));
  await writeFile(join(directory, 'readme.txt'), 'ignored');
  const expected = join(directory, 'Expected_Results');
  await mkdir(expected);
  await writeFile(join(expected, 'Expected_Extraction.json'), '{}');

  const result = await ingestCase(directory);
  assert.deepEqual(result, await ingestCase(directory));
  assert.deepEqual(result.documents.map(({ filename }) => filename), ['A.PDF', 'b.json', 'c.pdf', 'z.json']);
  const [spec, json, pdfError, jsonError] = result.documents;
  assert.equal(spec.role, 'product_specification');
  assert.equal(spec.document_id, 'DEMO-SPEC-001');
  assert.equal(json.role, 'bom_delivery');
  assert.equal(json.document_id, 'supplier-record');
  assert.equal(pdfError.status, 'pdf_error');
  assert.equal(jsonError.status, 'invalid_json');
  for (const document of [pdfError, jsonError]) {
    assert.match(document.sha256, /^[0-9a-f]{64}$/);
    assert.equal(document.content, null);
    assert.equal(document.id_origin, 'generated');
  }
  await assert.rejects(ingestCase(expected), /Expected_Results is excluded/);
});

test('duplicate source IDs remain evidence and receive distinct stable generated IDs', async (t) => {
  const directory = await temporaryDirectory(t);
  for (const name of ['one.json', 'two.json']) {
    await writeFile(join(directory, name), '{"document_id":"shared","components":[]}');
  }
  const { documents } = await ingestCase(directory);
  assert.equal(new Set(documents.map(({ document_id }) => document_id)).size, 2);
  for (const document of documents) {
    assert.equal(document.source_id.value, 'shared');
    assert.equal(document.id_origin, 'generated');
    assert.equal(document.sha256, documents[0].sha256);
  }
});

test('JSON Pointer resolution handles escaping, root, null, and missing members', () => {
  const data = JSON.parse('{"a/b":{"~key":[null]},"__proto__":"own value"}');
  assert.equal(resolveJsonPointer(data, ''), data);
  assert.equal(resolveJsonPointer(data, '/a~1b/~0key/0'), null);
  assert.equal(resolveJsonPointer(data, '/__proto__'), 'own value');
  for (const pointer of ['a/b', '/a~2b', '/a~1b/~0key/00', '/a~1b/~0key/-', '/toString']) {
    assert.equal(resolveJsonPointer(data, pointer), undefined);
  }
});

test('case CLI emits the intermediate JSON and rejects a missing upload directory', async () => {
  const stdout = execFileSync(process.execPath, ['src/cli.mjs', '--case', uploadPath('01')], {
    cwd: root,
    encoding: 'utf8'
  });
  assert.deepEqual(JSON.parse(stdout), await ingestCase(uploadPath('01')));

  const invalid = spawnSync(process.execPath, ['src/cli.mjs', '--case', join(uploadPath('01'), 'absent')], {
    cwd: root,
    encoding: 'utf8'
  });
  if (invalid.error) throw invalid.error;
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, '');
  assert.match(invalid.stderr, /Could not ingest case/);
});
