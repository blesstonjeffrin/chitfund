import { KYC_MAX_FILE_SIZE_BYTES } from '@shared/kycEngine';

export interface CompressedUploadResult {
  file: File;
  originalSize: number;
  compressedSize: number;
  wasCompressed: boolean;
}

function replaceExtension(fileName: string, newExt: string): string {
  const dotIdx = fileName.lastIndexOf('.');
  const base = dotIdx > 0 ? fileName.slice(0, dotIdx) : fileName;
  return `${base}${newExt}`;
}

function loadImageElement(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Unable to decode image for compression.'));
    };
    img.src = objectUrl;
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: 'image/jpeg' | 'image/png',
  quality?: number,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Failed to encode compressed document image.'));
          return;
        }
        resolve(blob);
      },
      mimeType,
      quality,
    );
  });
}

async function compressImageFile(file: File, maxBytes: number): Promise<CompressedUploadResult> {
  const img = await loadImageElement(file);
  const srcWidth = img.naturalWidth || img.width || 1200;
  const srcHeight = img.naturalHeight || img.height || 1600;

  // Step through progressively tighter max dimensions and JPEG quality until <= maxBytes
  const maxDimensions = [2000, 1600, 1280, 1024, 800, 640];
  const qualities = [0.84, 0.72, 0.58, 0.46, 0.34, 0.24];

  let smallestBlob: Blob | null = null;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Browser canvas unavailable for image compression.');
  }

  for (const maxDim of maxDimensions) {
    const scale = Math.min(1, maxDim / Math.max(srcWidth, srcHeight));
    const width = Math.max(1, Math.round(srcWidth * scale));
    const height = Math.max(1, Math.round(srcHeight * scale));
    canvas.width = width;
    canvas.height = height;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    for (const q of qualities) {
      const blob = await canvasToBlob(canvas, 'image/jpeg', q);
      if (!smallestBlob || blob.size < smallestBlob.size) {
        smallestBlob = blob;
      }
      if (blob.size <= maxBytes) {
        // Keep original only if it is already smaller AND <= maxBytes
        if (file.size <= maxBytes && file.size <= blob.size) {
          return {
            file,
            originalSize: file.size,
            compressedSize: file.size,
            wasCompressed: false,
          };
        }
        const compressedFile = new File([blob], replaceExtension(file.name, '.jpg'), {
          type: 'image/jpeg',
          lastModified: Date.now(),
        });
        return {
          file: compressedFile,
          originalSize: file.size,
          compressedSize: compressedFile.size,
          wasCompressed: true,
        };
      }
    }
  }

  if (smallestBlob && smallestBlob.size <= maxBytes) {
    const compressedFile = new File([smallestBlob], replaceExtension(file.name, '.jpg'), {
      type: 'image/jpeg',
      lastModified: Date.now(),
    });
    return {
      file: compressedFile,
      originalSize: file.size,
      compressedSize: compressedFile.size,
      wasCompressed: true,
    };
  }

  throw new Error('File exceeds the maximum 2 MB limit. Please upload a smaller document.');
}

async function compressPdfFile(file: File, maxBytes: number): Promise<CompressedUploadResult> {
  if (file.size <= maxBytes) {
    return {
      file,
      originalSize: file.size,
      compressedSize: file.size,
      wasCompressed: false,
    };
  }

  const [pdfjsLib, pdfjsWorkerModule, { jsPDF }] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    import('jspdf'),
  ]);

  const workerSrc = (pdfjsWorkerModule as { default?: string }).default;
  if (workerSrc && pdfjsLib.GlobalWorkerOptions.workerSrc !== workerSrc) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrc;
  }

  const buffer = new Uint8Array(await file.arrayBuffer());
  const doc = await pdfjsLib.getDocument({ data: buffer }).promise;

  // Render pages into compressed JPEG pages until assembled PDF <= maxBytes
  const attempts = [
    { scale: 1.4, quality: 0.74 },
    { scale: 1.15, quality: 0.6 },
    { scale: 0.9, quality: 0.46 },
    { scale: 0.7, quality: 0.34 },
  ];

  for (const attempt of attempts) {
    let outPdf: InstanceType<typeof jsPDF> | null = null;
    for (let pageNum = 1; pageNum <= doc.numPages; pageNum += 1) {
      const page = await doc.getPage(pageNum);
      const viewport = page.getViewport({ scale: attempt.scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Unable to initialize canvas while compressing PDF.');
      }
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas, canvasContext: ctx, viewport }).promise;

      const dataUrl = canvas.toDataURL('image/jpeg', attempt.quality);
      const orientation = canvas.width >= canvas.height ? 'l' : 'p';
      if (!outPdf) {
        outPdf = new jsPDF({
          orientation,
          unit: 'px',
          format: [canvas.width, canvas.height],
          compress: true,
        });
      } else {
        outPdf.addPage([canvas.width, canvas.height], orientation);
      }
      outPdf.addImage(dataUrl, 'JPEG', 0, 0, canvas.width, canvas.height, undefined, 'FAST');
    }

    if (outPdf) {
      const pdfBlob = outPdf.output('blob');
      if (pdfBlob.size <= maxBytes) {
        const compressedFile = new File([pdfBlob], replaceExtension(file.name, '.pdf'), {
          type: 'application/pdf',
          lastModified: Date.now(),
        });
        return {
          file: compressedFile,
          originalSize: file.size,
          compressedSize: compressedFile.size,
          wasCompressed: true,
        };
      }
    }
  }

  throw new Error('File exceeds the maximum 2 MB limit. Please upload a smaller document.');
}

/**
 * Compresses any uploaded KYC document (JPG, PNG, WebP, or PDF of any input MB) so stored output <= targetBytes (2 MB).
 */
export async function compressDocumentToMaxBytes(
  file: File,
  maxBytes: number = KYC_MAX_FILE_SIZE_BYTES,
): Promise<CompressedUploadResult> {
  const effectiveMax = Math.min(Math.max(100 * 1024, maxBytes), KYC_MAX_FILE_SIZE_BYTES);
  const lower = file.name.toLowerCase();
  if (file.type === 'application/pdf' || lower.endsWith('.pdf')) {
    return compressPdfFile(file, effectiveMax);
  }
  const isImage =
    file.type.startsWith('image/') ||
    /\.(jpg|jpeg|png|webp)$/i.test(lower);
  if (!isImage) {
    if (file.size <= effectiveMax) {
      return {
        file,
        originalSize: file.size,
        compressedSize: file.size,
        wasCompressed: false,
      };
    }
    throw new Error('File exceeds the maximum 2 MB limit. Please upload a smaller document.');
  }
  return compressImageFile(file, effectiveMax);
}
