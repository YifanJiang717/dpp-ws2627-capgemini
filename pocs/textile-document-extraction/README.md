# Textile supplier PDF extraction

This standalone proof of concept reads a local PDF or a case directory and writes JSON to stdout. Single-PDF mode can optionally extract 13 textile attributes. Case mode can emit intermediate ingestion records or canonical v1.0.0 observations from the uploaded PDFs and JSON. It requires no running DPP services, database, or API credentials.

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

## Team canonical extraction v1.0.0

The team [Draft-07 schema](fixtures/team-samples/Sample_Cases/Extraction_Schema.json) and [52-field catalog](fixtures/team-samples/Sample_Cases/Extraction_Fields.json) define the contract for `--case-structured`. The original CLI modes, mock, and v0.1.0 validator continue to support the 13-field proof of concept.

| Area | Preliminary v0.1.0 | Team v1.0.0 |
|---|---|---|
| Envelope | One article and a field-keyed object. The CLI wraps it in a single-PDF envelope. | A case with synthetic document metadata, an evaluation date, declared target context, observations, and a missing-field list. The team schema requires `synthetic: true`. |
| Fields and conflicts | 13 keys with one chosen value or an ambiguous status per key. | 52 dotted observation paths across product, material, batch, certificates, lab, label, and BOM records. Multiple observations can retain conflicting values for the same field and scope. |
| Values and scope | Typed values with some units, bases, and free-text scopes embedded in the values. | Raw strings alongside normalized values, including decimal strings in specified measurements, component arrays, and separate scope levels and references. |
| Evidence | One or more page quotes per field, with an optional source label. | Each observation has an evidence kind, one source document reference, a quote, a PDF page or JSON Pointer, and an `unreviewed` review state. |
| Missing data | A missing field has a null value and an empty evidence array. | `missing_fields` lists absent information. A source may also support a `not_supplied` observation with a null normalized value. |

Some preliminary concepts need mapping decisions. The canonical catalog distinguishes `material.origin` from `batch.garment_origin`. `variant.sku` requires evidence that a supplier article code identifies a variant. `product.finished_weight` records absolute weight. The catalog has no observation paths for fabric mass per area, production stage, or carbon footprint.

### Validation and sample findings

`validateCanonicalExtraction(result, { sourceBytes })` in `src/validate-canonical-extraction.mjs` returns an array of `{ path, message }` issues. Ajv validates the unchanged schema with date and UUID format checking. The validator also checks catalog value types and scope levels, unique document and observation IDs, matching document IDs and filenames, page bounds against declared PDF page counts, and JSON Pointer syntax. The optional `sourceBytes` map uses document IDs as keys and original byte buffers as values. With that map, the validator checks the SHA-256 digest of each document and verifies that JSON Pointers resolve in the associated JSON.

- All six expected results pass validation with their original files. The schema and catalog agree on the 52 observation paths, all of which occur across the cases. The fixture tests also compare PDF page counts and check digital PDF quotes against the actual text layer. Case 06 contains a scanned certificate whose quote text requires OCR to verify.
- Every case lists nine paths outside the observation catalog, including `product.gtin`, `item.upi`, and `batch.co2_footprint_kg`. Draft-07 permits any unique string in `missing_fields`, while `observations[].field_path` is constrained to the 52 catalog entries. The validator keeps that distinction.
- Cases 01, 03, and 04 have a `not_supplied` observation for `label.pure_fibre_claim` without a matching missing-field entry. Cases 03 and 04 also show that a path can appear in both places. The team contract specifies no synchronization rule.
- The field catalog defines a type and allowed scopes per path. The schema constrains types for selected fields and uses a shared scope enum. The validator applies the catalog definitions alongside the schema. For example, the schema applies a date format to `lab.issue_date` and `batch.production_date`, while `certificate.issue_date` has only the catalog's string type.
- Cases 02 and 04 contain conflicting `material.composition` observations for the same material reference. Each observation retains its source, value, and unreviewed state.

The canonical validator checks provenance references and structure. The extraction runner checks PDF quotes and JSON locators against the ingested content, and the fixture tests verify PDF page counts from the original files. Compliance assessment and data-quality rules are outside this module.

Run the full suite from the repository root in PowerShell.

