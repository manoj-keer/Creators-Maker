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

  const publishedPostsCount = drafts.filter(
    (d) => d.status === 'published'
  ).length;
  const publishedChannelDispatchesCount = publishingJobs.filter(
    (j) => j.status === 'published'
  ).length;

  const unreadNotificationsCount = notifications.filter((n) => !n.isRead).length;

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

  return (
    <div className="space-y-8">
      {/* Welcome Banner & Quick Action */}
      <section className="flex flex-col justify-between gap-4 border-b border-zinc-200 pb-6 dark:border-zinc-800/80 sm:flex-row sm:items-end">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
            <span>{settings.workspaceName}</span>
            <span aria-hidden="true">·</span>
            <span>Focus Mode Publishing Environment</span>
            <span aria-hidden="true">·</span>
            <span>Zero Social Feeds</span>
          </div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100 sm:text-3xl text-balance">
            Your Creator Workspace
          </h1>
          <p className="max-w-2xl text-sm text-zinc-600 dark:text-zinc-400">
            Prepare video and image uploads, refine captions and reusable templates, and publish or schedule multi-platform posts for Instagram and Facebook without algorithmic feed distractions.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {onOpenNotifications && (
            <button
              type="button"
              onClick={onOpenNotifications}
              className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3.5 py-2.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800/80 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Bell className="h-3.5 w-3.5 text-violet-500" />
              <span>Alerts</span>
              {unreadNotificationsCount > 0 && (
                <span className="px-1.5 py-0.5 rounded bg-violet-600 text-white font-mono text-[10px] font-semibold tabular-nums">
                  {unreadNotificationsCount}
                </span>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => onSelectSection('content-calendar')}
            className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3.5 py-2.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800/80 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Calendar className="h-3.5 w-3.5 text-violet-500" />
            <span>Content Calendar</span>
          </button>
          <button
            type="button"
            onClick={() => onSelectSection('media-library')}
            className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3.5 py-2.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800/80 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FolderOpen className="h-3.5 w-3.5 text-violet-500" />
            <span>Media Library</span>
          </button>
          <button
            type="button"
            onClick={() => onSelectSection('create-post')}
            className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2.5 text-xs font-medium text-white shadow-xs transition-colors hover:bg-violet-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-500 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            <span>Create New Post</span>
          </button>
        </div>
      </section>

      {/* Summary Metric Cards */}
      <section aria-label="Workspace Summary Metrics">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {/* Card 1: Total Published */}
          <div className="flex flex-col justify-between rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800/80 dark:bg-[#11131A]">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Total Published
              </span>
              <CheckCircle2 className="h-4 w-4 text-zinc-400 dark:text-zinc-500" />
            </div>
            <div className="mt-4">
              <p className="font-mono text-3xl font-semibold tabular-nums tracking-tight text-zinc-900 dark:text-zinc-100">
                {publishedPostsCount}
              </p>
              <div className="mt-2 flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                <span className="truncate">
                  {publishedChannelDispatchesCount === 0
                    ? 'No posts published yet'
                    : `${publishedChannelDispatchesCount} channel dispatch${
                        publishedChannelDispatchesCount === 1 ? '' : 'es'
                      }`}
                </span>
                <button
                  type="button"
                  onClick={() => onSelectSection('upload-history')}
                  className="inline-flex items-center gap-1 font-medium text-violet-600 hover:text-violet-500 dark:text-violet-400 dark:hover:text-violet-300 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <span>History</span>
                  <ArrowRight className="h-3 w-3" />
                </button>
              </div>
            </div>
          </div>

          {/* Card 2: Upcoming Scheduled */}
          <div className="flex flex-col justify-between rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800/80 dark:bg-[#11131A]">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Scheduled Queue
              </span>
              <Calendar className="h-4 w-4 text-zinc-400 dark:text-zinc-500" />
            </div>
            <div className="mt-4">
              <p className="font-mono text-3xl font-semibold tabular-nums tracking-tight text-zinc-900 dark:text-zinc-100">
                {upcomingScheduledDrafts.length}
              </p>
              <div className="mt-2 flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                <span className="truncate">
                  {upcomingScheduledDrafts.length === 0
                    ? 'No scheduled posts'
                    : `Next: ${upcomingScheduledDrafts[0].scheduledDate}`}
                </span>
                <button
                  type="button"
                  onClick={() => onSelectSection('content-calendar')}
                  className="inline-flex items-center gap-1 font-medium text-violet-600 hover:text-violet-500 dark:text-violet-400 dark:hover:text-violet-300 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <span>Calendar</span>
                  <ArrowRight className="h-3 w-3" />
                </button>
              </div>
            </div>
          </div>

          {/* Card 3: Drafts & Templates */}
          <div className="flex flex-col justify-between rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800/80 dark:bg-[#11131A]">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Drafts &amp; Media Assets
              </span>
              <FileVideo className="h-4 w-4 text-zinc-400 dark:text-zinc-500" />
            </div>
            <div className="mt-4">
              <p className="font-mono text-3xl font-semibold tabular-nums tracking-tight text-zinc-900 dark:text-zinc-100">
                {drafts.length}
                <span className="text-sm font-normal text-zinc-400 dark:text-zinc-500 ml-2">
                  · {mediaLibrary.length} media
                </span>
              </p>
              <div className="mt-2 flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                <span>{captionTemplates.length} caption templates</span>
                <button
                  type="button"
                  onClick={() => onSelectSection('media-library')}
                  className="inline-flex items-center gap-1 font-medium text-violet-600 hover:text-violet-500 dark:text-violet-400 dark:hover:text-violet-300 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <span>Library</span>
                  <ArrowRight className="h-3 w-3" />
                </button>
              </div>
            </div>
          </div>

          {/* Card 4: Connected Platforms */}
          <div className="flex flex-col justify-between rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800/80 dark:bg-[#11131A]">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Connected Platforms
              </span>
              <Share2 className="h-4 w-4 text-zinc-400 dark:text-zinc-500" />
            </div>
            <div className="mt-4">
              <p className="font-mono text-3xl font-semibold tabular-nums tracking-tight text-zinc-900 dark:text-zinc-100">
                {activeConnectedCount}{' '}
                <span className="text-lg font-normal text-zinc-400 dark:text-zinc-600">
                  / 2
                </span>
              </p>
              <div className="mt-2 flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                <span>Instagram · Facebook</span>
                <button
                  type="button"
                  onClick={() => onSelectSection('connected-platforms')}
                  className="inline-flex items-center gap-1 font-medium text-violet-600 hover:text-violet-500 dark:text-violet-400 dark:hover:text-violet-300 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <span>Manage OAuth</span>
                  <ArrowRight className="h-3 w-3" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Upcoming Scheduled Posts Section + Toolkit Shortcuts */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-stretch">
        {/* Upcoming Scheduled Posts (7 cols) */}
        <section
          aria-labelledby="upcoming-scheduled-heading"
          className="flex flex-col justify-between rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-[#11131A] lg:col-span-7"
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
                className="inline-flex items-center gap-1 text-xs font-medium text-violet-600 hover:text-violet-500 dark:text-violet-400 dark:hover:text-violet-300 whitespace-nowrap shrink-0 cursor-pointer"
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
              <ul className="divide-y divide-zinc-100 dark:divide-zinc-800/60 mt-2">
                {upcomingScheduledDrafts.slice(0, 4).map((draft) => (
                  <li
                    key={draft.id}
                    className="flex items-center justify-between gap-4 py-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="inline-flex items-center gap-1 rounded bg-violet-500/15 px-2 py-0.5 font-mono text-[11px] font-medium text-violet-400 tabular-nums">
                          <Clock className="h-3 w-3" />
                          {draft.scheduledDate} · {draft.scheduledTime || '09:00'}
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
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => onLoadDraft(draft)}
                        className="rounded-md border border-zinc-200 px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-800 cursor-pointer"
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
          className="flex flex-col justify-between rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-[#11131A] lg:col-span-5"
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
                className="flex items-center justify-between rounded-xl border border-zinc-200 bg-zinc-50/60 p-3.5 text-left transition-colors hover:border-violet-500/40 hover:bg-zinc-100/70 dark:border-zinc-800 dark:bg-[#0D0F14] dark:hover:border-violet-500/40 dark:hover:bg-zinc-900 cursor-pointer"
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
                className="flex items-center justify-between rounded-xl border border-zinc-200 bg-zinc-50/60 p-3.5 text-left transition-colors hover:border-violet-500/40 hover:bg-zinc-100/70 dark:border-zinc-800 dark:bg-[#0D0F14] dark:hover:border-violet-500/40 dark:hover:bg-zinc-900 cursor-pointer"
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
                className="flex items-center justify-between rounded-xl border border-zinc-200 bg-zinc-50/60 p-3.5 text-left transition-colors hover:border-violet-500/40 hover:bg-zinc-100/70 dark:border-zinc-800 dark:bg-[#0D0F14] dark:hover:border-violet-500/40 dark:hover:bg-zinc-900 cursor-pointer"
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
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-stretch">
        {/* Recent Drafts Section */}
        <section
          aria-labelledby="staged-drafts-heading"
          className="flex flex-col justify-between rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-[#11131A] lg:col-span-6"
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
                className="text-xs font-medium text-violet-600 hover:text-violet-500 dark:text-violet-400 dark:hover:text-violet-300 whitespace-nowrap shrink-0 cursor-pointer"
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
                    className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-violet-500 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Create First Draft</span>
                  </button>
                </div>
              </div>
            ) : (
              <ul className="divide-y divide-zinc-100 dark:divide-zinc-800/60 mt-2">
                {drafts.slice(0, 6).map((draft) => {
                  const mediaObj = draft.mediaMeta || draft.videoMeta;
                  const isImage = draft.mediaMeta?.kind === 'image';
                  const isConfirming = confirmingDeleteId === draft.id;

                  return (
                    <li
                      key={draft.id}
                      className="flex flex-col justify-between gap-3 py-3.5 sm:flex-row sm:items-center"
                    >
                      <div className="flex items-start gap-3 min-w-0 flex-1">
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
                            <span className="truncate max-w-[150px]">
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

                      <div className="flex items-center justify-end gap-1.5 shrink-0">
                        {!isConfirming ? (
                          <>
                            <button
                              type="button"
                              onClick={() => setPreviewDraft(draft)}
                              aria-label="Preview draft"
                              className="inline-flex items-center gap-1 rounded-md border border-zinc-200 px-2 py-1 text-xs font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              <Eye className="h-3 w-3" />
                              <span>Preview</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => onLoadDraft(draft)}
                              className="rounded-md border border-zinc-200 px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmingDeleteId(draft.id)}
                              aria-label="Delete draft"
                              className="rounded-md p-1.5 text-zinc-400 hover:bg-red-500/10 hover:text-red-500 transition-colors cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </>
                        ) : (
                          <div className="flex items-center gap-1.5 rounded-md border border-red-500/30 bg-red-500/10 px-2 py-1">
                            <span className="text-[11px] font-medium text-red-600 dark:text-red-300">
                              Delete?
                            </span>
                            <button
                              type="button"
                              onClick={async () => {
                                await onDeleteDraft(draft.id);
                                setConfirmingDeleteId(null);
                              }}
                              className="rounded bg-red-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-red-500 cursor-pointer"
                            >
                              Yes
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmingDeleteId(null)}
                              className="rounded px-1.5 py-0.5 text-[11px] font-medium text-zinc-600 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white cursor-pointer"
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

          <div className="mt-6 border-t border-zinc-100 pt-4 text-xs text-zinc-500 dark:border-zinc-800/60 dark:text-zinc-400 flex items-center justify-between">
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
              className="font-medium text-zinc-700 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
            >
              Preferences
            </button>
          </div>
        </section>

        {/* Recent Publishing Activity Section */}
        <section
          aria-labelledby="recent-activity-heading"
          className="flex flex-col justify-between rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-[#11131A] lg:col-span-6"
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
              <span className="font-mono text-xs tabular-nums text-zinc-400 dark:text-zinc-500">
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
              <ul className="divide-y divide-zinc-100 dark:divide-zinc-800/60 mt-2">
                {activities.map((item) => (
                  <li
                    key={item.id}
                    className="flex items-start justify-between gap-4 py-3.5 text-xs"
                  >
                    <div className="space-y-1 min-w-0">
                      <p className="font-medium text-zinc-900 dark:text-zinc-200 truncate">
                        {item.title}
                      </p>
                      <p className="text-zinc-500 dark:text-zinc-400 truncate">
                        {item.detail}
                      </p>
                    </div>
                    <time className="font-mono text-[11px] tabular-nums text-zinc-400 dark:text-zinc-500 whitespace-nowrap shrink-0">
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
              className="font-medium text-zinc-700 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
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
