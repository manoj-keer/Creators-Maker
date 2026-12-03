/**
 * Isolated YouTube (Google) OAuth 2.0 service.
 *
 * Authorization-code flow executed entirely on the backend. Tokens are
 * encrypted at rest with the shared cryptoService (imported, never
 * modified). All HTTP calls accept an injected fetch implementation so
 * tests run fully mocked — no live Google calls in automated tests.
 */
import {
  decryptTokenAtRest,
  encryptTokenAtRest,
  generateSecureRandomToken,
  TokenDecryptionError,
} from './cryptoService.ts';
import {
  GOOGLE_OAUTH_AUTHORIZE_URL,
  GOOGLE_OAUTH_REVOKE_URL,
  GOOGLE_OAUTH_TOKEN_URL,
  YOUTUBE_API_BASE,
  YOUTUBE_SCOPES,
  getYoutubeEnv,
} from '../config/youtubeEnv.ts';

export type YoutubeFetchImpl = (
  input: string,
  init?: RequestInit
) => Promise<Response>;

const defaultFetch: YoutubeFetchImpl = (input, init) => fetch(input, init);

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const TOKEN_REFRESH_SKEW_MS = 5 * 60 * 1000;

export interface YoutubeOAuthState {
  w: string;
  n: string;
  e: number;
}

export interface YoutubeTokenSet {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date | null;
  scopes: string;
}

export interface YoutubeChannelIdentity {
  channelId: string;
  channelTitle: string;
  channelThumbnail: string;
}

export class YoutubeError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retriable: boolean;
  readonly detail?: string;

  constructor(
    code: string,
    message: string,
    options?: { status?: number; retriable?: boolean; detail?: string }
  ) {
    super(message);
    this.name = 'YoutubeError';
    this.code = code;
    this.status = options?.status ?? 500;
    this.retriable = options?.retriable ?? false;
    this.detail = options?.detail;
  }
}

export function youtubeNotConfiguredError(): YoutubeError {
  const env = getYoutubeEnv();
  return new YoutubeError(
    'YOUTUBE_NOT_CONFIGURED',
    'YouTube integration is not configured on this server.',
    {
      status: 503,
      retriable: false,
      detail: `Missing: ${env.missing.join(', ')}`,
    }
  );
}

/** Build the Google consent URL + encrypted state for a workspace. */
export function buildYoutubeAuthorizationUrl(workspaceId: string): {
  url: string;
  state: string;
} {
  const env = getYoutubeEnv();
  if (!env.configured) throw youtubeNotConfiguredError();
  const payload: YoutubeOAuthState = {
    w: workspaceId,
    n: generateSecureRandomToken(16),
    e: Date.now() + OAUTH_STATE_TTL_MS,
  };
  const state = encryptTokenAtRest(JSON.stringify(payload));
  const params = new URLSearchParams({
    client_id: env.clientId,
    redirect_uri: env.redirectUri,
    response_type: 'code',
    scope: [...YOUTUBE_SCOPES].join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state,
  });
  return { url: `${GOOGLE_OAUTH_AUTHORIZE_URL}?${params.toString()}`, state };
}

/** Validate + decode the OAuth state returned to the callback. */
export function parseYoutubeOAuthState(
  state: string | undefined,
  nowMs: number = Date.now()
): YoutubeOAuthState {
  if (!state || typeof state !== 'string') {
    throw new YoutubeError('YOUTUBE_INVALID_STATE', 'Missing OAuth state.', {
      status: 400,
    });
  }
  let payload: YoutubeOAuthState;
  try {
    payload = JSON.parse(decryptTokenAtRest(state)) as YoutubeOAuthState;
  } catch (err) {
    if (err instanceof TokenDecryptionError) {
      throw new YoutubeError(
        'YOUTUBE_INVALID_STATE',
        'OAuth state could not be verified.',
        { status: 400 }
      );
    }
    throw err;
  }
  if (
    !payload ||
    typeof payload.w !== 'string' ||
    typeof payload.n !== 'string' ||
    typeof payload.e !== 'number' ||
    !payload.w
  ) {
    throw new YoutubeError('YOUTUBE_INVALID_STATE', 'Malformed OAuth state.', {
      status: 400,
    });
  }
  if (payload.e < nowMs) {
    throw new YoutubeError(
      'YOUTUBE_STATE_EXPIRED',
      'OAuth authorization expired. Please reconnect.',
      { status: 400 }
    );
  }
  return payload;
}

