import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { extractPdfText } from './extract-pdf-text.mjs';

async function main(args) {
  if (args.length !== 1) {
    console.error('Usage: node src/cli.mjs <local-pdf-path>');
    process.exitCode = 2;
    return;
  }

  const [filePath] = args;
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

  const result = {
    schemaVersion: '0.1.0',
    document: {
      fileName,
      mediaType: 'application/pdf',
      sha256,
      capDocumentId: null
    },
    text,
    fieldExtraction: { status: 'not_run', fields: [] }
  };
  console.log(JSON.stringify(result, null, 2));
}

await main(process.argv.slice(2));
