import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  History,
  PlugZap,
  RefreshCw,
  Unplug,
  UploadCloud,
  XCircle,
  Youtube,
} from 'lucide-react';
import { apiFetch } from '../utils/apiClient';
import { parseYoutubeErrorResponse } from '../utils/youtubeUploadClient';
import { ShortsComposer } from './ShortsComposer';
import { YoutubeUploadsPanel } from './YoutubeUploadsPanel';
import { YoutubeAnalyticsPanel } from './YoutubeAnalyticsPanel';
import type { YoutubeAccount, YoutubeStatusInfo } from '../types/youtube';

type Tab = 'upload' | 'history' | 'analytics';

const TABS: Array<{ id: Tab; label: string; icon: typeof UploadCloud }> = [
  { id: 'upload', label: 'Upload', icon: UploadCloud },
  { id: 'history', label: 'History', icon: History },
  { id: 'analytics', label: 'Analytics', icon: BarChart3 },
];

export function YoutubeShortsView() {
  const [status, setStatus] = useState<YoutubeStatusInfo | null>(null);
  const [accounts, setAccounts] = useState<YoutubeAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'warn' | 'err'; text: string } | null>(null);
  const [tab, setTab] = useState<Tab>('upload');
  const [connecting, setConnecting] = useState(false);
  const [confirmDisconnectId, setConfirmDisconnectId] = useState<string | null>(null);
  const [historyToken, setHistoryToken] = useState(0);
  const pendingFileRef = useRef<File | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [statusRes, accountsRes] = await Promise.all([
        apiFetch('/api/youtube/status', { credentials: 'include' }),
        apiFetch('/api/youtube/accounts', { credentials: 'include' }),
      ]);
      if (!statusRes.ok) {
        const parsed = await parseYoutubeErrorResponse(statusRes, 'Could not reach the YouTube service.');
        throw new Error(parsed.message);
      }
      const statusData = (await statusRes.json()) as YoutubeStatusInfo & { success?: boolean };
      setStatus(statusData);
      if (accountsRes.ok) {
        const accountsData = (await accountsRes.json()) as { accounts?: YoutubeAccount[] };
        setAccounts(Array.isArray(accountsData.accounts) ? accountsData.accounts : []);
      } else {
        setAccounts([]);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not reach the YouTube service.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Popup result (primary) + hash fallback (secondary) for the OAuth flow.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as { type?: string; success?: boolean; errorMessage?: string } | null;
      if (!data || data.type !== 'YOUTUBE_OAUTH_RESULT') return;
      if (data.success) {
        setNotice({ kind: 'ok', text: 'YouTube channel connected.' });
        setHistoryToken((t) => t + 1);
      } else {
        setNotice({ kind: 'err', text: data.errorMessage || 'YouTube authorization failed.' });
      }
      void loadAll();
    };
    window.addEventListener('message', onMessage);
    const hash = window.location.hash;
    const query = hash.includes('?') ? hash.split('?')[1] : '';
    const params = new URLSearchParams(query);
    const outcome = params.get('youtube');
    if (outcome === 'success' || outcome === 'error') {
      setNotice(
        outcome === 'success'
          ? { kind: 'ok', text: 'YouTube channel connected.' }
          : { kind: 'err', text: 'YouTube authorization did not complete.' }
      );
      window.history.replaceState(null, '', '#/youtube-shorts');
      void loadAll();
    }
    return () => window.removeEventListener('message', onMessage);
  }, [loadAll]);

  const handleConnect = async () => {
    setConnecting(true);
    setNotice(null);
    try {
      const res = await apiFetch('/api/youtube/auth/url', { credentials: 'include' });
      if (!res.ok) {
        const parsed = await parseYoutubeErrorResponse(res, 'Could not start YouTube authorization.');
        throw new Error(parsed.message);
      }
      const data = (await res.json()) as { url?: string };
      if (!data.url) throw new Error('Authorization URL unavailable.');
      const popup = window.open(data.url, 'youtube-oauth', 'width=560,height=700,noopener');
      if (!popup) {
        // Popup blocked: fall back to a full-page redirect; the callback
        // page redirects back to #/youtube-shorts afterwards.
        window.location.href = data.url;
      }
    } catch (err) {
      setNotice({ kind: 'err', text: err instanceof Error ? err.message : 'Could not start authorization.' });
    } finally {
      setConnecting(false);
    }
  };

  const handleDisconnect = async (account: YoutubeAccount) => {
    if (confirmDisconnectId !== account.id) {
      setConfirmDisconnectId(account.id);
      return;
    }
    setConfirmDisconnectId(null);
    try {
      const res = await apiFetch(`/api/youtube/accounts/${encodeURIComponent(account.id)}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      if (!res.ok) {
        const parsed = await parseYoutubeErrorResponse(res, 'Could not disconnect the channel.');
        throw new Error(parsed.message);
      }
      setNotice({ kind: 'ok', text: `Disconnected ${account.channelTitle}. Upload history is preserved.` });
      setHistoryToken((t) => t + 1);
      void loadAll();
    } catch (err) {
      setNotice({ kind: 'err', text: err instanceof Error ? err.message : 'Could not disconnect.' });
    }
  };

  return (
    <div className="space-y-6">
      {/* Banner header */}
      <div className="overflow-hidden rounded-2xl border border-zinc-200/80 bg-gradient-to-br from-red-600 via-rose-600 to-fuchsia-700 p-6 text-white sm:p-8 dark:border-zinc-800/80">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white/15 backdrop-blur">
              <Youtube className="h-6 w-6" />
            </div>
            <div>
              <h2 className="text-xl font-bold sm:text-2xl">YouTube Shorts</h2>
              <p className="mt-1 max-w-xl text-xs leading-relaxed text-white/85 sm:text-sm">
                Connect a channel, upload vertical Shorts with resumable delivery, track
                publishing states, and read real Analytics — without touching your Meta workflow.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-xl bg-white/15 px-3 py-2 text-xs font-semibold backdrop-blur transition-colors hover:bg-white/25 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {notice && (
        <p
          role={notice.kind === 'err' ? 'alert' : 'status'}
          className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${
            notice.kind === 'ok'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
              : notice.kind === 'warn'
                ? 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                : 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
          }`}
        >
          {notice.kind === 'ok' ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          ) : notice.kind === 'warn' ? (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          ) : (
            <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
          )}
          {notice.text}
        </p>
      )}

      {loading ? (
        <div role="status" aria-live="polite" className="space-y-4">
          <div className="h-32 animate-pulse rounded-2xl border border-zinc-200/70 bg-white/70 dark:border-zinc-800/70 dark:bg-[#11131A]/70" />
          <div className="h-64 animate-pulse rounded-2xl border border-zinc-200/70 bg-white/70 dark:border-zinc-800/70 dark:bg-[#11131A]/70" />
        </div>
      ) : loadError ? (
        <div role="alert" className="rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-8 text-center text-sm text-red-700 dark:text-red-300">
          <p>{loadError}</p>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="mt-3 rounded-xl border border-red-500/40 px-4 py-2 text-xs font-semibold transition-colors hover:bg-red-500/10"
          >
            Retry
          </button>
        </div>
      ) : (
        <>
          {status && !status.configured && (
            <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-5 dark:bg-amber-500/5">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-amber-900 dark:text-amber-200">
                <AlertTriangle className="h-4 w-4" />
                YouTube integration is not configured on this server
              </h3>
              <p className="mt-1 text-xs text-amber-800/90 dark:text-amber-200/80">
                The server is missing: {status.missing.join(', ') || 'required settings'}. Ask the
                workspace owner to add the Google OAuth credentials (see docs/youtube/SETUP.md) —
                connecting and uploading stay disabled until then.
              </p>
            </div>
          )}

          {status && status.configured && !status.dbOk && (
            <div className="rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-5">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-red-800 dark:text-red-200">
                <XCircle className="h-4 w-4" />
                YouTube storage is unavailable
              </h3>
              <p className="mt-1 text-xs text-red-700/90 dark:text-red-300/80">
                The database migration may not have run yet. Channels and uploads are disabled
                until storage recovers — nothing here affects Meta publishing.
              </p>
            </div>
          )}

          {/* Channels */}
          <section className="rounded-2xl border border-zinc-200/80 bg-white/80 p-5 dark:border-zinc-800/80 dark:bg-[#11131A]/80">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Connected channels
                <span className="ml-2 rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-bold text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                  {accounts.length}
                </span>
              </h3>
              <button
                type="button"
                onClick={() => void handleConnect()}
                disabled={connecting || !status?.configured || !status?.dbOk}
                title={
                  !status?.configured
                    ? 'Server is not configured for YouTube yet'
                    : !status?.dbOk
                      ? 'YouTube storage is unavailable'
                      : 'Connect a YouTube channel'
                }
                className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-fuchsia-600 px-4 py-2 text-xs font-semibold text-white shadow-md shadow-violet-600/25 transition-all hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <PlugZap className="h-3.5 w-3.5" />
                {connecting ? 'Opening Google…' : 'Connect channel'}
              </button>
            </div>

            {accounts.length === 0 ? (
              <p className="mt-3 rounded-xl border border-dashed border-zinc-300 px-4 py-6 text-center text-xs text-zinc-500 dark:border-zinc-700 dark:text-zinc-400">
                No channels connected. Connecting opens Google&apos;s consent screen in a popup —
                only YouTube upload, read, and analytics scopes are requested.
              </p>
            ) : (
              <ul className="mt-4 grid gap-3 sm:grid-cols-2">
                {accounts.map((account) => (
                  <li
                    key={account.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-zinc-200/70 bg-zinc-50/60 px-3 py-2.5 dark:border-zinc-800/70 dark:bg-zinc-900/40"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      {account.channelThumbnail ? (
                        <img
                          src={account.channelThumbnail}
                          alt=""
                          className="h-9 w-9 shrink-0 rounded-full object-cover"
                        />
                      ) : (
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-red-600/15 text-red-600 dark:text-red-400">
                          <Youtube className="h-5 w-5" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                          {account.channelTitle}
                        </p>
                        <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                          {account.connectionStatus === 'connected' ? (
                            <span className="font-semibold text-emerald-600 dark:text-emerald-400">Connected</span>
                          ) : (
                            <span className="font-semibold text-amber-600 dark:text-amber-400">
                              {account.connectionStatus}
                              {account.lastError ? ` — ${account.lastError}` : ' — reconnect needed'}
                            </span>
                          )}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDisconnect(account)}
                      className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${
                        confirmDisconnectId === account.id
                          ? 'border-red-500 bg-red-500/10 text-red-700 dark:text-red-300'
                          : 'border-zinc-300 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800'
                      }`}
                    >
                      <Unplug className="h-3.5 w-3.5" />
                      {confirmDisconnectId === account.id ? 'Confirm?' : 'Disconnect'}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Tabs */}
          <div className="flex gap-1 rounded-2xl border border-zinc-200/80 bg-white/60 p-1 dark:border-zinc-800/80 dark:bg-[#11131A]/60">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                aria-pressed={tab === t.id}
                className={`flex flex-1 items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold transition-all sm:text-sm ${
                  tab === t.id
                    ? 'bg-gradient-to-r from-violet-600 to-fuchsia-600 text-white shadow-md shadow-violet-600/25'
                    : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800/60'
                }`}
              >
                <t.icon className="h-4 w-4" />
                {t.label}
              </button>
            ))}
          </div>

          {tab === 'upload' && status && (
            <ShortsComposer
              accounts={accounts}
              categories={status.categories || []}
              chunkSizeBytes={status.chunkSizeBytes || 8 * 1024 * 1024}
              onFileSelected={(f) => {
                pendingFileRef.current = f;
              }}
              onUploadsChanged={() => setHistoryToken((t) => t + 1)}
            />
          )}
          {tab === 'history' && status && (
            <YoutubeUploadsPanel
              categories={status.categories || []}
              chunkSizeBytes={status.chunkSizeBytes || 8 * 1024 * 1024}
              refreshToken={historyToken}
              getPendingFile={() => pendingFileRef.current}
              onUploadsChanged={() => setHistoryToken((t) => t + 1)}
            />
          )}
          {tab === 'analytics' && <YoutubeAnalyticsPanel accounts={accounts} />}
        </>
      )}
    </div>
  );
}
