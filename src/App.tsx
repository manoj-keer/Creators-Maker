/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { DashboardView } from './components/DashboardView';
import { CreatePostView } from './components/CreatePostView';
import { NotificationCenterModal } from './components/NotificationCenterModal';
import { AuthScreen } from './components/AuthScreen';
import { ErrorBoundary } from './components/ErrorBoundary';
import { useHashRoute } from './hooks/useHashRoute';
import {
  apiFetch,
  clearCachedCsrfToken,
  ensureCsrfToken,
  SESSION_EXPIRED_EVENT,
  uploadFileViaSignedCloudinary,
} from './utils/apiClient';

const ContentCalendarView = lazy(() =>
  import('./components/ContentCalendarView').then((m) => ({
    default: m.ContentCalendarView,
  }))
);
const MediaLibraryView = lazy(() =>
  import('./components/MediaLibraryView').then((m) => ({
    default: m.MediaLibraryView,
  }))
);
const CaptionTemplatesView = lazy(() =>
  import('./components/CaptionTemplatesView').then((m) => ({
    default: m.CaptionTemplatesView,
  }))
);
const UploadHistoryView = lazy(() =>
  import('./components/UploadHistoryView').then((m) => ({
    default: m.UploadHistoryView,
  }))
);
const SECTION_LABELS: Record<AppSection, string> = {
  dashboard: 'Dashboard',
  'create-post': 'Create Post',
  'content-calendar': 'Content Calendar',
  'media-library': 'Media Library',
  'caption-templates': 'Caption Templates',
  'upload-history': 'Upload History',
  'connected-platforms': 'Connected Platforms',
  settings: 'Settings',
  'youtube-shorts': 'YouTube Shorts',
};

const ConnectedPlatformsView = lazy(() =>
  import('./components/ConnectedPlatformsView').then((m) => ({
    default: m.ConnectedPlatformsView,
  }))
);
const SettingsView = lazy(() =>
  import('./components/SettingsView').then((m) => ({
    default: m.SettingsView,
  }))
);
const YoutubeShortsView = lazy(() =>
  import('./components/YoutubeShortsView').then((m) => ({
    default: m.YoutubeShortsView,
  }))
);
import {
  ActivityItem,
  AutosaveStatus,
  CaptionTemplateDTO,
  ConnectedSocialAccountDTO,
  DraftPost,
  MediaFileMetadata,
  MediaLibraryItemDTO,
  MetaOAuthConfigInfo,
  PlatformId,
  PublishingJobDTO,
  StorageStatusInfo,
  StudioUserDTO,
  TemplatePlatformScope,
  WorkspaceNotificationDTO,
  WorkspaceSettings,
} from './types/workspace';
import type { AppSection } from './types/youtube';

const ACTIVE_DRAFT_STORAGE_KEY = 'cm_studio_active_draft_id';

const DEFAULT_SETTINGS: WorkspaceSettings = {
  theme: 'dark',
  compactLayout: false,
  reducedMotion: false,
  workspaceName: 'CM Studio',
  workspaceSubtitle: "Creator's Maker",
  creatorHandle: '@creator',
  timezone: 'UTC',
  defaultPlatforms: [],
  confirmBeforeReset: true,
  showHashtagCounter: true,
  enforceStrictVideoCheck: true,
  enableFirstCommentByDefault: true,
};

function computeDraftSignature(params: {
  title: string;
  internalNotes: string;
  caption: string;
  firstComment: string;
  platforms: PlatformId[];
  publishMode: 'immediate' | 'scheduled';
  scheduledDate: string;
  scheduledTime: string;
  mediaStorageId?: string | null;
  mediaName?: string | null;
}): string {
  return JSON.stringify({
    title: params.title,
    internalNotes: params.internalNotes,
    caption: params.caption,
    firstComment: params.firstComment,
    platforms: [...params.platforms].sort(),
    publishMode: params.publishMode,
    scheduledDate: params.scheduledDate,
    scheduledTime: params.scheduledTime,
    mediaStorageId: params.mediaStorageId || null,
    mediaName: params.mediaName || null,
  });
}

