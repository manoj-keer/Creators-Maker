import crypto from 'crypto';
import type { Request, Response, NextFunction, CookieOptions } from 'express';
import { getConfig } from '../config/env.ts';
import {
  dbRepository,
  type UserRecord,
  type WorkspacePreferencesRecord,
  type WorkspaceRecord,
} from '../db/repository.ts';
import { generateSecureRandomToken } from '../services/cryptoService.ts';

export const SESSION_COOKIE_NAME = 'cm_studio_session';
export const CSRF_COOKIE_NAME = 'cm_studio_csrf';
export const CSRF_HEADER_NAME = 'x-csrf-token';
const SESSION_DURATION_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export interface AuthenticatedRequest extends Request {
  user?: UserRecord;
  workspace?: WorkspaceRecord;
  preferences?: WorkspacePreferencesRecord;
  sessionTokenHash?: string;
}

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function parseCookies(cookieHeader?: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const pair of cookieHeader.split(';')) {
    const idx = pair.indexOf('=');
    if (idx > 0) {
      const k = pair.slice(0, idx).trim();
      const rawVal = pair.slice(idx + 1).trim();
      try {
        result[k] = decodeURIComponent(rawVal);
      } catch {
        result[k] = rawVal;
      }
    }
  }
  return result;
}

function isLoopbackHost(hostHeader: string): boolean {
  const host = hostHeader.split(':')[0].trim().toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

export function isHttpsRequest(req?: Request): boolean {
  if (!req) return false;
  if (req.secure) return true;

  const xfProto = req.headers['x-forwarded-proto'];
  const proto = Array.isArray(xfProto) ? xfProto[0] : xfProto;
  if (
    typeof proto === 'string' &&
    proto.split(',')[0].trim().toLowerCase() === 'https'
  ) {
    return true;
  }

  const forwarded = req.headers.forwarded;
  if (typeof forwarded === 'string' && /proto=https\b/i.test(forwarded)) {
    return true;
  }

  // Some reverse proxies (such as container nginx listening on HTTP :8080 behind Cloud Run TLS)
  // overwrite X-Forwarded-Proto with `http` ($scheme) while forwarding X-Forwarded-Host.
  // For non-loopback hosts when APP_URL is https:// (or matching-host Origin is https://),
  // cookies must still carry Secure + SameSite=None so iframe and HTTPS browsers persist them.
  const xfHostRaw = req.headers['x-forwarded-host'];
  const xfHost = (Array.isArray(xfHostRaw) ? xfHostRaw[0] : xfHostRaw || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const effectiveHost =
    xfHost || (req.headers.host || '').split(',')[0].trim().toLowerCase();

  if (effectiveHost && !isLoopbackHost(effectiveHost)) {
    if (getConfig().appUrl.toLowerCase().startsWith('https://')) {
      return true;
    }
    const originHeader = req.headers.origin;
    if (originHeader) {
      try {
        const parsedOrigin = new URL(originHeader);
        if (
          parsedOrigin.protocol === 'https:' &&
          parsedOrigin.host.toLowerCase() === effectiveHost
        ) {
          return true;
        }
      } catch {
        // Ignore malformed Origin header
      }
    }
  }

  return false;
}

type PartitionedCookieOptions = CookieOptions & { partitioned?: boolean };

function resolveCookieSecurity(res: Response, req?: Request): {
  secure: boolean;
  sameSite: 'none' | 'lax';
  partitioned?: boolean;
} {
  const isHttps = Boolean(res.locals?.isHttps) || isHttpsRequest(req);
  if (isHttps) {
    // HTTPS deployment & AI Studio cross-origin iframe require SameSite=None + Secure + Partitioned
    return { secure: true, sameSite: 'none', partitioned: true };
  }
  // Plain HTTP local dev/test cannot persist Secure cookies across non-TLS transports
  return { secure: false, sameSite: 'lax' };
}

export function setSessionCookie(
  res: Response,
  rawToken: string,
  req?: Request
): void {
  const { secure, sameSite, partitioned } = resolveCookieSecurity(res, req);
  const options: PartitionedCookieOptions = {
    path: '/',
    httpOnly: true,
    secure,
    sameSite,
    ...(partitioned ? { partitioned: true } : {}),
    maxAge: SESSION_DURATION_MS,
  };
  res.cookie(SESSION_COOKIE_NAME, rawToken, options);
}

export function clearSessionCookie(res: Response, req?: Request): void {
  const { secure, sameSite, partitioned } = resolveCookieSecurity(res, req);
  const options: PartitionedCookieOptions = {
    path: '/',
    httpOnly: true,
    secure,
    sameSite,
    ...(partitioned ? { partitioned: true } : {}),
  };
  res.clearCookie(SESSION_COOKIE_NAME, options);
}

/**
 * Generates an HMAC-SHA256 signed double-submit CSRF token (`nonce.signature`).
 */
export function generateCsrfToken(): string {
  const nonce = generateSecureRandomToken(24);
  const { sessionSecret } = getConfig();
  const signature = crypto
    .createHmac('sha256', sessionSecret)
    .update(nonce)
    .digest('hex');
  return `${nonce}.${signature}`;
}

export function verifySignedCsrfToken(token: unknown): boolean {
  if (typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [nonce, providedSig] = parts;
  if (!/^[0-9a-f]{48}$/i.test(nonce) || !/^[0-9a-f]{64}$/i.test(providedSig)) {
    return false;
  }

  const { sessionSecret } = getConfig();
  const expectedSig = crypto
    .createHmac('sha256', sessionSecret)
    .update(nonce)
    .digest('hex');

  const providedBuf = Buffer.from(providedSig, 'hex');
  const expectedBuf = Buffer.from(expectedSig, 'hex');
  if (providedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

export function setCsrfCookie(
  res: Response,
  csrfToken: string,
  req?: Request
): void {
  const { secure, sameSite, partitioned } = resolveCookieSecurity(res, req);
  const options: PartitionedCookieOptions = {
    path: '/',
    httpOnly: false, // Readable by same-origin JS and delivered via GET /api/auth/csrf for cross-origin SPA
    secure,
    sameSite,
    ...(partitioned ? { partitioned: true } : {}),
    maxAge: SESSION_DURATION_MS,
  };
  res.cookie(CSRF_COOKIE_NAME, csrfToken, options);
}

export function ensureCsrfCookieForRequest(req: Request, res: Response): string {
  const cookies = parseCookies(req.headers.cookie);
  const existing = cookies[CSRF_COOKIE_NAME];
  if (existing && verifySignedCsrfToken(existing)) {
    return existing;
  }
  const freshToken = generateCsrfToken();
  setCsrfCookie(res, freshToken, req);
  return freshToken;
}

/**
 * Validates double-submit CSRF cookie + X-CSRF-Token header on ALL state-changing API routes,
 * including authentication mutations (register, login, logout).
 */
export function requireCsrfProtection(
  req: Request,
  res: Response,
  next: NextFunction
) {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return next();
  }

  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[CSRF_COOKIE_NAME];
  const headerRaw = req.headers[CSRF_HEADER_NAME];
  const headerToken = Array.isArray(headerRaw) ? headerRaw[0] : headerRaw;

  if (!cookieToken || !headerToken) {
    console.warn('[CSRF] Blocked request missing CSRF cookie or header', {
      method,
      path: req.originalUrl,
      hasCookie: Boolean(cookieToken),
      hasHeader: Boolean(headerToken),
      hasOrigin: Boolean(req.headers.origin),
    });
    return res.status(403).json({
      success: false,
      errorCode: 'CSRF_TOKEN_MISSING',
      error: 'Missing CSRF security token. Please refresh and try again.',
    });
  }

  if (
    !verifySignedCsrfToken(cookieToken) ||
    !verifySignedCsrfToken(headerToken)
  ) {
    console.warn('[CSRF] Blocked request with invalid CSRF token signature', {
      method,
      path: req.originalUrl,
    });
    return res.status(403).json({
      success: false,
      errorCode: 'CSRF_TOKEN_INVALID',
      error: 'Invalid CSRF security token. Please refresh and try again.',
    });
  }

  const cookieBuf = Buffer.from(cookieToken, 'utf8');
  const headerBuf = Buffer.from(headerToken, 'utf8');
  if (
    cookieBuf.length !== headerBuf.length ||
    !crypto.timingSafeEqual(cookieBuf, headerBuf)
  ) {
    console.warn('[CSRF] Blocked request with mismatched CSRF token', {
      method,
      path: req.originalUrl,
    });
    return res.status(403).json({
      success: false,
      errorCode: 'CSRF_TOKEN_INVALID',
      error: 'CSRF security token mismatch. Please refresh and try again.',
    });
  }

  return next();
}

export async function issueUserSession(
  res: Response,
  userId: string,
  req?: Request
): Promise<string> {
  const rawToken = generateSecureRandomToken(32);
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_DURATION_MS);
  await dbRepository.createSession(tokenHash, userId, expiresAt);
  setSessionCookie(res, rawToken, req);
  return rawToken;
}

export async function resolveRequestSession(
  req: AuthenticatedRequest
): Promise<boolean> {
  const cookies = parseCookies(req.headers.cookie);
  const rawToken =
    cookies[SESSION_COOKIE_NAME] ||
    (req.headers['x-studio-session'] as string | undefined);

  if (!rawToken) return false;

  const tokenHash = hashSessionToken(rawToken);
  const user = await dbRepository.findValidSessionUser(tokenHash);
  if (!user) return false;

  const bundle = await dbRepository.getWorkspaceBundleForUser(user.id);
  if (!bundle) return false;
  req.user = bundle.user;
  req.workspace = bundle.workspace;
  req.preferences = bundle.preferences;
  req.sessionTokenHash = tokenHash;
  return true;
}

/**
 * Strict authentication middleware protecting private API routes.
 */
export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) {
  try {
    const valid = await resolveRequestSession(req);
    if (!valid || !req.user || !req.workspace) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized: Valid studio session required.',
      });
    }
    return next();
  } catch (err) {
    console.error('Authentication check failed:', err);
    return res.status(500).json({
      success: false,
      error: 'Internal authentication verification error.',
    });
  }
}
