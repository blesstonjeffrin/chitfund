import zlib from 'node:zlib';
import {
  extractAadhaarNumberFromText,
  extractAddressFromGasBillText,
  extractPanNumberFromText,
  type ParsedGasBillAddress,
} from '../../shared/kycEngine';

function decodePdfLiteralString(raw: string): string {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\n')
    .replace(/\\t/g, ' ')
    .replace(/\\([()\\])/g, '$1')
    .replace(/\\[0-7]{1,3}/g, ' ');
}

function extractTextFromContentStream(streamText: string): string {
  const chunks: string[] = [];
  // Match Tj / TJ text operators inside BT...ET blocks
  const textOpRegex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj|\[([^\]]*)\]\s*TJ/g;
  let match: RegExpExecArray | null;
  while ((match = textOpRegex.exec(streamText)) !== null) {
    if (match[1] !== undefined) {
      chunks.push(decodePdfLiteralString(match[1]));
    } else if (match[2] !== undefined) {
      const inner = match[2];
      const strRegex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)/g;
      let innerMatch: RegExpExecArray | null;
      const lineParts: string[] = [];
      while ((innerMatch = strRegex.exec(inner)) !== null) {
        lineParts.push(decodePdfLiteralString(innerMatch[1]));
      }
      if (lineParts.length) chunks.push(lineParts.join(''));
    }
  }
  return chunks.join('\n');
}

/**
 * Extracts embedded text from plain or FlateDecode PDF streams using Node built-in zlib.
 */
export function extractTextFromPdfBuffer(buffer: Buffer): string {
  const latin = buffer.toString('latin1');
  const extractedParts: string[] = [];

  const streamRegex = /stream\r?\n([\s\S]*?)endstream/g;
  let match: RegExpExecArray | null;
  while ((match = streamRegex.exec(latin)) !== null) {
    const rawStream = Buffer.from(match[1], 'latin1');
    let decoded = rawStream;
    try {
      decoded = zlib.inflateSync(rawStream);
    } catch {
      try {
        decoded = zlib.inflateRawSync(rawStream);
      } catch {
        // Keep uncompressed stream content as-is
      }
    }
    const contentText = decoded.toString('latin1');
    const parsedOps = extractTextFromContentStream(contentText);
    if (parsedOps.trim()) {
      extractedParts.push(parsedOps);
    }
  }

  // Fallback: scan readable text strings directly if stream operators were absent (e.g., synthetic test PDFs)
  if (extractedParts.length === 0) {
    const directOps = extractTextFromContentStream(latin);
    if (directOps.trim()) {
      extractedParts.push(directOps);
    } else {
      const plainLines = buffer
        .toString('utf8')
        .replace(/[^\x20-\x7E\n\r]/g, ' ')
        .split(/\r?\n/)
        .filter((l) => /address|pin|road|street|nagar|chennai|madurai|coimbatore|salem|trichy|\b[1-9]\d{5}\b/i.test(l));
      if (plainLines.length) extractedParts.push(plainLines.join('\n'));
    }
  }

  return extractedParts.join('\n');
}

export function extractAddressFromGasBillPdfBuffer(buffer: Buffer): ParsedGasBillAddress | null {
  const text = extractTextFromPdfBuffer(buffer);
  return extractAddressFromGasBillText(text);
}

export function extractIdNumberFromPdfBuffer(buffer: Buffer, documentType: string): string | null {
  const text = extractTextFromPdfBuffer(buffer);
  if (documentType === 'PAN_CARD') {
    return extractPanNumberFromText(text);
  }
  if (documentType === 'AADHAAR_FRONT' || documentType === 'AADHAAR_BACK') {
    return extractAadhaarNumberFromText(text);
  }
  return null;
}