```powershell
Set-Location .\pocs\textile-document-extraction
npm.cmd ci --cache .npm-cache
npm.cmd test
```

Run only the canonical tests from the PoC directory.

```powershell
node --test .\test\canonical-extraction.test.mjs
```

## Multi-document case ingestion

Use the case's `Uploaded_Documents` directory. From the repository root in PowerShell:

```powershell
Set-Location .\pocs\textile-document-extraction
npm.cmd ci --cache .npm-cache
npm.cmd test
node .\src\cli.mjs --case .\fixtures\team-samples\Sample_Cases\Case_01\Uploaded_Documents
node .\src\cli.mjs --case .\fixtures\team-samples\Sample_Cases\Case_04\Uploaded_Documents
node .\src\cli.mjs --case .\fixtures\team-samples\Sample_Cases\Case_06\Uploaded_Documents
```

`ingestCase(directory)` in `src/ingest-case.mjs` returns the intermediate object used by `--case` and passed to the canonical extraction runner. Its markers are `kind: "document_ingestion"` and `ingestion_version: "1.0.0"`. The module reads direct, regular PDF and JSON files in filename order, ignoring subdirectories, symlinks, and other extensions. It rejects `Expected_Results` as an input directory.

The following abbreviated example uses a readable PDF from Case 01. The page text and hash are shortened here. Runtime output contains the complete values.

```json
{
  "kind": "document_ingestion",
  "ingestion_version": "1.0.0",
  "missing_roles": [],
  "documents": [
    {
      "document_id": "DEMO-SPEC-001",
      "id_origin": "source",
      "filename": "01_product_specification.pdf",
      "media_type": "application/pdf",
      "role": "product_specification",
      "modality": "digital_text",
      "sha256": "<64 lowercase hexadecimal characters>",
      "pages": 1,
      "content": [{ "page": 1, "text": "…\nDocument reference DEMO-SPEC-001\n…" }],
      "status": "ok",
      "message": null,
      "source_id": {
        "value": "DEMO-SPEC-001",
        "page": 1,
        "locator": null,
        "quote": "Document reference DEMO-SPEC-001"
      }
    }
  ]
}
```

Each document's hash covers its original bytes. For PDFs, `content` holds the extractor's page records and `pages` gives the total page count. For JSON, `content` holds the parsed value and `pages` is null. Use `resolveJsonPointer(content, "/components/0/homogeneous_material_id")` from `src/json-pointer.mjs` to resolve a locator within a document. The function returns `undefined` for invalid or unresolved pointers and preserves a JSON `null`.

A recognized first-page PDF heading determines the role when it identifies a single role. Supported filename stems supply a fallback, including for scanned files. Recognized BOM or delivery keys and the `bom_and_delivery` filename identify structured supplier records. Unknown roles use null. PDF IDs come from role-specific reference labels and preserve the source page and quote. JSON IDs come from the top-level `document_id` and preserve the `/document_id` locator. If an ID is absent, conflicting within a PDF, or shared across files in a case, the intermediate ID uses `generated:<URL-encoded filename>:<SHA-256>`. It uses `unreadable` in place of the hash when bytes cannot be read, and a numeric suffix if the generated value collides with another ID. The `id_origin` field identifies generated IDs.

`missing_roles` lists the six supported roles that are absent from the upload, including the laboratory report in Case 04. A file with a recognized name can account for a role even if processing fails. Review each document's status for `ok`, `ocr_required`, `invalid_json`, `pdf_error`, or `read_error`. Per-file errors leave the collection available and the CLI exits successfully if it can read the directory. A missing or unreadable directory makes the CLI exit with code 1.

Case 06's certificate retains its page with empty text and reports `ocr_required`. The POC uses the absence of selectable text on every page as a scan heuristic, so blank or vector-only PDFs can receive the same status, and a mixed PDF with selectable text on at least one page is classified as digital. Roles and source IDs depend on the supported English headings, labels, and filenames. OCR and general layout analysis are future work.

## Canonical structured extraction from a case

From the repository root in PowerShell:

