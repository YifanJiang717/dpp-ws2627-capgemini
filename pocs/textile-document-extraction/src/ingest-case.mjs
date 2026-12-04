import { createHash } from 'node:crypto';
import { readdir, readFile, realpath } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { extractPdfText } from './extract-pdf-text.mjs';

const pdfRoles = [
  { role: 'product_specification', filename: 'product_specification', title: /^Product specification$/im, idLabel: 'Document reference' },
  { role: 'supplier_declaration', filename: 'supplier_material_declaration', title: /^Material declaration and supply(?:\s+trace)?$/im, idLabel: 'Declaration ID' },
  { role: 'quality_certificate', filename: 'material_quality_certificate', title: /^Material quality certificate$/im, idLabel: 'Certificate number' },
  { role: 'laboratory_report', filename: 'laboratory_test_report', title: /^Laboratory test report$/im, idLabel: 'Report number' },
  { role: 'label_artwork', filename: 'label_artwork_and_component_list', title: /^Label artwork and component list$/im, idLabel: 'Artwork reference' }
];
const expectedRoles = [...pdfRoles.map(({ role }) => role), 'bom_delivery'];
const mediaTypes = new Map([
  ['.pdf', 'application/pdf'],
  ['.json', 'application/json']
]);

function getPdfId(pages, idLabel) {
  if (!idLabel) return null;
  const pattern = new RegExp(`^[ \\t]*${idLabel}(?:[ \\t]*:[ \\t]*|[ \\t]+)(\\S[^\\r\\n]*)$`, 'gim');
  const references = [];
  for (const { page, text } of pages) {
    for (const match of text.matchAll(pattern)) {
      references.push({ value: match[1].trim(), page, locator: null, quote: match[0] });
    }
  }
  return new Set(references.map(({ value }) => value)).size === 1 ? references[0] : null;
}

async function ingestDocument(directory, filename) {
  const extension = extname(filename).toLowerCase();
  const mediaType = mediaTypes.get(extension);
  const stem = filename.slice(0, -extension.length).toLowerCase().replace(/^\d+[_-]/, '');
  const filenameRole = pdfRoles.find((entry) => entry.filename === stem);
  const isJson = mediaType === 'application/json';
  const record = {
    filename,
    media_type: mediaType,
    role: isJson ? (stem === 'bom_and_delivery' ? 'bom_delivery' : null) : filenameRole?.role ?? null,
    modality: isJson ? 'structured' : null,
    sha256: null,
    pages: null,
    content: null,
    status: 'ok',
    message: null,
    source_id: null
  };
  let bytes;
  try {
    bytes = await readFile(join(directory, filename));
  } catch (error) {
    return { ...record, status: 'read_error', message: `Could not read document (${error.code ?? 'unknown error'}).` };
  }
  record.sha256 = createHash('sha256').update(bytes).digest('hex');
  if (isJson) {
    try {
      record.content = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      return { ...record, status: 'invalid_json', message: 'Document does not contain valid UTF-8 JSON.' };
    }
    const { document_id: id, components, garment_batch: batch, material_ref: material } = record.content ?? {};
    if (Array.isArray(components) || (typeof batch === 'string' && typeof material === 'string')) {
      record.role = 'bom_delivery';
    }
    if (typeof id === 'string' && id.trim()) {
      record.source_id = { value: id, page: null, locator: '/document_id', quote: null };
    }
    return record;
  }

  let text;
  try {
    text = await extractPdfText(bytes);
  } catch {
    return { ...record, status: 'pdf_error', message: 'PDF text extraction failed. The file may be invalid or unreadable by the parser.' };
  }
  record.pages = text.pages.length;
  record.content = text.pages;
  if (text.status === 'no_text') {
    return {
      ...record,
      modality: 'scanned_image',
      status: 'ocr_required',
      message: 'No selectable text was found. OCR is required for image text.'
    };
  }
  const titleRoles = pdfRoles.filter(({ title }) => title.test(text.pages[0].text));
  const identifiedRole = titleRoles.length === 1 ? titleRoles[0] : filenameRole;
  record.role = identifiedRole?.role ?? null;
  record.modality = 'digital_text';
  record.source_id = getPdfId(text.pages, identifiedRole?.idLabel);
  return record;
}

function assignDocumentIds(documents) {
  const counts = new Map();
  for (const { source_id: source } of documents) {
    if (source) counts.set(source.value, (counts.get(source.value) ?? 0) + 1);
  }
  const reserved = new Set(counts.keys());
  return documents.map((document) => {
    const sourceId = document.source_id?.value;
    if (counts.get(sourceId) === 1) {
      return { document_id: sourceId, id_origin: 'source', ...document };
    }
    const baseId = `generated:${encodeURIComponent(document.filename)}:${document.sha256 ?? 'unreadable'}`;
    let id = baseId;
    for (let suffix = 2; reserved.has(id); suffix++) id = `${baseId}:${suffix}`;
    reserved.add(id);
    return { document_id: id, id_origin: 'generated', ...document };
  });
}

/** Ingest the direct PDF and JSON files in one upload directory. */
export async function ingestCase(directory) {
  const resolved = await realpath(directory);
  if ([directory.toString(), resolved].some((path) => /(?:^|[\\/])Expected_Results(?:[\\/]|$)/i.test(path))) {
    throw new Error('Expected_Results is excluded. Select the uploaded-document directory.');
  }
  const entries = await readdir(resolved, { withFileTypes: true });
  const filenames = entries
    .filter((entry) => entry.isFile() && mediaTypes.has(extname(entry.name).toLowerCase()))
    .map(({ name }) => name)
    .sort();
  const records = [];
  for (const filename of filenames) records.push(await ingestDocument(resolved, filename));
  const roles = new Set(records.map(({ role }) => role));
  return {
    kind: 'document_ingestion',
    ingestion_version: '1.0.0',
    missing_roles: expectedRoles.filter((role) => !roles.has(role)),
    documents: assignDocumentIds(records)
  };
}
