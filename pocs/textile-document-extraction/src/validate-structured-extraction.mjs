import { readFileSync } from 'node:fs';

const schema = JSON.parse(readFileSync(
  new URL('../schema/structured-extraction.v0.1.0.schema.json', import.meta.url),
  'utf8'
));

const typeChecks = {
  object: (value) => value !== null && typeof value === 'object' && !Array.isArray(value),
  array: Array.isArray,
  string: (value) => typeof value === 'string',
  number: Number.isFinite,
  integer: Number.isInteger,
  null: (value) => value === null
};

// Evaluate the JSON Schema keywords used by this checked-in contract.
function check(value, rule, path, errors) {
  if (rule.$ref) check(value, schema.$defs[rule.$ref.split('/').at(-1)], path, errors);

  if (rule.type && ![rule.type].flat().some((type) => typeChecks[type](value))) {
    errors.push({ path, message: `Expected ${[rule.type].flat().join(' or ')}.` });
    return;
  }
  if ((Object.hasOwn(rule, 'const') && value !== rule.const) ||
      (rule.enum && !rule.enum.includes(value))) {
    errors.push({ path, message: 'Value is outside the allowed set.' });
  }
  if (typeof value === 'string' && rule.pattern && !new RegExp(rule.pattern).test(value)) {
    errors.push({ path, message: 'Text does not match the required pattern.' });
  }
  if (typeof value === 'number' && (value < rule.minimum || value > rule.maximum)) {
    errors.push({ path, message: 'Number is outside the allowed range.' });
  }
  if (Array.isArray(value)) {
    if (value.length < rule.minItems || value.length > rule.maxItems) {
      errors.push({ path, message: 'Unexpected number of items.' });
    }
    if (rule.items) value.forEach((item, index) => check(item, rule.items, `${path}[${index}]`, errors));
  }
  if (typeChecks.object(value)) {
    for (const key of rule.required ?? []) {
      if (!Object.hasOwn(value, key)) errors.push({ path: `${path}.${key}`, message: 'Required property is missing.' });
    }
    for (const [key, item] of Object.entries(value)) {
      const property = `${path}.${key}`;
      if (rule.properties && Object.hasOwn(rule.properties, key)) {
        check(item, rule.properties[key], property, errors);
      } else if (rule.additionalProperties === false) {
        errors.push({ path: property, message: 'Unexpected property.' });
      }
    }
  }
  for (const child of rule.allOf ?? []) check(value, child, path, errors);
  if (rule.if) {
    const conditionErrors = [];
    check(value, rule.if, path, conditionErrors);
    const branch = conditionErrors.length ? rule.else : rule.then;
    if (branch) check(value, branch, path, errors);
  }
}

/**
 * Validate a structured result and its evidence against the raw envelope's
 * text object. Returns an array of { path, message } issues.
 */
export function validateStructuredExtraction(result, text) {
  const errors = [];
  check(result, schema, '$', errors);
  if (errors.length) return errors;

  const date = result.fields.productionDate.value;
  if (date !== null) {
    const parsedDate = new Date(`${date}T00:00:00Z`);
    if (!Number.isFinite(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date) {
      errors.push({ path: '$.fields.productionDate.value', message: 'Expected a real calendar date.' });
    }
  }

  if (text?.status !== 'ok' || !Array.isArray(text.pages) || text.pages.length === 0 ||
      !text.pages.every((page, index) => page?.page === index + 1 && typeof page.text === 'string') ||
      !text.pages.some((page) => page.text.trim())) {
    errors.push({ path: '$.text', message: 'Expected readable, page-indexed PDF text.' });
    return errors;
  }

  for (const [field, { evidence }] of Object.entries(result.fields)) {
    for (const [index, { page, quote, sourceLabel }] of evidence.entries()) {
      const path = `$.fields.${field}.evidence[${index}]`;
      const source = text.pages[page - 1];
      if (!source) {
        errors.push({ path: `${path}.page`, message: 'Source page does not exist.' });
      } else if (!source.text.includes(quote)) {
        errors.push({ path: `${path}.quote`, message: 'Quote is absent from the cited page.' });
      }
      if (sourceLabel !== null && !quote.includes(sourceLabel)) {
        errors.push({ path: `${path}.sourceLabel`, message: 'Source label is absent from the quote.' });
      }
    }
  }

  return errors;
}
