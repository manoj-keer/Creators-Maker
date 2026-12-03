/**
 * YouTube (Google OAuth) environment configuration — isolated module.
 *
 * Reads only YOUTUBE_* variables plus the shared frontend/app URLs (imported
 * read-only from the existing config; never modified here). Missing
 * credentials never abort boot: endpoints report YOUTUBE_NOT_CONFIGURED and
 * the frontend shows a configuration notice instead of a connect button.
 */

export const YOUTUBE_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/yt-analytics.readonly',
] as const;

export const GOOGLE_OAUTH_AUTHORIZE_URL =
  'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_OAUTH_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

export const YOUTUBE_API_BASE = 'https://www.googleapis.com/youtube/v3';
export const YOUTUBE_UPLOAD_BASE = 'https://www.googleapis.com/upload/youtube/v3';
export const YOUTUBE_ANALYTICS_BASE = 'https://youtubeanalytics.googleapis.com/v2';

export interface YoutubeEnvConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  /** True only when every required credential is present. */
  configured: boolean;
  /** Names of the missing variables (names only — never values). */
  missing: string[];
}

function readTrimmed(name: string): string {
  const raw = process.env[name];
  return typeof raw === 'string' ? raw.trim() : '';
}

export function getYoutubeEnv(): YoutubeEnvConfig {
  const clientId = readTrimmed('YOUTUBE_CLIENT_ID');
  const clientSecret = readTrimmed('YOUTUBE_CLIENT_SECRET');
  const redirectUri = readTrimmed('YOUTUBE_REDIRECT_URI');
  const missing: string[] = [];
  if (!clientId) missing.push('YOUTUBE_CLIENT_ID');
  if (!clientSecret) missing.push('YOUTUBE_CLIENT_SECRET');
  if (!redirectUri) missing.push('YOUTUBE_REDIRECT_URI');
  return {
    clientId,
    clientSecret,
    redirectUri,
    configured: missing.length === 0,
    missing,
  };
}
