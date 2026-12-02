import React, { useState } from 'react';
import {
  History,
  Plus,
  Search,
  FileVideo,
  Image as ImageIcon,
  Trash2,
  Edit3,
  Share2,
  Eye,
  Instagram,
  Facebook,
  Clock,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  RotateCw,
  Calendar,
  ExternalLink,
  XCircle,
} from 'lucide-react';
import {
  DraftPost,
  NavSection,
  PlatformId,
  PublishingJobDTO,
  UploadStatusType,
  WorkspaceSettings,
} from '../types/workspace';
import { PostPreviewModal } from './PostPreviewModal';

interface UploadHistoryViewProps {
  drafts: DraftPost[];
  publishingJobs?: PublishingJobDTO[];
  onSelectSection: (section: NavSection) => void;
  onLoadDraft: (draft: DraftPost) => void;
  onDeleteDraft: (id: string) => void;
  onRetryJob?: (jobId: string) => Promise<PublishingJobDTO>;
  onRetryDraftFailedPlatforms?: (draftId: string) => Promise<void>;
  onCancelScheduledDraft?: (draftId: string) => Promise<void>;
  settings: WorkspaceSettings;
}

type HistoryFilter = 'all' | 'draft' | 'processing' | 'published' | 'failed';
type PlatformFilter = 'all' | PlatformId;

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(2)} MB` : `${(bytes / 1024).toFixed(1)} KB`;
}

/**
 * Reusable Status Indicator rendering distinct designs for Draft, Processing, Published, and Failed
 */
export const UploadStatusDesign: React.FC<{
  status: UploadStatusType;
  sublabel?: string;
}> = ({ status, sublabel }) => {
  if (status === 'draft') {
    return (
      <div className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300">
        <Clock className="h-3.5 w-3.5 text-zinc-400" />
        <span>Draft</span>
        {sublabel && (
          <>
            <span className="text-zinc-300 dark:text-zinc-700" aria-hidden="true">
              ·
            </span>
            <span className="font-normal text-zinc-500 dark:text-zinc-400">
              {sublabel}
            </span>
          </>
        )}
      </div>
    );
  }

  if (status === 'processing') {
    return (
      <div className="inline-flex items-center gap-1.5 text-xs font-medium text-violet-700 dark:text-violet-300">
        <Loader2 className="h-3.5 w-3.5 animate-spin text-violet-500" />
        <span>Processing</span>
        {sublabel && (
          <>
            <span className="text-zinc-300 dark:text-zinc-700" aria-hidden="true">
              ·
            </span>
            <span className="font-normal text-zinc-500 dark:text-zinc-400">
              {sublabel}
            </span>
          </>
        )}
      </div>
    );
  }

  if (status === 'published') {
    return (
      <div className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
        <span>Published</span>
        {sublabel && (
          <>
            <span className="text-zinc-300 dark:text-zinc-700" aria-hidden="true">
              ·
            </span>
            <span className="font-normal text-zinc-500 dark:text-zinc-400">
              {sublabel}
            </span>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="inline-flex items-center gap-1.5 text-xs font-medium text-red-600 dark:text-red-400">
      <AlertTriangle className="h-3.5 w-3.5 text-red-500" />
      <span>Failed</span>
      {sublabel && (
        <>
          <span className="text-zinc-300 dark:text-zinc-700" aria-hidden="true">
            ·
          </span>
          <span className="font-normal text-zinc-500 dark:text-zinc-400">
            {sublabel}
          </span>
        </>
      )}
    </div>
  );
};

export const UploadHistoryView: React.FC<UploadHistoryViewProps> = ({
  drafts,
  publishingJobs = [],
  onSelectSection,
  onLoadDraft,
  onDeleteDraft,
  onRetryJob,
  onRetryDraftFailedPlatforms,
  onCancelScheduledDraft,
  settings,
}) => {
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [platformFilter, setPlatformFilter] = useState<PlatformFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(
    null
  );
  const [previewDraft, setPreviewDraft] = useState<DraftPost | null>(null);
  const [retryingJobId, setRetryingJobId] = useState<string | null>(null);
  const [retryingDraftId, setRetryingDraftId] = useState<string | null>(null);
  const [cancellingDraftId, setCancellingDraftId] = useState<string | null>(
    null
  );
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  const getPlatformJobsForDraft = (draft: DraftPost): PublishingJobDTO[] => {
    if (draft.platformJobs && draft.platformJobs.length > 0) {
      return draft.platformJobs;
    }
    const jobsForDraft = publishingJobs.filter((j) => j.draftId === draft.id);
    const latestByPlatform = new Map<PlatformId, PublishingJobDTO>();
    for (const j of jobsForDraft) {
      if (!latestByPlatform.has(j.platform)) {
        latestByPlatform.set(j.platform, j);
      }
    }
    return Array.from(latestByPlatform.values());
  };

  // Counts per status tab from real database records
  const draftStatusCount = drafts.filter((d) => (d.status || 'draft') === 'draft').length;
  const processingStatusCount = drafts.filter((d) => d.status === 'processing').length;
  const publishedStatusCount = drafts.filter((d) => d.status === 'published').length;
  const failedStatusCount = drafts.filter((d) => d.status === 'failed').length;

  const visibleRecords = drafts.filter((d) => {
    const recordStatus = d.status || 'draft';
    if (filter !== 'all' && recordStatus !== filter) {
      return false;
    }
    if (platformFilter !== 'all' && !d.platforms.includes(platformFilter)) {
      return false;
    }
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    const mediaObj = d.mediaMeta || d.videoMeta;
    return (
      (d.title?.toLowerCase().includes(q) ?? false) ||
      d.caption.toLowerCase().includes(q) ||
      (mediaObj?.name.toLowerCase().includes(q) ?? false) ||
      d.platforms.some((p) => p.includes(q))
    );
  });

  const handleRetrySinglePlatform = async (jobId: string) => {
    if (!onRetryJob) return;
    setRetryingJobId(jobId);
    setActionMessage(null);
    try {
      const updated = await onRetryJob(jobId);
      setActionMessage(
        updated.status === 'published'
          ? `Successfully published ${
              updated.platform === 'instagram' ? 'Instagram' : 'Facebook'
            } on retry.`
          : `Retried ${
              updated.platform === 'instagram' ? 'Instagram' : 'Facebook'
            }: ${updated.errorMessage || updated.status}`
      );
    } catch (err: unknown) {
      setActionMessage(
        err instanceof Error ? err.message : 'Failed to retry platform job.'
      );
    } finally {
      setRetryingJobId(null);
    }
  };

  const handleRetryFailedPlatforms = async (draftId: string) => {
    if (!onRetryDraftFailedPlatforms) return;
    setRetryingDraftId(draftId);
    setActionMessage(null);
    try {
      await onRetryDraftFailedPlatforms(draftId);
      setActionMessage(
        'Retried failed platform publishing job(s). Inspect updated status below.'
      );
    } catch (err: unknown) {
      setActionMessage(
        err instanceof Error ? err.message : 'Failed to retry failed platforms.'
      );
    } finally {
      setRetryingDraftId(null);
    }
  };

  const handleCancelScheduled = async (draftId: string) => {
    if (!onCancelScheduledDraft) return;
    setCancellingDraftId(draftId);
    setActionMessage(null);
    try {
      await onCancelScheduledDraft(draftId);
      setActionMessage(
        'Cancelled scheduled publication. Post has been reverted to an editable draft.'
      );
    } catch (err: unknown) {
      setActionMessage(
        err instanceof Error ? err.message : 'Failed to cancel schedule.'
      );
    } finally {
      setCancellingDraftId(null);
    }
  };

  return (
    <div className="space-y-8">
      {/* Header */}
      <section className="relative flex flex-col justify-between gap-4 overflow-hidden rounded-2xl border border-zinc-200 bg-gradient-to-br from-violet-600/[0.07] via-white to-fuchsia-600/[0.05] p-6 dark:border-zinc-800/80 dark:from-violet-500/[0.10] dark:via-[#11131A] dark:to-fuchsia-500/[0.06] sm:flex-row sm:items-end">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
            <span>Publishing Ledger</span>
            <span aria-hidden="true">·</span>
            <span>Real-Time PostgreSQL Status Queue</span>
          </div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100 sm:text-3xl">
            Upload History
          </h1>
          <p className="max-w-2xl text-sm text-zinc-600 dark:text-zinc-400">
            Monitor independent per-platform statuses (Pending, Processing, Published, Failed), inspect error details, retry failed dispatches, and open live post URLs.
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => onSelectSection('create-post')}
            className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2.5 text-xs font-medium text-white shadow-xs transition-colors hover:bg-violet-500 whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" />
            <span>Create New Post</span>
          </button>
        </div>
      </section>

      {actionMessage && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-violet-500/30 bg-violet-500/10 px-4 py-3 text-xs text-violet-900 dark:text-violet-200">
          <span>{actionMessage}</span>
          <button
            type="button"
            onClick={() => setActionMessage(null)}
            className="font-medium underline hover:no-underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Filter Bar & Search Controls */}
      <section
        aria-label="Filter upload records"
        className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center"
      >
        {/* Status Filter Tabs */}
        <div className="flex flex-wrap items-center gap-1 rounded-xl border border-zinc-200 bg-zinc-100/80 p-1 dark:border-zinc-800 dark:bg-[#11131A]">
          {(
            [
              { id: 'all', label: 'All Records', count: drafts.length },
              { id: 'draft', label: 'Draft', count: draftStatusCount },
              {
                id: 'processing',
                label: 'Processing / Scheduled',
                count: processingStatusCount,
              },
              {
                id: 'published',
                label: 'Published',
                count: publishedStatusCount,
              },
              { id: 'failed', label: 'Failed', count: failedStatusCount },
            ] as const
          ).map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-white text-zinc-900 shadow-2xs dark:bg-zinc-800 dark:text-zinc-100'
                    : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                }`}
              >
                <span>{tab.label}</span>
                <span className="font-mono text-[11px] tabular-nums text-zinc-400 dark:text-zinc-500">
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Platform Filter + Search Input */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1 rounded-lg border border-zinc-200 bg-white p-1 dark:border-zinc-800 dark:bg-[#11131A]">
            {(
              [
                { id: 'all', label: 'All Platforms' },
                { id: 'instagram', label: 'Instagram' },
                { id: 'facebook', label: 'Facebook' },
              ] as const
            ).map((pf) => (
              <button
                key={pf.id}
                type="button"
                onClick={() => setPlatformFilter(pf.id)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  platformFilter === pf.id
                    ? 'bg-violet-600/15 text-violet-700 dark:text-violet-300'
                    : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                }`}
              >
                {pf.label}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search title, filename, caption..."
              className="w-full rounded-lg border border-zinc-200 bg-white py-2 pl-9 pr-3 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-violet-500 focus:outline-none dark:border-zinc-800 dark:bg-[#11131A] dark:text-zinc-100 dark:placeholder:text-zinc-500"
            />
          </div>
        </div>
      </section>

      {/* Records Table / Clean Empty State */}
      <section className="overflow-hidden rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-[#11131A]">
        {/* Table Column Header Schema */}
        <div className="hidden border-b border-zinc-200 bg-zinc-50/70 px-6 py-3 text-xs font-medium text-zinc-500 dark:border-zinc-800/80 dark:bg-[#0E1016] dark:text-zinc-400 md:grid md:grid-cols-12 md:gap-4">
          <div className="col-span-4">Post &amp; Media</div>
          <div className="col-span-4">Independent Platform Status</div>
          <div className="col-span-2">Overall State</div>
          <div className="col-span-2 text-right">Actions</div>
        </div>

        {visibleRecords.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-zinc-200 bg-zinc-50 text-zinc-400 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-500">
              <History className="h-5 w-5" />
            </div>

            <h2 className="mt-4 font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
              {filter === 'published'
                ? 'No published posts yet'
                : filter === 'processing'
                ? 'No uploads currently processing or scheduled'
                : filter === 'failed'
                ? 'No failed upload dispatches'
                : searchQuery.trim() || platformFilter !== 'all'
                ? 'No matching records found'
                : 'Your upload history is empty'}
            </h2>

            <p className="mt-1.5 max-w-md text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
              {filter === 'published' ||
              filter === 'processing' ||
              filter === 'failed'
                ? `No ${filter} posts exist in your PostgreSQL database yet. Submit or schedule a post in Create Post to track per-platform execution here.`
                : 'Save, schedule, or publish a post in Create Post to manage its lifecycle and per-platform status here.'}
            </p>

            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => onSelectSection('create-post')}
                className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-violet-500 whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Create New Post</span>
              </button>

              <button
                type="button"
                onClick={() => onSelectSection('connected-platforms')}
                className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-4 py-2 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0"
              >
                <Share2 className="h-3.5 w-3.5" />
                <span>Connected Platforms</span>
              </button>
            </div>
          </div>
        ) : (
          <ul className="divide-y divide-zinc-200 dark:divide-zinc-800/70">
            {visibleRecords.map((record) => {
              const mediaObj = record.mediaMeta || record.videoMeta;
              const isImage = record.mediaMeta?.kind === 'image';
              const isConfirming = confirmingDeleteId === record.id;
              const platformJobs = getPlatformJobsForDraft(record);
              const jobByPlatform = new Map<PlatformId, PublishingJobDTO>();
              for (const j of platformJobs) {
                jobByPlatform.set(j.platform, j);
              }
              const hasFailedPlatform = platformJobs.some(
                (j) => j.status === 'failed'
              );
              const hasScheduledPlatform = platformJobs.some(
                (j) => j.status === 'scheduled'
              );
              const isPartiallyPublished =
                platformJobs.some((j) => j.status === 'published') &&
                hasFailedPlatform;

              return (
                <li
                  key={record.id}
                  className="grid grid-cols-1 items-start gap-4 px-6 py-4 transition-colors hover:bg-zinc-50/70 dark:hover:bg-zinc-900/40 md:grid-cols-12"
                >
                  {/* Post & Media */}
                  <div className="flex items-start gap-3 min-w-0 md:col-span-4">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-zinc-200 bg-zinc-50 text-violet-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-violet-400">
                      {isImage ? (
                        <ImageIcon className="h-4 w-4" />
                      ) : (
                        <FileVideo className="h-4 w-4" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                        {record.title?.trim() ||
                          mediaObj?.name ||
                          'Untitled Post Draft'}
                      </p>
                      <p className="mt-0.5 truncate text-xs text-zinc-500 dark:text-zinc-400">
                        {record.caption || 'No caption written'}
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[11px] tabular-nums text-zinc-400 dark:text-zinc-500">
                        {mediaObj ? (
                          <span>
                            {formatBytes(mediaObj.sizeBytes)} · {mediaObj.type}
                          </span>
                        ) : (
                          <span>No media file attached</span>
                        )}
                        <span aria-hidden="true">·</span>
                        <span>{record.updatedAt}</span>
                        {record.publishMode === 'scheduled' &&
                          record.scheduledDate && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="inline-flex items-center gap-1 text-violet-500">
                                <Calendar className="h-3 w-3" />
                                {record.scheduledDate} {record.scheduledTime} (
                                {settings.timezone})
                              </span>
                            </>
                          )}
                      </div>
                    </div>
                  </div>

                  {/* Independent Platform-Specific Status Indicators */}
                  <div className="space-y-2 text-xs md:col-span-4">
                    {record.platforms.length > 0 ? (
                      record.platforms.map((platform) => {
                        const job = jobByPlatform.get(platform);
                        const jobStatus = job?.status || 'draft';

                        return (
                          <div
                            key={platform}
                            className="rounded-lg border border-zinc-100 bg-zinc-50/70 px-3 py-2 dark:border-zinc-800/80 dark:bg-[#0D0F14]"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 text-xs text-zinc-800 dark:text-zinc-200">
                                {platform === 'instagram' ? (
                                  <Instagram className="h-3.5 w-3.5 text-zinc-400 shrink-0" />
                                ) : (
                                  <Facebook className="h-3.5 w-3.5 text-zinc-400 shrink-0" />
                                )}
                                <span className="font-medium capitalize">
                                  {platform}
                                </span>
                                <span
                                  className="text-zinc-300 dark:text-zinc-700"
                                  aria-hidden="true"
                                >
                                  ·
                                </span>
                                <span
                                  className={
                                    jobStatus === 'published'
                                      ? 'font-medium text-emerald-600 dark:text-emerald-400'
                                      : jobStatus === 'failed'
                                      ? 'font-medium text-red-600 dark:text-red-400'
                                      : jobStatus === 'processing' ||
                                        jobStatus === 'pending' ||
                                        jobStatus === 'scheduled'
                                      ? 'font-medium text-violet-600 dark:text-violet-400'
                                      : 'text-zinc-500 dark:text-zinc-400'
                                  }
                                >
                                  {jobStatus === 'published'
                                    ? 'Published'
                                    : jobStatus === 'failed'
                                    ? 'Failed'
                                    : jobStatus === 'processing'
                                    ? 'Processing'
                                    : jobStatus === 'scheduled'
                                    ? 'Scheduled'
                                    : jobStatus === 'pending'
                                    ? 'Pending'
                                    : jobStatus === 'cancelled'
                                    ? 'Cancelled'
                                    : 'Staged Draft'}
                                </span>
                              </div>

                              <div className="flex items-center gap-2">
                                {job?.publishedUrl && (
                                  <a
                                    href={job.publishedUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 hover:underline dark:text-emerald-400"
                                  >
                                    <span>View Post</span>
                                    <ExternalLink className="h-3 w-3" />
                                  </a>
                                )}

                                {job?.status === 'failed' && onRetryJob && (
                                  <button
                                    type="button"
                                    disabled={retryingJobId === job.id}
                                    onClick={() =>
                                      void handleRetrySinglePlatform(job.id)
                                    }
                                    className="inline-flex items-center gap-1 rounded border border-zinc-200 bg-white px-2 py-0.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
                                  >
                                    <RotateCw
                                      className={`h-2.5 w-2.5 ${
                                        retryingJobId === job.id
                                          ? 'animate-spin'
                                          : ''
                                      }`}
                                    />
                                    <span>
                                      {retryingJobId === job.id
                                        ? 'Retrying'
                                        : 'Retry'}
                                    </span>
                                  </button>
                                )}
                              </div>
                            </div>

                            {job?.errorMessage && (
                              <p className="mt-1 text-[11px] leading-relaxed text-red-600 dark:text-red-400">
                                {job.errorMessage}
                              </p>
                            )}

                            {job?.publishedAt && (
                              <p className="mt-1 font-mono text-[10px] text-zinc-400 dark:text-zinc-500">
                                Published {new Date(job.publishedAt).toLocaleString()}
                              </p>
                            )}
                          </div>
                        );
                      })
                    ) : (
                      <span className="text-xs text-zinc-400">
                        No target platform selected
                      </span>
                    )}
                  </div>

                  {/* Overall State */}
                  <div className="md:col-span-2">
                    <UploadStatusDesign
                      status={record.status || 'draft'}
                      sublabel={
                        isPartiallyPublished
                          ? 'Partial Failure'
                          : hasScheduledPlatform
                          ? 'Scheduled'
                          : record.status === 'published'
                          ? 'Live'
                          : record.status === 'failed'
                          ? 'Action Needed'
                          : 'Saved'
                      }
                    />
                  </div>

                  {/* Actions */}
                  <div className="flex flex-wrap items-center justify-end gap-1.5 md:col-span-2">
                    {!isConfirming ? (
                      <>
                        {hasFailedPlatform && onRetryDraftFailedPlatforms && (
                          <button
                            type="button"
                            disabled={retryingDraftId === record.id}
                            onClick={() =>
                              void handleRetryFailedPlatforms(record.id)
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-violet-500/40 bg-violet-500/10 px-2.5 py-1.5 text-xs font-medium text-violet-700 hover:bg-violet-500/20 disabled:opacity-50 dark:text-violet-300 whitespace-nowrap shrink-0"
                          >
                            <RotateCw
                              className={`h-3.5 w-3.5 ${
                                retryingDraftId === record.id
                                  ? 'animate-spin'
                                  : ''
                              }`}
                            />
                            <span>Retry Failed</span>
                          </button>
                        )}

                        {hasScheduledPlatform && onCancelScheduledDraft && (
                          <button
                            type="button"
                            disabled={cancellingDraftId === record.id}
                            onClick={() =>
                              void handleCancelScheduled(record.id)
                            }
                            title="Cancel scheduled publication before processing"
                            className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs font-medium text-amber-700 hover:bg-amber-500/20 disabled:opacity-50 dark:text-amber-300 whitespace-nowrap shrink-0"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            <span>Cancel Schedule</span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => setPreviewDraft(record)}
                          aria-label="Preview post"
                          className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 px-2.5 py-1.5 text-xs font-medium text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          <span>Preview</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onLoadDraft(record)}
                          aria-label="Edit post"
                          className="rounded-lg border border-zinc-200 p-1.5 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmingDeleteId(record.id)}
                          aria-label="Delete post"
                          className="rounded-lg border border-zinc-200 p-1.5 text-zinc-500 hover:border-red-500/30 hover:bg-red-500/10 hover:text-red-500 dark:border-zinc-800"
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
                          onClick={() => {
                            onDeleteDraft(record.id);
                            setConfirmingDeleteId(null);
                          }}
                          className="rounded bg-red-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-red-500"
                        >
                          Confirm
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmingDeleteId(null)}
                          className="rounded px-1.5 py-0.5 text-[11px] font-medium text-zinc-600 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Status Architecture Reference Card */}
      <section
        aria-labelledby="status-design-architecture-heading"
        className="rounded-2xl border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-[#11131A]"
      >
        <div className="flex flex-col justify-between gap-2 border-b border-zinc-100 pb-4 dark:border-zinc-800/60 sm:flex-row sm:items-center">
          <div>
            <h2
              id="status-design-architecture-heading"
              className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100"
            >
              Publishing Lifecycle Status Architecture
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              Each platform job executes independently so a single post never marks both channels published unless both succeed
            </p>
          </div>
          <span className="font-mono text-[11px] text-zinc-400 dark:text-zinc-500">
            Phase 5 Publishing Engine · PostgreSQL Backed
          </span>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="flex flex-col justify-between rounded-xl border border-zinc-200 bg-zinc-50/50 p-4 dark:border-zinc-800 dark:bg-[#0D0F14]">
            <div>
              <UploadStatusDesign status="draft" sublabel="Editable Stage" />
              <p className="mt-2 text-xs text-zinc-600 dark:text-zinc-400">
                Persisted in PostgreSQL. Editable and ready for immediate or scheduled publication.
              </p>
            </div>
            <div className="mt-3 flex items-center gap-2 border-t border-zinc-200/70 pt-2.5 text-[11px] text-zinc-500 dark:border-zinc-800">
              <Instagram className="h-3.5 w-3.5" />
              <Facebook className="h-3.5 w-3.5" />
              <span>Ready to edit or schedule</span>
            </div>
          </div>

          <div className="flex flex-col justify-between rounded-xl border border-zinc-200 bg-zinc-50/50 p-4 dark:border-zinc-800 dark:bg-[#0D0F14]">
            <div>
              <UploadStatusDesign status="processing" sublabel="Queue / Container" />
              <p className="mt-2 text-xs text-zinc-600 dark:text-zinc-400">
                Active while scheduled in backend queue or while Meta Graph API ingests media containers.
              </p>
            </div>
            <div className="mt-3 flex items-center gap-2 border-t border-zinc-200/70 pt-2.5 text-[11px] text-violet-600 dark:border-zinc-800 dark:text-violet-400">
              <Instagram className="h-3.5 w-3.5" />
              <span>Container / Scheduler Active</span>
            </div>
          </div>

          <div className="flex flex-col justify-between rounded-xl border border-zinc-200 bg-zinc-50/50 p-4 dark:border-zinc-800 dark:bg-[#0D0F14]">
            <div>
              <UploadStatusDesign status="published" sublabel="Live on Channels" />
              <p className="mt-2 text-xs text-zinc-600 dark:text-zinc-400">
                Confirmed only when every selected platform returns a published post ID and URL.
              </p>
            </div>
            <div className="mt-3 flex items-center gap-2 border-t border-zinc-200/70 pt-2.5 text-[11px] text-emerald-600 dark:border-zinc-800 dark:text-emerald-400">
              <Instagram className="h-3.5 w-3.5" />
              <Facebook className="h-3.5 w-3.5" />
              <span>All Selected Channels Live</span>
            </div>
          </div>

          <div className="flex flex-col justify-between rounded-xl border border-zinc-200 bg-zinc-50/50 p-4 dark:border-zinc-800 dark:bg-[#0D0F14]">
            <div>
              <UploadStatusDesign status="failed" sublabel="Retry Available" />
              <p className="mt-2 text-xs text-zinc-600 dark:text-zinc-400">
                Shown if any selected platform fails validation, OAuth check, or API ingestion.
              </p>
            </div>
            <div className="mt-3 flex items-center justify-between gap-2 border-t border-zinc-200/70 pt-2.5 text-[11px] text-red-600 dark:border-zinc-800 dark:text-red-400">
              <span>Independent per-platform retry</span>
              <RotateCw className="h-3.5 w-3.5" />
            </div>
          </div>
        </div>
      </section>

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
              : previewDraft.videoMeta
              ? {
                  kind: 'video',
                  name: previewDraft.videoMeta.name,
                  sizeBytes: previewDraft.videoMeta.sizeBytes,
                  type: previewDraft.videoMeta.type,
                  previewUrl: '',
                  durationSeconds: previewDraft.videoMeta.durationSeconds,
                  width: previewDraft.videoMeta.width,
                  height: previewDraft.videoMeta.height,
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