async function readGoogleErrorBody(res: Response): Promise<{
  code: number;
  message: string;
  reason: string | null;
}> {
  let message = `Google API request failed (HTTP ${res.status}).`;
  let reason: string | null = null;
  try {
    const body = (await res.json()) as {
      error?: { code?: number; message?: string; errors?: Array<{ reason?: string; message?: string }> };
      error_description?: string;
    };
    if (body?.error && typeof body.error === 'object') {
      if (body.error.message) message = body.error.message;
      reason = body.error.errors?.[0]?.reason || null;
    } else if (typeof body?.error === 'string') {
      message = body.error_description || body.error;
      reason = body.error;
    }
  } catch {
    // Keep the generic message when the body is not JSON.
  }
  return { code: res.status, message, reason };
}

/**
 * Classify a Google API failure into an actionable YoutubeError.
 * Retriable: 500/502/503/504 + backendError. Everything auth/quota/
 * validation-related is permanent (no blind retry).
 */
export async function toYoutubeError(
  res: Response,
  fallbackCode: string
): Promise<YoutubeError> {
  const { code, message, reason } = await readGoogleErrorBody(res);
  const safeMessage = message.slice(0, 300);

  // Server-side credential failure (wrong YOUTUBE_CLIENT_ID / secret on this
  // server — Google answers the token endpoint with HTTP 401 invalid_client).
  // This is NEVER a user-side "reconnect your channel" situation: reconnecting
  // re-runs the same exchange with the same rejected credentials and loops
  // forever. Distinct code + operator-actionable message (names only, no values).
  if (reason === 'invalid_client') {
    return new YoutubeError(
      'YOUTUBE_OAUTH_CLIENT_INVALID',
      'The YouTube integration is misconfigured on this server (Google rejected the OAuth client credentials). Reconnecting cannot fix this — check the YOUTUBE_CLIENT_ID / YOUTUBE_CLIENT_SECRET server configuration.',
      { status: 503, retriable: false, detail: safeMessage }
    );
  }
  if (code === 401 || reason === 'authError' || reason === 'invalidCredentials') {
    return new YoutubeError(
      'YOUTUBE_AUTH_INVALID',
      'YouTube authorization is invalid or expired. Please reconnect your channel.',
      { status: 401, retriable: false, detail: safeMessage }
    );
  }
  if (code === 403 && (reason === 'quotaExceeded' || reason === 'rateLimitExceeded' || reason === 'dailyLimitExceeded')) {
    return new YoutubeError(
      'YOUTUBE_QUOTA_EXCEEDED',
      'YouTube API quota is exhausted. Quotas reset at midnight Pacific Time.',
      { status: 429, retriable: false, detail: safeMessage }
    );
  }
  if (code === 403 && reason === 'forbidden') {
    return new YoutubeError('YOUTUBE_FORBIDDEN', safeMessage, {
      status: 403,
      retriable: false,
    });
  }
  if ([500, 502, 503, 504].includes(code) || reason === 'backendError') {
    return new YoutubeError(fallbackCode, `YouTube service error: ${safeMessage}`, {
      status: 502,
      retriable: true,
      detail: `HTTP ${code}`,
    });
  }
  if (code === 404) {
    return new YoutubeError('YOUTUBE_NOT_FOUND', safeMessage, {
      status: 404,
      retriable: false,
    });
  }
  if (code >= 400 && code < 500) {
    return new YoutubeError(fallbackCode, safeMessage, {
      status: 400,
      retriable: false,
    });
  }
  return new YoutubeError(fallbackCode, safeMessage, {
    status: 502,
    retriable: false,
  });
}

async function postTokenForm(
  form: Record<string, string>,
  fetchImpl: YoutubeFetchImpl
): Promise<YoutubeTokenSet> {
  const env = getYoutubeEnv();
  if (!env.configured) throw youtubeNotConfiguredError();
  const res = await fetchImpl(GOOGLE_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
  });
  if (!res.ok) {
    const err = await toYoutubeError(res, 'YOUTUBE_TOKEN_EXCHANGE_FAILED');
    // Normalize token-endpoint failures to auth errors (never retry blindly),
    // but preserve retriability: a transient Google 5xx must stay retriable
    // so callers do NOT mark a still-valid authorization as expired.
    throw new YoutubeError(err.code, err.message, {
      status: err.status,
      retriable: err.retriable,
      detail: err.detail,
    });
  }
  const data = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
  };
  if (!data.access_token) {
    throw new YoutubeError(
      'YOUTUBE_TOKEN_EXCHANGE_FAILED',
      'Google did not return an access token.',
      { status: 502, retriable: false }
    );
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || null,
    expiresAt:
      typeof data.expires_in === 'number'
        ? new Date(Date.now() + data.expires_in * 1000)
        : null,
    scopes: data.scope || [...YOUTUBE_SCOPES].join(' '),
  };
}

