import { extractAddressFromGasBillText, type ParsedGasBillAddress } from '@shared/kycEngine';

async function extractTextViaPdfJs(buffer: ArrayBuffer): Promise<{ text: string; scannedCanvas?: HTMLCanvasElement }> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    'pdfjs-dist/build/pdf.worker.min.mjs',
    import.meta.url,
  ).toString();

  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(buffer) });
  const pdf = await loadingTask.promise;
  const pageTexts: string[] = [];

  const maxPages = Math.min(pdf.numPages, 2);
  for (let p = 1; p <= maxPages; p += 1) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    let currentLine = '';
    const lines: string[] = [];
    for (const item of content.items) {
      if (!('str' in item)) continue;
      currentLine += item.str;
      if (item.hasEOL) {
        if (currentLine.trim()) lines.push(currentLine.trim());
        currentLine = '';
      } else {
        currentLine += ' ';
      }
    }
    if (currentLine.trim()) lines.push(currentLine.trim());
    pageTexts.push(lines.join('\n'));
  }

  const combined = pageTexts.join('\n').trim();
  if (combined.length >= 12) {
    return { text: combined };
  }

  // Fallback for scanned image-based PDFs: render page 1 to canvas for OCR
  if (typeof document !== 'undefined' && pdf.numPages >= 1) {
    const page = await pdf.getPage(1);
    const viewport = page.getViewport({ scale: 2 });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      await page.render({ canvasContext: ctx, canvas, viewport }).promise;
      return { text: combined, scannedCanvas: canvas };
    }
  }

  return { text: combined };
}

async function runImageOcr(source: File | HTMLCanvasElement): Promise<string> {
  const { createWorker } = await import('tesseract.js');
  const worker = await createWorker('eng');
  try {
    const res = await worker.recognize(source);
    return res.data?.text || '';
  } finally {
    await worker.terminate();
  }
}

export interface GasBillExtractionOutcome {
  parsed: ParsedGasBillAddress | null;
  rawTextPreview: string;
}

/**
 * Extracts text from an uploaded Gas Cylinder Bill (PDF or JPG/PNG) in the browser
 * and parses the customer's residential address + optional PIN code.
 */
export async function extractAddressFromGasBillFile(file: File): Promise<GasBillExtractionOutcome> {
  let rawText = '';

  if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
    const buffer = await file.arrayBuffer();
    const pdfRes = await extractTextViaPdfJs(buffer);
    rawText = pdfRes.text;
    if (!rawText && pdfRes.scannedCanvas) {
      rawText = await runImageOcr(pdfRes.scannedCanvas);
    }
  } else {
    rawText = await runImageOcr(file);
  }

  return {
    parsed: extractAddressFromGasBillText(rawText),
    rawTextPreview: rawText.slice(0, 500),
  };
}
