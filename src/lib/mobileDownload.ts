/**
 * Downloads a Blob via `<a download>` on desktop/standard browsers, or uses the
 * Web Share API / new-tab fallback on iOS Safari and standalone installed PWAs
 * where programmatic `<a download>` is unsupported or restricted.
 */
export async function saveOrShareBlob(
  blob: Blob,
  fileName: string,
  mimeType: string = blob.type || 'application/octet-stream',
): Promise<void> {
  const isStandalone =
    typeof navigator !== 'undefined' &&
    (('standalone' in navigator &&
      Boolean((navigator as { standalone?: boolean }).standalone)) ||
      (typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(display-mode: standalone)').matches));

  const isIosBrowser =
    typeof navigator !== 'undefined' &&
    /iPad|iPhone|iPod/i.test(navigator.userAgent || '');

  const downloadUnsupported =
    typeof HTMLAnchorElement !== 'undefined' &&
    !('download' in HTMLAnchorElement.prototype);

  if (
    (isStandalone || isIosBrowser || downloadUnsupported) &&
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof navigator.canShare === 'function' &&
    typeof File !== 'undefined'
  ) {
    try {
      const shareFile = new File([blob], fileName, { type: mimeType });
      if (navigator.canShare({ files: [shareFile] })) {
        await navigator.share({
          files: [shareFile],
          title: fileName,
        });
        return;
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return;
      }
      // Fall through to anchor/window download fallback below
    }
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  if ('style' in link && link.style) {
    link.style.display = 'none';
  }
  document.body.appendChild(link);
  try {
    if (downloadUnsupported && typeof window !== 'undefined' && typeof window.open === 'function') {
      window.open(url, '_blank', 'noopener,noreferrer');
    } else {
      link.click();
    }
  } finally {
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}
