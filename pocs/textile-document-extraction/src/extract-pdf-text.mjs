import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

/**
 * Extract selectable text in PDF page order. The copy keeps the caller's bytes
 * intact because PDF.js can take ownership of its input.
 */
export async function extractPdfText(bytes) {
  const task = getDocument({
    data: new Uint8Array(bytes),
    stopAtErrors: true,
    verbosity: 0,
    useSystemFonts: false
  });

  try {
    const pdf = await task.promise;
    const pages = [];

    for (let page = 1; page <= pdf.numPages; page++) {
      const pdfPage = await pdf.getPage(page);
      const { items } = await pdfPage.getTextContent({ disableNormalization: true });
      const parts = [];

      for (const item of items) {
        parts.push(item.str);
        if (item.hasEOL) parts.push('\n');
      }

      // Remove layout whitespace at line ends. Evidence offsets can refer to this
      // returned text, including its line breaks.
      const text = parts.join('').replace(/[ \t]+$/gm, '').trim();
      pages.push({ page, text });
      pdfPage.cleanup();
    }

    return {
      status: pages.some(({ text }) => text.length > 0) ? 'ok' : 'no_text',
      method: 'pdf_text_layer',
      pages
    };
  } finally {
    await task.destroy();
  }
}
