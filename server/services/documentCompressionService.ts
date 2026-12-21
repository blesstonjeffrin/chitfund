import zlib from 'node:zlib';
import { KYC_MAX_FILE_SIZE_BYTES } from '../../shared/kycEngine';

export const FILE_TOO_LARGE_ERROR =
  'File exceeds the maximum 2 MB limit. Please upload a smaller document.';

/**
 * Deflates uncompressed PDF object streams losslessly so direct API uploads > 2 MB
 * are compressed when possible before storage while verifying PDF structural validity.
 */
function compressUncompressedPdfStreams(buffer: Buffer): Buffer {
  const latin = buffer.toString('latin1');
  if (!latin.startsWith('%PDF-') || !latin.includes('%%EOF')) {
    throw new Error('Uploaded PDF file is invalid or incomplete.');
  }

  let changed = false;

  const updated = latin.replace(
    /(<<[\s\S]*?>>)(\s*stream\r?\n)([\s\S]*?)(\r?\n?endstream)/g,
    (full, dict: string, streamOpen: string, body: string, streamClose: string) => {
      if (/\/Filter\b/i.test(dict)) {
        return full;
      }
      const raw = Buffer.from(body, 'latin1');
      if (raw.length < 256) return full;
      const deflated = zlib.deflateSync(raw, { level: 9 });
      if (deflated.length >= raw.length) return full;

      changed = true;
      let nextDict = dict.replace(/\/Length\s+\d+/i, `/Length ${deflated.length}`);
      if (!/\/Length\b/i.test(nextDict)) {
        nextDict = nextDict.replace(/>>$/, ` /Length ${deflated.length} >>`);
      }
      nextDict = nextDict.replace(/>>$/, ' /Filter /FlateDecode >>');
      return `${nextDict}${streamOpen}${deflated.toString('latin1')}${streamClose}`;
    },
  );

  const candidate = changed ? Buffer.from(updated, 'latin1') : buffer;
  const check = candidate.toString('latin1');
  if (!check.startsWith('%PDF-') || !check.includes('%%EOF')) {
    return buffer;
  }
  return candidate;
}

/**
 * Ensures uploaded KYC documents fit strictly within the 2 MB (2,097,152 bytes) storage limit.
 */
export function prepareCompressedDocumentBuffer(params: {
  buffer: Buffer;
  mimeType: 'image/jpeg' | 'image/png' | 'application/pdf';
  maxBytes?: number;
}): { buffer: Buffer; wasCompressed: boolean } {
  const targetMax = Math.min(params.maxBytes ?? KYC_MAX_FILE_SIZE_BYTES, KYC_MAX_FILE_SIZE_BYTES);

  if (params.mimeType === 'application/pdf') {
    const headerCheck = params.buffer.subarray(0, 5).toString('latin1');
    if (headerCheck !== '%PDF-') {
      throw new Error('Uploaded file is not a valid PDF document.');
    }
  }

  if (params.buffer.length <= targetMax) {
    return { buffer: params.buffer, wasCompressed: false };
  }

  if (params.mimeType === 'application/pdf') {
    const compressedPdf = compressUncompressedPdfStreams(params.buffer);
    if (compressedPdf.length <= targetMax) {
      return { buffer: compressedPdf, wasCompressed: compressedPdf.length < params.buffer.length };
    }
  }

  throw new Error(FILE_TOO_LARGE_ERROR);
}
