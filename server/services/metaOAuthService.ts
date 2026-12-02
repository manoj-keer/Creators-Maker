import { createHmac } from 'node:crypto';
import {
  formatSanitizedMetaErrorDetail,
  getConfig,
  redactSensitiveText,
} from '../config/env.ts';
import {
  dbRepository,
  type DiscoveredFacebookPage,
  type PlatformId,
  type PublicConnectedAccountDTO,
  toPublicSocialAccountDTO,
} from '../db/repository.ts';
import {
  encryptTokenAtRest,
  generateSecureRandomToken,
} from './cryptoService.ts';

const FACEBOOK_PAGE_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'business_management',
];

const INSTAGRAM_CREATOR_SCOPES = [
  'instagram_basic',
  'instagram_content_publish',
  'pages_show_list',
  'pages_read_engagement',
  'business_management',
];

const REQUIRED_FACEBOOK_PUBLISHING_SCOPES = [
  'pages_show_list',
  'pages_manage_posts',
];

const REQUIRED_INSTAGRAM_PUBLISHING_SCOPES = [
  'instagram_basic',
  'instagram_content_publish',
];

const META_GRAPH_TIMEOUT_MS = 15000;

export type MetaAuthMode =
  | 'facebook_login_for_business'
  | 'classic_facebook_login';

export interface OAuthInitiationResult {
  configured: boolean;
  authorizationUrl?: string;
  state?: string;
  requiredScopes: string[];
  redirectUri: string;
  graphApiVersion: string;
  authMode: MetaAuthMode;
  usesConfigId: boolean;
  message?: string;
}

export interface OAuthCallbackOutcome {
  success: boolean;
  platform?: PlatformId;
  workspaceId?: string;
  status?: string;
  errorCode?: string;
  errorMessage?: string;
}

