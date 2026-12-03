# Textile supplier PDF extraction

This standalone proof of concept reads a local PDF and writes page-indexed JSON to stdout. It uses the PDF's embedded text layer and can optionally extract 13 textile attributes with a local mock provider. It requires no running DPP services, database, or API credentials.

## Windows PowerShell

From the repository root, with Node.js 24.x or Node.js 22.13+ on the 22.x line:

```powershell
Set-Location .\pocs\textile-document-extraction
node --version
npm.cmd ci --cache .npm-cache
node .\src\cli.mjs .\fixtures\synthetic-textile-supplier.pdf
node .\src\cli.mjs --structured .\fixtures\synthetic-textile-supplier.pdf
npm.cmd test
```

Use the direct Node command when capturing stdout. To run the same suite with the Node.js 22 version used for verification, run this from the POC folder. npm downloads the temporary runtime on first use and caches it inside this folder.

```powershell
npm.cmd exec --cache .npm-cache --yes --package=node@22.23.5 -- node --version
npm.cmd exec --cache .npm-cache --yes --package=node@22.23.5 -- node --test
npm.cmd exec --cache .npm-cache --yes --package=node@22.23.5 -- node .\src\cli.mjs .\fixtures\synthetic-textile-supplier.pdf
npm.cmd exec --cache .npm-cache --yes --package=node@22.23.5 -- node .\src\cli.mjs --structured .\fixtures\synthetic-textile-supplier.pdf
```

## Inputs and output

- The two-page synthetic supplier specification covers product identity, composition, origin, batch traceability, recycled content, and care. It deliberately omits the carbon footprint (`Batches.co2_footprint_kg`).
- The envelope includes the input filename, PDF MIME type, SHA-256 of the original bytes, and 1-based page records. Text follows PDF.js item order and line breaks. The parser trims trailing spaces and page edges. Page text can include headers and footers in PDF content order.
- By default, the CLI emits `fieldExtraction: {"status":"not_run","fields":[]}`. With `--structured` and readable text, it emits `fieldExtraction.status: "completed"` and a `fieldExtraction.fields` object keyed by attribute. The top-level `schemaVersion` also applies to the validated field result.
- Valid PDFs return exit code `0` and JSON. A document without extractable text returns `text.status: "no_text"`, retains each page, and leaves field extraction at `not_run` in either mode.
- Missing, unreadable, invalid, or unsupported PDFs and structured extraction failures return exit code `1` with an error on stderr. Invalid arguments return exit code `2` with usage on stderr.

The tests check page-specific text, Unicode characters, the document hash, the JSON envelope, and the CLI's exit behavior. Use `.tmp/` or `output/` for local artifacts. Both are ignored along with `node_modules/` and `.npm-cache/`.

## Preliminary structured extraction contract

The [v0.1.0 JSON Schema](schema/structured-extraction.v0.1.0.schema.json) is a draft for review with the data engineer. It describes a separate JSON object with `schemaVersion` and a `fields` object for one article. The [expected result](fixtures/expected-structured-extraction.json) was authored against the synthetic PDF and is used by the end-to-end CLI test.

Every attribute has a `status`, `value`, and `evidence` array.

| Status | Value | Evidence |
|---|---|---|
| `extracted` | Typed value for the field | At least one quote |
| `missing` | `null` | Empty array |
| `ambiguous` | `null` | At least one relevant quote documenting the uncertainty |

Each evidence entry gives the 1-based `page`, an exact contiguous `quote` from that page's emitted text, and a `sourceLabel`. Use `null` for `sourceLabel` when the source has no explicit label. Quotes are matched verbatim, including accents, case, and line breaks. The validator checks quote presence and label presence. A matching quote still requires review for whether it supports the normalized value, scope, and CDS mapping.

| Field | Candidate CDS mapping and value notes |
|---|---|
| `productName` | `Products.name` |
| `supplierName` | `BusinessPartners.name`. Resolve the partner before setting `Batches.supplier`. |
| `supplierArticleCode` | Supplier-declared identifier. Mapping to `ProductVariants.sku` requires confirmation. |
| `colour` | `ProductVariants.color` |
| `countryOfOrigin` | `Products.country_of_origin` or `Batches.country_of_origin` depending on declared scope. The value retains the declared country name. ISO code conversion belongs to mapping. |
| `fibreComposition` | `Products.fibre_composition` or `ProductBOMs.component_fibre_composition`. Keep the declaration and its scope, such as shell or lining. |
| `fabricMassPerArea` | No direct CDS target. The value records amount, areal unit, and scope. `ProductVariants.weight_g` represents absolute mass. |
| `recycledContent` | `Batches.recycled_content_pct` or `ProductBOMs.ext_recycled_content_pct`. Preserve the percentage basis and declaration scope. |
| `batchNumber` | `Batches.batch_number` |
| `productionDate` | `Batches.production_date`. Use a valid calendar date in `YYYY-MM-DD` format and keep the original wording in the quote. |
| `productionStage` | `Batches.production_stage` |
| `careInstructions` | `Products.care_instructions` |
| `carbonFootprint` | `Batches.co2_footprint_kg` or `ProductBOMs.ext_co2_footprint`. Preserve the declared unit, basis such as per kg or per piece, and scope before mapping. The synthetic result explicitly marks it missing. |

`validateStructuredExtraction(result, rawEnvelope.text)` in `src/validate-structured-extraction.mjs` returns an empty array for a valid result or a list of `{ path, message }` issues. It uses the keywords present in the checked-in JSON Schema, then checks the calendar date and evidence against readable, ordered page text. Run `npm.cmd test` to validate the example against freshly extracted text and exercise the rejection cases.

## Mock provider

`extractStructured(text, provider)` in `src/extract-structured.mjs` calls the provider's `extract(text)` method with the raw envelope's `text` object. The method can return the schema result directly or return a promise. The runner validates the result and its page evidence before returning it. The CLI supplies the local mock provider.

The mock reads the English labels used by the fixture. It accepts a space or colon before a value and an optional parenthesized scope after the label, as in `Fibre composition (lining): 100% cotton`. Unqualified scoped fields use the unique product name followed by `fabric` as the assumed scope. A scoped field with neither an explicit scope nor a unique product name is ambiguous. Missing labels yield `missing`, while conflicting or unparseable declarations yield `ambiguous` with their quotes. Repeated declarations with the same parsed value retain all evidence.

The parser handles one article and the fixture's line-oriented layout. It reads care instructions through the next recognized label, known section heading, blank line, or page end. It accepts ISO and English day-month-year dates, the areal units in the schema, percentages followed by `by <basis>`, and carbon declarations in `g` or `kg` of `CO₂e` or `CO2e` followed by `per <basis>`. It relies on selectable PDF text and does not perform OCR, infer arbitrary layouts, or check the semantic accuracy of declarations.

On the supplied PDF, structured mode produces 12 extracted fields and one missing field, `carbonFootprint`.
