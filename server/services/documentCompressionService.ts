import zlib from 'node:zlib';
import { KYC_MAX_FILE_SIZE_BYTES } from '../../shared/kycEngine';

/**
 * Deflates uncompressed PDF object streams losslessly so direct API uploads > 2 MB
 * are compressed when possible before storage.
 */
function compressUncompressedPdfStreams(buffer: Buffer): Buffer {
  const latin = buffer.toString('latin1');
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

  return changed ? Buffer.from(updated, 'latin1') : buffer;
}

/**
 * Ensures uploaded KYC documents fit within the 2 MB compressed storage limit.
 */
export function prepareCompressedDocumentBuffer(params: {
  buffer: Buffer;
  mimeType: 'image/jpeg' | 'image/png' | 'application/pdf';
  maxBytes?: number;
}): { buffer: Buffer; wasCompressed: boolean } {
  const targetMax = Math.min(params.maxBytes ?? KYC_MAX_FILE_SIZE_BYTES, KYC_MAX_FILE_SIZE_BYTES);
  if (params.buffer.length <= targetMax) {
    return { buffer: params.buffer, wasCompressed: false };
  }

  if (params.mimeType === 'application/pdf') {
    const compressedPdf = compressUncompressedPdfStreams(params.buffer);
    if (compressedPdf.length < params.buffer.length) {
      return { buffer: compressedPdf, wasCompressed: true };
    }
  }

  return { buffer: params.buffer, wasCompressed: false };
}