export const metaOAuthService = {
  getMetaIntegrationConfigStatus() {
    const { meta } = getConfig();
    return {
      isConfigured: meta.isConfigured,
      graphApiVersion: meta.graphApiVersion,
      redirectUri: meta.redirectUri,
      facebookScopes: FACEBOOK_PAGE_SCOPES,
      instagramScopes: INSTAGRAM_CREATOR_SCOPES,
      hasFacebookConfigId: Boolean(meta.facebookConfigId),
      hasInstagramConfigId: Boolean(meta.instagramConfigId),
      hasInstagramSystemUserConfig: meta.hasInstagramSystemUserConfig,
      redirectUriIsHttps: meta.redirectUri.startsWith('https://'),
      facebookAuthMode: (meta.facebookConfigId
        ? 'facebook_login_for_business'
        : 'classic_facebook_login') as MetaAuthMode,
      instagramAuthMode: (meta.instagramConfigId
        ? 'facebook_login_for_business'
        : 'classic_facebook_login') as MetaAuthMode,
    };
  },

  /**
   * Initiates official Meta OAuth flow and persists a one-time state record with 10-minute expiry.
   */
  async initiateOAuth(params: {
    workspaceId: string;
    userId: string;
    platform: PlatformId;
  }): Promise<OAuthInitiationResult> {
    const { meta } = getConfig();
    const scopes =
      params.platform === 'instagram'
        ? INSTAGRAM_CREATOR_SCOPES
        : FACEBOOK_PAGE_SCOPES;
    const configId =
      params.platform === 'instagram'
        ? meta.instagramConfigId
        : meta.facebookConfigId;
    const usesConfigId = Boolean(configId);
    const authMode: MetaAuthMode = usesConfigId
      ? 'facebook_login_for_business'
      : 'classic_facebook_login';

    const stateToken = generateSecureRandomToken(24);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    await dbRepository.createOAuthState({
      stateToken,
      workspaceId: params.workspaceId,
      userId: params.userId,
      platform: params.platform,
      redirectUri: meta.redirectUri,
      consumed: false,
      expiresAt,
      createdAt: new Date().toISOString(),
    });

    if (!meta.isConfigured) {
      return {
        configured: false,
        state: stateToken,
        requiredScopes: scopes,
        redirectUri: meta.redirectUri,
        graphApiVersion: meta.graphApiVersion,
        authMode,
        usesConfigId,
        message:
          'Meta OAuth credentials (META_APP_ID and META_APP_SECRET) are not configured on the server. Add them to your environment secrets to launch the live Meta authorization dialog.',
      };
    }

    const query = new URLSearchParams({
      client_id: meta.appId,
      redirect_uri: meta.redirectUri,
      state: stateToken,
      response_type: 'code',
    });

    if (usesConfigId) {
      // Facebook Login for Business uses a Dashboard Configuration ID (config_id)
      // and requires omitting the `scope` parameter so Meta applies the config's permissions.
      query.set('config_id', configId);
      query.set('override_default_response_type', 'true');
    } else {
      query.set('scope', scopes.join(','));
    }

    const authorizationUrl = `https://www.facebook.com/${meta.graphApiVersion}/dialog/oauth?${query.toString()}`;

    return {
      configured: true,
      authorizationUrl,
      state: stateToken,
      requiredScopes: scopes,
      redirectUri: meta.redirectUri,
      graphApiVersion: meta.graphApiVersion,
      authMode,
      usesConfigId,
    };
  },

  /**
   * Connect the one Instagram Professional account configured for this
   * deployment with a Meta System User Access Token (SUAT). The token is read
   * only from backend environment secrets and encrypted before persistence.
   * This is intentionally separate from Facebook's existing OAuth flow.
   */
  async connectInstagramSystemUserAccount(params: {
    workspaceId: string;
    userEmail: string;
  }): Promise<PublicConnectedAccountDTO> {
    try {
      return await this.connectInstagramSystemUserAccountInner(params);
    } catch (err: unknown) {
      const message =
        err instanceof Error
          ? err.message
          : 'Failed to connect the configured Instagram account.';
      // Persist the failure so Connected Platforms can display the exact reason
      // on reload (mirrors the Facebook OAuth error path).
      try {
        await dbRepository.upsertSocialAccount(params.workspaceId, 'instagram', {
          status: 'error',
          lastErrorMessage: message,
        });
        await dbRepository.appendActivity(
          params.workspaceId,
          'Instagram system-user connection failed',
          message.slice(0, 300),
          'oauth_error'
        );
        await dbRepository.createNotification({
          workspaceId: params.workspaceId,
          category: 'account_connection',
          severity: 'error',
          title: 'Instagram connection failed',
          message,
          platform: 'instagram',
        });
      } catch {
        // Persistence of the error record must never mask the original error
      }
      throw err;
    }
  },

  async connectInstagramSystemUserAccountInner(params: {
    workspaceId: string;
    userEmail: string;
  }): Promise<PublicConnectedAccountDTO> {
    const { meta } = getConfig();
    const accessToken = meta.instagramSystemUserAccessToken;
    const instagramAccountId = meta.instagramAccountId;

    if (
      !meta.instagramSystemUserOwnerEmail ||
      params.userEmail.trim().toLowerCase() !== meta.instagramSystemUserOwnerEmail
    ) {
      throw new Error(
        'This Instagram system-user connection is restricted to the configured CM Studio account owner.'
      );
    }

    if (!meta.isConfigured) {
      throw new Error(
        'Meta App credentials are not configured on the backend.'
      );
    }
    if (!accessToken || !instagramAccountId) {
      throw new Error(
        'Instagram Unified Login is not configured on the backend. Add META_INSTAGRAM_SYSTEM_USER_ACCESS_TOKEN and META_INSTAGRAM_ACCOUNT_ID to the backend environment.'
      );
    }
    if (!/^\d{5,30}$/.test(instagramAccountId)) {
      throw new Error(
        'META_INSTAGRAM_ACCOUNT_ID must be a numeric Instagram account ID.'
      );
    }

    // Multi-customer protection: the SUAT path connects the deployment owner's
    // single configured asset. Never silently overwrite an existing OAuth
    // connection (an independent customer's authorization) with the
    // deployment SUAT. The owner must disconnect first (explicit action).
    // Legacy rows predate tokenType: OAuth Instagram rows always carry a Page
    // token and/or discovered Pages, while SUAT rows never do — use that to
    // tell a legacy SUAT reconnect (allowed) from an OAuth connection (kept).
    {
      const existingRows = await dbRepository.listSocialAccounts(
        params.workspaceId
      );
      const existingIg = existingRows.find((a) => a.platform === 'instagram');
      const looksLikeOAuthConnection =
        existingIg?.tokenType === 'USER' ||
        existingIg?.tokenType === 'PAGE' ||
        (existingIg?.tokenType !== 'SYSTEM_USER' &&
          (Boolean(existingIg?.encryptedPageAccessToken) ||
            (existingIg?.availablePages || []).length > 0 ||
            Boolean(existingIg?.selectedFacebookPageId)));
      if (
        existingIg &&
        existingIg.status === 'connected' &&
        existingIg.encryptedUserAccessToken &&
        looksLikeOAuthConnection &&
        existingIg.platformAccountId &&
        existingIg.platformAccountId !== instagramAccountId
      ) {
        throw new Error(
          'This workspace already has an Instagram account connected via OAuth. Disconnect it first before connecting the deployment System User account.'
        );
      }
    }

    const appSecretProof = createHmac('sha256', meta.appSecret)
      .update(accessToken)
      .digest('hex');

    // Inspect the SUAT with the app's own access token. Unlike the legacy
    // Facebook user-token flow, SUAT permissions are not validated through
    // /me/permissions.
    const debugUrl = new URL(
      `https://graph.facebook.com/${meta.graphApiVersion}/debug_token`
    );
    debugUrl.searchParams.set('input_token', accessToken);
    // Meta documents the app access token as an `access_token` query parameter
    // for /debug_token. Send it there (Bearer app tokens are not documented
    // for this endpoint and can be rejected).
    const appAccessToken = `${meta.appId}|${meta.appSecret}`;
    debugUrl.searchParams.set('access_token', appAccessToken);
    const debugRes = await fetch(debugUrl.toString(), {
      signal: AbortSignal.timeout(META_GRAPH_TIMEOUT_MS),
    });
    const debugPayload = (await debugRes.json().catch(() => ({}))) as {
      data?: {
        app_id?: string;
        type?: string;
        is_valid?: boolean;
        expires_at?: number;
        data_access_expires_at?: number;
        scopes?: string[];
        granular_scopes?: Array<{ scope?: string }>;
      };
      error?: {
        message?: string;
        code?: number;
        error_subcode?: number;
        type?: string;
        error_user_title?: string;
        error_user_msg?: string;
      };
      fbtrace_id?: string;
    };
    if (!debugRes.ok || !debugPayload.data) {
      // D1: persist the full sanitized Meta detail (subcode, trace ID, user
      // message, HTTP status) so production failures are diagnosable from
      // the stored error alone. Only allowlisted fields, never secrets.
      const metaDetail = formatSanitizedMetaErrorDetail(
        debugRes.status,
        debugPayload
      );
      throw new Error(
        `Meta could not validate the System User token. Confirm it was generated for this app and that META_APP_ID / META_APP_SECRET match the app that issued it. Meta error (${metaDetail}).`
      );
    }
    // The SUAT must belong to the configured app. A token generated for a
    // different app validates as a token but is unusable for this app.
    if (
      debugPayload.data.app_id &&
      String(debugPayload.data.app_id) !== String(meta.appId)
    ) {
      throw new Error(
        'The configured System User token was generated for a different Meta app than META_APP_ID. Generate a new SUAT for this app and update META_INSTAGRAM_SYSTEM_USER_ACCESS_TOKEN.'
      );
    }
    if (debugPayload.data.is_valid === false) {
      throw new Error('The configured Meta System User token is invalid or revoked.');
    }
    // SUAT permissions may be reported via legacy `scopes` or
    // `granular_scopes`; accept either.
    const grantedScopes = Array.from(
      new Set([
        ...(debugPayload.data.scopes || []),
        ...((debugPayload.data.granular_scopes || [])
          .map((g) => g.scope)
          .filter((scope): scope is string => Boolean(scope))),
      ])
    );
    const requiredScopes = [
      'instagram_basic',
      'instagram_content_publish',
    ];
    const missingScopes = requiredScopes.filter(
      (scope) => !grantedScopes.includes(scope)
    );
    if (missingScopes.length > 0) {
      throw new Error(
        `The System User token is missing required Instagram permission(s): ${missingScopes.join(', ')}. Generate a new token with these permissions selected.`
      );
    }

    const profileUrl = new URL(
      `https://graph.facebook.com/${meta.graphApiVersion}/${encodeURIComponent(instagramAccountId)}`
    );
    profileUrl.searchParams.set('fields', 'id,username,name');
    profileUrl.searchParams.set('appsecret_proof', appSecretProof);

    const profileRes = await fetch(profileUrl.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(META_GRAPH_TIMEOUT_MS),
    });
    const profileData = (await profileRes.json().catch(() => ({}))) as {
      id?: string;
      username?: string;
      name?: string;
      account_type?: string;
      error?: {
        message?: string;
        type?: string;
        code?: number;
        error_subcode?: number;
        error_user_title?: string;
        error_user_msg?: string;
      };
      fbtrace_id?: string;
    };

    if (!profileRes.ok || !profileData.id) {
      // D1: previously only the message was kept (code/subcode/trace lost).
      const providerDetail = profileData.error
        ? formatSanitizedMetaErrorDetail(profileRes.status, profileData)
        : 'Meta could not verify the configured Instagram account.';
      throw new Error(
        `Instagram account verification failed. Check the SUAT asset assignment, account ID, and instagram_basic permission. Meta said: ${providerDetail}`
      );
    }

    const handle = profileData.username ? `@${profileData.username}` : profileData.id;
    const encryptedToken = encryptTokenAtRest(accessToken);
    const nowIso = new Date().toISOString();
    const updated = await dbRepository.upsertSocialAccount(
      params.workspaceId,
      'instagram',
      {
        status: 'connected',
        platformAccountId: profileData.id,
        accountName: profileData.name || handle,
        accountHandle: handle,
        accountType: 'Instagram Professional',
        selectedFacebookPageId: null,
        selectedFacebookPageName: null,
        availablePages: [],
        grantedScopes,
        encryptedUserAccessToken: encryptedToken,
        encryptedPageAccessToken: null,
        tokenExpiresAt:
          debugPayload.data.expires_at && debugPayload.data.expires_at > 0
            ? new Date(debugPayload.data.expires_at * 1000).toISOString()
            : null,
        tokenType: 'SYSTEM_USER',
        tokenIssuedAt: nowIso,
        dataAccessExpiresAt:
          debugPayload.data.data_access_expires_at &&
          debugPayload.data.data_access_expires_at > 0
            ? new Date(
                debugPayload.data.data_access_expires_at * 1000
              ).toISOString()
            : null,
        metaAppId: meta.appId,
        lastValidatedAt: nowIso,
        lastRefreshAttemptAt: null,
        lastRefreshResult: null,
        connectedAt: nowIso,
        disconnectedAt: null,
        lastErrorMessage: null,
      }
    );

    await dbRepository.appendActivity(
      params.workspaceId,
      'Connected Instagram Professional Account',
      `${handle} connected using the configured Meta System User token`,
      'oauth_connected'
    );

    return toPublicSocialAccountDTO(updated);
  },

  /**
   * Validates callback parameters, consumes one-time state, exchanges code on backend,
   * discovers Facebook Pages & Instagram Creator accounts, and encrypts tokens at rest.
   */
  async handleCallback(query: {
    code?: string;
    state?: string;
    error?: string;
    error_reason?: string;
    error_description?: string;
  }): Promise<OAuthCallbackOutcome> {
    if (!query.state || typeof query.state !== 'string') {
      return {
        success: false,
        errorCode: 'MISSING_STATE',
        errorMessage:
          'Missing OAuth state parameter. Callback rejected to prevent CSRF.',
      };
    }

    const stateRecord = await dbRepository.validateAndConsumeOAuthState(
      query.state
    );
    if (!stateRecord) {
      return {
        success: false,
        errorCode: 'INVALID_OR_EXPIRED_STATE',
        errorMessage:
          'Invalid, expired, or already-used OAuth state token. Please initiate connection again.',
      };
    }

    const { workspaceId, platform } = stateRecord;

    // Handle user-denied permissions or provider error
    if (query.error) {
      const deniedMsg =
        query.error_reason === 'user_denied'
          ? 'Authorization was cancelled or required permissions were declined in the Meta dialog.'
          : query.error_description || `Meta OAuth error: ${query.error}`;

      await dbRepository.upsertSocialAccount(workspaceId, platform, {
        status: 'error',
        lastErrorMessage: deniedMsg,
      });

      await dbRepository.appendActivity(
        workspaceId,
        `${platform === 'instagram' ? 'Instagram' : 'Facebook'} OAuth cancelled`,
        deniedMsg,
        'oauth_error'
      );

      await dbRepository.createNotification({
        workspaceId,
        category: 'account_connection',
        severity: 'warning',
        title: `${
          platform === 'instagram' ? 'Instagram' : 'Facebook'
        } connection incomplete`,
        message: deniedMsg,
        platform,
      });

      return {
        success: false,
        platform,
        workspaceId,
        errorCode: 'PERMISSION_DENIED',
        errorMessage: deniedMsg,
      };
    }

    if (!query.code || typeof query.code !== 'string') {
      return {
        success: false,
        platform,
        workspaceId,
        errorCode: 'MISSING_CODE',
        errorMessage: 'Missing authorization code in Meta OAuth callback.',
      };
    }

    const { meta } = getConfig();
    if (!meta.isConfigured) {
      return {
        success: false,
        platform,
        workspaceId,
        errorCode: 'META_NOT_CONFIGURED',
        errorMessage:
          'Server is missing META_APP_ID or META_APP_SECRET environment variables.',
      };
    }

    try {
      // 1. Exchange short-lived authorization code for user access token
      const tokenParams = new URLSearchParams({
        client_id: meta.appId,
        client_secret: meta.appSecret,
        redirect_uri: stateRecord.redirectUri,
        code: query.code,
      });

      const tokenRes = await fetch(
        `https://graph.facebook.com/${meta.graphApiVersion}/oauth/access_token?${tokenParams.toString()}`,
        { signal: AbortSignal.timeout(META_GRAPH_TIMEOUT_MS) }
      );
      if (!tokenRes.ok) {
        const errBody = await tokenRes.text();
        console.error(
          'Meta token exchange error:',
          redactSensitiveText(errBody.slice(0, 250))
        );
        throw new Error(
          'Failed to exchange authorization code with Meta Graph API.'
        );
      }

      const tokenData = (await tokenRes.json()) as {
        access_token: string;
        expires_in?: number;
      };

      // 2. Exchange for long-lived user access token (~60 days).
      // NEVER silently fall back to the short-lived token: short-lived user
      // tokens (and Page tokens derived from them) expire within hours and
      // force constant reconnection. Fail the connection instead so the
      // user retries while the exchange can still succeed.
      const longLivedParams = new URLSearchParams({
        grant_type: 'fb_exchange_token',
        client_id: meta.appId,
        client_secret: meta.appSecret,
        fb_exchange_token: tokenData.access_token,
      });

      const longRes = await fetch(
        `https://graph.facebook.com/${meta.graphApiVersion}/oauth/access_token?${longLivedParams.toString()}`,
        { signal: AbortSignal.timeout(META_GRAPH_TIMEOUT_MS) }
      );
      const longData = (await longRes.json().catch(() => ({}))) as {
        access_token?: string;
        expires_in?: number;
        error?: { message?: string; code?: number };
      };
      if (!longRes.ok || !longData.access_token) {
        const metaDetail = longData.error?.message
          ? ` Meta error (code ${longData.error.code ?? 'unknown'}): ${redactSensitiveText(longData.error.message)}`
          : '';
        throw new Error(
          `Failed to exchange for a long-lived user token. Short-lived tokens expire within hours and are not stored.${metaDetail} Please retry the connection.`
        );
      }
      const userAccessToken = longData.access_token;
      const expiresInSeconds = longData.expires_in || 5184000;

      const tokenIssuedAt = new Date().toISOString();
      const tokenExpiresAt = new Date(
        Date.now() + expiresInSeconds * 1000
      ).toISOString();
      const encryptedUserToken = encryptTokenAtRest(userAccessToken);

      // 2b. Capture authoritative token metadata (type, app, data-access
      // expiry) via debug_token. Never invent expiry: null means Meta did
      // not supply it.
      let tokenType: string | null = 'USER';
      let dataAccessExpiresAt: string | null = null;
      try {
        const dbgUrl = new URL(
          `https://graph.facebook.com/${meta.graphApiVersion}/debug_token`
        );
        dbgUrl.searchParams.set('input_token', userAccessToken);
        dbgUrl.searchParams.set(
          'access_token',
          `${meta.appId}|${meta.appSecret}`
        );
        const dbgRes = await fetch(dbgUrl.toString(), {
          signal: AbortSignal.timeout(META_GRAPH_TIMEOUT_MS),
        });
        const dbgData = (await dbgRes.json().catch(() => ({}))) as {
          data?: {
            type?: string;
            expires_at?: number;
            data_access_expires_at?: number;
          };
        };
        if (dbgRes.ok && dbgData.data) {
          if (dbgData.data.type) tokenType = String(dbgData.data.type);
          if (
            dbgData.data.data_access_expires_at &&
            dbgData.data.data_access_expires_at > 0
          ) {
            dataAccessExpiresAt = new Date(
              dbgData.data.data_access_expires_at * 1000
            ).toISOString();
          }
        }
      } catch {
        // Metadata capture is best-effort; connection proceeds without it
      }

      // 3. Inspect granted permissions (/me/permissions)
      const permRes = await fetch(
        `https://graph.facebook.com/${meta.graphApiVersion}/me/permissions?access_token=${encodeURIComponent(
          userAccessToken
        )}`,
        { signal: AbortSignal.timeout(META_GRAPH_TIMEOUT_MS) }
      );
      const grantedScopes: string[] = [];
      if (permRes.ok) {
        const permJson = (await permRes.json()) as {
          data?: Array<{ permission: string; status: string }>;
        };
        for (const p of permJson.data || []) {
          if (p.status === 'granted') {
            grantedScopes.push(p.permission);
          }
        }
      }

      {
        const requiredScopes =
          platform === 'instagram'
            ? REQUIRED_INSTAGRAM_PUBLISHING_SCOPES
            : REQUIRED_FACEBOOK_PUBLISHING_SCOPES;
        const missingScopes = requiredScopes.filter(
          (scope) => !grantedScopes.includes(scope)
        );
        if (missingScopes.length > 0) {
          const scopeMsg = `Missing required Meta publishing permission(s): ${missingScopes.join(
            ', '
          )}. Reconnect and approve all requested permissions in the Meta authorization dialog.`;
          await dbRepository.upsertSocialAccount(workspaceId, platform, {
            status: 'error',
            grantedScopes,
            lastErrorMessage: scopeMsg,
          });
          await dbRepository.appendActivity(
            workspaceId,
            `${platform === 'instagram' ? 'Instagram' : 'Facebook'} OAuth missing permissions`,
            `Missing: ${missingScopes.join(', ')}`,
            'oauth_error'
          );
          return {
            success: false,
            platform,
            workspaceId,
            errorCode: 'MISSING_REQUIRED_SCOPES',
            errorMessage: scopeMsg,
          };
        }
      }

      // 4. Discover authorized Facebook Pages and linked Instagram professional accounts
      const pagesUrl = `https://graph.facebook.com/${meta.graphApiVersion}/me/accounts?fields=id,name,category,access_token,instagram_business_account{id,username,name,account_type}&access_token=${encodeURIComponent(
        userAccessToken
      )}`;
      const pagesRes = await fetch(pagesUrl, {
        signal: AbortSignal.timeout(META_GRAPH_TIMEOUT_MS),
      });
      if (!pagesRes.ok) {
        const errText = await pagesRes.text().catch(() => '');
        let metaDetail = '';
        try {
          const parsed = JSON.parse(errText) as {
            error?: { message?: string; code?: number };
          };
          if (parsed.error?.message) {
            metaDetail = ` Meta error (code ${parsed.error.code ?? 'unknown'}): ${redactSensitiveText(parsed.error.message)}`;
          }
        } catch {
          // Non-JSON error body; keep generic message
        }
        throw new Error(
          `Failed to fetch authorized Facebook Pages from Meta Graph API.${metaDetail} Ensure pages_show_list and pages_manage_posts were granted during the Meta authorization dialog (check the Facebook Login for Business configuration if one is in use).`
        );
      }

      const pagesJson = (await pagesRes.json()) as {
        data?: Array<{
          id: string;
          name: string;
          category?: string;
          access_token?: string;
          instagram_business_account?: {
            id: string;
            username?: string;
            name?: string;
            account_type?: string;
          };
        }>;
      };

      const rawPages = pagesJson.data || [];
      if (rawPages.length === 0) {
        const noPageMsg =
          'No authorized Facebook Pages were found on this Meta account. Ensure you selected at least one Facebook Page during the Meta OAuth permission prompt.';
        await dbRepository.upsertSocialAccount(workspaceId, platform, {
          status: 'error',
          grantedScopes,
          lastErrorMessage: noPageMsg,
        });
        return {
          success: false,
          platform,
          workspaceId,
          errorCode: 'NO_AUTHORIZED_PAGES',
          errorMessage: noPageMsg,
        };
      }

      const discoveredPages: DiscoveredFacebookPage[] = rawPages.map((p) => ({
        id: p.id,
        name: p.name,
        category: p.category,
        encryptedPageToken: p.access_token
          ? encryptTokenAtRest(p.access_token)
          : '',
        instagramBusinessAccountId: p.instagram_business_account?.id,
      }));

      const nowIso = new Date().toISOString();

      if (platform === 'facebook') {
        if (discoveredPages.length === 1) {
          const single = discoveredPages[0];
          if (!single.encryptedPageToken) {
            const missingPageTokenMsg = `Meta did not return a Page access token for "${single.name}". Ensure you have full publishing permissions on this Page and approved pages_manage_posts during OAuth.`;
            await dbRepository.upsertSocialAccount(workspaceId, 'facebook', {
              status: 'error',
              availablePages: discoveredPages,
              grantedScopes,
              lastErrorMessage: missingPageTokenMsg,
            });
            return {
              success: false,
              platform: 'facebook',
              workspaceId,
              errorCode: 'MISSING_PAGE_ACCESS_TOKEN',
              errorMessage: missingPageTokenMsg,
            };
          }
          await dbRepository.upsertSocialAccount(workspaceId, 'facebook', {
            status: 'connected',
            platformAccountId: single.id,
            accountName: single.name,
            accountHandle: `Page ID: ${single.id}`,
            accountType: single.category || 'Facebook Page',
            selectedFacebookPageId: single.id,
            selectedFacebookPageName: single.name,
            availablePages: discoveredPages,
            grantedScopes,
            encryptedUserAccessToken: encryptedUserToken,
            encryptedPageAccessToken: single.encryptedPageToken,
            tokenExpiresAt,
            tokenType: 'PAGE',
            tokenIssuedAt,
            dataAccessExpiresAt,
            metaAppId: meta.appId,
            lastValidatedAt: nowIso,
            lastRefreshAttemptAt: null,
            lastRefreshResult: null,
            connectedAt: nowIso,
            disconnectedAt: null,
            lastErrorMessage: null,
          });
          await dbRepository.appendActivity(
            workspaceId,
            'Connected Facebook Page',
            `${single.name} (${single.id})`,
            'oauth_connected'
          );
          return {
            success: true,
            platform: 'facebook',
            workspaceId,
            status: 'connected',
          };
        } else {
          // Multiple pages found: allow user to select which Page to connect
          await dbRepository.upsertSocialAccount(workspaceId, 'facebook', {
            status: 'pending_page_selection',
            availablePages: discoveredPages,
            grantedScopes,
            encryptedUserAccessToken: encryptedUserToken,
            tokenExpiresAt,
            tokenType: 'USER',
            tokenIssuedAt,
            dataAccessExpiresAt,
            metaAppId: meta.appId,
            lastValidatedAt: nowIso,
            lastRefreshAttemptAt: null,
            lastRefreshResult: null,
            lastErrorMessage: null,
          });
          return {
            success: true,
            platform: 'facebook',
            workspaceId,
            status: 'pending_page_selection',
          };
        }
      }

      // Instagram Creator / Professional Account Discovery & Eligibility Verification
      const pageWithIg = rawPages.find(
        (p) => p.instagram_business_account && p.instagram_business_account.id
      );

      if (!pageWithIg || !pageWithIg.instagram_business_account) {
        const igMissingMsg =
          'No eligible Instagram Creator or Business account is linked to your authorized Facebook Page. Personal Instagram accounts are not supported by the Meta Content Publishing API.';
        await dbRepository.upsertSocialAccount(workspaceId, 'instagram', {
          status: 'error',
          availablePages: discoveredPages,
          grantedScopes,
          lastErrorMessage: igMissingMsg,
        });
        return {
          success: false,
          platform: 'instagram',
          workspaceId,
          errorCode: 'INELIGIBLE_INSTAGRAM_ACCOUNT',
          errorMessage: igMissingMsg,
        };
      }

      const ig = pageWithIg.instagram_business_account;
      const acctType = ig.account_type || 'CREATOR';
      const handle = ig.username ? `@${ig.username}` : ig.id;

      await dbRepository.upsertSocialAccount(workspaceId, 'instagram', {
        status: 'connected',
        platformAccountId: ig.id,
        accountName: ig.name || handle,
        accountHandle: handle,
        accountType: `Instagram ${acctType}`,
        selectedFacebookPageId: pageWithIg.id,
        selectedFacebookPageName: pageWithIg.name,
        availablePages: discoveredPages,
        grantedScopes,
        encryptedUserAccessToken: encryptedUserToken,
        encryptedPageAccessToken: pageWithIg.access_token
          ? encryptTokenAtRest(pageWithIg.access_token)
          : encryptedUserToken,
        tokenExpiresAt,
        tokenType: 'PAGE',
        tokenIssuedAt,
        dataAccessExpiresAt,
        metaAppId: meta.appId,
        lastValidatedAt: nowIso,
        lastRefreshAttemptAt: null,
        lastRefreshResult: null,
        connectedAt: nowIso,
        disconnectedAt: null,
        lastErrorMessage: null,
      });

      await dbRepository.appendActivity(
        workspaceId,
        'Connected Instagram Creator Account',
        `${handle} linked via ${pageWithIg.name}`,
        'oauth_connected'
      );

      return {
        success: true,
        platform: 'instagram',
        workspaceId,
        status: 'connected',
      };
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Unexpected Meta OAuth callback failure.';
      await dbRepository.upsertSocialAccount(workspaceId, platform, {
        status: 'error',
        lastErrorMessage: msg,
      });
      return {
        success: false,
        platform,
        workspaceId,
        errorCode: 'EXCHANGE_FAILED',
        errorMessage: msg,
      };
    }
  },

  /**
   * Selects a specific Facebook Page from the discovered authorized Pages list.
   */
  async selectFacebookPage(params: {
    workspaceId: string;
    pageId: string;
  }): Promise<PublicConnectedAccountDTO> {
    const accounts = await dbRepository.listSocialAccounts(params.workspaceId);
    const fb = accounts.find((a) => a.platform === 'facebook');
    if (!fb) {
      throw new Error('No Facebook authorization session found.');
    }

    const match = (fb.availablePages || []).find((p) => p.id === params.pageId);
    if (!match) {
      throw new Error(
        'Selected Page ID was not found in authorized Facebook Pages.'
      );
    }

    if (!match.encryptedPageToken) {
      throw new Error(
        `Meta did not issue a Page access token for "${match.name}". Verify your Page role grants publishing access and reconnect Facebook.`
      );
    }

    const updated = await dbRepository.upsertSocialAccount(
      params.workspaceId,
      'facebook',
      {
        status: 'connected',
        platformAccountId: match.id,
        accountName: match.name,
        accountHandle: `Page ID: ${match.id}`,
        accountType: match.category || 'Facebook Page',
        selectedFacebookPageId: match.id,
        selectedFacebookPageName: match.name,
        encryptedPageAccessToken: match.encryptedPageToken,
        tokenType: 'PAGE',
        lastValidatedAt: new Date().toISOString(),
        connectedAt: new Date().toISOString(),
        disconnectedAt: null,
        lastErrorMessage: null,
      }
    );

    await dbRepository.appendActivity(
      params.workspaceId,
      'Selected Facebook Page',
      `${match.name} (${match.id})`,
      'oauth_connected'
    );

    return toPublicSocialAccountDTO(updated);
  },

  async disconnectPlatform(params: {
    workspaceId: string;
    platform: PlatformId;
  }): Promise<PublicConnectedAccountDTO> {
    const updated = await dbRepository.disconnectSocialAccount(
      params.workspaceId,
      params.platform
    );
    await dbRepository.appendActivity(
      params.workspaceId,
      `Disconnected ${params.platform === 'instagram' ? 'Instagram' : 'Facebook'} account`,
      'Encrypted credentials cleared from storage',
      'oauth_disconnected'
    );
    return toPublicSocialAccountDTO(updated);
  },
};
