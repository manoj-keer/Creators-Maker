import { useEffect, useMemo, useState } from 'react';
import { BarChart3, Database, RefreshCw } from 'lucide-react';
import { apiFetch } from '../utils/apiClient';
import { parseYoutubeErrorResponse } from '../utils/youtubeUploadClient';
import type { YoutubeAccount, YoutubeAnalyticsReport } from '../types/youtube';

interface YoutubeAnalyticsPanelProps {
  accounts: YoutubeAccount[];
}

const METRIC_LABELS: Record<string, string> = {
  views: 'Views',
  likes: 'Likes',
  comments: 'Comments',
  shares: 'Shares',
  estimatedMinutesWatched: 'Watch time (min)',
  averageViewDuration: 'Avg. view (sec)',
  subscribersGained: 'Subscribers gained',
  subscribersLost: 'Subscribers lost',
};

function isoDay(offsetDays: number): string {
  return new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10);
}

function formatMetricValue(name: string, value: number): string {
  if (name === 'averageViewDuration') return value.toFixed(1);
  if (name === 'estimatedMinutesWatched') return Math.round(value).toLocaleString();
  return Math.round(value).toLocaleString();
}

export function YoutubeAnalyticsPanel({ accounts }: YoutubeAnalyticsPanelProps) {
  const connected = useMemo(
    () => accounts.filter((a) => a.connectionStatus === 'connected'),
    [accounts]
  );
  const [accountId, setAccountId] = useState('');
  const [startDate, setStartDate] = useState(() => isoDay(-27));
  const [endDate, setEndDate] = useState(() => isoDay(0));
  const [channelReport, setChannelReport] = useState<YoutubeAnalyticsReport | null>(null);
  const [videoReport, setVideoReport] = useState<YoutubeAnalyticsReport | null>(null);
  const [loading, setLoading] = useState<'channel' | 'videos' | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!accountId && connected.length > 0) setAccountId(connected[0].id);
  }, [accountId, connected]);

  const loadReport = async (kind: 'channel' | 'videos') => {
    if (!accountId) {
      setError('Select a connected channel first.');
      return;
    }
    setLoading(kind);
    setError(null);
    try {
      const path =
        kind === 'channel'
          ? `/api/youtube/analytics/channel?accountId=${encodeURIComponent(accountId)}&startDate=${startDate}&endDate=${endDate}`
          : `/api/youtube/analytics/videos?accountId=${encodeURIComponent(accountId)}&startDate=${startDate}&endDate=${endDate}`;
      const res = await apiFetch(path, { credentials: 'include' });
      if (!res.ok) {
        const parsed = await parseYoutubeErrorResponse(res, 'Analytics request failed.');
        throw new Error(parsed.message);
      }
      const data = (await res.json()) as { report?: YoutubeAnalyticsReport };
      if (kind === 'channel') setChannelReport(data.report || null);
      else setVideoReport(data.report || null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Analytics request failed.');
    } finally {
      setLoading(null);
    }
  };

  const netSubs = (channelReport?.totals.subscribersGained || 0) - (channelReport?.totals.subscribersLost || 0);

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-zinc-200/80 bg-white/80 p-5 dark:border-zinc-800/80 dark:bg-[#11131A]/80">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          <BarChart3 className="h-4 w-4 text-violet-500" />
          Channel &amp; Shorts analytics
        </h3>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          Real metrics from the YouTube Analytics API. Reports load only when you ask and are
          cached to protect API quota.
        </p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label htmlFor="yt-ana-account" className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">Channel</label>
            <select
              id="yt-ana-account"
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              className="mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
            >
              {connected.length === 0 && <option value="">No connected channel</option>}
              {connected.map((a) => (
                <option key={a.id} value={a.id}>{a.channelTitle}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="yt-ana-start" className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">From</label>
            <input
              id="yt-ana-start"
              type="date"
              value={startDate}
              max={endDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
            />
          </div>
          <div>
            <label htmlFor="yt-ana-end" className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">To</label>
            <input
              id="yt-ana-end"
              type="date"
              value={endDate}
              min={startDate}
              max={isoDay(0)}
              onChange={(e) => setEndDate(e.target.value)}
              className="mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
            />
          </div>
          <div className="flex items-end gap-2">
            <button
              type="button"
              disabled={loading !== null}
              onClick={() => void loadReport('channel')}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-violet-600 to-fuchsia-600 px-3 py-2 text-xs font-semibold text-white shadow-md shadow-violet-600/25 transition-all hover:brightness-110 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading === 'channel' ? 'animate-spin' : ''}`} />
              Channel
            </button>
            <button
              type="button"
              disabled={loading !== null}
              onClick={() => void loadReport('videos')}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-zinc-300 px-3 py-2 text-xs font-semibold text-zinc-700 transition-colors hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading === 'videos' ? 'animate-spin' : ''}`} />
              Shorts
            </button>
          </div>
        </div>
        {error && (
          <p role="alert" className="mt-3 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
            {error}
          </p>
        )}
      </section>

      {channelReport && (
        <section className="rounded-2xl border border-zinc-200/80 bg-white/80 p-5 dark:border-zinc-800/80 dark:bg-[#11131A]/80">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Channel overview</h4>
            <CacheNote report={channelReport} />
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {[
              { label: 'Views', value: channelReport.totals.views || 0 },
              { label: 'Likes', value: channelReport.totals.likes || 0 },
              { label: 'Comments', value: channelReport.totals.comments || 0 },
              { label: 'Shares', value: channelReport.totals.shares || 0 },
              { label: 'Watch min', value: channelReport.totals.estimatedMinutesWatched || 0 },
              { label: 'Net subs', value: netSubs },
            ].map((stat) => (
              <div
                key={stat.label}
                className="rounded-xl border border-zinc-200/70 bg-zinc-50/80 px-3 py-2.5 dark:border-zinc-800/70 dark:bg-zinc-900/50"
              >
                <p className="text-[11px] font-medium tracking-wide text-zinc-500 uppercase dark:text-zinc-400">
                  {stat.label}
                </p>
                <p className="mt-0.5 text-lg font-bold text-zinc-900 tabular-nums dark:text-zinc-100">
                  {Math.round(stat.value).toLocaleString()}
                </p>
              </div>
            ))}
          </div>
          {channelReport.rows.length > 0 && (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-zinc-200 text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                    <th className="py-2 pr-3 font-semibold">Day</th>
                    <th className="py-2 pr-3 text-right font-semibold">Views</th>
                    <th className="py-2 pr-3 text-right font-semibold">Likes</th>
                    <th className="py-2 pr-3 text-right font-semibold">Comments</th>
                    <th className="py-2 text-right font-semibold">Watch min</th>
                  </tr>
                </thead>
                <tbody>
                  {channelReport.rows.slice(-14).map((row) => (
                    <tr key={String(row[0])} className="border-b border-zinc-100 text-zinc-700 tabular-nums last:border-0 dark:border-zinc-800/60 dark:text-zinc-300">
                      <td className="py-1.5 pr-3">{String(row[0])}</td>
                      <td className="py-1.5 pr-3 text-right">{Number(row[1] || 0).toLocaleString()}</td>
                      <td className="py-1.5 pr-3 text-right">{Number(row[2] || 0).toLocaleString()}</td>
                      <td className="py-1.5 pr-3 text-right">{Number(row[3] || 0).toLocaleString()}</td>
                      <td className="py-1.5 text-right">{Number(row[5] || 0).toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {channelReport.rows.length > 14 && (
                <p className="mt-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                  Showing the most recent 14 of {channelReport.rows.length} days.
                </p>
              )}
            </div>
          )}
        </section>
      )}

      {videoReport && (
        <section className="rounded-2xl border border-zinc-200/80 bg-white/80 p-5 dark:border-zinc-800/80 dark:bg-[#11131A]/80">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Top Shorts</h4>
            <CacheNote report={videoReport} />
          </div>
          {videoReport.rows.length === 0 ? (
            <p className="mt-3 text-xs text-zinc-500 dark:text-zinc-400">
              No views recorded for these videos in this range yet.
            </p>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-zinc-200 text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                    <th className="py-2 pr-3 font-semibold">Video</th>
                    <th className="py-2 pr-3 text-right font-semibold">Views</th>
                    <th className="py-2 pr-3 text-right font-semibold">Likes</th>
                    <th className="py-2 pr-3 text-right font-semibold">Comments</th>
                    <th className="py-2 text-right font-semibold">Avg. view (s)</th>
                  </tr>
                </thead>
                <tbody>
                  {videoReport.rows.map((row) => (
                    <tr key={String(row[0])} className="border-b border-zinc-100 text-zinc-700 tabular-nums last:border-0 dark:border-zinc-800/60 dark:text-zinc-300">
                      <td className="py-1.5 pr-3">
                        <a
                          href={`https://www.youtube.com/shorts/${row[0]}`}
                          target="_blank"
                          rel="noreferrer"
                          className="font-mono text-[11px] text-violet-600 hover:underline dark:text-violet-400"
                        >
                          {String(row[0])}
                        </a>
                      </td>
                      <td className="py-1.5 pr-3 text-right">{Number(row[1] || 0).toLocaleString()}</td>
                      <td className="py-1.5 pr-3 text-right">{Number(row[2] || 0).toLocaleString()}</td>
                      <td className="py-1.5 pr-3 text-right">{Number(row[3] || 0).toLocaleString()}</td>
                      <td className="py-1.5 text-right">{Number(row[5] || 0).toFixed(1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="mt-3 text-[11px] text-zinc-500 dark:text-zinc-400">
            Totals: {Object.entries(videoReport.totals).map(([k, v]) => `${METRIC_LABELS[k] || k} ${formatMetricValue(k, v)}`).join(' · ')}
          </p>
        </section>
      )}
    </div>
  );
}

function CacheNote({ report }: { report: YoutubeAnalyticsReport }) {
  const when = new Date(report.fetchedAt);
  return (
    <p className="flex items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
      <Database className="h-3.5 w-3.5" />
      {report.cacheHit ? 'Served from cache' : 'Fresh from YouTube'} ·{' '}
      {Number.isNaN(when.getTime()) ? 'unknown time' : when.toLocaleString()}
    </p>
  );
}
