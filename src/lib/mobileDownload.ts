/**
 * Downloads a Blob via `<a download>` on desktop/standard browsers, or uses the
 * Web Share API / new-tab fallback on iOS Safari and standalone installed PWAs
 * where programmatic `<a download>` is unsupported or restricted.
 */
export interface SaveOrShareBlobOptions {
  /**
   * When true, mobile browsers and installed mobile PWAs trigger a direct `<a download>`
   * file download instead of invoking the OS Web Share sheet / preview page.
   * Desktop behavior remains unchanged.
   */
  directOnMobile?: boolean;
}

export function isMobileDeviceEnvironment(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & {
    userAgentData?: { mobile?: boolean };
  };
  if (nav.userAgentData?.mobile === true) return true;
  const ua = nav.userAgent || '';
  if (/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua)) {
    return true;
  }
  const touchPoints = Number(nav.maxTouchPoints || 0);
  if (/Macintosh/i.test(ua) && touchPoints > 1) {
    return true;
  }
  if (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    touchPoints > 0 &&
    window.matchMedia('(pointer: coarse)').matches &&
    window.matchMedia('(hover: none)').matches
  ) {
    return true;
  }
  return false;
}

export async function saveOrShareBlob(
  blob: Blob,
  fileName: string,
  mimeType: string = blob.type || 'application/octet-stream',
  options?: SaveOrShareBlobOptions,
): Promise<void> {
  const isMobile = isMobileDeviceEnvironment();
  const forceDirectDownload = Boolean(options?.directOnMobile && isMobile);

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
    !forceDirectDownload &&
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
  link.rel = 'noopener';
  if ('style' in link && link.style) {
    link.style.display = 'none';
  }
  document.body.appendChild(link);
  try {
    if (!forceDirectDownload && downloadUnsupported && typeof window !== 'undefined' && typeof window.open === 'function') {
      window.open(url, '_blank', 'noopener,noreferrer');
    } else {
      link.click();
    }
  } finally {
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), forceDirectDownload ? 60_000 : 10_000);
  }
}
