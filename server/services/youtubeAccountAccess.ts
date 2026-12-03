/**
 * Isolated YouTube account credential resolution.
 *
 * Decrypts the stored access token, refreshes it when expired/expiring
 * (5-min skew), and persists the rotated credentials. All Google HTTP is
 * done through an injectable fetch so tests run fully mocked.
 */
import { encryptTokenAtRest } from './cryptoService.ts';
import {
  decryptYoutubeCredentials,
  isYoutubeTokenExpiring,
  refreshYoutubeAccessToken,
  YoutubeError,
  type YoutubeFetchImpl,
} from './youtubeOAuthService.ts';
import {
  getYoutubeAccountById,
  markYoutubeAccountStatus,
  updateYoutubeAccountTokens,
  type YoutubeDbClient,
} from '../db/youtubeRepository.ts';

const defaultFetch: YoutubeFetchImpl = (input, init) => fetch(input, init);

export interface YoutubeAccountAccess {
  accountId: string;
  channelId: string;
  channelTitle: string;
  accessToken: string;
}

/**
 * Resolve a usable access token for a workspace-owned YouTube account.
 * Throws YoutubeError (YOUTUBE_ACCOUNT_NOT_FOUND / YOUTUBE_AUTH_INVALID /
 * YOUTUBE_TOKEN_UNREADABLE / YOUTUBE_NOT_CONFIGURED /
 * YOUTUBE_OAUTH_CLIENT_INVALID / transient service errors). Only a dead user
 * grant marks the account row expired so the UI can prompt reconnect;
 * server-credential failures and transient errors never do.
 */
export async function resolveYoutubeAccountAccess(
  workspaceId: string,
  accountId: string,
  options?: { db?: YoutubeDbClient; fetchImpl?: YoutubeFetchImpl }
): Promise<YoutubeAccountAccess> {
  const db = options?.db;
  const fetchImpl = options?.fetchImpl || defaultFetch;
  const account = await getYoutubeAccountById(workspaceId, accountId, db);
  if (!account) {
    throw new YoutubeError(
      'YOUTUBE_ACCOUNT_NOT_FOUND',
      'This YouTube channel is no longer connected to the workspace.',
      { status: 404, retriable: false }
    );
  }
  const creds = decryptYoutubeCredentials({
    encrypted_access_token: account.encrypted_access_token,
    encrypted_refresh_token: account.encrypted_refresh_token,
  });

  if (!isYoutubeTokenExpiring(account.token_expires_at)) {
    return {
      accountId: account.id,
      channelId: account.channel_id,
      channelTitle: account.channel_title,
      accessToken: creds.accessToken,
    };
  }

  if (!creds.refreshToken) {
    await markYoutubeAccountStatus(
      workspaceId,
      account.id,
      'expired',
      'Access token expired and no refresh token is stored. Reconnect required.',
      db
    );
    throw new YoutubeError(
      'YOUTUBE_AUTH_INVALID',
      'YouTube authorization expired. Please reconnect your channel.',
      { status: 401, retriable: false }
    );
  }

  try {
    const refreshed = await refreshYoutubeAccessToken(creds.refreshToken, fetchImpl);
    await updateYoutubeAccountTokens(
      workspaceId,
      account.id,
      {
        encryptedAccessToken: encryptTokenAtRest(refreshed.accessToken),
        encryptedRefreshToken: refreshed.refreshToken
          ? encryptTokenAtRest(refreshed.refreshToken)
          : undefined,
        tokenExpiresAt: refreshed.expiresAt,
        scopes: refreshed.scopes,
      },
      db
    );
    return {
      accountId: account.id,
      channelId: account.channel_id,
      channelTitle: account.channel_title,
      accessToken: refreshed.accessToken,
    };
  } catch (err) {
    // Only a dead user grant marks the row expired. Server-side credential
    // failures (YOUTUBE_OAUTH_CLIENT_INVALID — Google rejected OUR client id /
    // secret, not the user's grant) and transient errors never do: the stored
    // authorization is still valid and self-heals once the server recovers.
    if (
      err instanceof YoutubeError &&
      !err.retriable &&
      err.code !== 'YOUTUBE_OAUTH_CLIENT_INVALID'
    ) {
      await markYoutubeAccountStatus(
        workspaceId,
        account.id,
        'expired',
        err.message.slice(0, 300),
        db
      ).catch(() => undefined);
    }
    throw err;
  }
}
