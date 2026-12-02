import React, { useCallback, useMemo, useRef, useState } from 'react';
import { useDialogA11y } from './Modal';
import {
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Clock,
  Instagram,
  Facebook,
  Plus,
  List,
  LayoutGrid,
  Columns3,
  ExternalLink,
  Edit3,
  XCircle,
  CheckCircle2,
  AlertCircle,
  FileText,
  Film,
  Image as ImageIcon,
  X,
} from 'lucide-react';
import {
  DraftPost,
  NavSection,
  PlatformId,
  PublishingJobDTO,
  WorkspaceSettings,
} from '../types/workspace';

interface ContentCalendarViewProps {
  drafts: DraftPost[];
  publishingJobs: PublishingJobDTO[];
  settings: WorkspaceSettings;
  onSelectSection: (section: NavSection) => void;
  onLoadDraft: (draft: DraftPost) => void;
  onStartScheduledPostForDate: (dateYmd: string) => void;
  onCancelScheduledDraft: (draftId: string) => Promise<void>;
  onRescheduleDraft: (
    draftId: string,
    scheduledDate: string,
    scheduledTime: string
  ) => Promise<void>;
}

type CalendarViewMode = 'month' | 'week' | 'list';
type CalendarStatusFilter =
  | 'all'
  | 'scheduled'
  | 'published'
  | 'draft'
  | 'failed';

export interface CalendarEntry {
  id: string;
  draftId: string | null;
  title: string;
  caption: string;
  dateYmd: string; // YYYY-MM-DD
  timeHm: string; // HH:mm
  isoTimestamp: string;
  status: 'scheduled' | 'published' | 'processing' | 'draft' | 'failed';
  platforms: PlatformId[];
  mediaKind: 'video' | 'image' | null;
  mediaName: string;
  mediaPreviewUrl: string;
  draft: DraftPost | null;
  jobs: PublishingJobDTO[];
}

