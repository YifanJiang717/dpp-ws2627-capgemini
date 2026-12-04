import { resolveJsonPointer } from './json-pointer.mjs';

const evidenceKinds = {
  product_specification: 'manufacturer_declaration',
  supplier_declaration: 'supplier_declaration',
  quality_certificate: 'certificate_claim',
  laboratory_report: 'reported_test_result',
  label_artwork: 'manufacturer_declaration',
  bom_delivery: 'structured_supplier_record'
};
const missing = /^(?:not supplied|not provided|not declared|not stated|unavailable|n\/a|[-–—])$/i;
const decimal = '-?(?:0|[1-9][0-9]*)(?:[.,][0-9]+)?';
const normalizeDecimal = (value) => value.replace(',', '.');
const identity = (value) => value;
const code = (value) => value.trim().toLowerCase().replace(/[\s-]+/g, '_');

function rows(pages, label, wrapped = false) {
  const words = label.replace(/[.*+?^\$\{\}()|[\]\\]/g, '\\$&').replaceAll(' ', '[ \\t\\n]+');
  const separator = wrapped ? '(?:[ \\t]*:\\s*|[ \\t]+|\\n)' : '(?:[ \\t]*:[ \\t]*|[ \\t]+)';
  const pattern = new RegExp('^[ \\t]*' + words + separator + '([^\\n]+)$', 'gim');
  return pages.flatMap(({ page, text }) => Array.from(text.matchAll(pattern), (match) => ({
    raw: match[1].trim(), page, quote: match[0], offset: match.index
  })).filter(({ raw }) => raw));
}

function uniqueValue(entries) {
  const values = new Set(entries.map(({ raw }) => raw).filter((raw) => !missing.test(raw)));
  return values.size === 1 ? [...values][0] : null;
}

function observationWriter(document, observations) {
  return (field, level, reference, entry, value) => {
    if (value === undefined) return;
    observations.push({
      field_path: field,
      value_state: value === null ? 'not_supplied' : 'present',
      normalized_value: value,
      raw_value: entry.raw,
      scope: { level, reference },
      evidence_kind: evidenceKinds[document.role],
      source: {
        document_id: document.document_id,
        filename: document.filename,
        page: entry.page ?? null,
        locator: entry.locator ?? null,
        quote: entry.quote
      }
    });
  };
}

function mapping(pages, emit, references, mappings) {
  for (const [label, field, scope, normalize = identity, wrapped = false] of mappings) {
    for (const entry of rows(pages, label, wrapped)) {
      emit(field, scope, references[scope], entry, missing.test(entry.raw) ? null : normalize(entry.raw));
    }
  }
}

function country(value) {
  return /\(([A-Z]{2})\)$/.exec(value)?.[1] ?? value;
}

function date(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : undefined;
}

function mass(value) {
  const match = new RegExp('^(' + decimal + ')\\s+(\\S+)(?:\\s+per\\s+.+)?$', 'i').exec(value);
  return match ? { value: normalizeDecimal(match[1]), unit: match[2] } : undefined;
}

function composition(value) {
  const parts = value.split(/,\s+(?=\d)/);
  const fibres = parts.map((part) => {
    const match = new RegExp('^\\s*(' + decimal + ')\\s*%\\s+([\\p{L}][\\p{L} -]*)\\s*$', 'u').exec(part);
    return match && { fibre_code: code(match[2]), weight_pct: normalizeDecimal(match[1]) };
  });
  return fibres.every(Boolean) ? fibres : undefined;
}