/** Exchange an authorization code for tokens (callback step). */
export async function exchangeYoutubeCode(
  code: string,
  fetchImpl: YoutubeFetchImpl = defaultFetch
): Promise<YoutubeTokenSet> {
  const env = getYoutubeEnv();
  if (!env.configured) throw youtubeNotConfiguredError();
  return postTokenForm(
    {
      code,
      client_id: env.clientId,
      client_secret: env.clientSecret,
      redirect_uri: env.redirectUri,
      grant_type: 'authorization_code',
    },
    fetchImpl
  );
}

/** Refresh an access token using a stored refresh token. */
export async function refreshYoutubeAccessToken(
  refreshToken: string,
  fetchImpl: YoutubeFetchImpl = defaultFetch
): Promise<YoutubeTokenSet> {
  const env = getYoutubeEnv();
  if (!env.configured) throw youtubeNotConfiguredError();
  // Google may omit refresh_token on refresh: preserve the previous one.
  const refreshed = await postTokenForm(
    {
      refresh_token: refreshToken,
      client_id: env.clientId,
      client_secret: env.clientSecret,
      grant_type: 'refresh_token',
    },
    fetchImpl
  );
  return {
    ...refreshed,
    refreshToken: refreshed.refreshToken || refreshToken,
  };
}

/** Best-effort server-side revocation (failures never block disconnect). */
export async function revokeYoutubeToken(
  token: string,
  fetchImpl: YoutubeFetchImpl = defaultFetch
): Promise<boolean> {
  try {
    const res = await fetchImpl(
      `${GOOGLE_OAUTH_REVOKE_URL}?token=${encodeURIComponent(token)}`,
      { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }
    );
    return res.ok;
  } catch {
    return false;
  }
}

/** Resolve the authorized user's channel (channels.list mine=true, quota cost 1). */
export async function fetchOwnYoutubeChannel(
  accessToken: string,
  fetchImpl: YoutubeFetchImpl = defaultFetch
): Promise<YoutubeChannelIdentity> {
  const url =
    `${YOUTUBE_API_BASE}/channels?part=snippet&mine=true&maxResults=1`;
  const res = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw await toYoutubeError(res, 'YOUTUBE_CHANNEL_LOOKUP_FAILED');
  const data = (await res.json()) as {
    items?: Array<{
      id?: string;
      snippet?: { title?: string; thumbnails?: { default?: { url?: string } } };
    }>;
  };
  const item = data.items?.[0];
  if (!item?.id) {
    throw new YoutubeError(
      'YOUTUBE_NO_CHANNEL',
      'This Google account has no YouTube channel. Create one at youtube.com, then reconnect.',
      { status: 400, retriable: false }
    );
  }
  return {
    channelId: item.id,
    channelTitle: item.snippet?.title || 'YouTube channel',
    channelThumbnail: item.snippet?.thumbnails?.default?.url || '',
  };
}

export interface DecryptedYoutubeCredentials {
  accessToken: string;
  refreshToken: string;
}

export function decryptYoutubeCredentials(account: {
  encrypted_access_token: string;
  encrypted_refresh_token: string;
}): DecryptedYoutubeCredentials {
  try {
    return {
      accessToken: decryptTokenAtRest(account.encrypted_access_token),
      refreshToken: account.encrypted_refresh_token
        ? decryptTokenAtRest(account.encrypted_refresh_token)
        : '',
    };
  } catch {
    throw new YoutubeError(
      'YOUTUBE_TOKEN_UNREADABLE',
      'Stored YouTube credentials cannot be decrypted. Please reconnect your channel.',
      { status: 401, retriable: false }
    );
  }
}

/** True when the access token is missing, expired, or expiring within skew. */
export function isYoutubeTokenExpiring(
  tokenExpiresAt: string | Date | null,
  nowMs: number = Date.now()
): boolean {
  if (!tokenExpiresAt) return true;
  const ms = tokenExpiresAt instanceof Date ? tokenExpiresAt.getTime() : Date.parse(tokenExpiresAt);
  if (Number.isNaN(ms)) return true;
  return ms - nowMs <= TOKEN_REFRESH_SKEW_MS;
}
