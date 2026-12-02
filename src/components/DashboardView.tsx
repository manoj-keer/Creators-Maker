import React, { useState, useMemo } from 'react';
import {
  Plus,
  FileVideo,
  Image as ImageIcon,
  Share2,
  CheckCircle2,
  ArrowRight,
  Clock,
  FolderOpen,
  Trash2,
  Eye,
  Calendar,
  FileText,
  Instagram,
  Facebook,
  Bell,
  BarChart3,
  TrendingUp,
  Sparkles,
  CircleDashed,
} from 'lucide-react';
import {
  ActivityItem,
  CaptionTemplateDTO,
  ConnectedSocialAccountDTO,
  DraftPost,
  MediaLibraryItemDTO,
  NavSection,
  PublishingJobDTO,
  WorkspaceNotificationDTO,
  WorkspaceSettings,
} from '../types/workspace';
import { PostPreviewModal } from './PostPreviewModal';
import {
  buildWeeklyPublishSeries,
  computeBestPublishHours,
  computeWorkspaceStats,
  formatCompactNumber,
  formatRelativeTime,
  formatUtcHourLabel,
} from '../utils/stats';

interface DashboardViewProps {
  onSelectSection: (section: NavSection) => void;
  drafts: DraftPost[];
  publishingJobs?: PublishingJobDTO[];
  activities: ActivityItem[];
  connectedAccounts?: ConnectedSocialAccountDTO[];
  mediaLibrary?: MediaLibraryItemDTO[];
  captionTemplates?: CaptionTemplateDTO[];
  notifications?: WorkspaceNotificationDTO[];
  onOpenNotifications?: () => void;
  onLoadDraft: (draft: DraftPost) => void;
  onDeleteDraft: (id: string) => Promise<void>;
  settings: WorkspaceSettings;
}