function product(pages, emit) {
  const refs = {
    product: uniqueValue(rows(pages, 'Product model')),
    variant: uniqueValue(rows(pages, 'SKU')),
    batch: uniqueValue(rows(pages, 'Garment batch')),
    material: uniqueValue(rows(pages, 'Main fabric reference'))
  };
  mapping(pages, emit, refs, [
    ['Product model', 'product.model', 'product'],
    ['Product name', 'product.name', 'product'],
    ['Manufacturer / brand', 'product.brand', 'product'],
    ['Manufacturer / brand', 'manufacturer.name', 'product'],
    ['SKU', 'variant.sku', 'variant'],
    ['Colour / size', 'variant.color', 'variant', (raw) => /^(.+?)\s+\/\s+.+$/.exec(raw)?.[1]],
    ['Colour / size', 'variant.size', 'variant', (raw) => /^.+?\s+\/\s+(.+)$/.exec(raw)?.[1]],
    ['Target market', 'product.market', 'product', country],
    ['Use category', 'product.category', 'product', (raw) => /\badult consumer apparel\b/i.test(raw) ? 'adult_consumer_apparel' : raw],
    ['Garment batch', 'batch.number', 'batch'],
    ['Production date', 'batch.production_date', 'batch', date],
    ['Garment production origin', 'batch.garment_origin', 'batch', country],
    ['Finished garment mass', 'product.finished_weight', 'product', mass],
    ['Main fabric reference', 'material.reference', 'material'],
    ['Textile fibre composition', 'material.composition', 'material', composition],
    ['Care instructions', 'product.care_instructions', 'product']
  ]);
  const fibres = new Set(rows(pages, 'Textile fibre composition').flatMap(({ raw }) => composition(raw) ?? [])
    .map(({ fibre_code }) => fibre_code));
  for (const { page, text } of pages) {
    const pattern = /(?<=^|[.!?]\s|\n)([A-Za-z][A-Za-z -]*), where listed, is intentionally added[^.\n]*\./gim;
    for (const [quote, fibre] of text.matchAll(pattern)) {
      if (fibres.has(code(fibre))) emit('material.intentional_blend', 'material', refs.material, { raw: quote, page, quote }, true);
    }
  }
}

function supplier(pages, emit) {
  const refs = { material: uniqueValue(rows(pages, 'Fabric article / material reference', true)) };
  mapping(pages, emit, refs, [
    ['Supplier', 'supplier.name', 'material', (raw) => /^(?:material lot|claim)\b/i.test(raw) ? undefined : raw],
    ['Material family', 'material.family', 'material'],
    ['Fabric article / material reference', 'material.reference', 'material', identity, true],
    ['Supplier material lot', 'material.lot', 'material'],
    ['Delivered for garment batch', 'supply.garment_batch', 'material', identity, true],
    ['Fibre composition', 'material.composition', 'material', composition],
    ['Fabric consumption', 'material.consumption', 'material', mass],
    ['Material production origin', 'material.origin', 'material', country],
    ['Recycled content', 'material.recycled_content_pct', 'material',
      (raw) => new RegExp('^(' + decimal + ')\\s*%').exec(raw)?.[1]?.replace(',', '.')]
  ]);
}

function certificate(pages, emit) {
  const refs = { certificate: uniqueValue(rows(pages, 'Certificate number')) };
  mapping(pages, emit, refs, [
    ['Certificate number', 'certificate.number', 'certificate'],
    ['Material family covered', 'certificate.family', 'certificate'],
    ['Covered fabric article', 'certificate.material_ref', 'certificate'],
    ['Issuing office', 'certificate.issuer', 'certificate'],
    ['Issue date', 'certificate.issue_date', 'certificate', date],
    ['Valid from', 'certificate.valid_from', 'certificate', date],
    ['Valid until', 'certificate.valid_until', 'certificate', date]
  ]);
}

