import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { extractPdfText } from './extract-pdf-text.mjs';
import { extractStructured } from './extract-structured.mjs';
import { mockExtractionProvider } from './mock-extraction-provider.mjs';

async function main(args) {
  const paths = args.filter((arg) => arg !== '--structured');
  const structured = args.includes('--structured');
  if (paths.length !== 1 || args.length !== paths.length + Number(structured) || paths[0].startsWith('--')) {
    console.error('Usage: node src/cli.mjs [--structured] <local-pdf-path>');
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
