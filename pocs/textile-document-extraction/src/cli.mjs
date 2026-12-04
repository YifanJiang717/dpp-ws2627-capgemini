import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { extractPdfText } from './extract-pdf-text.mjs';
import { extractStructured } from './extract-structured.mjs';
import { mockExtractionProvider } from './mock-extraction-provider.mjs';
import { ingestCase } from './ingest-case.mjs';
import { extractCanonical } from './extract-canonical.mjs';
import { ruleBasedCanonicalProvider } from './rule-based-canonical-provider.mjs';

async function main(args) {
  const [mode, directory, dateFlag, evaluationAsOf] = args;
  const rawCase = mode === '--case' && args.length === 2;
  const structuredCase = mode === '--case-structured' &&
    (args.length === 2 || (args.length === 4 && dateFlag === '--as-of' && evaluationAsOf));
  if ((rawCase || structuredCase) && directory && !directory.startsWith('--')) {
    try {
      const collection = await ingestCase(directory);
      const path = resolve(directory);
      const caseId = basename(path).toLowerCase() === 'uploaded_documents'
        ? basename(dirname(path))
        : basename(path);
      const result = structuredCase
        ? await extractCanonical(collection, ruleBasedCanonicalProvider, { caseId, evaluationAsOf })
        : collection;
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      const action = structuredCase ? 'extract structured case' : 'ingest case';
      console.error(`Could not ${action}: ${error.message}`);
      process.exitCode = 1;
    }
    return;
  }

  const paths = args.filter((arg) => arg !== '--structured');
  const structured = args.includes('--structured');
  if (paths.length !== 1 || args.length !== paths.length + Number(structured) || paths[0].startsWith('--')) {
    console.error('Usage: node src/cli.mjs [--structured] <local-pdf-path>');
    console.error('       node src/cli.mjs --case <uploaded-documents-directory>');
    console.error('       node src/cli.mjs --case-structured <uploaded-documents-directory> [--as-of YYYY-MM-DD]');
    process.exitCode = 2;
    return;
  }

  const [filePath] = paths;
  const fileName = basename(filePath);
  let bytes;
  try {
    bytes = await readFile(filePath);
  } catch (error) {
    const message = error.code === 'ENOENT' ? 'File not found' : 'Could not read file';
    console.error(`${message}: ${fileName}`);
    process.exitCode = 1;
    return;
  }

  const sha256 = createHash('sha256').update(bytes).digest('hex');
  let text;
  try {
    text = await extractPdfText(bytes);
  } catch (error) {
    console.error(`Could not extract PDF text from ${fileName}: ${error.message}`);
    process.exitCode = 1;
    return;
  }

  let fieldExtraction = { status: 'not_run', fields: [] };
  if (structured && text.status === 'ok') {
    try {
      const { fields } = await extractStructured(text, mockExtractionProvider);
      fieldExtraction = { status: 'completed', fields };
    } catch (error) {
      console.error(`Could not extract structured fields from ${fileName}: ${error.message}`);
      process.exitCode = 1;
      return;
    }
  }

  const result = {
    schemaVersion: '0.1.0',
    document: {
      fileName,
      mediaType: 'application/pdf',
      sha256,
      capDocumentId: null
    },
    text,
    fieldExtraction
  };
  console.log(JSON.stringify(result, null, 2));
}

await main(process.argv.slice(2));
