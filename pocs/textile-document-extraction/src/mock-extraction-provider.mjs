const labels = new Map(Object.entries({
  'Product name': 'productName',
  'Supplier name': 'supplierName',
  'Article code': 'supplierArticleCode',
  'Colour': 'colour',
  'Country of origin': 'countryOfOrigin',
  'Fibre composition': 'fibreComposition',
  'Fabric mass per area': 'fabricMassPerArea',
  'Recycled content': 'recycledContent',
  'Batch number': 'batchNumber',
  'Production date': 'productionDate',
  'Production stage': 'productionStage',
  'Care instructions': 'careInstructions',
  'Carbon footprint': 'carbonFootprint'
}));
const fieldsByLabel = new Map(Array.from(labels, ([label, field]) => [label.toLowerCase(), field]));

const fieldLine = new RegExp(
  `^[ \\t]*(${Array.from(labels.keys()).join('|')})(?:[ \\t]+\\(([^)]+)\\))?(?=[ \\t:]|$)[ \\t]*:?[ \\t]*(.*)$`,
  'i'
);
const sectionLine = /^(?:Article identification|Material specification|Batch traceability|Storage and handling|Fabric construction)(?:\s|:|$)/i;
const number = '(\\d+(?:[.,]\\d+)?)';
const mass = new RegExp(`^${number}\\s*(g/m²|kg/m²|oz/yd²)$`, 'i');
const recycled = new RegExp(`^${number}\\s*%\\s+by\\s+(\\S.*)$`, 'i');
const carbon = new RegExp(`^${number}\\s+((?:kg|g)\\s+CO[₂2]e)\\s+(per\\s+\\S.*)$`, 'i');
const months = 'January February March April May June July August September October November December'.toLowerCase().split(' ');

function parseDate(value) {
  const written = /^(\d{1,2})\s+([a-z]+)\s+(\d{4})$/i.exec(value);
  if (written) {
    const [, day, month, year] = written;
    const monthIndex = months.indexOf(month.toLowerCase());
    if (monthIndex === -1) return null;
    value = `${year}-${String(monthIndex + 1).padStart(2, '0')}-${day.padStart(2, '0')}`;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}

function collectDeclarations(pages) {
  const declarations = Object.fromEntries(Array.from(labels.values(), (field) => [field, []]));
  for (const { page, text } of pages) {
    const lines = text.split('\n');
    for (let index = 0; index < lines.length; index++) {
      const match = fieldLine.exec(lines[index]);
      if (!match) continue;

      const [, sourceLabel, scope, inline] = match;
      const field = fieldsByLabel.get(sourceLabel.toLowerCase());
      const start = index;
      const valueLines = [inline];
      if (field === 'careInstructions') {
        while (index + 1 < lines.length) {
          const next = lines[index + 1].trim();
          if (!next || fieldLine.test(next) || sectionLine.test(next)) break;
          valueLines.push(lines[++index]);
        }
      }
      declarations[field].push({
        raw: valueLines.join('\n').trim(),
        scope: scope?.trim(),
        evidence: { page, quote: lines.slice(start, index + 1).join('\n').trim(), sourceLabel }
      });
    }
  }
  return declarations;
}

function parseMeasurement(pattern, raw) {
  const match = pattern.exec(raw);
  if (!match) return null;
  const amount = Number(match[1].replace(',', '.'));
  return Number.isFinite(amount) ? [amount, ...match.slice(2)] : null;
}

function parseValue(field, declaration, defaultScope) {
  const { raw } = declaration;
  if (!raw || /^(?:n\/?a|not (?:available|provided|declared|specified|applicable)|unknown|pending|tbd|[-–—])$/i.test(raw)) {
    return null;
  }
  const scope = declaration.scope || defaultScope;
  switch (field) {
    case 'productionDate':
      return parseDate(raw);
    case 'countryOfOrigin':
      return scope ? { country: raw, scope } : null;
    case 'fibreComposition':
      return scope ? { declaration: raw, scope } : null;
    case 'fabricMassPerArea': {
      const measurement = parseMeasurement(mass, raw);
      if (!scope || !measurement) return null;
      const [amount, unit] = measurement;
      return { amount, unit: unit.toLowerCase(), scope };
    }
    case 'recycledContent': {
      const measurement = parseMeasurement(recycled, raw);
      if (!scope || !measurement) return null;
      const [amount, basis] = measurement;
      return amount <= 100 ? { amount, unit: '%', basis, scope } : null;
    }
    case 'carbonFootprint': {
      const measurement = parseMeasurement(carbon, raw);
      if (!scope || !measurement) return null;
      const [amount, unit, basis] = measurement;
      return { amount, unit, basis, scope };
    }
    default:
      return raw;
  }
}

function resolveField(declarations, parse) {
  if (!declarations.length) return { status: 'missing', value: null, evidence: [] };
  const values = declarations.map(parse);
  const evidence = declarations.map((declaration) => declaration.evidence);
  const [value] = values;
  if (value === null || values.some((candidate) => JSON.stringify(candidate) !== JSON.stringify(value))) {
    return { status: 'ambiguous', value: null, evidence };
  }
  return { status: 'extracted', value, evidence };
}

export const mockExtractionProvider = {
  extract(text) {
    const declarations = collectDeclarations(text.pages);
    const product = resolveField(declarations.productName, (entry) => parseValue('productName', entry));
    const defaultScope = product.value ? `${product.value} fabric` : null;
    const fields = Object.fromEntries(Object.entries(declarations).map(([field, entries]) => [
      field,
      resolveField(entries, (entry) => parseValue(field, entry, defaultScope))
    ]));
    return { schemaVersion: '0.1.0', fields };
  }
};