```powershell
Set-Location .\pocs\textile-document-extraction
npm.cmd ci --cache .npm-cache
npm.cmd test
foreach ($number in '01','02','03','04','05','06') {
  node .\src\cli.mjs --case-structured ".\fixtures\team-samples\Sample_Cases\Case_$number\Uploaded_Documents" --as-of 2026-12-02
}
```

`--as-of` pins the evaluation date for reproducible output. Its default is today's UTC date. The CLI derives the case ID from the parent of `Uploaded_Documents`, or from the directory name for other upload folders. The team schema requires synthetic metadata, so this mode is for synthetic uploads. Use `--case` for ingestion diagnostics if a file's metadata cannot be represented in the canonical schema.

`extractCanonical(collection, provider, { caseId, evaluationAsOf })` in `src/extract-canonical.mjs` accepts a provider whose synchronous or asynchronous `extract(collection)` method returns source-linked observations. The runner adds deterministic UUIDs and the `unreviewed` review state, constructs document metadata, derives missing fields and target context, and validates the result with the existing schema, catalog, and source checks. The provider reads ingested PDF pages and JSON records. Expected results and the OCR transcript are used only as fixture artifacts. The case pipeline has no external calls.

The rule-based provider produces all 52 catalog fields across the six cases. It recognizes product, variant and batch declarations in product specifications, material and delivery declarations in supplier PDFs, certificate issuer and validity claims, lab scope and measurements, label and BOM declarations, and structured BOM lines, scope and traceability. Each observation retains its source and scope. Conflicts stay as independent claims. The derived target uses a value only when the relevant identity observations agree, and otherwise uses null. The `missing_fields` list contains catalog paths without a present observation, including paths supported only by `not_supplied` evidence. It excludes the nine out-of-catalog missing paths in the team fixtures.

The following is an abbreviated Case 03 observation. The source quote spans the result and reported uncertainty on the same PDF page.

```json
{
  "field_path": "lab.result",
  "value_state": "present",
  "normalized_value": { "qualifier": "eq", "value": "0.080", "unit": "g/kg", "uncertainty": "0.002" },
  "raw_value": "0.080 g/kg",
  "scope": { "level": "laboratory_sample", "reference": "MAIN-FABRIC-03" },
  "evidence_kind": "reported_test_result",
  "review_state": "unreviewed",
  "source": {
    "document_id": "DEMO-LAB-003",
    "filename": "04_laboratory_test_report.pdf",
    "page": 2,
    "locator": null,
    "quote": "Result 0.080 g/kg\nResult qualifier Quantified\nLOQ 5 mg/kg\nExpanded uncertainty +/- 0.002 g/kg; k=2"
  }
}
```

### Fixture comparison

The tests compare normalized values, value state, document IDs and filenames, page or locator, and scope. They check exact PDF quotes separately against the input text and ignore generated UUID differences.

| Case | Present fields out of 52 | Matched observations | Missing expected | Incorrect against expected | Additional |
|---|---:|---:|---:|---:|---:|
| 01 | 50 | 53 | 0 | 1 | 7 |
| 02 | 51 | 53 | 0 | 1 | 7 |
| 03 | 49 | 53 | 0 | 1 | 7 |
| 04 | 37 | 42 | 0 | 1 | 7 |
| 05 | 51 | 53 | 0 | 1 | 7 |
| 06 | 44 | 46 | 7 | 0 | 7 |

- In Cases 01–05, the fixture records the absence of a label animal-origin statement as `false`. The provider records a silent complete proof as `not_supplied` and reserves `false` for an explicit negative statement.
- Case 06 retains the scanned certificate's metadata and original hash under a generated document ID. Its seven expected certificate observations require a readable source or OCR. The laboratory result remains `lt` at `10 mg/kg` with null uncertainty.
- The seven additional observations per case come from the supplier's fabric reference and BOM records for product model, SKU, batch, completeness, weight, and non-textile animal-origin components. Case 04 retains both the 95/5 and 95/4 composition claims, and missing lab evidence produces no lab observations.

The provider handles the sample documents' English labels and JSON shape. Arbitrary layouts, unlabeled values, unsupported measurements, and cross-page uncertainty can require another provider. Lab units stay as declared, and the provider records uncertainty numerically when it can link a single same-page value in the result's unit. Other uncertainty wording stays in the source quote where available. OCR and LLM integration remain future work.
