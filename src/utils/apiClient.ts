const CSRF_COOKIE_NAME = 'cm_studio_csrf';
const CSRF_HEADER_NAME = 'X-CSRF-Token';

export const SESSION_EXPIRED_EVENT = 'cm-studio:session-expired';

const RAW_API_BASE_URL = (
  (import.meta.env?.VITE_API_BASE_URL as string | undefined) || ''
)
  .trim()
  .replace(/\/$/, '');

let cachedCsrfToken: string | null = null;
let inFlightCsrfPromise: Promise<string | null> | null = null;

function callNativeFetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  return window.fetch(input, init);
}

export function getApiUrl(path: string): string {
  if (!path.startsWith('/')) {
    return path;
  }
  return RAW_API_BASE_URL ? `${RAW_API_BASE_URL}${path}` : path;
}

export function readCsrfTokenFromCookie(): string | null {
  if (typeof document === 'undefined' || !document.cookie) {
    return null;
  }
  for (const part of document.cookie.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    if (name === CSRF_COOKIE_NAME) {
      const rawVal = part.slice(idx + 1).trim();
      try {
        return decodeURIComponent(rawVal);
      } catch {
        return rawVal;
      }
    }
  }
  return null;
}

export function clearCachedCsrfToken(): void {
  cachedCsrfToken = null;
}

export async function ensureCsrfToken(
  forceRefresh = false
): Promise<string | null> {
  if (!forceRefresh) {
    const cookieToken = readCsrfTokenFromCookie();
    if (cookieToken) {
      cachedCsrfToken = cookieToken;
      return cookieToken;
    }
    // Only reuse in-memory cache without a readable cookie when targeting a separate backend origin
    if (RAW_API_BASE_URL && cachedCsrfToken) {
      return cachedCsrfToken;
    }
  } else {
    cachedCsrfToken = null;
  }

  if (inFlightCsrfPromise) {
    return inFlightCsrfPromise;
  }

  inFlightCsrfPromise = (async () => {
    try {
      const res = await callNativeFetch(getApiUrl('/api/auth/csrf'), {
        method: 'GET',
        credentials: 'include',
        headers: {
          Accept: 'application/json',
        },
      });
      if (!res.ok) return null;
      const data = (await res.json().catch(() => null)) as {
        success?: boolean;
        csrfToken?: string;
      } | null;
      if (data?.success && typeof data.csrfToken === 'string') {
        cachedCsrfToken = data.csrfToken;
        return data.csrfToken;
      }
      return readCsrfTokenFromCookie();
    } catch {
      return null;
    } finally {
      inFlightCsrfPromise = null;
    }
  })();

  return inFlightCsrfPromise;
}

/**
 * Explicit API fetch helper for `/api/*` endpoints (avoids mutating read-only `window.fetch`):
 * - Resolves VITE_API_BASE_URL when frontend and backend are hosted on separate domains
 * - Includes credentials ('include') so HTTP-only session and CSRF cookies travel reliably
 * - Automatically attaches X-CSRF-Token on state-changing requests (including login & register)
 * - Refreshes stale CSRF tokens once on 403 CSRF_TOKEN_* responses
 */
export async function apiFetch(
  path: string,
  init?: RequestInit
): Promise<Response> {
  const resolvedUrl = getApiUrl(path);
  const method = (init?.method || 'GET').toUpperCase();
  const isStateChanging =
    method === 'POST' ||
    method === 'PUT' ||
    method === 'PATCH' ||
    method === 'DELETE';

  const buildHeaders = async (forceRefreshCsrf: boolean): Promise<Headers> => {
    const headers = new Headers(init?.headers || {});
    if (isStateChanging && !headers.has(CSRF_HEADER_NAME)) {
      const token = await ensureCsrfToken(forceRefreshCsrf);
      if (token) {
        headers.set(CSRF_HEADER_NAME, token);
      }
    }
    return headers;
  };

  const headers = await buildHeaders(false);
  const response = await callNativeFetch(resolvedUrl, {
    ...init,
    credentials: init?.credentials || 'include',
    headers,
  });

  if (isStateChanging && response.status === 403) {
    const cloned = response.clone();
    const errBody = (await cloned.json().catch(() => null)) as {
      errorCode?: string;
    } | null;
    const isOriginMismatch = errBody?.errorCode === 'CSRF_ORIGIN_MISMATCH';
    const isCsrfTokenError =
      errBody?.errorCode === 'CSRF_TOKEN_MISSING' ||
      errBody?.errorCode === 'CSRF_TOKEN_INVALID' ||
      (!errBody && !RAW_API_BASE_URL && !readCsrfTokenFromCookie());
    if (!isOriginMismatch && isCsrfTokenError) {
      clearCachedCsrfToken();
      const retryHeaders = await buildHeaders(true);
      const retryResponse = await callNativeFetch(resolvedUrl, {
        ...init,
        credentials: init?.credentials || 'include',
        headers: retryHeaders,
      });
      if (
        retryResponse.status === 401 &&
        typeof window !== 'undefined' &&
        !path.startsWith('/api/auth/')
      ) {
        window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
      }
      return retryResponse;
    }
  }

  if (
    response.status === 401 &&
    typeof window !== 'undefined' &&
    !path.startsWith('/api/auth/')
  ) {
    window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
  }

  return response;
}

