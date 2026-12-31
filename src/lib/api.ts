export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

let previewModeActive = false;

export function setApiPreviewMode(enabled: boolean): void {
  previewModeActive = enabled;
}

export function isApiPreviewMode(): boolean {
  return previewModeActive;
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const isRead = method === 'GET' || method === 'HEAD';
    throw new ApiError(
      isRead
        ? 'You are offline. Reconnect to continue using live account information.'
        : 'You are offline. Financial and account changes cannot be performed while offline.',
      0,
    );
  }

  if (previewModeActive && !import.meta.env.DEV) throw new ApiError('Sign in to continue.', 403);

  const devHeaders: Record<string, string> =
    import.meta.env.DEV && previewModeActive ? { 'X-Dev-Preview': '1' } : {};

  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const baseHeaders: Record<string, string> = isFormData ? {} : { 'Content-Type': 'application/json' };
  const isReadMethod = method === 'GET' || method === 'HEAD';

  const res = await fetch(path, {
    credentials: 'include',
    ...(isReadMethod ? { cache: 'no-store' as RequestCache } : {}),
    ...options,
    method,
    headers: { ...baseHeaders, ...devHeaders, ...(options.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || 'Request failed (' + res.status + ')', res.status);
  return data as T;
}

export const api = {
  get: <T>(path: string) => apiRequest<T>(path, { method: 'GET' }),
  post: <T>(path: string, body?: unknown) =>
    apiRequest<T>(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined }),
  postForm: <T>(path: string, formData: FormData) =>
    apiRequest<T>(path, { method: 'POST', body: formData }),
  put: <T>(path: string, body?: unknown) =>
    apiRequest<T>(path, { method: 'PUT', body: body ? JSON.stringify(body) : undefined }),
  patch: <T>(path: string, body?: unknown) =>
    apiRequest<T>(path, { method: 'PATCH', body: body ? JSON.stringify(body) : undefined }),
  delete: <T>(path: string) => apiRequest<T>(path, { method: 'DELETE' }),
};