function laboratory(pages, emit) {
  const scope = 'laboratory_sample';
  const reference = uniqueValue(rows(pages, 'Sample / homogeneous material', true));
  mapping(pages, emit, { [scope]: reference }, [
    ['Laboratory', 'lab.issuer', scope, (raw) => /^test report$/i.test(raw) ? undefined : raw],
    ['Material reference', 'lab.material_ref', scope],
    ['Tested material lot', 'lab.material_lot', scope],
    ['Applicable garment batch', 'lab.garment_batch', scope],
    ['Sample / homogeneous material', 'lab.homogeneous_material_id', scope, identity, true],
    ['Report issued', 'lab.issue_date', scope, date],
    ['Test item', 'lab.analyte', scope, (raw) => code(raw.replace(/\s+\(CAS [^)]*\)$/i, ''))],
    ['Reference method', 'lab.method', scope, (raw) => raw.split(' - ')[0]],
    ['LOQ', 'lab.loq', scope, mass],
    ['Mass basis', 'lab.basis', scope, (raw) => /identified homogeneous main fabric/i.test(raw) ? 'homogeneous_main_fabric' : raw]
  ]);
  for (const page of pages) {
    const results = rows([page], 'Result').filter(({ raw }) => !/^qualifier\b/i.test(raw));
    const boundaries = [...results, ...rows([page], 'Test item')].map(({ offset }) => offset).sort((a, b) => a - b);
    for (const entry of results) {
      if (missing.test(entry.raw)) {
        emit('lab.result', scope, reference, entry, null);
        continue;
      }
      const measurement = new RegExp('^(' + decimal + ')\\s+(\\S+)$').exec(entry.raw);
      const limit = new RegExp('^(?:Not detected\\s*\\()?<\\s*(' + decimal + ')\\s+([^\\s)]+)\\)?$', 'i').exec(entry.raw);
      if (!measurement && !limit) continue;
      const [, value, unit] = limit ?? measurement;
      const block = page.text.slice(entry.offset, boundaries.find((offset) => offset > entry.offset));
      const uncertainty = rows([{ ...page, text: block }], 'Expanded uncertainty');
      const stated = uncertainty.length === 1
        ? new RegExp('^(?:\\+/-|±)\\s*(' + decimal + ')\\s+(\\S+?)(?:;|$)').exec(uncertainty[0].raw)
        : null;
      const quote = uncertainty.length === 1
        ? block.slice(0, uncertainty[0].offset + uncertainty[0].quote.length)
        : entry.quote;
      emit('lab.result', scope, reference, { ...entry, quote }, {
        qualifier: limit ? 'lt' : 'eq',
        value: normalizeDecimal(value),
        unit,
        uncertainty: stated?.[2] === unit ? normalizeDecimal(stated[1]) : null
      });
    }
  }
}

function completeness(raw) {
  if (/^(?:complete|full) component list\b/i.test(raw)) return true;
  if (/^(?:incomplete|partial|not a complete) component list\b/i.test(raw)) return false;
  return undefined;
}

function artwork(pages, emit) {
  const product = uniqueValue(rows(pages, 'Product / batch'))?.split(/\s+\/\s+/)[0] ?? null;
  const label = uniqueValue(rows(pages, 'Artwork reference'));
  mapping(pages, emit, { product }, [
    ['BOM scope', 'bom.complete', 'product', completeness],
    ['Non-textile component', 'bom.has_non_textile_animal_part', 'product', (raw) => {
      if (/^no non-textile animal-origin parts\b/i.test(raw)) return false;
      if (/\banimal[ -]origin\b/i.test(raw)) return true;
      return undefined;
    }]
  ]);
  for (const { page, text } of pages) {
    const proofPattern = /^Label text - complete proof[ \t]+([\s\S]+?)(?=^(?:BOM scope|Main textile component|Non-textile component|Artwork issued)\b|(?![\s\S]))/gim;
    for (const match of text.matchAll(proofPattern)) {
      const raw = match[1].trim();
      const proof = { page, raw, quote: match[0].trimEnd() };
      emit('label.text', 'label', label, proof, raw);
      const lines = raw.split('\n');
      const declarations = lines.map((line) => /^(?:Textile component|Composition):\s*(.+)$/i.exec(line)).filter(Boolean);
      if (!declarations.length) {
        emit('label.composition', 'label', label, proof, null);
        emit('label.pure_fibre_claim', 'label', label, proof, null);
      }
      for (const [quote, raw] of declarations) {
        const entry = { page, raw, quote };
        const fibres = composition(raw);
        emit('label.composition', 'label', label, entry, missing.test(raw) ? null : fibres);
        if (fibres || missing.test(raw)) {
          const pure = fibres?.length === 1 && Number(fibres[0].weight_pct) === 100;
          emit('label.pure_fibre_claim', 'label', label, entry, pure ? fibres[0].fibre_code : null);
        }
      }
      const statements = lines.filter((line) => /^(?:(?:does not contain|contains) non-textile parts of animal origin|no non-textile animal-origin parts)\b/i.test(line));
      if (!statements.length) emit('label.animal_origin_statement', 'label', label, proof, null);
      for (const raw of statements) {
        emit('label.animal_origin_statement', 'label', label, { page, raw, quote: raw }, /^contains\b/i.test(raw));
      }
    }
  }
}