export interface SignedDirectUploadResult {
  media: {
    id: string;
    provider: 'cloudinary' | 'local_dev_fallback';
    publicId: string;
    storageUrl: string;
    originalFilename: string;
    mimeType: string;
    mediaKind: 'video' | 'image';
    fileSizeBytes: number;
    durationSeconds: number | null;
    width: number | null;
    height: number | null;
    isPermanentCloud: boolean;
    createdAt: string;
    usageCount?: number;
    activeJobCount?: number;
  };
  mediaLibrary?: unknown[];
  activity?: unknown;
}

/**
 * Uploads a File directly from the browser to Cloudinary using a short-lived
 * backend-signed signature, then registers the verified asset in PostgreSQL.
 * Supports large video files (> 8 MB) without buffering base64 through Express.
 */
function isRetryableUploadError(err: unknown): boolean {
  // Network failures (TypeError from fetch) and 5xx responses are transient;
  // Render free-tier cold starts commonly surface as these.
  if (err instanceof TypeError) return true;
  const msg = err instanceof Error ? err.message : '';
  return /HTTP 5\d\d/.test(msg);
}

async function withUploadRetry<T>(
  label: string,
  fn: () => Promise<T>
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (!isRetryableUploadError(err)) throw err;
    await new Promise((r) => setTimeout(r, 1200));
    try {
      return await fn();
    } catch (retryErr) {
      throw new Error(
        `${label} failed after retry. The backend may be starting up (Render cold start) — please try again in a moment.`
      );
    }
  }
}

export async function uploadFileViaSignedCloudinary(params: {
  file: File;
  mimeType: string;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
}): Promise<SignedDirectUploadResult> {
  const sigRes = await withUploadRetry(
    'Signed upload token request',
    () =>
      apiFetch('/api/media/cloudinary-signature', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          originalFilename: params.file.name,
          mimeType: params.mimeType,
          fileSizeBytes: params.file.size,
        }),
      })
  );

  const sigData = await sigRes.json().catch(() => null);
  if (!sigRes.ok || !sigData?.success) {
    throw new Error(
      sigRes.status === 413
        ? 'File is too large for the server. Use a smaller file or ensure Cloudinary is configured for direct upload.'
        : sigData?.error || 'Failed to obtain signed Cloudinary upload token.'
    );
  }

  const formData = new FormData();
  formData.append('file', params.file);
  formData.append('api_key', String(sigData.apiKey));
  formData.append('timestamp', String(sigData.timestamp));
  formData.append('folder', String(sigData.folder));
  formData.append('public_id', String(sigData.publicId));
  formData.append('signature', String(sigData.signature));

  const cloudRes = await callNativeFetch(String(sigData.uploadUrl), {
    method: 'POST',
    body: formData,
  });

  const cloudData = (await cloudRes.json().catch(() => null)) as {
    secure_url?: string;
    public_id?: string;
    width?: number;
    height?: number;
    duration?: number;
    error?: { message?: string };
  } | null;

  if (!cloudRes.ok || !cloudData?.secure_url || !cloudData?.public_id) {
    throw new Error(
      cloudData?.error?.message ||
        `Direct Cloudinary upload failed (HTTP ${cloudRes.status}).`
    );
  }

  const registerRes = await withUploadRetry(
    'Media registration',
    () =>
      apiFetch('/api/media/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          originalFilename: params.file.name,
          mimeType: params.mimeType,
          fileSizeBytes: params.file.size,
          publicId: cloudData.public_id,
          storageUrl: cloudData.secure_url,
          durationSeconds: cloudData.duration ?? params.durationSeconds,
          width: cloudData.width ?? params.width,
          height: cloudData.height ?? params.height,
        }),
      })
  );

  const registerData = await registerRes.json().catch(() => null);
  if (!registerRes.ok || !registerData?.success) {
    throw new Error(
      registerData?.error || 'Failed to register uploaded Cloudinary media.'
    );
  }

  return registerData as SignedDirectUploadResult;
}