export default function App() {
  const [activeSection, setActiveSection] = useState<AppSection>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [notificationModalOpen, setNotificationModalOpen] = useState(false);

  const [currentUser, setCurrentUser] = useState<StudioUserDTO | null>(null);
  const [settings, setSettings] = useState<WorkspaceSettings>(DEFAULT_SETTINGS);
  const [drafts, setDrafts] = useState<DraftPost[]>([]);
  const [publishingJobs, setPublishingJobs] = useState<PublishingJobDTO[]>([]);
  const [activities, setActivities] = useState<ActivityItem[]>([]);
  const [connectedAccounts, setConnectedAccounts] = useState<
    ConnectedSocialAccountDTO[]
  >([]);
  const [mediaLibrary, setMediaLibrary] = useState<MediaLibraryItemDTO[]>([]);
  const [captionTemplates, setCaptionTemplates] = useState<CaptionTemplateDTO[]>([]);
  const [notifications, setNotifications] = useState<WorkspaceNotificationDTO[]>([]);
  const [storageStatus, setStorageStatus] = useState<StorageStatusInfo | null>(
    null
  );
  const [metaOAuthConfig, setMetaOAuthConfig] =
    useState<MetaOAuthConfigInfo | null>(null);
  const [isHydratingWorkspace, setIsHydratingWorkspace] =
    useState<boolean>(true);
  const [workspaceLoadError, setWorkspaceLoadError] = useState<string | null>(
    null
  );
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);

  // Lightweight hash routing: mirrors activeSection into #/section so views
  // are deep-linkable and the browser back button navigates the studio.
  useHashRoute(activeSection, setActiveSection);

  // Active Create Post Composer state
  const [activeDraftId, setActiveDraftId] = useState<string | null>(null);
  const [media, setMedia] = useState<MediaFileMetadata | null>(null);
  const [title, setTitle] = useState<string>('');
  const [internalNotes, setInternalNotes] = useState<string>('');
  const [caption, setCaption] = useState<string>('');
  const [firstComment, setFirstComment] = useState<string>('');
  const [selectedPlatforms, setSelectedPlatforms] = useState<PlatformId[]>([]);
  const [publishMode, setPublishMode] = useState<'immediate' | 'scheduled'>(
    'immediate'
  );
  const [scheduledDate, setScheduledDate] = useState<string>('');
  const [scheduledTime, setScheduledTime] = useState<string>('');

  // Draft Autosave tracking
  const [autosaveStatus, setAutosaveStatus] = useState<AutosaveStatus>('idle');
  const [lastAutosavedAt, setLastAutosavedAt] = useState<string | null>(null);
  const activeDraftIdRef = useRef<string | null>(null);
  const inFlightSavePromiseRef = useRef<Promise<DraftPost> | null>(null);
  const hasRestoredInitialDraftRef = useRef<boolean>(false);
  const lastSavedSignatureRef = useRef<string>(
    computeDraftSignature({
      title: '',
      internalNotes: '',
      caption: '',
      firstComment: '',
      platforms: [],
      publishMode: 'immediate',
      scheduledDate: '',
      scheduledTime: '',
      mediaStorageId: null,
      mediaName: null,
    })
  );

  useEffect(() => {
    activeDraftIdRef.current = activeDraftId;
    try {
      if (activeDraftId) {
        window.localStorage.setItem(ACTIVE_DRAFT_STORAGE_KEY, activeDraftId);
      } else {
        window.localStorage.removeItem(ACTIVE_DRAFT_STORAGE_KEY);
      }
    } catch {
      // Ignore storage access errors
    }
  }, [activeDraftId]);

  // Sync theme with <html class="dark">
  useEffect(() => {
    const root = document.documentElement;
    const applyTheme = () => {
      if (settings.theme === 'dark') {
        root.classList.add('dark');
      } else if (settings.theme === 'light') {
        root.classList.remove('dark');
      } else {
        const prefersDark = window.matchMedia(
          '(prefers-color-scheme: dark)'
        ).matches;
        root.classList.toggle('dark', prefersDark);
      }
    };

    applyTheme();

    if (settings.theme === 'system') {
      const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
      const listener = () => applyTheme();
      mediaQuery.addEventListener('change', listener);
      return () => mediaQuery.removeEventListener('change', listener);
    }
  }, [settings.theme]);

  const populateComposerFromDraft = useCallback((draft: DraftPost) => {
    activeDraftIdRef.current = draft.id;
    setActiveDraftId(draft.id);
    setTitle(draft.title || '');
    setInternalNotes(draft.internalNotes || '');
    setCaption(draft.caption || '');
    setFirstComment(draft.firstComment || '');
    setSelectedPlatforms(draft.platforms || []);
    setPublishMode(draft.publishMode || 'immediate');
    setScheduledDate(draft.scheduledDate || '');
    setScheduledTime(draft.scheduledTime || '');

    if (draft.mediaMeta) {
      setMedia({
        mediaStorageId: draft.mediaMeta.mediaStorageId || null,
        kind: draft.mediaMeta.kind,
        name: draft.mediaMeta.name,
        sizeBytes: draft.mediaMeta.sizeBytes,
        type: draft.mediaMeta.type,
        storageUrl: draft.mediaMeta.storageUrl,
        publicId: draft.mediaMeta.publicId,
        provider: draft.mediaMeta.provider,
        isPermanentCloud: draft.mediaMeta.isPermanentCloud,
        previewUrl:
          draft.mediaMeta.storageUrl ||
          draft.mediaMeta.previewDataUrl ||
          '',
        durationSeconds: draft.mediaMeta.durationSeconds,
        width: draft.mediaMeta.width,
        height: draft.mediaMeta.height,
      });
    } else {
      setMedia(null);
    }

    lastSavedSignatureRef.current = computeDraftSignature({
      title: draft.title || '',
      internalNotes: draft.internalNotes || '',
      caption: draft.caption || '',
      firstComment: draft.firstComment || '',
      platforms: draft.platforms || [],
      publishMode: draft.publishMode || 'immediate',
      scheduledDate: draft.scheduledDate || '',
      scheduledTime: draft.scheduledTime || '',
      mediaStorageId: draft.mediaMeta?.mediaStorageId || null,
      mediaName: draft.mediaMeta?.name || null,
    });
    setAutosaveStatus('saved');
  }, []);

  const loadWorkspaceFromBackend = useCallback(async () => {
    try {
      const res = await apiFetch('/api/workspace', {
        credentials: 'include',
      });
      if (res.status === 401) {
        setCurrentUser(null);
        setDrafts([]);
        setPublishingJobs([]);
        setConnectedAccounts([]);
        setActivities([]);
        setMediaLibrary([]);
        setCaptionTemplates([]);
        setNotifications([]);
        setWorkspaceLoadError(null);
        return;
      }

      if (!res.ok) {
        setWorkspaceLoadError(
          'Unable to synchronize workspace state with the studio server.'
        );
        return;
      }

      const data = await res.json();
      if (!data.success || !data.user) {
        setCurrentUser(null);
        setWorkspaceLoadError(
          data.error || 'Failed to load workspace configuration.'
        );
        return;
      }

      setWorkspaceLoadError(null);
      setSessionNotice(null);
      setCurrentUser(data.user);
      void ensureCsrfToken();
      if (data.settings) setSettings(data.settings);
      if (Array.isArray(data.drafts)) {
        setDrafts(data.drafts);

        // Restore active draft across page refresh or login if not yet restored
        if (!hasRestoredInitialDraftRef.current) {
          hasRestoredInitialDraftRef.current = true;
          try {
            const savedId = window.localStorage.getItem(ACTIVE_DRAFT_STORAGE_KEY);
            if (savedId) {
              const matchingDraft = (data.drafts as DraftPost[]).find(
                (d) => d.id === savedId
              );
              if (matchingDraft) {
                populateComposerFromDraft(matchingDraft);
              }
            }
          } catch {
            // Ignore localStorage error
          }
        }
      }
      if (Array.isArray(data.publishingJobs))
        setPublishingJobs(data.publishingJobs);
      if (Array.isArray(data.connectedAccounts))
        setConnectedAccounts(data.connectedAccounts);
      if (Array.isArray(data.activities)) setActivities(data.activities);
      if (Array.isArray(data.mediaLibrary)) setMediaLibrary(data.mediaLibrary);
      if (Array.isArray(data.captionTemplates))
        setCaptionTemplates(data.captionTemplates);
      if (Array.isArray(data.notifications))
        setNotifications(data.notifications);
      if (data.storageStatus) setStorageStatus(data.storageStatus);
      if (data.metaOAuthConfig) setMetaOAuthConfig(data.metaOAuthConfig);
    } catch {
      setWorkspaceLoadError(
        'Network connection interrupted while contacting the studio backend.'
      );
    } finally {
      setIsHydratingWorkspace(false);
    }
  }, [populateComposerFromDraft]);

  useEffect(() => {
    void loadWorkspaceFromBackend();
  }, [loadWorkspaceFromBackend]);

  // Listen for mid-session 401 responses so expired sessions cleanly return to Sign In
  useEffect(() => {
    const handleSessionExpired = () => {
      clearCachedCsrfToken();
      setCurrentUser((prev) => {
        if (prev) {
          setSessionNotice(
            'Your studio session expired. Please sign in again to continue.'
          );
        }
        return null;
      });
    };

    window.addEventListener(SESSION_EXPIRED_EVENT, handleSessionExpired);
    return () =>
      window.removeEventListener(SESSION_EXPIRED_EVENT, handleSessionExpired);
  }, []);

  // Poll workspace status when there are active processing, pending, or scheduled jobs
  useEffect(() => {
    const hasActiveJobs = publishingJobs.some(
      (j) =>
        j.status === 'processing' ||
        j.status === 'pending' ||
        j.status === 'scheduled'
    );
    if (!hasActiveJobs) return;

    const timer = window.setInterval(() => {
      void loadWorkspaceFromBackend();
    }, 4000);

    return () => window.clearInterval(timer);
  }, [publishingJobs, loadWorkspaceFromBackend]);

  const handleRefreshOAuthStatus = useCallback(async () => {
    try {
      const res = await apiFetch('/api/oauth/meta/status', {
        credentials: 'include',
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data.success) {
        if (Array.isArray(data.accounts)) setConnectedAccounts(data.accounts);
        if (data.config) setMetaOAuthConfig(data.config);
      }
      const wksRes = await apiFetch('/api/workspace', { credentials: 'include' });
      if (wksRes.ok) {
        const wksData = await wksRes.json();
        if (Array.isArray(wksData.activities)) {
          setActivities(wksData.activities);
        }
        if (Array.isArray(wksData.notifications)) {
          setNotifications(wksData.notifications);
        }
      }
    } catch {
      // Ignore network errors
    }
  }, []);

  const handleTogglePlatform = (platform: PlatformId) => {
    setSelectedPlatforms((prev) =>
      prev.includes(platform)
        ? prev.filter((p) => p !== platform)
        : [...prev, platform]
    );
  };

  const buildCurrentDraftPayload = useCallback(
    (isAutosave = false) => ({
      id: activeDraftIdRef.current || undefined,
      title,
      internalNotes,
      caption,
      firstComment,
      platforms: selectedPlatforms,
      publishMode,
      scheduledDate,
      scheduledTime,
      isAutosave,
      mediaMeta: media
        ? {
            mediaStorageId: media.mediaStorageId || null,
            kind: media.kind,
            name: media.name,
            sizeBytes: media.sizeBytes,
            type: media.type,
            storageUrl: media.storageUrl || '',
            publicId: media.publicId || '',
            provider: media.provider || 'local_dev_fallback',
            isPermanentCloud: Boolean(media.isPermanentCloud),
            durationSeconds: media.durationSeconds,
            width: media.width,
            height: media.height,
          }
        : null,
    }),
    [
      title,
      internalNotes,
      caption,
      firstComment,
      selectedPlatforms,
      publishMode,
      scheduledDate,
      scheduledTime,
      media,
    ]
  );

  const performSaveDraft = useCallback(
    async (isAutosave = false): Promise<DraftPost> => {
      // Wait for any in-flight save to finish first so we never create duplicate drafts
      if (inFlightSavePromiseRef.current) {
        try {
          await inFlightSavePromiseRef.current;
        } catch {
          // Proceed with current attempt
        }
      }

      const execute = async (): Promise<DraftPost> => {
        const currentId = activeDraftIdRef.current;
        const endpoint = currentId
          ? `/api/drafts/${encodeURIComponent(currentId)}`
          : '/api/drafts';
        const method = currentId ? 'PUT' : 'POST';
        const payload = buildCurrentDraftPayload(isAutosave);

        setAutosaveStatus('saving');

        const res = await apiFetch(endpoint, {
          method,
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify(payload),
        });

        const data = await res.json();
        if (!res.ok || !data.success) {
          setAutosaveStatus('failed');
          throw new Error(data.error || 'Failed to save draft.');
        }

        const savedDraft = data.draft as DraftPost;
        activeDraftIdRef.current = savedDraft.id;
        setActiveDraftId(savedDraft.id);
        setDrafts((prev) => {
          const exists = prev.some((d) => d.id === savedDraft.id);
          if (exists) {
            return prev.map((d) => (d.id === savedDraft.id ? savedDraft : d));
          }
          return [savedDraft, ...prev];
        });

        if (data.activity) {
          setActivities((prev) => [data.activity, ...prev.slice(0, 19)]);
        }

        lastSavedSignatureRef.current = computeDraftSignature({
          title: payload.title,
          internalNotes: payload.internalNotes,
          caption: payload.caption,
          firstComment: payload.firstComment,
          platforms: payload.platforms,
          publishMode: payload.publishMode,
          scheduledDate: payload.scheduledDate,
          scheduledTime: payload.scheduledTime,
          mediaStorageId: payload.mediaMeta?.mediaStorageId || null,
          mediaName: payload.mediaMeta?.name || null,
        });

        const nowTime = new Date().toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        });
        setLastAutosavedAt(nowTime);
        setAutosaveStatus('saved');

        return savedDraft;
      };

      const p = execute();
      inFlightSavePromiseRef.current = p;
      try {
        return await p;
      } finally {
        if (inFlightSavePromiseRef.current === p) {
          inFlightSavePromiseRef.current = null;
        }
      }
    },
    [buildCurrentDraftPayload]
  );

  const handleSaveDraft = async (): Promise<DraftPost> => {
    return performSaveDraft(false);
  };

  // Debounced Draft Autosave (~1.8s after user stops typing/changing fields)
  useEffect(() => {
    const hasMeaningfulContent = Boolean(
      title.trim() ||
        internalNotes.trim() ||
        caption.trim() ||
        firstComment.trim() ||
        media
    );

    const currentSignature = computeDraftSignature({
      title,
      internalNotes,
      caption,
      firstComment,
      platforms: selectedPlatforms,
      publishMode,
      scheduledDate,
      scheduledTime,
      mediaStorageId: media?.mediaStorageId || null,
      mediaName: media?.name || null,
    });

    if (!hasMeaningfulContent) {
      if (autosaveStatus !== 'idle') {
        setAutosaveStatus('idle');
      }
      return;
    }

    if (currentSignature === lastSavedSignatureRef.current) {
      return;
    }

    // Do not background-autosave over an already published post unless manually saved
    const activeRecord = activeDraftId
      ? drafts.find((d) => d.id === activeDraftId)
      : null;
    if (activeRecord?.status === 'published') {
      return;
    }

    setAutosaveStatus('unsaved');

    const timer = window.setTimeout(() => {
      void performSaveDraft(true).catch(() => {
        // Status already set to 'failed' inside performSaveDraft
      });
    }, 1800);

    return () => window.clearTimeout(timer);
  }, [
    title,
    internalNotes,
    caption,
    firstComment,
    selectedPlatforms,
    publishMode,
    scheduledDate,
    scheduledTime,
    media,
    activeDraftId,
    drafts,
    autosaveStatus,
    performSaveDraft,
  ]);

  // Warn before closing tab if there are unsaved changes
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (autosaveStatus === 'unsaved' || autosaveStatus === 'saving') {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [autosaveStatus]);

  const handlePublishOrSchedulePost = async (): Promise<{
    draft: DraftPost;
    jobs: PublishingJobDTO[];
  }> => {
    const res = await apiFetch('/api/publishing/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        draftId: activeDraftIdRef.current || undefined,
        draft: buildCurrentDraftPayload(false),
      }),
    });

    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || 'Failed to submit publishing request.');
    }

    if (data.draft?.id) {
      activeDraftIdRef.current = data.draft.id;
      setActiveDraftId(data.draft.id);
    }
    if (Array.isArray(data.drafts)) {
      setDrafts(data.drafts);
    }
    if (Array.isArray(data.publishingJobs)) {
      setPublishingJobs(data.publishingJobs);
    }
    if (Array.isArray(data.activities)) {
      setActivities(data.activities);
    }
    if (Array.isArray(data.notifications)) {
      setNotifications(data.notifications);
    }
    setAutosaveStatus('saved');

    return {
      draft: data.draft as DraftPost,
      jobs: (data.jobs || []) as PublishingJobDTO[],
    };
  };

  const handleRetryPublishingJob = async (
    jobId: string
  ): Promise<PublishingJobDTO> => {
    const res = await apiFetch(
      `/api/publishing/jobs/${encodeURIComponent(jobId)}/retry`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
      }
    );
    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || 'Failed to retry platform publishing job.');
    }
    if (Array.isArray(data.drafts)) setDrafts(data.drafts);
    if (Array.isArray(data.publishingJobs))
      setPublishingJobs(data.publishingJobs);
    if (Array.isArray(data.activities)) setActivities(data.activities);
    if (Array.isArray(data.notifications)) setNotifications(data.notifications);
    return data.job as PublishingJobDTO;
  };

  const handleRetryFailedPlatformsForDraft = async (
    draftId: string
  ): Promise<void> => {
    const res = await apiFetch(
      `/api/publishing/drafts/${encodeURIComponent(draftId)}/retry`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
      }
    );
    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || 'Failed to retry failed platforms.');
    }
    if (Array.isArray(data.drafts)) setDrafts(data.drafts);
    if (Array.isArray(data.publishingJobs))
      setPublishingJobs(data.publishingJobs);
    if (Array.isArray(data.activities)) setActivities(data.activities);
    if (Array.isArray(data.notifications)) setNotifications(data.notifications);
  };

  const handleCancelScheduledDraft = async (draftId: string): Promise<void> => {
    const res = await apiFetch(
      `/api/publishing/drafts/${encodeURIComponent(draftId)}/cancel`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
      }
    );
    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || 'Failed to cancel scheduled publication.');
    }
    if (Array.isArray(data.drafts)) setDrafts(data.drafts);
    if (Array.isArray(data.publishingJobs))
      setPublishingJobs(data.publishingJobs);
    if (Array.isArray(data.activities)) setActivities(data.activities);
    if (Array.isArray(data.notifications)) setNotifications(data.notifications);
  };

  const handleResetComposer = useCallback(() => {
    if (media?.previewUrl && media.previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(media.previewUrl);
    }
    activeDraftIdRef.current = null;
    setActiveDraftId(null);
    setMedia(null);
    setTitle('');
    setInternalNotes('');
    setCaption('');
    setFirstComment('');
    setSelectedPlatforms(settings.defaultPlatforms);
    setPublishMode('immediate');
    setScheduledDate('');
    setScheduledTime('');
    lastSavedSignatureRef.current = computeDraftSignature({
      title: '',
      internalNotes: '',
      caption: '',
      firstComment: '',
      platforms: settings.defaultPlatforms,
      publishMode: 'immediate',
      scheduledDate: '',
      scheduledTime: '',
      mediaStorageId: null,
      mediaName: null,
    });
    setAutosaveStatus('idle');
    setLastAutosavedAt(null);
  }, [media, settings.defaultPlatforms]);

  const handleLoadDraft = (draft: DraftPost) => {
    populateComposerFromDraft(draft);
    setActiveSection('create-post');
  };

  const handleDeleteDraft = async (id: string) => {
    const res = await apiFetch(`/api/drafts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      credentials: 'include',
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || 'Failed to delete draft.');
    }

    setDrafts((prev) => prev.filter((d) => d.id !== id));
    if (activeDraftIdRef.current === id) {
      activeDraftIdRef.current = null;
      setActiveDraftId(null);
    }
    if (data.activity) {
      setActivities((prev) => [data.activity, ...prev.slice(0, 19)]);
    }
    void loadWorkspaceFromBackend();
  };

  // Media Library handlers
  const handleDeleteMediaFromLibrary = async (mediaId: string): Promise<void> => {
    const res = await apiFetch(`/api/media/${encodeURIComponent(mediaId)}`, {
      method: 'DELETE',
      credentials: 'include',
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || 'Failed to delete media asset.');
    }
    if (Array.isArray(data.mediaLibrary)) {
      setMediaLibrary(data.mediaLibrary);
    } else {
      setMediaLibrary((prev) => prev.filter((m) => m.id !== mediaId));
    }
    if (media?.mediaStorageId === mediaId) {
      setMedia(null);
    }
    if (data.activity) {
      setActivities((prev) => [data.activity, ...prev.slice(0, 19)]);
    }
  };

  const handleSelectMediaFromLibrary = (item: MediaLibraryItemDTO) => {
    setMedia({
      mediaStorageId: item.id,
      kind: item.mediaKind,
      name: item.originalFilename,
      sizeBytes: item.fileSizeBytes,
      type: item.mimeType,
      storageUrl: item.storageUrl,
      publicId: item.publicId,
      provider: item.provider,
      isPermanentCloud: item.isPermanentCloud,
      previewUrl: item.storageUrl,
      durationSeconds: item.durationSeconds,
      width: item.width,
      height: item.height,
    });
  };

  const handleReuseMediaFromLibraryView = (item: MediaLibraryItemDTO) => {
    handleSelectMediaFromLibrary(item);
    setActiveSection('create-post');
  };

  // Caption Template handlers
  const handleCreateCaptionTemplate = async (payload: {
    title: string;
    category: string;
    caption: string;
    firstComment: string;
    platformScope: TemplatePlatformScope;
    instagramCaptionOverride: string;
    facebookCaptionOverride: string;
  }): Promise<CaptionTemplateDTO> => {
    const res = await apiFetch('/api/templates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || 'Failed to create caption template.');
    }
    if (Array.isArray(data.captionTemplates)) {
      setCaptionTemplates(data.captionTemplates);
    }
    if (data.activity) {
      setActivities((prev) => [data.activity, ...prev.slice(0, 19)]);
    }
    return data.template as CaptionTemplateDTO;
  };

  const handleUpdateCaptionTemplate = async (
    templateId: string,
    payload: {
      title: string;
      category: string;
      caption: string;
      firstComment: string;
      platformScope: TemplatePlatformScope;
      instagramCaptionOverride: string;
      facebookCaptionOverride: string;
    }
  ): Promise<CaptionTemplateDTO> => {
    const res = await apiFetch(`/api/templates/${encodeURIComponent(templateId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || 'Failed to update caption template.');
    }
    if (Array.isArray(data.captionTemplates)) {
      setCaptionTemplates(data.captionTemplates);
    }
    return data.template as CaptionTemplateDTO;
  };

  const handleDeleteCaptionTemplate = async (templateId: string): Promise<void> => {
    const res = await apiFetch(`/api/templates/${encodeURIComponent(templateId)}`, {
      method: 'DELETE',
      credentials: 'include',
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || 'Failed to delete caption template.');
    }
    if (Array.isArray(data.captionTemplates)) {
      setCaptionTemplates(data.captionTemplates);
    } else {
      setCaptionTemplates((prev) => prev.filter((t) => t.id !== templateId));
    }
  };

  const handleInsertCaptionTemplate = (tpl: CaptionTemplateDTO) => {
    // Apply platform scope if none selected or if template specifies a single platform
    let targetPlatforms = selectedPlatforms;
    if (tpl.platformScope === 'instagram' && targetPlatforms.length === 0) {
      targetPlatforms = ['instagram'];
      setSelectedPlatforms(targetPlatforms);
    } else if (tpl.platformScope === 'facebook' && targetPlatforms.length === 0) {
      targetPlatforms = ['facebook'];
      setSelectedPlatforms(targetPlatforms);
    } else if (tpl.platformScope === 'both' && targetPlatforms.length === 0) {
      targetPlatforms = ['instagram', 'facebook'];
      setSelectedPlatforms(targetPlatforms);
    }

    // Use platform-specific caption override when publishing exclusively to that platform
    if (
      targetPlatforms.length === 1 &&
      targetPlatforms[0] === 'instagram' &&
      tpl.instagramCaptionOverride?.trim()
    ) {
      setCaption(tpl.instagramCaptionOverride);
    } else if (
      targetPlatforms.length === 1 &&
      targetPlatforms[0] === 'facebook' &&
      tpl.facebookCaptionOverride?.trim()
    ) {
      setCaption(tpl.facebookCaptionOverride);
    } else {
      setCaption(tpl.caption);
    }

    if (tpl.firstComment?.trim()) {
      setFirstComment(tpl.firstComment);
    }
  };

  const handleInsertTemplateAndOpenEditor = (tpl: CaptionTemplateDTO) => {
    handleInsertCaptionTemplate(tpl);
    setActiveSection('create-post');
  };

  // Persistent Notification handlers
  const handleMarkNotificationRead = async (notificationId: string) => {
    const res = await apiFetch(
      `/api/notifications/${encodeURIComponent(notificationId)}/read`,
      {
        method: 'PUT',
        credentials: 'include',
      }
    );
    const data = await res.json();
    if (res.ok && Array.isArray(data.notifications)) {
      setNotifications(data.notifications);
    }
  };

  const handleMarkAllNotificationsRead = async () => {
    const res = await apiFetch('/api/notifications/read-all', {
      method: 'POST',
      credentials: 'include',
    });
    const data = await res.json();
    if (res.ok && Array.isArray(data.notifications)) {
      setNotifications(data.notifications);
    }
  };

  const handleDeleteNotification = async (notificationId: string) => {
    const res = await apiFetch(
      `/api/notifications/${encodeURIComponent(notificationId)}`,
      {
        method: 'DELETE',
        credentials: 'include',
      }
    );
    const data = await res.json();
    if (res.ok && Array.isArray(data.notifications)) {
      setNotifications(data.notifications);
    }
  };

  const handleUpdateSettings = async (next: WorkspaceSettings) => {
    setSettings(next);
    const res = await apiFetch('/api/workspace/preferences', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(next),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.activity) {
        setActivities((prev) => [data.activity, ...prev.slice(0, 19)]);
      }
    }
  };

  const handleResetWorkspaceData = async () => {
    const res = await apiFetch('/api/workspace/reset', {
      method: 'POST',
      credentials: 'include',
    });
    if (!res.ok) {
      throw new Error('Failed to reset workspace drafts.');
    }
    if (media?.previewUrl && media.previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(media.previewUrl);
    }
    setDrafts([]);
    setPublishingJobs([]);
    setActivities([]);
    setCaptionTemplates([]);
    setNotifications([]);
    handleResetComposer();
    await loadWorkspaceFromBackend();
  };

  // Stable shell callbacks so the memoized Sidebar/TopBar do not re-render
  // on every composer keystroke.
  const handleOpenNotifications = useCallback(
    () => setNotificationModalOpen(true),
    []
  );
  const handleOpenMobileMenu = useCallback(() => setMobileMenuOpen(true), []);
  const handleCloseMobileMenu = useCallback(() => setMobileMenuOpen(false), []);
  const handleResetToDashboard = useCallback(
    () => setActiveSection('dashboard'),
    []
  );

  const handleLogout = useCallback(async () => {
    try {
      await apiFetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'include',
      });
    } catch {
      // Ignore network errors during logout
    }
    if (media?.previewUrl && media.previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(media.previewUrl);
    }
    clearCachedCsrfToken();
    void ensureCsrfToken(true);
    setCurrentUser(null);
    setDrafts([]);
    setPublishingJobs([]);
    setConnectedAccounts([]);
    setActivities([]);
    setMediaLibrary([]);
    setCaptionTemplates([]);
    setNotifications([]);
    handleResetComposer();
  }, [media, handleResetComposer]);

  const handleLogoutClick = useCallback(() => {
    void handleLogout();
  }, [handleLogout]);

  const activeDraftRecord = activeDraftId
    ? drafts.find((d) => d.id === activeDraftId) || null
    : null;

  const scheduledDraftCount = useMemo(
    () =>
      drafts.filter(
        (d) => d.status === 'scheduled' || (d.publishMode === 'scheduled' && d.scheduledDate)
      ).length,
    [drafts]
  );
  const unreadNotificationsCount = useMemo(
    () => notifications.filter((n) => !n.isRead).length,
    [notifications]
  );

  if (isHydratingWorkspace && !currentUser) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex min-h-screen flex-col items-center justify-center bg-zinc-50 px-4 text-zinc-900 dark:bg-[#0B0C10] dark:text-zinc-100"
      >
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-violet-500 border-t-transparent" />
        <p className="mt-3 text-sm font-medium text-zinc-600 dark:text-zinc-400">
          Verifying studio session...
        </p>
      </div>
    );
  }

  if (!currentUser) {
    return (
      <AuthScreen
        onAuthenticated={loadWorkspaceFromBackend}
        sessionNotice={sessionNotice}
      />
    );
  }

  return (
    <div
      className={`flex min-h-screen bg-zinc-50 text-zinc-900 dark:bg-[#0B0C10] dark:text-zinc-100 ${
        settings.reducedMotion ? 'cm-reduced-motion' : ''
      }`}
    >
      <a
        href="#studio-main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:bg-violet-600 focus:px-4 focus:py-2 focus:text-xs focus:font-semibold focus:text-white focus:shadow-lg"
      >
        Skip to main content
      </a>

      {/* Left Sidebar Navigation */}
      <Sidebar
        activeSection={activeSection}
        onSelectSection={setActiveSection}
        draftCount={drafts.length}
        scheduledCount={scheduledDraftCount}
        mediaCount={mediaLibrary.length}
        templateCount={captionTemplates.length}
        unreadNotificationsCount={unreadNotificationsCount}
        onOpenNotifications={handleOpenNotifications}
        settings={settings}
        currentUser={currentUser}
        onLogout={handleLogoutClick}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={handleCloseMobileMenu}
      />

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          activeSection={activeSection}
          onSelectSection={setActiveSection}
          onOpenMobileMenu={handleOpenMobileMenu}
          workspaceName={settings.workspaceName}
        />

        <main
          key={activeSection}
          id="studio-main-content"
          className={`cm-view-enter mx-auto w-full max-w-6xl flex-1 ${
            settings.compactLayout
              ? 'px-4 py-6 sm:px-6'
              : 'px-4 py-8 sm:px-8 lg:py-10'
          }`}
        >
          {workspaceLoadError && (
            <div
              role="alert"
              className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-700 dark:text-red-300"
            >
              <span>{workspaceLoadError}</span>
              <button
                type="button"
                onClick={() => {
                  setIsHydratingWorkspace(true);
                  void loadWorkspaceFromBackend();
                }}
                className="rounded-lg border border-red-500/40 bg-white/80 px-3 py-1.5 font-semibold text-red-700 transition-colors hover:bg-white dark:bg-zinc-900/80 dark:text-red-200 dark:hover:bg-zinc-900 whitespace-nowrap shrink-0"
              >
                Retry Connection
              </button>
            </div>
          )}

          {isHydratingWorkspace && drafts.length === 0 ? (
            <div
              role="status"
              aria-live="polite"
              aria-label="Loading workspace data"
              className="space-y-6"
            >
              <div className="h-24 animate-pulse rounded-xl border border-zinc-200/70 bg-white/70 dark:border-zinc-800/70 dark:bg-[#11131A]/70" />
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {[0, 1, 2, 3].map((idx) => (
                  <div
                    key={idx}
                    className="h-28 animate-pulse rounded-xl border border-zinc-200/70 bg-white/70 dark:border-zinc-800/70 dark:bg-[#11131A]/70"
                  />
                ))}
              </div>
              <div className="h-72 animate-pulse rounded-xl border border-zinc-200/70 bg-white/70 dark:border-zinc-800/70 dark:bg-[#11131A]/70" />
            </div>
          ) : null}

          {!isHydratingWorkspace && activeSection === 'dashboard' && (
            <ErrorBoundary areaName="Dashboard" onReset={handleResetToDashboard}>
              <DashboardView
                onSelectSection={setActiveSection}
                drafts={drafts}
                publishingJobs={publishingJobs}
                activities={activities}
                connectedAccounts={connectedAccounts}
                mediaLibrary={mediaLibrary}
                captionTemplates={captionTemplates}
                notifications={notifications}
                onOpenNotifications={handleOpenNotifications}
                onLoadDraft={handleLoadDraft}
                onDeleteDraft={handleDeleteDraft}
                settings={settings}
              />
            </ErrorBoundary>
          )}

          {!isHydratingWorkspace && activeSection === 'create-post' && (
            <ErrorBoundary areaName="Create Post" onReset={handleResetToDashboard}>
                <CreatePostView
                media={media}
                onChangeMedia={setMedia}
                title={title}
                onChangeTitle={setTitle}
                internalNotes={internalNotes}
                onChangeInternalNotes={setInternalNotes}
                caption={caption}
                onChangeCaption={setCaption}
                firstComment={firstComment}
                onChangeFirstComment={setFirstComment}
                selectedPlatforms={selectedPlatforms}
                onTogglePlatform={handleTogglePlatform}
                publishMode={publishMode}
                onChangePublishMode={setPublishMode}
                scheduledDate={scheduledDate}
                onChangeScheduledDate={setScheduledDate}
                scheduledTime={scheduledTime}
                onChangeScheduledTime={setScheduledTime}
                onSaveDraft={async () => {
                await handleSaveDraft();
                }}
                onPublishOrSchedule={handlePublishOrSchedulePost}
                onRetryJob={handleRetryPublishingJob}
                onCancelScheduledDraft={handleCancelScheduledDraft}
                onDeleteDraft={handleDeleteDraft}
                onResetComposer={handleResetComposer}
                onSelectSection={setActiveSection}
                settings={settings}
                activeDraftId={activeDraftId}
                activeDraft={activeDraftRecord}
                storageStatus={storageStatus}
                metaOAuthConfig={metaOAuthConfig}
                connectedAccounts={connectedAccounts}
                autosaveStatus={autosaveStatus}
                lastAutosavedAt={lastAutosavedAt}
                onRetryAutosave={() => {
                void performSaveDraft(true);
                }}
                mediaLibrary={mediaLibrary}
                onSelectMediaFromLibrary={handleSelectMediaFromLibrary}
                onMediaUploadedToLibrary={(updatedList) => {
                if (updatedList) {
                  setMediaLibrary(updatedList);
                }
                void loadWorkspaceFromBackend();
                }}
                captionTemplates={captionTemplates}
                onInsertCaptionTemplate={handleInsertCaptionTemplate}
                onSaveCurrentAsTemplate={handleCreateCaptionTemplate}
                />
            </ErrorBoundary>
          )}

          <ErrorBoundary
            areaName={SECTION_LABELS[activeSection]}
            onReset={handleResetToDashboard}
          >
          <Suspense
            fallback={
              <div
                role="status"
                aria-live="polite"
                className="flex min-h-[360px] flex-col items-center justify-center rounded-2xl border border-zinc-200/80 bg-white/60 p-8 text-center dark:border-zinc-800/80 dark:bg-[#11131A]/60"
              >
                <div className="h-7 w-7 animate-spin rounded-full border-2 border-violet-500 border-t-transparent" />
                <p className="mt-3 text-sm font-medium text-zinc-600 dark:text-zinc-400">
                  Loading workspace module...
                </p>
              </div>
            }
          >
            {activeSection === 'content-calendar' && (
              <ContentCalendarView
                drafts={drafts}
                publishingJobs={publishingJobs}
                settings={settings}
                onSelectSection={setActiveSection}
                onLoadDraft={handleLoadDraft}
                onStartScheduledPostForDate={(dateStr: string) => {
                  handleResetComposer();
                  setPublishMode('scheduled');
                  setScheduledDate(dateStr);
                  setScheduledTime('10:00');
                  setActiveSection('create-post');
                }}
                onCancelScheduledDraft={handleCancelScheduledDraft}
                onRescheduleDraft={async (
                  draftId: string,
                  nextDate: string,
                  nextTime: string
                ) => {
                  const res = await apiFetch(
                    `/api/publishing/drafts/${encodeURIComponent(draftId)}/schedule`,
                    {
                      method: 'PUT',
                      headers: { 'Content-Type': 'application/json' },
                      credentials: 'include',
                      body: JSON.stringify({
                        scheduledDate: nextDate,
                        scheduledTime: nextTime,
                      }),
                    }
                  );
                  const data = await res.json();
                  if (!res.ok || !data.success) {
                    throw new Error(data.error || 'Failed to reschedule post.');
                  }
                  if (Array.isArray(data.drafts)) setDrafts(data.drafts);
                  if (Array.isArray(data.publishingJobs))
                    setPublishingJobs(data.publishingJobs);
                  if (Array.isArray(data.activities))
                    setActivities(data.activities);
                  if (activeDraftIdRef.current === draftId) {
                    setScheduledDate(nextDate);
                    setScheduledTime(nextTime);
                    setPublishMode('scheduled');
                  }
                }}
              />
            )}

            {activeSection === 'media-library' && (
              <MediaLibraryView
                mediaLibrary={mediaLibrary}
                storageStatus={storageStatus}
                onUseMediaInPost={(selectedMedia: MediaFileMetadata) => {
                  setMedia(selectedMedia);
                  setActiveSection('create-post');
                }}
                onDeleteMediaAsset={handleDeleteMediaFromLibrary}
                onUploadNewMediaAsset={async (payload) => {
                  let data: {
                    media: MediaLibraryItemDTO;
                    mediaLibrary?: MediaLibraryItemDTO[];
                    activity?: ActivityItem;
                  };

                  const shouldTrySignedUpload =
                    payload.file &&
                    (storageStatus?.cloudinaryConfigured ||
                      (storageStatus === null &&
                        payload.fileSizeBytes > 8 * 1024 * 1024));
                  if (shouldTrySignedUpload) {
                    try {
                      const directResult = await uploadFileViaSignedCloudinary({
                        file: payload.file!,
                        mimeType: payload.mimeType,
                        durationSeconds: payload.durationSeconds,
                        width: payload.width,
                        height: payload.height,
                      });
                      data = {
                        media: directResult.media as MediaLibraryItemDTO,
                        mediaLibrary: directResult.mediaLibrary as
                          | MediaLibraryItemDTO[]
                          | undefined,
                        activity: directResult.activity as
                          | ActivityItem
                          | undefined,
                      };
                    } catch (signedErr) {
                      if (storageStatus?.cloudinaryConfigured) {
                        throw signedErr;
                      }
                      const res = await apiFetch('/api/media/upload', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        credentials: 'include',
                        body: JSON.stringify({
                          originalFilename: payload.originalFilename,
                          mimeType: payload.mimeType,
                          fileSizeBytes: payload.fileSizeBytes,
                          base64Data: payload.base64Data,
                          durationSeconds: payload.durationSeconds,
                          width: payload.width,
                          height: payload.height,
                        }),
                      });
                      const json = await res.json();
                      if (!res.ok || !json.success) {
                        throw new Error(json.error || 'Failed to upload media.');
                      }
                      data = json;
                    }
                  } else {
                    const res = await apiFetch('/api/media/upload', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      credentials: 'include',
                      body: JSON.stringify({
                        originalFilename: payload.originalFilename,
                        mimeType: payload.mimeType,
                        fileSizeBytes: payload.fileSizeBytes,
                        base64Data: payload.base64Data,
                        durationSeconds: payload.durationSeconds,
                        width: payload.width,
                        height: payload.height,
                      }),
                    });
                    const json = await res.json();
                    if (!res.ok || !json.success) {
                      throw new Error(json.error || 'Failed to upload media.');
                    }
                    data = json;
                  }

                  if (Array.isArray(data.mediaLibrary)) {
                    setMediaLibrary(data.mediaLibrary);
                  }
                  if (data.activity) {
                    setActivities((prev) => [
                      data.activity!,
                      ...prev.slice(0, 19),
                    ]);
                  }
                  void loadWorkspaceFromBackend();
                  return data.media;
                }}
              />
            )}

            {activeSection === 'caption-templates' && (
              <CaptionTemplatesView
                templates={captionTemplates}
                onCreateTemplate={handleCreateCaptionTemplate}
                onUpdateTemplate={handleUpdateCaptionTemplate}
                onDeleteTemplate={handleDeleteCaptionTemplate}
                onInsertTemplateIntoEditor={handleInsertTemplateAndOpenEditor}
              />
            )}

            {activeSection === 'upload-history' && (
              <UploadHistoryView
                drafts={drafts}
                publishingJobs={publishingJobs}
                onSelectSection={setActiveSection}
                onLoadDraft={handleLoadDraft}
                onDeleteDraft={(id) => {
                  void handleDeleteDraft(id);
                }}
                onRetryJob={handleRetryPublishingJob}
                onRetryDraftFailedPlatforms={handleRetryFailedPlatformsForDraft}
                onCancelScheduledDraft={handleCancelScheduledDraft}
                settings={settings}
              />
            )}

            {activeSection === 'connected-platforms' && (
              <ConnectedPlatformsView
                onSelectSection={setActiveSection}
                connectedAccounts={connectedAccounts}
                metaConfig={metaOAuthConfig}
                onRefreshOAuthStatus={handleRefreshOAuthStatus}
              />
            )}

            {activeSection === 'settings' && (
              <SettingsView
                settings={settings}
                onUpdateSettings={handleUpdateSettings}
                onResetWorkspaceData={handleResetWorkspaceData}
                draftCount={drafts.length}
                currentUser={currentUser}
                onAuthChanged={loadWorkspaceFromBackend}
              />
            )}

            {activeSection === 'youtube-shorts' && <YoutubeShortsView />}
          </Suspense>
          </ErrorBoundary>
        </main>
      </div>

      {/* Persistent Workspace Notification Center */}
      <NotificationCenterModal
        isOpen={notificationModalOpen}
        notifications={notifications}
        onClose={() => setNotificationModalOpen(false)}
        onMarkRead={handleMarkNotificationRead}
        onMarkAllRead={handleMarkAllNotificationsRead}
        onDeleteNotification={handleDeleteNotification}
        onNavigate={(sec) => setActiveSection(sec)}
      />
    </div>
  );
}