function SectionLink({
  onClick,
  children,
}: {
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-xs font-medium whitespace-nowrap text-violet-600 hover:text-violet-500 dark:text-violet-400 dark:hover:text-violet-300"
    >
      <span>{children}</span>
      <ArrowRight className="h-3 w-3" />
    </button>
  );
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  onSelectSection,
  drafts,
  publishingJobs = [],
  activities,
  connectedAccounts = [],
  mediaLibrary = [],
  captionTemplates = [],
  notifications = [],
  onOpenNotifications,
  onLoadDraft,
  onDeleteDraft,
  settings,
}) => {
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(
    null
  );
  const [previewDraft, setPreviewDraft] = useState<DraftPost | null>(null);

  const activeConnectedCount = connectedAccounts.filter(
    (a) => a.status === 'connected'
  ).length;

  const unreadNotificationsCount = notifications.filter((n) => !n.isRead).length;

  // Local-only publishing insights derived from data the studio already holds.
  const stats = useMemo(
    () => computeWorkspaceStats(drafts, publishingJobs),
    [drafts, publishingJobs]
  );
  const weeklySeries = useMemo(
    () => buildWeeklyPublishSeries(publishingJobs, 12),
    [publishingJobs]
  );
  const bestHours = useMemo(
    () => computeBestPublishHours(publishingJobs),
    [publishingJobs]
  );
  const maxWeekly = Math.max(1, ...weeklySeries.map((w) => w.published + w.failed + w.scheduled));
  const hasJobHistory = publishingJobs.length > 0;

  // Upcoming scheduled posts sorted chronologically
  const upcomingScheduledDrafts = useMemo(() => {
    return drafts
      .filter(
        (d) =>
          (d.status === 'scheduled' || d.publishMode === 'scheduled') &&
          d.scheduledDate
      )
      .sort((a, b) => {
        const keyA = `${a.scheduledDate}T${a.scheduledTime || '00:00'}`;
        const keyB = `${b.scheduledDate}T${b.scheduledTime || '00:00'}`;
        return keyA.localeCompare(keyB);
      });
  }, [drafts]);

  const nextScheduled = upcomingScheduledDrafts[0] || null;
  const nextScheduledRelative = nextScheduled
    ? formatRelativeTime(
        `${nextScheduled.scheduledDate}T${nextScheduled.scheduledTime || '09:00'}`
      )
    : null;

  const successRing =
    stats.overallSuccessRate === null
      ? null
      : {
          pct: Math.max(0, Math.min(100, stats.overallSuccessRate)),
          dash: `${((stats.overallSuccessRate / 100) * 2 * Math.PI * 15.5).toFixed(1)} ${(2 * Math.PI * 15.5).toFixed(1)}`,
        };

  return (
    <div className="space-y-6">
      {/* Welcome Banner & Quick Actions */}
      <section className="relative overflow-hidden rounded-2xl border border-zinc-200 bg-gradient-to-br from-violet-600/[0.07] via-white to-fuchsia-600/[0.05] p-6 sm:p-7 dark:border-zinc-800/80 dark:from-violet-500/[0.10] dark:via-[#11131A] dark:to-fuchsia-500/[0.06]">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-24 -right-24 h-64 w-64 rounded-full bg-violet-500/10 blur-3xl"
        />
        <div className="relative flex flex-col justify-between gap-5 lg:flex-row lg:items-end">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
              <span className="font-medium">{settings.workspaceName}</span>
              <span aria-hidden="true">·</span>
              <span>Focus Mode Publishing Environment</span>
              <span aria-hidden="true">·</span>
              <span>Zero Social Feeds</span>
            </div>
            <h1 className="font-display text-2xl font-bold tracking-tight text-balance text-zinc-900 sm:text-3xl dark:text-zinc-100">
              Your Creator Workspace
            </h1>
            <p className="max-w-2xl text-sm text-zinc-600 dark:text-zinc-400">
              Prepare video and image uploads, refine captions and reusable templates, and publish or schedule multi-platform posts for Instagram and Facebook without algorithmic feed distractions.
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2.5">
            {onOpenNotifications && (
              <button
                type="button"
                onClick={onOpenNotifications}
                className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-xs font-medium whitespace-nowrap text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800/80"
              >
                <Bell className="h-3.5 w-3.5 text-violet-500" />
                <span>Alerts</span>
                {unreadNotificationsCount > 0 && (
                  <span className="rounded bg-violet-600 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white tabular-nums">
                    {unreadNotificationsCount}
                  </span>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => onSelectSection('content-calendar')}
              className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-xs font-medium whitespace-nowrap text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800/80"
            >
              <Calendar className="h-3.5 w-3.5 text-violet-500" />
              <span>Content Calendar</span>
            </button>
            <button
              type="button"
              onClick={() => onSelectSection('media-library')}
              className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-xs font-medium whitespace-nowrap text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800/80"
            >
              <FolderOpen className="h-3.5 w-3.5 text-violet-500" />
              <span>Media Library</span>
            </button>
            <button
              type="button"
              onClick={() => onSelectSection('create-post')}
              className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-fuchsia-600 px-4 py-2.5 text-xs font-semibold whitespace-nowrap text-white shadow-md shadow-violet-600/25 transition-all hover:shadow-lg hover:shadow-violet-600/30 hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-500"
            >
              <Plus className="h-4 w-4" strokeWidth={2.5} />
              <span>Create New Post</span>
            </button>
          </div>
        </div>
      </section>

      {/* Summary Metric Cards */}
      <section aria-label="Workspace Summary Metrics">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {/* Card 1: Total Published */}
          <div className="flex flex-col justify-between rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800/80 dark:bg-[#11131A]">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Total Published
              </span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/12 text-emerald-500">
                <CheckCircle2 className="h-4 w-4" />
              </span>
            </div>
            <div className="mt-3">
              <p className="font-mono text-3xl font-semibold tracking-tight tabular-nums text-zinc-900 dark:text-zinc-100">
                {formatCompactNumber(stats.publishedPosts)}
              </p>
              <div className="mt-2 flex items-center justify-between gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                <span className="truncate">
                  {stats.publishedDispatches === 0
                    ? 'No posts published yet'
                    : `${stats.publishedDispatches} channel dispatch${
                        stats.publishedDispatches === 1 ? '' : 'es'
                      }`}
                </span>
                <SectionLink onClick={() => onSelectSection('upload-history')}>
                  History
                </SectionLink>
              </div>
            </div>
          </div>

          {/* Card 2: Upcoming Scheduled */}
          <div className="flex flex-col justify-between rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800/80 dark:bg-[#11131A]">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Scheduled Queue
              </span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-violet-500/12 text-violet-500">
                <Calendar className="h-4 w-4" />
              </span>
            </div>
            <div className="mt-3">
              <p className="font-mono text-3xl font-semibold tracking-tight tabular-nums text-zinc-900 dark:text-zinc-100">
                {formatCompactNumber(upcomingScheduledDrafts.length)}
              </p>
              <div className="mt-2 flex items-center justify-between gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                <span
                  className="truncate"
                  title={nextScheduled ? `${nextScheduled.scheduledDate} ${nextScheduled.scheduledTime || ''}` : undefined}
                >
                  {upcomingScheduledDrafts.length === 0
                    ? 'No scheduled posts'
                    : `Next: ${nextScheduledRelative}`}
                </span>
                <SectionLink onClick={() => onSelectSection('content-calendar')}>
                  Calendar
                </SectionLink>
              </div>
            </div>
          </div>

          {/* Card 3: Drafts & Templates */}
          <div className="flex flex-col justify-between rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800/80 dark:bg-[#11131A]">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Drafts &amp; Media Assets
              </span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-500/12 text-sky-500">
                <FileVideo className="h-4 w-4" />
              </span>
            </div>
            <div className="mt-3">
              <p className="font-mono text-3xl font-semibold tracking-tight tabular-nums text-zinc-900 dark:text-zinc-100">
                {formatCompactNumber(drafts.length)}
                <span className="ml-2 text-sm font-normal text-zinc-400 dark:text-zinc-500">
                  · {formatCompactNumber(mediaLibrary.length)} media
                </span>
              </p>
              <div className="mt-2 flex items-center justify-between gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                <span>{captionTemplates.length} caption templates</span>
                <SectionLink onClick={() => onSelectSection('media-library')}>
                  Library
                </SectionLink>
              </div>
            </div>
          </div>

          {/* Card 4: Connected Platforms */}
          <div className="flex flex-col justify-between rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800/80 dark:bg-[#11131A]">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Connected Platforms
              </span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-fuchsia-500/12 text-fuchsia-500">
                <Share2 className="h-4 w-4" />
              </span>
            </div>
            <div className="mt-3">
              <p className="font-mono text-3xl font-semibold tracking-tight tabular-nums text-zinc-900 dark:text-zinc-100">
                {activeConnectedCount}{' '}
                <span className="text-lg font-normal text-zinc-400 dark:text-zinc-600">
                  / 2
                </span>
              </p>
              <div className="mt-2 flex items-center justify-between gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                <span>Instagram · Facebook</span>
                <SectionLink onClick={() => onSelectSection('connected-platforms')}>
                  Manage OAuth
                </SectionLink>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Publishing Insights (local-only analytics) */}
      <section
        aria-labelledby="publishing-insights-heading"
        className="rounded-2xl border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-[#11131A]"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-100 pb-4 dark:border-zinc-800/60">
          <div>
            <h2
              id="publishing-insights-heading"
              className="flex items-center gap-2 font-display text-base font-semibold text-zinc-900 dark:text-zinc-100"
            >
              <BarChart3 className="h-4.5 w-4.5 text-violet-500" />
              Publishing Insights
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              Computed privately from your own workspace history — no external analytics calls
            </p>
          </div>
          <button
            type="button"
            onClick={() => onSelectSection('upload-history')}
            className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-medium whitespace-nowrap text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800/80"
          >
            <TrendingUp className="h-3.5 w-3.5 text-violet-500" />
            <span>Delivery Logs</span>
          </button>
        </div>

        {!hasJobHistory ? (
          <div className="flex flex-col items-center justify-center py-10 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-zinc-200 bg-zinc-50 text-zinc-400 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-500">
              <CircleDashed className="h-5 w-5" />
            </div>
            <h3 className="mt-4 font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Insights unlock after your first publish
            </h3>
            <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
              Weekly activity, per-platform delivery rates, and best-time hints appear here once posts start flowing through the queue.
            </p>
            <div className="mt-5">
              <button
                type="button"
                onClick={() => onSelectSection('create-post')}
                className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-xs font-medium whitespace-nowrap text-white transition-colors hover:bg-violet-500"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Create your first post</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-5 grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Weekly activity chart */}
            <div className="lg:col-span-5">
              <p className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                Weekly activity
                <span className="ml-2 font-normal text-zinc-500 dark:text-zinc-400">
                  Last 12 weeks
                </span>
              </p>
              <div
                role="img"
                aria-label={`Weekly publishing activity. ${stats.publishedDispatches} published, ${stats.failedDispatches} failed in total.`}
                className="mt-3 flex h-36 items-end gap-1.5"
              >
                {weeklySeries.map((week) => {
                  const total = week.published + week.failed + week.scheduled;
                  const heightPct = Math.max(total === 0 ? 4 : 8, Math.round((total / maxWeekly) * 100));
                  const publishedPct = total === 0 ? 0 : Math.round((week.published / total) * 100);
                  const failedPct = total === 0 ? 0 : Math.round((week.failed / total) * 100);
                  return (
                    <div
                      key={week.weekStart}
                      title={`Week of ${week.weekStart}: ${week.published} published, ${week.failed} failed, ${week.scheduled} scheduled`}
                      className="flex min-w-0 flex-1 flex-col justify-end overflow-hidden rounded-t-md bg-zinc-100 dark:bg-zinc-800/70"
                      style={{ height: `${heightPct}%` }}
                    >
                      {failedPct > 0 && (
                        <div className="w-full bg-red-400/80" style={{ height: `${failedPct}%` }} />
                      )}
                      <div className="flex-1" />
                      {total > 0 && (
                        <div
                          className="w-full bg-gradient-to-t from-violet-600 to-fuchsia-500"
                          style={{ height: `${publishedPct}%`, minHeight: publishedPct > 0 ? 3 : 0 }}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="mt-2 flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-500">
                <span className="font-mono tabular-nums">{weeklySeries[0].weekStart}</span>
                <span className="flex items-center gap-3">
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-full bg-violet-500" aria-hidden="true" />
                    Published
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-full bg-red-400" aria-hidden="true" />
                    Failed
                  </span>
                </span>
                <span className="font-mono tabular-nums">{weeklySeries[weeklySeries.length - 1].weekStart}</span>
              </div>
            </div>

            {/* Platform split + success ring */}
            <div className="lg:col-span-4">
              <p className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                Delivery by platform
              </p>
              <ul className="mt-3 space-y-3">
                {stats.byPlatform.map((entry) => {
                  const total = entry.published + entry.failed;
                  const pct = total === 0 ? 0 : Math.round((entry.published / total) * 100);
                  const Icon = entry.platform === 'instagram' ? Instagram : Facebook;
                  return (
                    <li key={entry.platform}>
                      <div className="flex items-center justify-between text-xs">
                        <span className="flex items-center gap-1.5 font-medium text-zinc-700 dark:text-zinc-300">
                          <Icon
                            className={`h-3.5 w-3.5 ${entry.platform === 'instagram' ? 'text-pink-400' : 'text-blue-400'}`}
                          />
                          {entry.platform === 'instagram' ? 'Instagram' : 'Facebook'}
                        </span>
                        <span className="font-mono text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                          {entry.published} ok · {entry.failed} failed
                          {entry.scheduled > 0 && ` · ${entry.scheduled} queued`}
                        </span>
                      </div>
                      <div
                        className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800"
                        role="img"
                        aria-label={`${entry.platform} delivery success ${entry.successRate === null ? 'unknown' : `${entry.successRate} percent`}`}
                      >
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-violet-600 to-fuchsia-500"
                          style={{ width: `${total === 0 ? 0 : pct}%` }}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
              <div className="mt-4 flex items-center gap-3 rounded-xl bg-zinc-50 p-3 dark:bg-zinc-900/60">
                {successRing ? (
                  <svg width="52" height="52" viewBox="0 0 40 40" role="img" aria-label={`Overall delivery success rate ${stats.overallSuccessRate} percent`}>
                    <circle cx="20" cy="20" r="15.5" fill="none" strokeWidth="5" className="stroke-zinc-200 dark:stroke-zinc-800" />
                    <circle
                      cx="20"
                      cy="20"
                      r="15.5"
                      fill="none"
                      strokeWidth="5"
                      strokeLinecap="round"
                      strokeDasharray={successRing.dash}
                      className="stroke-violet-500"
                      transform="rotate(-90 20 20)"
                    />
                    <text x="20" y="23.5" textAnchor="middle" fontSize="9" fontWeight="700" className="fill-zinc-900 dark:fill-zinc-100">
                      {stats.overallSuccessRate}%
                    </text>
                  </svg>
                ) : (
                  <div className="flex h-[52px] w-[52px] items-center justify-center rounded-full bg-zinc-100 text-xs font-bold text-zinc-400 dark:bg-zinc-800">
                    —
                  </div>
                )}
                <div className="text-xs">
                  <p className="font-semibold text-zinc-900 dark:text-zinc-100">Delivery success rate</p>
                  <p className="mt-0.5 text-zinc-500 dark:text-zinc-400">
                    {stats.last30DaysPublished} published in the last 30 days
                    {stats.videoShare !== null && ` · ${stats.videoShare}% video`}
                  </p>
                </div>
              </div>
            </div>

            {/* Best-time hint */}
            <div className="lg:col-span-3">
              <p className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                Best time to post
              </p>
              <div className="mt-3 rounded-xl border border-violet-500/20 bg-violet-500/[0.05] p-4 dark:bg-violet-500/[0.07]">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-violet-500" />
                  <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                    From your history
                  </p>
                </div>
                {bestHours.length === 0 ? (
                  <p className="mt-2 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                    Publish at least 3 posts and this card will highlight the hours with your most successful deliveries.
                  </p>
                ) : (
                  <>
                    <ul className="mt-3 space-y-1.5">
                      {bestHours.map((hour) => (
                        <li
                          key={hour}
                          className="flex items-center justify-between rounded-lg bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                        >
                          <span className="inline-flex items-center gap-1.5">
                            <Clock className="h-3 w-3 text-violet-500" />
                            {formatUtcHourLabel(hour)}
                          </span>
                        </li>
                      ))}
                    </ul>
                    <p className="mt-2.5 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                      Hours with your most successful publishes (UTC).
                    </p>
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Upcoming Scheduled Posts Section + Toolkit Shortcuts */}
      <div className="grid grid-cols-1 items-stretch gap-6 lg:grid-cols-12">
        {/* Upcoming Scheduled Posts (7 cols) */}
        <section
          aria-labelledby="upcoming-scheduled-heading"
          className="flex flex-col justify-between rounded-2xl border border-zinc-200 bg-white p-6 lg:col-span-7 dark:border-zinc-800/80 dark:bg-[#11131A]"
        >
          <div>
            <div className="flex items-center justify-between border-b border-zinc-100 pb-4 dark:border-zinc-800/60">
              <div>
                <h2
                  id="upcoming-scheduled-heading"
                  className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100"
                >
                  Upcoming Scheduled Posts
                </h2>
                <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                  Posts queued in the backend scheduler ({settings.timezone})
                </p>
              </div>
              <button
                type="button"
                onClick={() => onSelectSection('content-calendar')}
                className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-xs font-medium whitespace-nowrap text-violet-600 hover:text-violet-500 dark:text-violet-400 dark:hover:text-violet-300"
              >
                <span>Open Calendar</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>

            {upcomingScheduledDrafts.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-8 text-center">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-zinc-200 bg-zinc-50 text-zinc-400 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-500">
                  <Calendar className="h-4.5 w-4.5" />
                </div>
                <h3 className="mt-3 font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  No upcoming scheduled posts
                </h3>
                <p className="mt-1 max-w-sm text-xs text-zinc-500 dark:text-zinc-400">
                  Schedule posts for specific dates and times in the Studio Editor or Content Calendar.
                </p>
              </div>
            ) : (
              <ul className="mt-2 divide-y divide-zinc-100 dark:divide-zinc-800/60">
                {upcomingScheduledDrafts.slice(0, 4).map((draft) => (
                  <li
                    key={draft.id}
                    className="flex items-center justify-between gap-4 py-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span
                          className="inline-flex items-center gap-1 rounded-md bg-violet-500/15 px-2 py-0.5 font-mono text-[11px] font-medium text-violet-600 tabular-nums dark:text-violet-300"
                          title={`${draft.scheduledDate} ${draft.scheduledTime || ''}`}
                        >
                          <Clock className="h-3 w-3" />
                          {formatRelativeTime(`${draft.scheduledDate}T${draft.scheduledTime || '09:00'}`)}
                        </span>
                        <span className="flex items-center gap-1 text-xs text-zinc-400">
                          {draft.platforms.includes('instagram') && (
                            <Instagram className="h-3.5 w-3.5 text-pink-400" />
                          )}
                          {draft.platforms.includes('facebook') && (
                            <Facebook className="h-3.5 w-3.5 text-blue-400" />
                          )}
                        </span>
                      </div>
                      <p className="mt-1 truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                        {draft.title?.trim() ||
                          draft.caption?.slice(0, 60) ||
                          'Untitled Scheduled Post'}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onLoadDraft(draft)}
                        className="cursor-pointer rounded-lg border border-zinc-200 px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-800"
                      >
                        Edit
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        {/* Creator Productivity Toolkit Shortcuts (5 cols) */}
        <section
          aria-labelledby="toolkit-shortcuts-heading"
          className="flex flex-col justify-between rounded-2xl border border-zinc-200 bg-white p-6 lg:col-span-5 dark:border-zinc-800/80 dark:bg-[#11131A]"
        >
          <div>
            <div className="border-b border-zinc-100 pb-4 dark:border-zinc-800/60">
              <h2
                id="toolkit-shortcuts-heading"
                className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100"
              >
                Creator Productivity Toolkit
              </h2>
              <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                Direct shortcuts to your workspace tools
              </p>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-2.5">
              <button
                type="button"
                onClick={() => onSelectSection('content-calendar')}
                className="flex cursor-pointer items-center justify-between rounded-xl border border-zinc-200 bg-zinc-50/60 p-3.5 text-left transition-colors hover:border-violet-500/40 hover:bg-zinc-100/70 dark:border-zinc-800 dark:bg-[#0D0F14] dark:hover:border-violet-500/40 dark:hover:bg-zinc-900"
              >
                <div className="flex items-center gap-3">
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-violet-500/15 text-violet-400">
                    <Calendar className="h-4.5 w-4.5" />
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                      Content Calendar
                    </p>
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                      Month, week &amp; list views of your publishing schedule
                    </p>
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 text-zinc-400" />
              </button>

              <button
                type="button"
                onClick={() => onSelectSection('media-library')}
                className="flex cursor-pointer items-center justify-between rounded-xl border border-zinc-200 bg-zinc-50/60 p-3.5 text-left transition-colors hover:border-violet-500/40 hover:bg-zinc-100/70 dark:border-zinc-800 dark:bg-[#0D0F14] dark:hover:border-violet-500/40 dark:hover:bg-zinc-900"
              >
                <div className="flex items-center gap-3">
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-sky-500/15 text-sky-400">
                    <FolderOpen className="h-4.5 w-4.5" />
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                      Centralized Media Library ({mediaLibrary.length})
                    </p>
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                      Manage &amp; reuse uploaded videos and images across posts
                    </p>
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 text-zinc-400" />
              </button>

              <button
                type="button"
                onClick={() => onSelectSection('caption-templates')}
                className="flex cursor-pointer items-center justify-between rounded-xl border border-zinc-200 bg-zinc-50/60 p-3.5 text-left transition-colors hover:border-violet-500/40 hover:bg-zinc-100/70 dark:border-zinc-800 dark:bg-[#0D0F14] dark:hover:border-violet-500/40 dark:hover:bg-zinc-900"
              >
                <div className="flex items-center gap-3">
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
                    <FileText className="h-4.5 w-4.5" />
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                      Caption Templates ({captionTemplates.length})
                    </p>
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                      Reusable hooks, hashtag blocks &amp; channel overrides
                    </p>
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 text-zinc-400" />
              </button>
            </div>
          </div>
        </section>
      </div>

      {/* Main Two-Column Content Area: Recent Drafts + Recent Publishing Activity */}
      <div className="grid grid-cols-1 items-stretch gap-6 lg:grid-cols-12">
        {/* Recent Drafts Section */}
        <section
          aria-labelledby="staged-drafts-heading"
          className="flex flex-col justify-between rounded-2xl border border-zinc-200 bg-white p-6 lg:col-span-6 dark:border-zinc-800/80 dark:bg-[#11131A]"
        >
          <div>
            <div className="flex items-center justify-between border-b border-zinc-100 pb-4 dark:border-zinc-800/60">
              <div>
                <h2
                  id="staged-drafts-heading"
                  className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100"
                >
                  Recent Drafts
                </h2>
                <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                  Posts persisted in your workspace database
                </p>
              </div>
              <button
                type="button"
                onClick={() => onSelectSection('create-post')}
                className="shrink-0 cursor-pointer text-xs font-medium whitespace-nowrap text-violet-600 hover:text-violet-500 dark:text-violet-400 dark:hover:text-violet-300"
              >
                + Create Post
              </button>
            </div>

            {drafts.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 text-center">
                <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-zinc-200 bg-zinc-50 text-zinc-400 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-500">
                  <FolderOpen className="h-5 w-5" />
                </div>
                <h3 className="mt-4 font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  No drafts saved yet
                </h3>
                <p className="mt-1.5 max-w-xs text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                  Upload a video or image, write your caption, and click Save as Draft in Create Post to stage content here.
                </p>
                <div className="mt-5">
                  <button
                    type="button"
                    onClick={() => onSelectSection('create-post')}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-xs font-medium whitespace-nowrap text-white transition-colors hover:bg-violet-500"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Create First Draft</span>
                  </button>
                </div>
              </div>
            ) : (
              <ul className="mt-2 divide-y divide-zinc-100 dark:divide-zinc-800/60">
                {drafts.slice(0, 6).map((draft) => {
                  const mediaObj = draft.mediaMeta || draft.videoMeta;
                  const isImage = draft.mediaMeta?.kind === 'image';
                  const isConfirming = confirmingDeleteId === draft.id;

                  return (
                    <li
                      key={draft.id}
                      className="flex flex-col justify-between gap-3 py-3.5 sm:flex-row sm:items-center"
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-3">
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-zinc-200 bg-zinc-50 text-violet-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-violet-400">
                          {isImage ? (
                            <ImageIcon className="h-4 w-4" />
                          ) : (
                            <FileVideo className="h-4 w-4" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                            {draft.title?.trim() ||
                              mediaObj?.name ||
                              'Untitled Post Draft'}
                          </p>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                            <span className="max-w-[150px] truncate">
                              {draft.caption
                                ? draft.caption
                                : 'No caption text'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {draft.platforms.length > 0
                                ? draft.platforms
                                    .map((p) =>
                                      p === 'instagram'
                                        ? 'Instagram'
                                        : 'Facebook'
                                    )
                                    .join(', ')
                                : 'No platform'}
                            </span>
                            {draft.publishMode === 'scheduled' &&
                              draft.scheduledDate && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="inline-flex items-center gap-1 font-mono text-[10px]">
                                    <Calendar className="h-2.5 w-2.5 text-violet-500" />
                                    {draft.scheduledDate}
                                  </span>
                                </>
                              )}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center justify-end gap-1.5">
                        {!isConfirming ? (
                          <>
                            <button
                              type="button"
                              onClick={() => setPreviewDraft(draft)}
                              aria-label="Preview draft"
                              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-zinc-200 px-2 py-1 text-xs font-medium whitespace-nowrap text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
                            >
                              <Eye className="h-3 w-3" />
                              <span>Preview</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => onLoadDraft(draft)}
                              className="shrink-0 cursor-pointer rounded-lg border border-zinc-200 px-2.5 py-1 text-xs font-medium whitespace-nowrap text-zinc-700 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-800"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmingDeleteId(draft.id)}
                              aria-label="Delete draft"
                              className="cursor-pointer rounded-lg p-1.5 text-zinc-400 transition-colors hover:bg-red-500/10 hover:text-red-500"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </>
                        ) : (
                          <div className="flex items-center gap-1.5 rounded-lg border border-red-500/30 bg-red-500/10 px-2 py-1">
                            <span className="text-[11px] font-medium text-red-600 dark:text-red-300">
                              Delete?
                            </span>
                            <button
                              type="button"
                              onClick={async () => {
                                await onDeleteDraft(draft.id);
                                setConfirmingDeleteId(null);
                              }}
                              className="cursor-pointer rounded bg-red-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-red-500"
                            >
                              Yes
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmingDeleteId(null)}
                              className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-medium text-zinc-600 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white"
                            >
                              No
                            </button>
                          </div>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="mt-6 flex items-center justify-between border-t border-zinc-100 pt-4 text-xs text-zinc-500 dark:border-zinc-800/60 dark:text-zinc-400">
            <span>
              Default channels:{' '}
              {settings.defaultPlatforms.length > 0
                ? settings.defaultPlatforms
                    .map((p) => (p === 'instagram' ? 'Instagram' : 'Facebook'))
                    .join(' · ')
                : 'None configured'}
            </span>
            <button
              type="button"
              onClick={() => onSelectSection('settings')}
              className="shrink-0 cursor-pointer font-medium whitespace-nowrap text-zinc-700 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white"
            >
              Preferences
            </button>
          </div>
        </section>

        {/* Recent Publishing Activity Section */}
        <section
          aria-labelledby="recent-activity-heading"
          className="flex flex-col justify-between rounded-2xl border border-zinc-200 bg-white p-6 lg:col-span-6 dark:border-zinc-800/80 dark:bg-[#11131A]"
        >
          <div>
            <div className="flex items-center justify-between border-b border-zinc-100 pb-4 dark:border-zinc-800/60">
              <div>
                <h2
                  id="recent-activity-heading"
                  className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100"
                >
                  Recent Publishing Activity
                </h2>
                <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                  Database-logged workspace, media storage, and OAuth events
                </p>
              </div>
              <span className="font-mono text-xs text-zinc-400 tabular-nums dark:text-zinc-500">
                {activities.length}{' '}
                {activities.length === 1 ? 'entry' : 'entries'}
              </span>
            </div>

            {activities.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 text-center">
                <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-zinc-200 bg-zinc-50 text-zinc-400 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-500">
                  <Clock className="h-5 w-5" />
                </div>
                <h3 className="mt-4 font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  No recent workspace activity
                </h3>
                <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                  Your workspace starts clean with zero fabricated publishing logs. Prepare a post or save a draft to begin recording activity.
                </p>
              </div>
            ) : (
              <ul className="mt-2 divide-y divide-zinc-100 dark:divide-zinc-800/60">
                {activities.map((item) => (
                  <li
                    key={item.id}
                    className="flex items-start justify-between gap-4 py-3.5 text-xs"
                  >
                    <div className="min-w-0 space-y-1">
                      <p className="truncate font-medium text-zinc-900 dark:text-zinc-200">
                        {item.title}
                      </p>
                      <p className="truncate text-zinc-500 dark:text-zinc-400">
                        {item.detail}
                      </p>
                    </div>
                    <time className="shrink-0 font-mono text-[11px] whitespace-nowrap text-zinc-400 tabular-nums dark:text-zinc-500">
                      {item.timestamp}
                    </time>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="mt-6 flex items-center justify-between border-t border-zinc-100 pt-4 text-xs text-zinc-500 dark:border-zinc-800/60 dark:text-zinc-400">
            <span>Persisted in PostgreSQL activity_history</span>
            <button
              type="button"
              onClick={() => onSelectSection('upload-history')}
              className="shrink-0 cursor-pointer font-medium whitespace-nowrap text-zinc-700 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white"
            >
              View Upload History
            </button>
          </div>
        </section>
      </div>

      {/* Draft Post Preview Modal */}
      {previewDraft && (
        <PostPreviewModal
          isOpen={true}
          onClose={() => setPreviewDraft(null)}
          title={previewDraft.title || ''}
          internalNotes={previewDraft.internalNotes || ''}
          caption={previewDraft.caption || ''}
          firstComment={previewDraft.firstComment || ''}
          platforms={previewDraft.platforms}
          media={
            previewDraft.mediaMeta
              ? {
                  kind: previewDraft.mediaMeta.kind,
                  name: previewDraft.mediaMeta.name,
                  sizeBytes: previewDraft.mediaMeta.sizeBytes,
                  type: previewDraft.mediaMeta.type,
                  previewUrl:
                    previewDraft.mediaMeta.storageUrl ||
                    previewDraft.mediaMeta.previewDataUrl ||
                    '',
                  durationSeconds: previewDraft.mediaMeta.durationSeconds,
                  width: previewDraft.mediaMeta.width,
                  height: previewDraft.mediaMeta.height,
                }
              : null
          }
          publishMode={previewDraft.publishMode || 'immediate'}
          scheduledDate={previewDraft.scheduledDate || ''}
          scheduledTime={previewDraft.scheduledTime || ''}
          creatorHandle={settings.creatorHandle}
          workspaceName={settings.workspaceName}
        />
      )}
    </div>
  );
};