function bom(content, emit) {
  if (!content || typeof content !== 'object') return;
  const string = (value) => typeof value === 'string' && value.trim() && !missing.test(value) ? value : null;
  const refs = {
    product: string(content.product_model),
    variant: string(content.sku),
    batch: string(content.garment_batch),
    material: string(content.material_ref)
  };
  function fromPointer(locator, field, level, normalize = (value) => string(value) ?? undefined, reference = refs[level]) {
    const value = resolveJsonPointer(content, locator);
    if (value === undefined) return;
    const raw = typeof value === 'string' ? value : JSON.stringify(value);
    const normalized = value === null || (typeof value === 'string' && missing.test(value)) ? null : normalize(value);
    emit(field, level, reference, { raw, quote: raw, locator }, normalized);
  }
  fromPointer('/product_model', 'product.model', 'product');
  fromPointer('/sku', 'variant.sku', 'variant');
  fromPointer('/garment_batch', 'batch.number', 'batch');
  fromPointer('/garment_batch', 'supply.garment_batch', 'batch');
  fromPointer('/supplier_material_lot', 'supply.material_lot', 'material');
  fromPointer('/material_ref', 'supply.material_ref', 'material');
  fromPointer('/scope_statement', 'bom.complete', 'product', (value) => typeof value === 'string' ? completeness(value) : undefined);
  fromPointer('/finished_garment_mass', 'product.finished_weight', 'product', (value) => {
    if (typeof value?.value !== 'string' || typeof value.unit !== 'string') return undefined;
    return mass(value.value + ' ' + value.unit);
  });
  if (Array.isArray(content.components) && content.components.every((item) => item && typeof item === 'object' && !Array.isArray(item))) {
    fromPointer('/components', 'bom.lines', 'variant', identity);
    if (typeof content.scope_statement === 'string' && completeness(content.scope_statement) === true &&
        content.components.length && content.components.every((item) => item.non_textile_animal_origin === false)) {
      fromPointer('/components', 'bom.has_non_textile_animal_part', 'product', () => false);
    }
    for (const [index, item] of content.components.entries()) {
      fromPointer('/components/' + index + '/homogeneous_material_id', 'material.homogeneous_material_id', 'material', undefined, string(item.material_reference));
      if (item.non_textile_animal_origin === true) {
        fromPointer('/components/' + index + '/non_textile_animal_origin', 'bom.has_non_textile_animal_part', 'product', identity);
      }
    }
  }
}

const rules = {
  product_specification: product,
  supplier_declaration: supplier,
  quality_certificate: certificate,
  laboratory_report: laboratory,
  label_artwork: artwork,
  bom_delivery: bom
};

export const ruleBasedCanonicalProvider = {
  extract(collection) {
    const observations = [];
    for (const document of collection.documents) {
      if (document.status !== 'ok' || !Object.hasOwn(rules, document.role)) continue;
      rules[document.role](document.content, observationWriter(document, observations));
    }
    return observations;
  }
};
