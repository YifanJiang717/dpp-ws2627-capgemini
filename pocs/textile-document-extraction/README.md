# Textile supplier PDF text extraction

This standalone proof of concept reads a local PDF and writes page-indexed JSON to stdout. It uses the PDF's embedded text layer. It requires no running DPP services, database, or API credentials.

## Windows PowerShell

From the repository root, with Node.js 24.x or Node.js 22.13+ on the 22.x line:

```powershell
Set-Location .\pocs\textile-document-extraction
node --version
npm.cmd ci --cache .npm-cache
node .\src\cli.mjs .\fixtures\synthetic-textile-supplier.pdf
npm.cmd test
```

Use the direct Node command when capturing stdout. To run the same suite with the Node.js 22 version used for verification, run this from the POC folder. npm downloads the temporary runtime on first use and caches it inside this folder.

```powershell
npm.cmd exec --cache .npm-cache --yes --package=node@22.23.5 -- node --version
npm.cmd exec --cache .npm-cache --yes --package=node@22.23.5 -- node --test
npm.cmd exec --cache .npm-cache --yes --package=node@22.23.5 -- node .\src\cli.mjs .\fixtures\synthetic-textile-supplier.pdf
```

## Inputs and output

- The two-page synthetic supplier specification covers product identity, composition, origin, batch traceability, recycled content, and care. It deliberately omits the carbon footprint (`Batches.co2_footprint_kg`).
- The envelope includes the input filename, PDF MIME type, SHA-256 of the original bytes, and 1-based page records. Text follows PDF.js item order and line breaks. The parser trims trailing spaces and page edges. Page text can include headers and footers in PDF content order.
- `fieldExtraction` is always `{"status":"not_run","fields":[]}` for this milestone. Extracting fields, interpreting tables, and running OCR are future work.
- Valid PDFs return exit code `0` and JSON. A document without extractable text returns `text.status: "no_text"` and retains each page. Try `node .\src\cli.mjs .\fixtures\no-text.pdf`.
- Missing, unreadable, invalid, or unsupported PDFs return exit code `1` with an error on stderr. Incorrect argument count returns exit code `2` with usage on stderr.

The tests check page-specific text, Unicode characters, the document hash, the JSON envelope, and the CLI's exit behavior. Use `.tmp/` or `output/` for local artifacts. Both are ignored along with `node_modules/` and `.npm-cache/`.
