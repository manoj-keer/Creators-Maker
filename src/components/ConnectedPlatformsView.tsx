import React, { useEffect, useRef, useState } from 'react';
import {
  Instagram,
  Facebook,
  ShieldCheck,
  Info,
  ArrowRight,
  Unplug,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  RefreshCw,
  LogOut,
  ExternalLink,
} from 'lucide-react';
import {
  ConnectedSocialAccountDTO,
  MetaOAuthConfigInfo,
  NavSection,
  PlatformId,
} from '../types/workspace';
import { apiFetch, getApiUrl } from '../utils/apiClient';

interface ConnectedPlatformsViewProps {
  onSelectSection: (section: NavSection) => void;
  connectedAccounts: ConnectedSocialAccountDTO[];
  metaConfig: MetaOAuthConfigInfo | null;
  onRefreshOAuthStatus: () => Promise<void>;
}

export const ConnectedPlatformsView: React.FC<ConnectedPlatformsViewProps> = ({
  onSelectSection,
  connectedAccounts,
  metaConfig,
  onRefreshOAuthStatus,
}) => {
  const [loadingPlatform, setLoadingPlatform] = useState<PlatformId | null>(
    null
  );
  const [disconnectingPlatform, setDisconnectingPlatform] =
    useState<PlatformId | null>(null);
  const [selectingPageId, setSelectingPageId] = useState<string | null>(null);
  const initInFlightRef = useRef(false);
  const [feedbackBanner, setFeedbackBanner] = useState<{
    tone: 'info' | 'success' | 'error';
    title: string;
    message: string;
    redirectUri?: string;
  } | null>(null);

  const [refreshingPlatform, setRefreshingPlatform] =
    useState<PlatformId | null>(null);

  const describeTokenLifecycle = (account?: ConnectedSocialAccountDTO) => {
    if (!account) return null;
    const hasToken = Boolean(
      account.status === 'connected' ||
        account.status === 'error' ||
        account.status === 'expired' ||
        account.tokenExpiresAt ||
        account.lastValidatedAt
    );
    if (!hasToken) return null;
    let expiryLabel = 'Meta reports no expiry for this token';
    if (account.tokenExpiresAt) {
      const msLeft =
        new Date(account.tokenExpiresAt).getTime() - Date.now();
      const daysLeft = Math.floor(msLeft / (24 * 60 * 60 * 1000));
      expiryLabel =
        msLeft <= 0
          ? `Expired ${new Date(account.tokenExpiresAt).toLocaleDateString()}`
          : daysLeft === 0
            ? 'Expires within 24 hours'
            : `Expires in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`;
    }
    const validatedLabel = account.lastValidatedAt
      ? `Last validated ${new Date(account.lastValidatedAt).toLocaleString()}`
      : 'Not yet validated';
    const refreshLabel = account.lastRefreshResult
      ? account.lastRefreshResult.startsWith('success')
        ? 'Auto-refresh: succeeded'
        : account.lastRefreshResult.startsWith('failed')
          ? 'Auto-refresh: failed (stored token kept)'
          : account.lastRefreshResult.startsWith('skipped')
            ? 'Auto-refresh: skipped'
            : 'Auto-refresh: checked'
      : null;
    return { expiryLabel, validatedLabel, refreshLabel };
  };

  const handleValidateAndRefresh = async (platform: PlatformId) => {
    if (refreshingPlatform !== null) return;
    setRefreshingPlatform(platform);
    setFeedbackBanner(null);
    try {
      const res = await apiFetch('/api/oauth/meta/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ platform }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Token check failed.');
      }
      await onRefreshOAuthStatus();
      const label = platform === 'instagram' ? 'Instagram' : 'Facebook';
      if (data.validation?.requiresReconnect) {
        setFeedbackBanner({
          tone: 'error',
          title: `${label} needs reconnection`,
          message: data.validation.detail || 'Reconnect your account.',
        });
      } else if (data.refresh?.refreshed) {
        setFeedbackBanner({
          tone: 'success',
          title: `${label} token refreshed`,
          message: 'A fresh token was issued and stored securely. No further action needed.',
        });
      } else {
        setFeedbackBanner({
          tone: 'success',
          title: `${label} token is healthy`,
          message: data.validation?.detail || 'Validated successfully with Meta.',
        });
      }
    } catch (err) {
      setFeedbackBanner({
        tone: 'error',
        title: 'Token check failed',
        message: err instanceof Error ? err.message : 'Token check failed.',
      });
    } finally {
      setRefreshingPlatform(null);
    }
  };

  const instagramAccount = connectedAccounts.find(
    (a) => a.platform === 'instagram'
  );
  const facebookAccount = connectedAccounts.find(
    (a) => a.platform === 'facebook'
  );

  const activeConnectedCount = connectedAccounts.filter(
    (a) => a.status === 'connected'
  ).length;

  const popupWatcherRef = useRef<number | null>(null);

  const clearPopupWatcher = () => {
    if (popupWatcherRef.current !== null) {
      window.clearInterval(popupWatcherRef.current);
      popupWatcherRef.current = null;
    }
  };

  useEffect(() => {
    return () => clearPopupWatcher();
  }, []);

  // Handle full-window fallback redirect (?oauth=success|error&platform=...)
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const oauthResult = params.get('oauth');
      const platform = params.get('platform');
      if (oauthResult === 'success' || oauthResult === 'error') {
        const label = platform === 'instagram' ? 'Instagram' : 'Facebook';
        setFeedbackBanner(
          oauthResult === 'success'
            ? {
                tone: 'success',
                title: `${label} authorization completed`,
                message:
                  'Account verified and encrypted credentials stored on the server.',
              }
            : {
                tone: 'error',
                title: 'Meta OAuth Authorization Error',
                message:
                  'Authorization could not be completed. Check your Meta account permissions and try again.',
              }
        );
        void onRefreshOAuthStatus();
        params.delete('oauth');
        params.delete('platform');
        const remaining = params.toString();
        const nextUrl = `${window.location.pathname}${
          remaining ? `?${remaining}` : ''
        }${window.location.hash}`;
        window.history.replaceState({}, '', nextUrl);
      }
    } catch {
      // Ignore URL parsing errors
    }
  }, [onRefreshOAuthStatus]);

  // Listen for postMessage from the Meta OAuth callback popup (strictly verifying sender origin)
  useEffect(() => {
    const trustedOrigins = new Set<string>([window.location.origin]);
    try {
      const apiOrigin = new URL(
        getApiUrl('/api/health'),
        window.location.origin
      ).origin;
      trustedOrigins.add(apiOrigin);
    } catch {
      // Keep window.location.origin
    }

    const handleMessage = (event: MessageEvent) => {
      if (!trustedOrigins.has(event.origin)) {
        return;
      }
      if (event.data?.type === 'META_OAUTH_RESULT') {
        clearPopupWatcher();
        setLoadingPlatform(null);
        if (event.data.success) {
          setFeedbackBanner({
            tone: 'success',
            title: `${
              event.data.platform === 'instagram' ? 'Instagram' : 'Facebook'
            } authorization completed`,
            message:
              event.data.status === 'pending_page_selection'
                ? 'Select which authorized Facebook Page you want to bind to this workspace below.'
                : 'Account verified and encrypted credentials stored on the server.',
          });
        } else {
          setFeedbackBanner({
            tone: 'error',
            title: 'Meta OAuth Authorization Error',
            message:
              event.data.errorMessage ||
              'Authorization could not be completed.',
          });
        }
        void onRefreshOAuthStatus();
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [onRefreshOAuthStatus]);

  const handleConnectPlatform = async (platform: PlatformId) => {
    if (initInFlightRef.current || loadingPlatform !== null) {
      return;
    }
    initInFlightRef.current = true;
    setLoadingPlatform(platform);
    setFeedbackBanner(null);

    try {
      // Instagram now uses the configured System User Access Token (SUAT).
      // Facebook keeps its existing interactive OAuth flow below unchanged.
      if (platform === 'instagram') {
        const res = await apiFetch(
          '/api/oauth/meta/instagram/system-user/connect',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({}),
          }
        );
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(
            data.error || 'Failed to connect the configured Instagram account.'
          );
        }
        await onRefreshOAuthStatus();
        setLoadingPlatform(null);
        setFeedbackBanner({
          tone: 'success',
          title: 'Instagram account connected',
          message: `${data.account?.accountHandle || 'Instagram Professional account'} verified and securely stored on the server.`,
        });
        return;
      }

      const res = await apiFetch('/api/oauth/meta/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ platform }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to initialize Meta OAuth.');
      }

      if (!data.configured || !data.authorizationUrl) {
        setLoadingPlatform(null);
        setFeedbackBanner({
          tone: 'info',
          title: 'Meta App Credentials Required for Live OAuth',
          message:
            data.message ||
            'Configure META_APP_ID and META_APP_SECRET in your server environment to open the official Meta OAuth dialog.',
          redirectUri: data.redirectUri,
        });
        return;
      }

      // Surface the exact OAuth configuration so a Meta dialog error such as
      // "Facebook Login is currently unavailable for this app" can be
      // diagnosed (app mode/roles, config_id, redirect URI) without guessing.
      const authModeLabel =
        data.authMode === 'facebook_login_for_business'
          ? 'Facebook Login for Business (config_id)'
          : 'Standard OAuth Scope Flow';
      setFeedbackBanner({
        tone: 'info',
        title: 'Meta authorization dialog opened',
        message: `Mode: ${authModeLabel}. If Meta reports "Facebook Login is currently unavailable for this app", verify in the Meta Developer Dashboard: app is in Live mode (or your user has an app role), the config_id (if used) belongs to this app and includes pages_show_list / pages_manage_posts, and the redirect URI below is registered exactly.`,
        redirectUri: data.redirectUri,
      });

      // Open the official Meta authorization endpoint directly in popup
      const popup = window.open(
        data.authorizationUrl,
        'cm_studio_meta_oauth',
        'width=620,height=720'
      );

      if (!popup) {
        setLoadingPlatform(null);
        setFeedbackBanner({
          tone: 'error',
          title: 'Popup Window Blocked',
          message:
            'Please allow popups for this site so the official Meta OAuth window can open.',
        });
        return;
      }

      // Reset loading state cleanly if the user manually closes the popup without completing OAuth
      clearPopupWatcher();
      popupWatcherRef.current = window.setInterval(() => {
        if (popup.closed) {
          clearPopupWatcher();
          setLoadingPlatform(null);
          void onRefreshOAuthStatus();
        }
      }, 600);
    } catch (err: unknown) {
      clearPopupWatcher();
      setLoadingPlatform(null);
      setFeedbackBanner({
        tone: 'error',
        title: 'Connection Initiation Failed',
        message:
          err instanceof Error
            ? err.message
            : 'Unable to reach the backend OAuth initiation endpoint.',
      });
    } finally {
      initInFlightRef.current = false;
    }
  };

  const handleSelectFacebookPage = async (pageId: string) => {
    setSelectingPageId(pageId);
    setFeedbackBanner(null);

    try {
      const res = await apiFetch('/api/oauth/meta/pages/select', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ pageId }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to bind Facebook Page.');
      }

      await onRefreshOAuthStatus();
      setFeedbackBanner({
        tone: 'success',
        title: 'Facebook Page Connected',
        message: `Bound "${data.account?.selectedFacebookPageName}" to your studio workspace.`,
      });
    } catch (err: unknown) {
      setFeedbackBanner({
        tone: 'error',
        title: 'Page Selection Failed',
        message:
          err instanceof Error ? err.message : 'Failed to save Facebook Page.',
      });
    } finally {
      setSelectingPageId(null);
    }
  };

  const handleDisconnectPlatform = async (platform: PlatformId) => {
    setDisconnectingPlatform(platform);
    setFeedbackBanner(null);

    try {
      const res = await apiFetch('/api/oauth/meta/disconnect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ platform }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to disconnect account.');
      }

      await onRefreshOAuthStatus();
      setFeedbackBanner({
        tone: 'info',
        title: `${
          platform === 'instagram' ? 'Instagram' : 'Facebook'
        } Disconnected`,
        message:
          'Account disconnected and encrypted tokens removed from PostgreSQL.',
      });
    } catch (err: unknown) {
      setFeedbackBanner({
        tone: 'error',
        title: 'Disconnect Error',
        message:
          err instanceof Error ? err.message : 'Failed to disconnect account.',
      });
    } finally {
      setDisconnectingPlatform(null);
    }
  };

  return (
    <div className="space-y-8">
      {/* Header */}
      <section className="flex flex-col justify-between gap-4 border-b border-zinc-200 pb-6 dark:border-zinc-800/80 sm:flex-row sm:items-end">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
            <span>Channel Integrations</span>
            <span aria-hidden="true">·</span>
            <span>
              Official Meta OAuth 2.0 (
              {metaConfig?.graphApiVersion || 'v21.0'})
            </span>
          </div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100 sm:text-3xl">
            Connected Platforms
          </h1>
          <p className="max-w-2xl text-sm text-zinc-600 dark:text-zinc-400">
            Authenticate your eligible Instagram Creator Account and Facebook Page using official Meta OAuth. Access tokens are encrypted at rest with AES-256-GCM and never leave the backend.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
            <Unplug className="h-4 w-4 text-zinc-400" />
            <span className="font-mono tabular-nums">
              {activeConnectedCount} / 2 Connected
            </span>
          </div>
          <button
            type="button"
            onClick={() => void onRefreshOAuthStatus()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh</span>
          </button>
        </div>
      </section>

      {/* Feedback or Configuration Notice Banner */}
      {feedbackBanner && (
        <div
          role="status"
          className={`flex flex-col justify-between gap-4 rounded-xl border p-4 text-xs sm:flex-row sm:items-center ${
            feedbackBanner.tone === 'error'
              ? 'border-red-500/30 bg-red-500/10 text-red-800 dark:text-red-200'
              : feedbackBanner.tone === 'success'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
              : 'border-violet-500/30 bg-violet-500/10 text-violet-900 dark:text-violet-200'
          }`}
        >
          <div className="flex items-start gap-3">
            {feedbackBanner.tone === 'error' ? (
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-red-500" />
            ) : feedbackBanner.tone === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-500" />
            ) : (
              <Info className="h-4 w-4 shrink-0 mt-0.5 text-violet-500" />
            )}
            <div className="space-y-1">
              <p className="font-semibold">{feedbackBanner.title}</p>
              <p className="leading-relaxed opacity-90">
                {feedbackBanner.message}
              </p>
              {feedbackBanner.redirectUri && (
                <p className="pt-1 font-mono text-[11px] opacity-85">
                  Configured Callback URI: {feedbackBanner.redirectUri}
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setFeedbackBanner(null)}
            className="self-end rounded-lg border border-current/20 px-3 py-1.5 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/5 sm:self-center whitespace-nowrap shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Platform Cards Grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2 items-stretch">
        {/* Card 1: Instagram Creator Account */}
        <article className="flex flex-col justify-between rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-[#11131A]">
          <div>
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-3.5">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-zinc-200 bg-zinc-50 text-zinc-800 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200">
                  <Instagram className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
                    Instagram Creator Account
                  </h2>
                  <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                    Official Meta Graph API · Professional Creator &amp; Business Accounts
                  </p>
                </div>
              </div>

              {instagramAccount?.status === 'connected' ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-600 dark:text-emerald-400 whitespace-nowrap shrink-0">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>Connected</span>
                </span>
              ) : instagramAccount?.status === 'expired' ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-600 dark:text-amber-400 whitespace-nowrap shrink-0">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  <span>Token Expired</span>
                </span>
              ) : instagramAccount?.status === 'error' ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-600 dark:text-red-400 whitespace-nowrap shrink-0">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  <span>Attention Required</span>
                </span>
              ) : (
                <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400 whitespace-nowrap shrink-0">
                  Not Connected
                </span>
              )}
            </div>

            <p className="mt-4 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
              Connect an eligible Instagram professional Creator or Business account linked to a Facebook Page. Personal Instagram profiles are not eligible for Graph API publishing.
            </p>

            {/* Error message if account eligibility or permission failed */}
            {instagramAccount?.lastErrorMessage && (
              <div className="mt-4 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300">
                <p className="font-semibold">Connection / Eligibility Issue</p>
                <p className="mt-0.5 leading-relaxed">
                  {instagramAccount.lastErrorMessage}
                </p>
              </div>
            )}

            {/* Connected Account Details or Required Specifications */}
            <dl className="mt-5 space-y-2.5 border-t border-zinc-100 pt-4 text-xs dark:border-zinc-800/60">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-zinc-500 dark:text-zinc-400">
                  Connection status
                </dt>
                <dd className="font-medium text-zinc-800 dark:text-zinc-200">
                  {instagramAccount?.status === 'connected'
                    ? `${instagramAccount.accountHandle || instagramAccount.accountName} (${
                        instagramAccount.accountType || 'Creator'
                      })`
                    : 'Not Connected'}
                </dd>
              </div>

              {instagramAccount?.status === 'connected' && (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-zinc-500 dark:text-zinc-400">
                      Instagram Account ID
                    </dt>
                    <dd className="font-mono text-[11px] text-zinc-700 dark:text-zinc-300">
                      {instagramAccount.platformAccountId}
                    </dd>
                  </div>
                  {instagramAccount.selectedFacebookPageName && (
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-zinc-500 dark:text-zinc-400">
                        Linked Facebook Page
                      </dt>
                      <dd className="text-zinc-700 dark:text-zinc-300">
                        {instagramAccount.selectedFacebookPageName}
                      </dd>
                    </div>
                  )}
                </>
              )}

              <div className="flex items-center justify-between gap-2">
                <dt className="text-zinc-500 dark:text-zinc-400">
                  Least-privilege OAuth scopes
                </dt>
                <dd className="font-mono text-[11px] text-zinc-600 dark:text-zinc-400 text-right">
                  instagram_basic · instagram_content_publish
                </dd>
              </div>

              <div className="flex items-center justify-between gap-2">
                <dt className="text-zinc-500 dark:text-zinc-400">
                  Server OAuth credentials
                </dt>
                <dd className="font-mono text-[11px] text-zinc-600 dark:text-zinc-400">
                  {metaConfig?.isConfigured
                    ? 'META_APP_ID Configured'
                    : 'Awaiting META_APP_ID / META_APP_SECRET'}
                </dd>
              </div>

              {describeTokenLifecycle(instagramAccount) && (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-zinc-500 dark:text-zinc-400">
                      Token health
                    </dt>
                    <dd className="text-[11px] text-zinc-600 dark:text-zinc-400 text-right">
                      {describeTokenLifecycle(instagramAccount)?.expiryLabel}
                      {instagramAccount?.tokenType
                        ? ` · ${instagramAccount.tokenType}`
                        : ''}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-zinc-500 dark:text-zinc-400">
                      Validation
                    </dt>
                    <dd className="text-[11px] text-zinc-600 dark:text-zinc-400 text-right">
                      {describeTokenLifecycle(instagramAccount)?.validatedLabel}
                      {describeTokenLifecycle(instagramAccount)?.refreshLabel
                        ? ` · ${describeTokenLifecycle(instagramAccount)?.refreshLabel}`
                        : ''}
                    </dd>
                  </div>
                </>
              )}
            </dl>
          </div>

          <div className="mt-6 border-t border-zinc-100 pt-4 dark:border-zinc-800/60 space-y-2.5">
            {instagramAccount?.status === 'connected' ||
            instagramAccount?.status === 'expired' ? (
              <button
                type="button"
                disabled={refreshingPlatform === 'instagram'}
                onClick={() => void handleValidateAndRefresh('instagram')}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-zinc-200 bg-white px-4 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                {refreshingPlatform === 'instagram' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ShieldCheck className="h-3.5 w-3.5" />
                )}
                <span>
                  {refreshingPlatform === 'instagram'
                    ? 'Checking token...'
                    : 'Check & refresh token'}
                </span>
              </button>
            ) : null}
            {instagramAccount?.status === 'connected' ? (
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  disabled={loadingPlatform === 'instagram'}
                  onClick={() => void handleConnectPlatform('instagram')}
                  className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl border border-zinc-200 bg-white px-4 py-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Reconnect Instagram</span>
                </button>
                <button
                  type="button"
                  disabled={disconnectingPlatform === 'instagram'}
                  onClick={() => void handleDisconnectPlatform('instagram')}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-4 py-2.5 text-xs font-medium text-red-600 hover:bg-red-50 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-red-400 dark:hover:bg-red-950/30"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>
                    {disconnectingPlatform === 'instagram'
                      ? 'Disconnecting...'
                      : 'Disconnect'}
                  </span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={loadingPlatform === 'instagram'}
                onClick={() => void handleConnectPlatform('instagram')}
                className="flex w-full items-center justify-between rounded-xl bg-violet-600 px-4 py-2.5 text-xs font-medium text-white shadow-xs transition-colors hover:bg-violet-500 disabled:opacity-60"
              >
                <span className="flex items-center gap-2">
                  {loadingPlatform === 'instagram' ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Instagram className="h-4 w-4" />
                  )}
                  <span>
                    {loadingPlatform === 'instagram'
                      ? 'Initializing Meta OAuth...'
                      : instagramAccount?.status === 'error'
                      ? 'Retry Instagram Creator Connection'
                      : 'Connect Instagram'}
                  </span>
                </span>
                <ExternalLink className="h-3.5 w-3.5 opacity-80" />
              </button>
            )}
          </div>
        </article>

        {/* Card 2: Facebook Page */}
        <article className="flex flex-col justify-between rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-[#11131A]">
          <div>
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-3.5">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-zinc-200 bg-zinc-50 text-zinc-800 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200">
                  <Facebook className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
                    Facebook Page
                  </h2>
                  <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                    Official Meta Pages API · Page Discovery &amp; Selection
                  </p>
                </div>
              </div>

              {facebookAccount?.status === 'connected' ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-600 dark:text-emerald-400 whitespace-nowrap shrink-0">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>Connected</span>
                </span>
              ) : facebookAccount?.status === 'pending_page_selection' ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-600 dark:text-amber-400 whitespace-nowrap shrink-0">
                  <span>Select Page</span>
                </span>
              ) : facebookAccount?.status === 'expired' ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-600 dark:text-amber-400 whitespace-nowrap shrink-0">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  <span>Token Expired</span>
                </span>
              ) : facebookAccount?.status === 'error' ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-600 dark:text-red-400 whitespace-nowrap shrink-0">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  <span>Attention Required</span>
                </span>
              ) : (
                <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400 whitespace-nowrap shrink-0">
                  Not Connected
                </span>
              )}
            </div>

            <p className="mt-4 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
              Authorize Facebook Page access to discover Pages you manage, select your publishing target Page, and store encrypted Page credentials on the server.
            </p>

            {/* Error message if Facebook OAuth failed */}
            {facebookAccount?.lastErrorMessage && (
              <div className="mt-4 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300">
                <p className="font-semibold">Facebook Authorization Notice</p>
                <p className="mt-0.5 leading-relaxed">
                  {facebookAccount.lastErrorMessage}
                </p>
              </div>
            )}

            {/* Facebook Page Discovery Selector (Shown after OAuth when multiple Pages exist) */}
            {facebookAccount &&
              facebookAccount.availablePages &&
              facebookAccount.availablePages.length > 0 && (
                <div className="mt-4 rounded-xl border border-violet-500/30 bg-violet-500/5 p-3.5 space-y-2.5">
                  <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                    Authorized Facebook Pages ({facebookAccount.availablePages.length})
                  </p>
                  <div className="space-y-1.5">
                    {facebookAccount.availablePages.map((page) => {
                      const isSelected =
                        facebookAccount.selectedFacebookPageId === page.id;
                      return (
                        <div
                          key={page.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs dark:border-zinc-800 dark:bg-[#0D0F14]"
                        >
                          <div className="min-w-0">
                            <p className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                              {page.name}
                            </p>
                            <p className="font-mono text-[10px] text-zinc-500">
                              ID: {page.id}{' '}
                              {page.category ? `· ${page.category}` : ''}
                            </p>
                          </div>

                          {isSelected ? (
                            <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                              Active Page
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={selectingPageId === page.id}
                              onClick={() =>
                                void handleSelectFacebookPage(page.id)
                              }
                              className="rounded-md bg-violet-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-violet-500 disabled:opacity-50 whitespace-nowrap"
                            >
                              {selectingPageId === page.id
                                ? 'Saving...'
                                : 'Select Page'}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

            {/* Technical & Permission Specifications */}
            <dl className="mt-5 space-y-2.5 border-t border-zinc-100 pt-4 text-xs dark:border-zinc-800/60">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-zinc-500 dark:text-zinc-400">
                  Selected Facebook Page
                </dt>
                <dd className="font-medium text-zinc-800 dark:text-zinc-200">
                  {facebookAccount?.status === 'connected'
                    ? `${facebookAccount.selectedFacebookPageName} (${facebookAccount.selectedFacebookPageId})`
                    : facebookAccount?.status === 'pending_page_selection'
                    ? 'Awaiting Page Selection'
                    : 'Not Connected'}
                </dd>
              </div>

              <div className="flex items-center justify-between gap-2">
                <dt className="text-zinc-500 dark:text-zinc-400">
                  Least-privilege OAuth scopes
                </dt>
                <dd className="font-mono text-[11px] text-zinc-600 dark:text-zinc-400 text-right">
                  pages_show_list · pages_read_engagement · pages_manage_posts
                </dd>
              </div>

              <div className="flex items-center justify-between gap-2">
                <dt className="text-zinc-500 dark:text-zinc-400">
                  OAuth login flow
                </dt>
                <dd className="font-mono text-[11px] text-zinc-600 dark:text-zinc-400 text-right">
                  {metaConfig?.facebookAuthMode === 'facebook_login_for_business'
                    ? 'Facebook Login for Business (config_id)'
                    : 'Standard OAuth Scope Flow'}
                </dd>
              </div>

              <div className="flex items-center justify-between gap-2">
                <dt className="text-zinc-500 dark:text-zinc-400">
                  Token storage security
                </dt>
                <dd className="font-mono text-[11px] text-zinc-600 dark:text-zinc-400">
                  AES-256-GCM Encrypted at Rest
                </dd>
              </div>

              {describeTokenLifecycle(facebookAccount) && (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-zinc-500 dark:text-zinc-400">
                      Token health
                    </dt>
                    <dd className="text-[11px] text-zinc-600 dark:text-zinc-400 text-right">
                      {describeTokenLifecycle(facebookAccount)?.expiryLabel}
                      {facebookAccount?.tokenType
                        ? ` · ${facebookAccount.tokenType}`
                        : ''}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-zinc-500 dark:text-zinc-400">
                      Validation
                    </dt>
                    <dd className="text-[11px] text-zinc-600 dark:text-zinc-400 text-right">
                      {describeTokenLifecycle(facebookAccount)?.validatedLabel}
                      {describeTokenLifecycle(facebookAccount)?.refreshLabel
                        ? ` · ${describeTokenLifecycle(facebookAccount)?.refreshLabel}`
                        : ''}
                    </dd>
                  </div>
                </>
              )}
            </dl>
          </div>

          <div className="mt-6 border-t border-zinc-100 pt-4 dark:border-zinc-800/60 space-y-2.5">
            {facebookAccount?.status === 'connected' ||
            facebookAccount?.status === 'expired' ? (
              <button
                type="button"
                disabled={refreshingPlatform === 'facebook'}
                onClick={() => void handleValidateAndRefresh('facebook')}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-zinc-200 bg-white px-4 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                {refreshingPlatform === 'facebook' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ShieldCheck className="h-3.5 w-3.5" />
                )}
                <span>
                  {refreshingPlatform === 'facebook'
                    ? 'Checking token...'
                    : 'Check & refresh token'}
                </span>
              </button>
            ) : null}
            {facebookAccount?.status === 'connected' ||
            facebookAccount?.status === 'pending_page_selection' ? (
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  disabled={loadingPlatform === 'facebook'}
                  onClick={() => void handleConnectPlatform('facebook')}
                  className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl border border-zinc-200 bg-white px-4 py-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Reconnect Facebook</span>
                </button>
                <button
                  type="button"
                  disabled={disconnectingPlatform === 'facebook'}
                  onClick={() => void handleDisconnectPlatform('facebook')}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-4 py-2.5 text-xs font-medium text-red-600 hover:bg-red-50 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-red-400 dark:hover:bg-red-950/30"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>
                    {disconnectingPlatform === 'facebook'
                      ? 'Disconnecting...'
                      : 'Disconnect'}
                  </span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={loadingPlatform === 'facebook'}
                onClick={() => void handleConnectPlatform('facebook')}
                className="flex w-full items-center justify-between rounded-xl bg-violet-600 px-4 py-2.5 text-xs font-medium text-white shadow-xs transition-colors hover:bg-violet-500 disabled:opacity-60"
              >
                <span className="flex items-center gap-2">
                  {loadingPlatform === 'facebook' ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Facebook className="h-4 w-4" />
                  )}
                  <span>
                    {loadingPlatform === 'facebook'
                      ? 'Initializing Meta OAuth...'
                      : facebookAccount?.status === 'error'
                      ? 'Retry Facebook Page Connection'
                      : 'Connect Facebook'}
                  </span>
                </span>
                <ExternalLink className="h-3.5 w-3.5 opacity-80" />
              </button>
            )}
          </div>
        </article>
      </div>

      {/* Security & Architecture Readiness Footer Card */}
      <section className="flex flex-col justify-between gap-4 rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-[#11131A] sm:flex-row sm:items-center">
        <div className="flex items-start gap-3.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-zinc-200 bg-zinc-50 text-violet-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-violet-400">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Server-Only OAuth &amp; Encrypted Token Storage
            </h3>
            <p className="mt-0.5 max-w-2xl text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
              One-time state tokens are verified on callback, authorization codes are exchanged strictly on the backend, and tokens are encrypted at rest using <code className="font-mono">TOKEN_ENCRYPTION_KEY</code>.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => onSelectSection('create-post')}
          className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 bg-zinc-50 px-4 py-2.5 text-xs font-medium text-zinc-800 transition-colors hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0"
        >
          <span>Return to Create Post</span>
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
      </section>
    </div>
  );
};