function toYmdLocal(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function toHmLocal(date: Date): string {
  const h = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  return `${h}:${min}`;
}

function parseYmdToDate(ymd: string): Date {
  const parts = ymd.split('-').map(Number);
  if (parts.length === 3 && !parts.some(Number.isNaN)) {
    return new Date(parts[0], parts[1] - 1, parts[2]);
  }
  return new Date();
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const ContentCalendarView: React.FC<ContentCalendarViewProps> = ({
  drafts,
  publishingJobs,
  settings,
  onSelectSection,
  onLoadDraft,
  onStartScheduledPostForDate,
  onCancelScheduledDraft,
  onRescheduleDraft,
}) => {
  const [viewMode, setViewMode] = useState<CalendarViewMode>('month');
  const [cursorDate, setCursorDate] = useState<Date>(() => new Date());
  const [statusFilter, setStatusFilter] =
    useState<CalendarStatusFilter>('all');
  const [platformFilter, setPlatformFilter] = useState<'all' | PlatformId>(
    'all'
  );

  // Selected entry for Post Details modal
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);
  const entryDialogRef = useRef<HTMLDivElement | null>(null);
  const closeEntryDialog = useCallback(() => setSelectedEntryId(null), []);
  useDialogA11y(selectedEntryId !== null, closeEntryDialog, entryDialogRef);
  const [isEditingSchedule, setIsEditingSchedule] = useState(false);
  const [editDate, setEditDate] = useState('');
  const [editTime, setEditTime] = useState('');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Build unified calendar entries from drafts and publishingJobs
  const entries = useMemo<CalendarEntry[]>(() => {
    const result: CalendarEntry[] = [];
    const handledDraftIds = new Set<string>();

    // Map jobs by draftId
    const jobsByDraft = new Map<string, PublishingJobDTO[]>();
    for (const job of publishingJobs) {
      if (!job.draftId) continue;
      const list = jobsByDraft.get(job.draftId) || [];
      list.push(job);
      jobsByDraft.set(job.draftId, list);
    }

    for (const draft of drafts) {
      handledDraftIds.add(draft.id);
      const draftJobs = jobsByDraft.get(draft.id) || draft.platformJobs || [];
      // Get latest non-cancelled job per platform
      const latestPerPlatform = new Map<PlatformId, PublishingJobDTO>();
      for (const j of draftJobs) {
        if (!latestPerPlatform.has(j.platform)) {
          latestPerPlatform.set(j.platform, j);
        }
      }
      const activeJobs = Array.from(latestPerPlatform.values());

      // Determine calendar status
      let calStatus: CalendarEntry['status'] = 'draft';
      const hasScheduled = activeJobs.some((j) => j.status === 'scheduled');
      const hasProcessing = activeJobs.some(
        (j) => j.status === 'processing' || j.status === 'pending'
      );
      const hasFailed = activeJobs.some((j) => j.status === 'failed');
      const allPublished =
        activeJobs.length > 0 &&
        (draft.platforms.length > 0
          ? draft.platforms.every(
              (p) => latestPerPlatform.get(p)?.status === 'published'
            )
          : activeJobs.every((j) => j.status === 'published'));

      if (allPublished || draft.status === 'published') {
        calStatus = 'published';
      } else if (hasFailed || draft.status === 'failed') {
        calStatus = 'failed';
      } else if (hasScheduled) {
        calStatus = 'scheduled';
      } else if (hasProcessing || draft.status === 'processing') {
        calStatus = 'processing';
      } else if (
        draft.publishMode === 'scheduled' &&
        draft.scheduledDate &&
        draft.scheduledTime
      ) {
        calStatus = 'draft';
      }

      // Determine target calendar date & time
      let dateYmd = '';
      let timeHm = '';
      let isoTimestamp = draft.updatedAtIso || draft.createdAt || new Date().toISOString();

      const scheduledJob = activeJobs.find((j) => j.scheduledFor);
      const publishedJob = activeJobs.find((j) => j.publishedAt);

      if (draft.scheduledDate) {
        dateYmd = draft.scheduledDate;
        timeHm = draft.scheduledTime || '09:00';
        if (scheduledJob?.scheduledFor) {
          isoTimestamp = scheduledJob.scheduledFor;
        }
      } else if (scheduledJob?.scheduledFor) {
        const dt = new Date(scheduledJob.scheduledFor);
        dateYmd = toYmdLocal(dt);
        timeHm = toHmLocal(dt);
        isoTimestamp = scheduledJob.scheduledFor;
      } else if (publishedJob?.publishedAt) {
        const dt = new Date(publishedJob.publishedAt);
        dateYmd = toYmdLocal(dt);
        timeHm = toHmLocal(dt);
        isoTimestamp = publishedJob.publishedAt;
      } else {
        const dt = new Date(isoTimestamp);
        dateYmd = toYmdLocal(dt);
        timeHm = toHmLocal(dt);
      }

      const platforms: PlatformId[] =
        draft.platforms.length > 0
          ? draft.platforms
          : activeJobs.map((j) => j.platform);

      result.push({
        id: `cal_draft_${draft.id}`,
        draftId: draft.id,
        title:
          draft.title?.trim() ||
          draft.mediaMeta?.name ||
          'Untitled Studio Post',
        caption: draft.caption || '',
        dateYmd,
        timeHm,
        isoTimestamp,
        status: calStatus,
        platforms,
        mediaKind: draft.mediaMeta?.kind || null,
        mediaName: draft.mediaMeta?.name || '',
        mediaPreviewUrl:
          draft.mediaMeta?.storageUrl ||
          draft.mediaMeta?.previewDataUrl ||
          '',
        draft,
        jobs: activeJobs,
      });
    }

    // Include any standalone publishing jobs whose parent draft was deleted
    for (const job of publishingJobs) {
      if (job.draftId && handledDraftIds.has(job.draftId)) continue;
      if (job.status === 'cancelled') continue;

      const refIso =
        job.scheduledFor || job.publishedAt || job.createdAt;
      const dt = new Date(refIso);

      result.push({
        id: `cal_job_${job.id}`,
        draftId: job.draftId,
        title: job.title?.trim() || job.mediaName || 'Standalone Publishing Job',
        caption: job.caption || '',
        dateYmd: toYmdLocal(dt),
        timeHm: toHmLocal(dt),
        isoTimestamp: refIso,
        status:
          job.status === 'published'
            ? 'published'
            : job.status === 'failed'
            ? 'failed'
            : job.status === 'scheduled'
            ? 'scheduled'
            : 'processing',
        platforms: [job.platform],
        mediaKind: job.mediaKind,
        mediaName: job.mediaName,
        mediaPreviewUrl: job.mediaStorageUrl,
        draft: null,
        jobs: [job],
      });
    }

    return result.sort((a, b) => {
      const aKey = `${a.dateYmd}T${a.timeHm || '00:00'}`;
      const bKey = `${b.dateYmd}T${b.timeHm || '00:00'}`;
      return aKey.localeCompare(bKey);
    });
  }, [drafts, publishingJobs]);

  const filteredEntries = useMemo(() => {
    return entries.filter((entry) => {
      if (statusFilter !== 'all') {
        if (statusFilter === 'scheduled') {
          const isScheduledOrDraftScheduled =
            entry.status === 'scheduled' ||
            (entry.status === 'draft' &&
              entry.draft?.publishMode === 'scheduled' &&
              Boolean(entry.draft.scheduledDate));
          if (!isScheduledOrDraftScheduled) return false;
        } else if (entry.status !== statusFilter) {
          return false;
        }
      }
      if (
        platformFilter !== 'all' &&
        !entry.platforms.includes(platformFilter)
      ) {
        return false;
      }
      return true;
    });
  }, [entries, statusFilter, platformFilter]);

  const entriesByDate = useMemo(() => {
    const map = new Map<string, CalendarEntry[]>();
    for (const entry of filteredEntries) {
      const list = map.get(entry.dateYmd) || [];
      list.push(entry);
      map.set(entry.dateYmd, list);
    }
    return map;
  }, [filteredEntries]);

  const selectedEntry = useMemo(
    () => entries.find((e) => e.id === selectedEntryId) || null,
    [entries, selectedEntryId]
  );

  // Calendar grid generation for Month view
  const monthDays = useMemo(() => {
    const year = cursorDate.getFullYear();
    const month = cursorDate.getMonth();
    const firstDayOfMonth = new Date(year, month, 1);
    const lastDayOfMonth = new Date(year, month + 1, 0);

    const startOffset = firstDayOfMonth.getDay();
    const totalDays = lastDayOfMonth.getDate();

    const cells: Array<{
      date: Date;
      ymd: string;
      isCurrentMonth: boolean;
      isToday: boolean;
    }> = [];

    const todayYmd = toYmdLocal(new Date());

    // Previous month padding days
    for (let i = startOffset - 1; i >= 0; i--) {
      const d = new Date(year, month, -i);
      const ymd = toYmdLocal(d);
      cells.push({
        date: d,
        ymd,
        isCurrentMonth: false,
        isToday: ymd === todayYmd,
      });
    }

    // Current month days
    for (let day = 1; day <= totalDays; day++) {
      const d = new Date(year, month, day);
      const ymd = toYmdLocal(d);
      cells.push({
        date: d,
        ymd,
        isCurrentMonth: true,
        isToday: ymd === todayYmd,
      });
    }

    // Trailing days to complete 35 or 42 cells
    const targetCells = cells.length > 35 ? 42 : 35;
    let nextMonthDay = 1;
    while (cells.length < targetCells) {
      const d = new Date(year, month + 1, nextMonthDay++);
      const ymd = toYmdLocal(d);
      cells.push({
        date: d,
        ymd,
        isCurrentMonth: false,
        isToday: ymd === todayYmd,
      });
    }

    return cells;
  }, [cursorDate]);

  // Calendar days for Week view
  const weekDays = useMemo(() => {
    const startOfWeek = new Date(cursorDate);
    startOfWeek.setDate(cursorDate.getDate() - cursorDate.getDay());
    const todayYmd = toYmdLocal(new Date());

    return Array.from({ length: 7 }, (_, idx) => {
      const d = new Date(startOfWeek);
      d.setDate(startOfWeek.getDate() + idx);
      const ymd = toYmdLocal(d);
      return {
        date: d,
        ymd,
        isToday: ymd === todayYmd,
      };
    });
  }, [cursorDate]);

  const handleNavigatePrev = () => {
    setCursorDate((prev) => {
      const next = new Date(prev);
      if (viewMode === 'week') {
        next.setDate(prev.getDate() - 7);
      } else {
        next.setMonth(prev.getMonth() - 1);
      }
      return next;
    });
  };

  const handleNavigateNext = () => {
    setCursorDate((prev) => {
      const next = new Date(prev);
      if (viewMode === 'week') {
        next.setDate(prev.getDate() + 7);
      } else {
        next.setMonth(prev.getMonth() + 1);
      }
      return next;
    });
  };

  const handleNavigateToday = () => {
    setCursorDate(new Date());
  };

  const openEntryModal = (entry: CalendarEntry) => {
    setSelectedEntryId(entry.id);
    setEditDate(entry.dateYmd);
    setEditTime(entry.timeHm || '12:00');
    setIsEditingSchedule(false);
    setConfirmCancel(false);
    setActionFeedback(null);
    setActionError(null);
  };

  const handleSaveReschedule = async () => {
    if (!selectedEntry?.draftId) return;
    setActionBusy(true);
    setActionError(null);
    setActionFeedback(null);
    try {
      await onRescheduleDraft(selectedEntry.draftId, editDate, editTime);
      setIsEditingSchedule(false);
      setActionFeedback(
        `Updated scheduled time to ${editDate} at ${editTime} (${settings.timezone}).`
      );
      setCursorDate(parseYmdToDate(editDate));
    } catch (err: unknown) {
      setActionError(
        err instanceof Error ? err.message : 'Failed to reschedule post.'
      );
    } finally {
      setActionBusy(false);
    }
  };

  const handleConfirmCancelSchedule = async () => {
    if (!selectedEntry?.draftId) return;
    setActionBusy(true);
    setActionError(null);
    setActionFeedback(null);
    try {
      await onCancelScheduledDraft(selectedEntry.draftId);
      setConfirmCancel(false);
      setActionFeedback(
        'Scheduled publication cancelled. Post is now an editable draft.'
      );
    } catch (err: unknown) {
      setActionError(
        err instanceof Error ? err.message : 'Failed to cancel scheduled post.'
      );
    } finally {
      setActionBusy(false);
    }
  };

  const periodTitle = useMemo(() => {
    if (viewMode === 'week' && weekDays.length === 7) {
      const first = weekDays[0].date;
      const last = weekDays[6].date;
      const fStr = first.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
      });
      const lStr = last.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      });
      return `${fStr} – ${lStr}`;
    }
    return cursorDate.toLocaleDateString('en-US', {
      month: 'long',
      year: 'numeric',
    });
  }, [cursorDate, viewMode, weekDays]);

  const scheduledCount = entries.filter((e) => e.status === 'scheduled').length;
  const publishedCount = entries.filter((e) => e.status === 'published').length;
  const draftCount = entries.filter((e) => e.status === 'draft').length;
  const failedCount = entries.filter((e) => e.status === 'failed').length;

  const getStatusTextClass = (status: CalendarEntry['status']) => {
    switch (status) {
      case 'published':
        return 'text-emerald-600 dark:text-emerald-400';
      case 'scheduled':
        return 'text-violet-600 dark:text-violet-400';
      case 'processing':
        return 'text-amber-600 dark:text-amber-400';
      case 'failed':
        return 'text-red-600 dark:text-red-400';
      default:
        return 'text-zinc-500 dark:text-zinc-400';
    }
  };

  const getStatusLabel = (status: CalendarEntry['status']) => {
    switch (status) {
      case 'published':
        return 'Published';
      case 'scheduled':
        return 'Scheduled';
      case 'processing':
        return 'Processing';
      case 'failed':
        return 'Failed';
      default:
        return 'Draft';
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <section className="relative flex flex-col justify-between gap-4 overflow-hidden rounded-2xl border border-zinc-200 bg-gradient-to-br from-violet-600/[0.07] via-white to-fuchsia-600/[0.05] p-6 dark:border-zinc-800/80 dark:from-violet-500/[0.10] dark:via-[#11131A] dark:to-fuchsia-500/[0.06] sm:flex-row sm:items-end">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
            <span>Publishing Schedule</span>
            <span aria-hidden="true">·</span>
            <span>Timezone: {settings.timezone}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {scheduledCount} Scheduled · {publishedCount} Published ·{' '}
              {draftCount} Drafts
              {failedCount > 0 ? ` · ${failedCount} Failed` : ''}
            </span>
          </div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100 sm:text-3xl">
            Content Calendar
          </h1>
          <p className="max-w-2xl text-sm text-zinc-600 dark:text-zinc-400">
            Plan, inspect, reschedule, or cancel multi-platform Instagram and Facebook posts across monthly, weekly, and chronological list views.
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() =>
              onStartScheduledPostForDate(toYmdLocal(cursorDate))
            }
            className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2.5 text-xs font-medium text-white shadow-xs transition-colors hover:bg-violet-500 whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" />
            <span>Schedule New Post</span>
          </button>
        </div>
      </section>

      {/* Calendar Controls Bar: Navigation + View Switcher + Filters */}
      <section className="flex flex-col justify-between gap-4 rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800/80 dark:bg-[#11131A] lg:flex-row lg:items-center">
        {/* Date Period Navigation */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-50 p-1 dark:border-zinc-800 dark:bg-[#0D0F14]">
            <button
              type="button"
              onClick={handleNavigatePrev}
              aria-label="Previous period"
              className="flex h-7 w-7 items-center justify-center rounded-md text-zinc-600 hover:bg-white hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={handleNavigateToday}
              className="px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-white hover:text-zinc-900 rounded-md dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap"
            >
              Today
            </button>
            <button
              type="button"
              onClick={handleNavigateNext}
              aria-label="Next period"
              className="flex h-7 w-7 items-center justify-center rounded-md text-zinc-600 hover:bg-white hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
            {periodTitle}
          </h2>
        </div>

        {/* Status & Platform Filters + View Switcher */}
        <div className="flex flex-wrap items-center gap-3">
          {/* Status Filter */}
          <div
            role="group"
            aria-label="Filter calendar by status"
            className="flex items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-50 p-1 dark:border-zinc-800 dark:bg-[#0D0F14]"
          >
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'scheduled', label: 'Scheduled' },
                { id: 'published', label: 'Published' },
                { id: 'draft', label: 'Drafts' },
                { id: 'failed', label: 'Failed' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                  statusFilter === tab.id
                    ? 'bg-white text-zinc-900 shadow-2xs dark:bg-zinc-800 dark:text-zinc-100'
                    : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Platform Filter */}
          <div
            role="group"
            aria-label="Filter calendar by platform"
            className="flex items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-50 p-1 dark:border-zinc-800 dark:bg-[#0D0F14]"
          >
            {(
              [
                { id: 'all', label: 'All Channels' },
                { id: 'instagram', label: 'Instagram' },
                { id: 'facebook', label: 'Facebook' },
              ] as const
            ).map((plat) => (
              <button
                key={plat.id}
                type="button"
                onClick={() => setPlatformFilter(plat.id)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                  platformFilter === plat.id
                    ? 'bg-white text-zinc-900 shadow-2xs dark:bg-zinc-800 dark:text-zinc-100'
                    : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                }`}
              >
                {plat.label}
              </button>
            ))}
          </div>

          {/* View Mode Switcher (Month | Week | List) */}
          <div
            role="group"
            aria-label="Calendar view mode"
            className="flex items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-50 p-1 dark:border-zinc-800 dark:bg-[#0D0F14]"
          >
            <button
              type="button"
              onClick={() => setViewMode('month')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                viewMode === 'month'
                  ? 'bg-violet-600 text-white shadow-2xs'
                  : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              <span>Month</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('week')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                viewMode === 'week'
                  ? 'bg-violet-600 text-white shadow-2xs'
                  : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              <Columns3 className="h-3.5 w-3.5" />
              <span>Week</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                viewMode === 'list'
                  ? 'bg-violet-600 text-white shadow-2xs'
                  : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              <List className="h-3.5 w-3.5" />
              <span>List</span>
            </button>
          </div>
        </div>
      </section>

      {/* 1. MONTHLY CALENDAR VIEW */}
      {viewMode === 'month' && (
        <section
          aria-label="Monthly Content Calendar"
          className="overflow-hidden rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-[#11131A]"
        >
          {/* Weekday Headers */}
          <div className="grid grid-cols-7 border-b border-zinc-200 bg-zinc-50/70 dark:border-zinc-800 dark:bg-[#0D0F14]">
            {WEEKDAYS.map((day) => (
              <div
                key={day}
                className="px-3 py-2.5 text-center text-xs font-semibold text-zinc-600 dark:text-zinc-400"
              >
                {day}
              </div>
            ))}
          </div>

          {/* Calendar Grid */}
          <div className="grid grid-cols-7 divide-x divide-y divide-zinc-200 dark:divide-zinc-800/70">
            {monthDays.map((cell) => {
              const dayEntries = entriesByDate.get(cell.ymd) || [];
              return (
                <div
                  key={cell.ymd}
                  className={`group min-h-[128px] p-2 transition-colors ${
                    cell.isCurrentMonth
                      ? 'bg-white dark:bg-[#11131A]'
                      : 'bg-zinc-50/60 text-zinc-400 dark:bg-[#0D0F14]/60 dark:text-zinc-600'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span
                      className={`inline-flex h-6 w-6 items-center justify-center rounded-md font-mono text-xs tabular-nums ${
                        cell.isToday
                          ? 'bg-violet-600 font-semibold text-white'
                          : cell.isCurrentMonth
                          ? 'font-medium text-zinc-800 dark:text-zinc-200'
                          : 'text-zinc-400 dark:text-zinc-600'
                      }`}
                    >
                      {cell.date.getDate()}
                    </span>

                    <button
                      type="button"
                      onClick={() => onStartScheduledPostForDate(cell.ymd)}
                      title={`Schedule post on ${cell.ymd}`}
                      aria-label={`Schedule post on ${cell.ymd}`}
                      className="opacity-0 group-hover:opacity-100 focus:opacity-100 inline-flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 hover:bg-zinc-100 hover:text-violet-600 dark:hover:bg-zinc-800 dark:hover:text-violet-400 transition-opacity"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="mt-1.5 space-y-1.5">
                    {dayEntries.map((entry) => (
                      <button
                        key={entry.id}
                        type="button"
                        onClick={() => openEntryModal(entry)}
                        className="flex w-full flex-col gap-1 rounded-lg border border-zinc-200/90 bg-zinc-50/90 p-1.5 text-left text-[11px] transition-colors hover:border-violet-500/60 hover:bg-violet-500/5 dark:border-zinc-800 dark:bg-[#0D0F14] dark:hover:border-violet-500/50"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="inline-flex items-center gap-1 font-mono text-[10px] tabular-nums text-zinc-500 dark:text-zinc-400">
                            {entry.platforms.includes('instagram') && (
                              <Instagram className="h-3 w-3 text-violet-500 shrink-0" />
                            )}
                            {entry.platforms.includes('facebook') && (
                              <Facebook className="h-3 w-3 text-violet-500 shrink-0" />
                            )}
                            <span>{entry.timeHm}</span>
                          </span>
                          <span
                            className={`text-[10px] font-medium ${getStatusTextClass(
                              entry.status
                            )}`}
                          >
                            {getStatusLabel(entry.status)}
                          </span>
                        </div>
                        <p className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                          {entry.title}
                        </p>
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 2. WEEKLY CALENDAR VIEW */}
      {viewMode === 'week' && (
        <section
          aria-label="Weekly Content Calendar"
          className="overflow-hidden rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-[#11131A]"
        >
          <div className="grid grid-cols-1 divide-y divide-zinc-200 dark:divide-zinc-800/70 md:grid-cols-7 md:divide-x md:divide-y-0">
            {weekDays.map((day) => {
              const dayEntries = entriesByDate.get(day.ymd) || [];
              return (
                <div
                  key={day.ymd}
                  className="flex min-h-[320px] flex-col justify-between p-3"
                >
                  <div>
                    <div className="flex items-center justify-between border-b border-zinc-100 pb-2.5 dark:border-zinc-800/60">
                      <div>
                        <p className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                          {WEEKDAYS[day.date.getDay()]}
                        </p>
                        <p
                          className={`mt-0.5 font-mono text-sm font-semibold tabular-nums ${
                            day.isToday
                              ? 'text-violet-600 dark:text-violet-400'
                              : 'text-zinc-900 dark:text-zinc-100'
                          }`}
                        >
                          {day.date.toLocaleDateString('en-US', {
                            month: 'short',
                            day: 'numeric',
                          })}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => onStartScheduledPostForDate(day.ymd)}
                        aria-label={`Schedule post on ${day.ymd}`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-zinc-200 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    <div className="mt-3 space-y-2">
                      {dayEntries.length === 0 ? (
                        <p className="py-6 text-center text-[11px] text-zinc-400 dark:text-zinc-600">
                          No posts
                        </p>
                      ) : (
                        dayEntries.map((entry) => (
                          <button
                            key={entry.id}
                            type="button"
                            onClick={() => openEntryModal(entry)}
                            className="flex w-full flex-col gap-1.5 rounded-lg border border-zinc-200 bg-zinc-50/70 p-2.5 text-left text-xs transition-colors hover:border-violet-500/60 dark:border-zinc-800 dark:bg-[#0D0F14]"
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                                <Clock className="h-3 w-3" />
                                <span>{entry.timeHm}</span>
                              </span>
                              <span
                                className={`text-[11px] font-medium ${getStatusTextClass(
                                  entry.status
                                )}`}
                              >
                                {getStatusLabel(entry.status)}
                              </span>
                            </div>
                            <p className="font-semibold text-zinc-900 dark:text-zinc-100 line-clamp-2">
                              {entry.title}
                            </p>
                            <div className="flex items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                              {entry.platforms.includes('instagram') && (
                                <span className="inline-flex items-center gap-1">
                                  <Instagram className="h-3 w-3 text-violet-500" />
                                  <span>IG</span>
                                </span>
                              )}
                              {entry.platforms.includes('facebook') && (
                                <span className="inline-flex items-center gap-1">
                                  <Facebook className="h-3 w-3 text-violet-500" />
                                  <span>FB</span>
                                </span>
                              )}
                            </div>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 3. CHRONOLOGICAL LIST VIEW */}
      {viewMode === 'list' && (
        <section
          aria-label="Chronological Schedule List"
          className="rounded-2xl border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-[#11131A]"
        >
          {filteredEntries.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-zinc-200 bg-zinc-50 text-zinc-400 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-500">
                <CalendarIcon className="h-5 w-5" />
              </div>
              <h3 className="mt-4 font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                No calendar entries match your current filter
              </h3>
              <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                Schedule a post in Create Post or clear your status/channel filters to see all workspace posts.
              </p>
              <button
                type="button"
                onClick={() =>
                  onStartScheduledPostForDate(toYmdLocal(cursorDate))
                }
                className="mt-5 inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-xs font-medium text-white hover:bg-violet-500"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Schedule Post</span>
              </button>
            </div>
          ) : (
            <ul className="divide-y divide-zinc-100 dark:divide-zinc-800/60">
              {filteredEntries.map((entry) => (
                <li
                  key={entry.id}
                  className="flex flex-col justify-between gap-4 py-4 sm:flex-row sm:items-center"
                >
                  <div className="flex items-start gap-3.5 min-w-0 flex-1">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-zinc-200 bg-zinc-50 text-violet-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-violet-400">
                      {entry.mediaKind === 'image' ? (
                        <ImageIcon className="h-4.5 w-4.5" />
                      ) : entry.mediaKind === 'video' ? (
                        <Film className="h-4.5 w-4.5" />
                      ) : (
                        <FileText className="h-4.5 w-4.5" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                          {entry.title}
                        </p>
                        <span aria-hidden="true" className="text-zinc-300 dark:text-zinc-700">
                          ·
                        </span>
                        <span
                          className={`text-xs font-medium ${getStatusTextClass(
                            entry.status
                          )}`}
                        >
                          {getStatusLabel(entry.status)}
                        </span>
                      </div>
                      <p className="mt-1 truncate text-xs text-zinc-500 dark:text-zinc-400">
                        {entry.caption || 'No caption text'}
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                        <span>
                          {entry.dateYmd} at {entry.timeHm} ({settings.timezone})
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {entry.platforms.length > 0
                            ? entry.platforms
                                .map((p) =>
                                  p === 'instagram' ? 'Instagram' : 'Facebook'
                                )
                                .join(' + ')
                            : 'No platform selected'}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => openEntryModal(entry)}
                      className="rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 whitespace-nowrap"
                    >
                      Inspect Details
                    </button>
                    {entry.draft && (
                      <button
                        type="button"
                        onClick={() => onLoadDraft(entry.draft!)}
                        className="rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500 whitespace-nowrap"
                      >
                        Open in Editor
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* Post Details & Schedule Management Modal */}
      {selectedEntry && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="calendar-entry-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          onClick={closeEntryDialog}
        >
          <div
            ref={entryDialogRef}
            tabIndex={-1}
            className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-zinc-200 bg-white p-6 shadow-xl outline-none dark:border-zinc-800 dark:bg-[#11131A]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 border-b border-zinc-100 pb-4 dark:border-zinc-800">
              <div>
                <div className="flex items-center gap-2 text-xs">
                  <span
                    className={`font-semibold ${getStatusTextClass(
                      selectedEntry.status
                    )}`}
                  >
                    {getStatusLabel(selectedEntry.status)}
                  </span>
                  <span aria-hidden="true" className="text-zinc-400">
                    ·
                  </span>
                  <span className="font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                    {selectedEntry.dateYmd} {selectedEntry.timeHm} (
                    {settings.timezone})
                  </span>
                </div>
                <h3
                  id="calendar-entry-modal-title"
                  className="mt-1 font-display text-lg font-bold text-zinc-900 dark:text-zinc-100"
                >
                  {selectedEntry.title}
                </h3>
              </div>

              <button
                type="button"
                onClick={() => setSelectedEntryId(null)}
                aria-label="Close post details"
                className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
              >
                <X className="h-4.5 w-4.5" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              {/* Media Preview if available */}
              {selectedEntry.mediaPreviewUrl && (
                <div className="overflow-hidden rounded-xl border border-zinc-200 bg-black dark:border-zinc-800">
                  {selectedEntry.mediaKind === 'image' ? (
                    <img
                      src={selectedEntry.mediaPreviewUrl}
                      alt={selectedEntry.title}
                      referrerPolicy="no-referrer"
                      className="mx-auto max-h-56 w-full object-contain"
                    />
                  ) : (
                    <video
                      src={selectedEntry.mediaPreviewUrl}
                      controls
                      playsInline
                      className="mx-auto max-h-56 w-full object-contain"
                    />
                  )}
                </div>
              )}

              {/* Caption */}
              <div className="rounded-xl border border-zinc-200 bg-zinc-50/60 p-3.5 text-xs dark:border-zinc-800 dark:bg-[#0D0F14]">
                <p className="font-semibold text-zinc-700 dark:text-zinc-300">
                  Caption
                </p>
                <p className="mt-1.5 whitespace-pre-wrap leading-relaxed text-zinc-600 dark:text-zinc-400">
                  {selectedEntry.caption || 'No caption written.'}
                </p>
              </div>

              {/* Per-Platform Statuses */}
              <div className="space-y-2">
                <p className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                  Platform Dispatch Status
                </p>
                {selectedEntry.jobs.length > 0 ? (
                  selectedEntry.jobs.map((job) => (
                    <div
                      key={job.id}
                      className="flex flex-col justify-between gap-2 rounded-lg border border-zinc-200 p-3 text-xs dark:border-zinc-800 sm:flex-row sm:items-center"
                    >
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2 font-medium text-zinc-900 dark:text-zinc-100">
                          {job.platform === 'instagram' ? (
                            <Instagram className="h-3.5 w-3.5 text-violet-500" />
                          ) : (
                            <Facebook className="h-3.5 w-3.5 text-violet-500" />
                          )}
                          <span className="capitalize">{job.platform}</span>
                          <span aria-hidden="true">·</span>
                          <span className="capitalize">{job.status}</span>
                        </div>
                        {job.scheduledFor && job.status === 'scheduled' && (
                          <p className="font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                            Scheduled: {new Date(job.scheduledFor).toLocaleString()} (
                            {job.timezone})
                          </p>
                        )}
                        {job.errorMessage && (
                          <p className="text-[11px] text-red-600 dark:text-red-400">
                            {job.errorMessage}
                          </p>
                        )}
                      </div>
                      {job.publishedUrl && (
                        <a
                          href={job.publishedUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-medium text-emerald-600 hover:underline dark:text-emerald-400"
                        >
                          <span>View Live Post</span>
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                  ))
                ) : (
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    Selected channels:{' '}
                    {selectedEntry.platforms.length > 0
                      ? selectedEntry.platforms
                          .map((p) =>
                            p === 'instagram' ? 'Instagram' : 'Facebook'
                          )
                          .join(' + ')
                      : 'None assigned yet'}
                  </p>
                )}
              </div>

              {/* Feedback / Error alerts */}
              {actionFeedback && (
                <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>{actionFeedback}</span>
                </div>
              )}

              {actionError && (
                <div className="flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{actionError}</span>
                </div>
              )}

              {/* Reschedule Inline Form (if scheduled or draft) */}
              {isEditingSchedule && selectedEntry.draftId && (
                <div className="rounded-xl border border-violet-500/30 bg-violet-500/5 p-4 space-y-3">
                  <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                    Update Scheduled Date &amp; Time ({settings.timezone})
                  </p>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                        Date
                      </label>
                      <input
                        type="date"
                        value={editDate}
                        onChange={(e) => setEditDate(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-zinc-200 bg-white px-3 py-1.5 font-mono text-xs text-zinc-900 dark:border-zinc-800 dark:bg-[#11131A] dark:text-zinc-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                        Time
                      </label>
                      <input
                        type="time"
                        value={editTime}
                        onChange={(e) => setEditTime(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-zinc-200 bg-white px-3 py-1.5 font-mono text-xs text-zinc-900 dark:border-zinc-800 dark:bg-[#11131A] dark:text-zinc-100"
                      />
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => void handleSaveReschedule()}
                      className="rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-50"
                    >
                      {actionBusy ? 'Saving...' : 'Save New Schedule'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsEditingSchedule(false)}
                      className="rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {/* Confirm Cancel Schedule Dialog */}
              {confirmCancel && selectedEntry.draftId && (
                <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 space-y-3">
                  <p className="text-xs font-semibold text-red-700 dark:text-red-300">
                    Cancel this scheduled publication?
                  </p>
                  <p className="text-xs text-red-600/90 dark:text-red-300/80">
                    The scheduled job will be cancelled in PostgreSQL and the post will revert to an editable draft.
                  </p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => void handleConfirmCancelSchedule()}
                      className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-50"
                    >
                      {actionBusy ? 'Cancelling...' : 'Yes, Cancel Schedule'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmCancel(false)}
                      className="rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300"
                    >
                      Keep Scheduled
                    </button>
                  </div>
                </div>
              )}

              {/* Modal Actions Footer */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 pt-4 dark:border-zinc-800">
                <div className="flex flex-wrap items-center gap-2">
                  {selectedEntry.status === 'scheduled' &&
                    selectedEntry.draftId && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setIsEditingSchedule(true);
                            setConfirmCancel(false);
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200"
                        >
                          <Clock className="h-3.5 w-3.5 text-violet-500" />
                          <span>Reschedule</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmCancel(true);
                            setIsEditingSchedule(false);
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-medium text-red-600 hover:bg-red-500/20 dark:text-red-400"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          <span>Cancel Schedule</span>
                        </button>
                      </>
                    )}
                </div>

                <div className="flex items-center gap-2">
                  {selectedEntry.draft &&
                    selectedEntry.status !== 'published' && (
                      <button
                        type="button"
                        onClick={() => {
                          const d = selectedEntry.draft!;
                          setSelectedEntryId(null);
                          onLoadDraft(d);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-violet-500"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        <span>Edit in Composer</span>
                      </button>
                    )}
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedEntryId(null);
                      onSelectSection('upload-history');
                    }}
                    className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300"
                  >
                    View in History
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
