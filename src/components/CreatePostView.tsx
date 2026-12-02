import React, { useRef, useState } from 'react';
import {
  Upload,
  Film,
  Image as ImageIcon,
  Trash2,
  Check,
  AlertCircle,
  CheckCircle2,
  Save,
  RotateCcw,
  FileWarning,
  Clapperboard,
  Instagram,
  Facebook,
  Eye,
  Calendar,
  Clock,
  MessageSquare,
  FileText,
  Cloud,
  HardDrive,
  Send,
  Loader2,
  RotateCw,
  ExternalLink,
  XCircle,
  FolderOpen,
  BookTemplate,
  Plus,
  Search,
  X,
} from 'lucide-react';
import {
  AutosaveStatus,
  CaptionTemplateDTO,
  ConnectedSocialAccountDTO,
  DraftPost,
  MediaFileMetadata,
  MediaLibraryItemDTO,
  MetaOAuthConfigInfo,
  NavSection,
  PlatformId,
  PublishingJobDTO,
  StorageStatusInfo,
  TemplatePlatformScope,
  WorkspaceSettings,
} from '../types/workspace';
import { PostPreviewModal } from './PostPreviewModal';
import { apiFetch, uploadFileViaSignedCloudinary } from '../utils/apiClient';

interface CreatePostViewProps {
  media: MediaFileMetadata | null;
  onChangeMedia: (media: MediaFileMetadata | null) => void;
  title: string;
  onChangeTitle: (title: string) => void;
  internalNotes: string;
  onChangeInternalNotes: (notes: string) => void;
  caption: string;
  onChangeCaption: (caption: string) => void;
  firstComment: string;
  onChangeFirstComment: (comment: string) => void;
  selectedPlatforms: PlatformId[];
  onTogglePlatform: (platform: PlatformId) => void;
  publishMode: 'immediate' | 'scheduled';
  onChangePublishMode: (mode: 'immediate' | 'scheduled') => void;
  scheduledDate: string;
  onChangeScheduledDate: (date: string) => void;
  scheduledTime: string;
  onChangeScheduledTime: (time: string) => void;
  onSaveDraft: () => Promise<void>;
  onPublishOrSchedule?: () => Promise<{
    draft: DraftPost;
    jobs: PublishingJobDTO[];
  }>;
  onRetryJob?: (jobId: string) => Promise<PublishingJobDTO>;
  onCancelScheduledDraft?: (draftId: string) => Promise<void>;
  onDeleteDraft: (id: string) => Promise<void>;
  onResetComposer: () => void;
  onSelectSection: (section: NavSection) => void;
  settings: WorkspaceSettings;
  activeDraftId: string | null;
  activeDraft?: DraftPost | null;
  storageStatus?: StorageStatusInfo | null;
  metaOAuthConfig?: MetaOAuthConfigInfo | null;
  connectedAccounts?: ConnectedSocialAccountDTO[];
  // Phase 6 additions
  autosaveStatus?: AutosaveStatus;
  lastAutosavedAt?: string | null;
  onRetryAutosave?: () => void;
  mediaLibrary?: MediaLibraryItemDTO[];
  onSelectMediaFromLibrary?: (item: MediaLibraryItemDTO) => void;
  onMediaUploadedToLibrary?: (mediaList?: MediaLibraryItemDTO[]) => void;
  captionTemplates?: CaptionTemplateDTO[];
  onInsertCaptionTemplate?: (template: CaptionTemplateDTO) => void;
  onSaveCurrentAsTemplate?: (payload: {
    title: string;
    category: string;
    caption: string;
    firstComment: string;
    platformScope: TemplatePlatformScope;
    instagramCaptionOverride: string;
    facebookCaptionOverride: string;
  }) => Promise<CaptionTemplateDTO>;
}

const MAX_CAPTION_LENGTH = 2200;
const MAX_FIRST_COMMENT_LENGTH = 2200;
const MAX_HASHTAGS = 30;
const ACCEPTED_VIDEO_EXTENSIONS = ['.mp4', '.mov', '.webm', '.m4v'];
const ACCEPTED_IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp', '.gif'];
const MAX_VIDEO_SIZE_BYTES = 1024 * 1024 * 1024; // 1 GB
const MAX_IMAGE_SIZE_BYTES = 30 * 1024 * 1024; // 30 MB

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) {
    return `${mb.toFixed(2)} MB`;
  }
  const kb = bytes / 1024;
  return `${kb.toFixed(1)} KB`;
}

function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '--:--';
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function fileToBase64IfSmall(
  file: File,
  maxBytes = 8 * 1024 * 1024
): Promise<string | undefined> {
  if (file.size > maxBytes) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(typeof reader.result === 'string' ? reader.result : undefined);
    };
    reader.onerror = () => resolve(undefined);
    reader.readAsDataURL(file);
  });
}

export const CreatePostView: React.FC<CreatePostViewProps> = ({
  media,
  onChangeMedia,
  title,
  onChangeTitle,
  internalNotes,
  onChangeInternalNotes,
  caption,
  onChangeCaption,
  firstComment,
  onChangeFirstComment,
  selectedPlatforms,
  onTogglePlatform,
  publishMode,
  onChangePublishMode,
  scheduledDate,
  onChangeScheduledDate,
  scheduledTime,
  onChangeScheduledTime,
  onSaveDraft,
  onPublishOrSchedule,
  onRetryJob,
  onCancelScheduledDraft,
  onDeleteDraft,
  onResetComposer,
  onSelectSection,
  settings,
  activeDraftId,
  activeDraft,
  storageStatus,
  metaOAuthConfig,
  connectedAccounts = [],
  autosaveStatus = 'idle',
  lastAutosavedAt = null,
  onRetryAutosave,
  mediaLibrary = [],
  onSelectMediaFromLibrary,
  onMediaUploadedToLibrary,
  captionTemplates = [],
  onInsertCaptionTemplate,
  onSaveCurrentAsTemplate,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [uploadStageText, setUploadStageText] = useState<string>('');
  const [showValidationErrors, setShowValidationErrors] = useState(false);
  const [statusFeedback, setStatusFeedback] = useState<string | null>(null);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [isGeneratingSample, setIsGeneratingSample] = useState(false);
  const [isSavingDraft, setIsSavingDraft] = useState(false);
  const [isSubmittingPublish, setIsSubmittingPublish] = useState(false);
  const [retryingJobId, setRetryingJobId] = useState<string | null>(null);
  const [isCancellingSchedule, setIsCancellingSchedule] = useState(false);
  const [confirmingPublish, setConfirmingPublish] = useState(false);
  const [latestSubmittedJobs, setLatestSubmittedJobs] = useState<
    PublishingJobDTO[]
  >([]);
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [confirmDeleteDraft, setConfirmDeleteDraft] = useState(false);
  const [confirmDiscardChanges, setConfirmDiscardChanges] = useState(false);

  // Media Library Picker Modal State
  const [isLibraryPickerOpen, setIsLibraryPickerOpen] = useState(false);
  const [librarySearch, setLibrarySearch] = useState('');
  const [libraryKindFilter, setLibraryKindFilter] = useState<'all' | 'video' | 'image'>('all');

  // Caption Template Picker & Save-as-Template Modal State
  const [isTemplatePickerOpen, setIsTemplatePickerOpen] = useState(false);
  const [templateSearch, setTemplateSearch] = useState('');
  const [isSaveTemplateModalOpen, setIsSaveTemplateModalOpen] = useState(false);
  const [newTemplateTitle, setNewTemplateTitle] = useState('');
  const [newTemplateCategory, setNewTemplateCategory] = useState('General');
  const [isSavingTemplate, setIsSavingTemplate] = useState(false);

  const hashtagCount = (caption.match(/#[a-zA-Z0-9_]+/g) || []).length;
  const isCaptionOverLimit = caption.length > MAX_CAPTION_LENGTH;
  const isFirstCommentOverLimit =
    firstComment.length > MAX_FIRST_COMMENT_LENGTH;
  const isHashtagOverLimit = hashtagCount > MAX_HASHTAGS;

  const missingMedia = !media;
  const missingPlatform = selectedPlatforms.length === 0;
  const missingScheduleDateTime =
    publishMode === 'scheduled' && (!scheduledDate || !scheduledTime);

  const isPostValid =
    !missingMedia &&
    !missingPlatform &&
    !isCaptionOverLimit &&
    !isFirstCommentOverLimit &&
    !isHashtagOverLimit &&
    !missingScheduleDateTime;

  const hasEditorContent = Boolean(
    media ||
      title.trim() ||
      internalNotes.trim() ||
      caption.trim() ||
      firstComment.trim()
  );

  const connectedCount = connectedAccounts.filter(
    (a) => a.status === 'connected'
  ).length;

  const getAccountForPlatform = (platform: PlatformId) =>
    connectedAccounts.find((a) => a.platform === platform);

  // Merge activeDraft.platformJobs and latestSubmittedJobs (preferring newest per platform)
  const displayedPlatformJobs: PublishingJobDTO[] = (() => {
    const source =
      activeDraft?.platformJobs && activeDraft.platformJobs.length > 0
        ? activeDraft.platformJobs
        : latestSubmittedJobs;
    const map = new Map<PlatformId, PublishingJobDTO>();
    for (const j of source) {
      if (!map.has(j.platform)) {
        map.set(j.platform, j);
      }
    }
    return Array.from(map.values());
  })();

  const hasActiveScheduledJobs = displayedPlatformJobs.some(
    (j) => j.status === 'scheduled'
  );

  /**
   * Sends the validated file to POST /api/media/upload so the backend validates MIME,
   * extension, and size, uploads to Cloudinary (or Local Dev Fallback), and stores metadata in PostgreSQL.
   */
  const uploadToBackendStorage = async (
    nextMedia: MediaFileMetadata,
    base64Data?: string
  ) => {
    setUploadStageText(
      storageStatus?.cloudinaryConfigured
        ? `Uploading "${nextMedia.name}" to Cloudinary...`
        : `Validating & storing "${nextMedia.name}" in local dev storage...`
    );
    setUploadProgress(25);

    try {
      setUploadProgress(45);
      let serverMedia: {
        id: string;
        storageUrl: string;
        publicId: string;
        provider: 'cloudinary' | 'local_dev_fallback';
        isPermanentCloud: boolean;
      };
      let updatedMediaLibrary: MediaLibraryItemDTO[] | undefined;

      // Use signed direct upload when Cloudinary is confirmed configured, or
      // when storage status is still unknown (null) and the file is too large
      // for the JSON /api/media/upload path. Falls back to /api/media/upload
      // if the signed path is unavailable (e.g. local dev without Cloudinary).
      const shouldTrySignedUpload =
        nextMedia.file &&
        (storageStatus?.cloudinaryConfigured ||
          (storageStatus === null && nextMedia.sizeBytes > 8 * 1024 * 1024));

      if (shouldTrySignedUpload) {
        setUploadStageText(
          `Uploading "${nextMedia.name}" directly to Cloudinary (signed)...`
        );
        try {
          const directResult = await uploadFileViaSignedCloudinary({
            file: nextMedia.file!,
            mimeType: nextMedia.type,
            durationSeconds: nextMedia.durationSeconds,
            width: nextMedia.width,
            height: nextMedia.height,
          });
          serverMedia = directResult.media;
          updatedMediaLibrary = Array.isArray(directResult.mediaLibrary)
            ? (directResult.mediaLibrary as MediaLibraryItemDTO[])
            : undefined;
        } catch (signedErr) {
          // If Cloudinary is confirmed configured, surface the real error.
          // Otherwise (unknown status), fall back to the JSON upload path.
          if (storageStatus?.cloudinaryConfigured) {
            throw signedErr;
          }
          setUploadStageText(
            `Signed upload unavailable, falling back to server upload for "${nextMedia.name}"...`
          );
          const res = await apiFetch('/api/media/upload', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({
              originalFilename: nextMedia.name,
              mimeType: nextMedia.type,
              fileSizeBytes: nextMedia.sizeBytes,
              base64Data,
              durationSeconds: nextMedia.durationSeconds,
              width: nextMedia.width,
              height: nextMedia.height,
            }),
          });
          const data = await res.json();
          if (!res.ok || !data.success) {
            throw new Error(
              data.error ||
                (signedErr instanceof Error ? signedErr.message : undefined) ||
                'Server media upload failed.'
            );
          }
          serverMedia = data.media;
          updatedMediaLibrary = Array.isArray(data.mediaLibrary)
            ? (data.mediaLibrary as MediaLibraryItemDTO[])
            : undefined;
        }
      } else {
        setUploadProgress(65);
        const res = await apiFetch('/api/media/upload', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            originalFilename: nextMedia.name,
            mimeType: nextMedia.type,
            fileSizeBytes: nextMedia.sizeBytes,
            base64Data,
            durationSeconds: nextMedia.durationSeconds,
            width: nextMedia.width,
            height: nextMedia.height,
          }),
        });

        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error || 'Server media upload failed.');
        }
        serverMedia = data.media;
        updatedMediaLibrary = Array.isArray(data.mediaLibrary)
          ? (data.mediaLibrary as MediaLibraryItemDTO[])
          : undefined;
      }

      setUploadProgress(100);
      onChangeMedia({
        ...nextMedia,
        mediaStorageId: serverMedia.id,
        storageUrl: serverMedia.storageUrl,
        publicId: serverMedia.publicId,
        provider: serverMedia.provider,
        isPermanentCloud: serverMedia.isPermanentCloud,
        previewUrl: nextMedia.previewUrl || serverMedia.storageUrl,
      });

      if (onMediaUploadedToLibrary) {
        onMediaUploadedToLibrary(updatedMediaLibrary);
      }
    } catch (err: unknown) {
      setFileError(
        err instanceof Error
          ? err.message
          : 'Failed to upload media to backend storage.'
      );
    } finally {
      window.setTimeout(() => {
        setUploadProgress(null);
        setUploadStageText('');
      }, 300);
    }
  };

  const validateAndLoadFile = async (file: File) => {
    setFileError(null);
    setStatusFeedback(null);
    setPublishError(null);

    const fileNameLower = file.name.toLowerCase();
    const isVideoExt = ACCEPTED_VIDEO_EXTENSIONS.some((ext) =>
      fileNameLower.endsWith(ext)
    );
    const isImageExt = ACCEPTED_IMAGE_EXTENSIONS.some((ext) =>
      fileNameLower.endsWith(ext)
    );
    const isVideoMime = file.type.startsWith('video/');
    const isImageMime = file.type.startsWith('image/');

    const isVideo = isVideoMime || isVideoExt;
    const isImage = !isVideo && (isImageMime || isImageExt);

    if (!isVideo && !isImage) {
      setFileError(
        `Unsupported file format "${file.name}". Please upload a valid video (MP4, MOV, WebM) or image (JPG, PNG, WEBP, GIF).`
      );
      return;
    }

    if (file.size === 0) {
      setFileError(
        `The selected file "${file.name}" is empty (0 bytes). Please choose a valid media file.`
      );
      return;
    }

    if (isVideo && file.size > MAX_VIDEO_SIZE_BYTES) {
      setFileError(
        `Video file "${file.name}" exceeds the 1 GB maximum workspace upload size.`
      );
      return;
    }

    if (isImage && file.size > MAX_IMAGE_SIZE_BYTES) {
      setFileError(
        `Image file "${file.name}" exceeds the 30 MB maximum image upload size.`
      );
      return;
    }

    if (media?.previewUrl && media.previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(media.previewUrl);
    }

    const previewUrl = URL.createObjectURL(file);
    const base64Data = await fileToBase64IfSmall(file);

    if (isImage) {
      const img = new window.Image();
      img.onload = () => {
        void uploadToBackendStorage(
          {
            file,
            kind: 'image',
            name: file.name,
            sizeBytes: file.size,
            type: file.type || 'image/jpeg',
            previewUrl,
            durationSeconds: null,
            width: img.naturalWidth || 1080,
            height: img.naturalHeight || 1080,
          },
          base64Data
        );
      };
      img.onerror = () => {
        void uploadToBackendStorage(
          {
            file,
            kind: 'image',
            name: file.name,
            sizeBytes: file.size,
            type: file.type || 'image/jpeg',
            previewUrl,
            durationSeconds: null,
            width: null,
            height: null,
          },
          base64Data
        );
      };
      img.src = previewUrl;
    } else {
      void uploadToBackendStorage(
        {
          file,
          kind: 'video',
          name: file.name,
          sizeBytes: file.size,
          type: file.type || 'video/mp4',
          previewUrl,
          durationSeconds: null,
          width: null,
          height: null,
        },
        base64Data
      );
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0];
    if (selectedFile) {
      void validateAndLoadFile(selectedFile);
    }
    e.target.value = '';
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);

    const droppedFiles = e.dataTransfer.files;
    if (!droppedFiles || droppedFiles.length === 0) return;

    if (droppedFiles.length > 1) {
      setFileError(
        'Multiple files detected. Please upload one video or image file per post.'
      );
      return;
    }

    void validateAndLoadFile(droppedFiles[0]);
  };

  const handleVideoLoadedMetadata = (
    e: React.SyntheticEvent<HTMLVideoElement>
  ) => {
    const el = e.currentTarget;
    if (!media) return;
    onChangeMedia({
      ...media,
      durationSeconds: Number.isFinite(el.duration) ? el.duration : 2.5,
      width: el.videoWidth || 1080,
      height: el.videoHeight || 1920,
    });
  };

  /**
   * Detaches the media from the current post editor without deleting the underlying
   * asset from the centralized Media Library (so other drafts/posts using it remain intact).
   */
  const handleClearMediaSelection = () => {
    if (media?.previewUrl && media.previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(media.previewUrl);
    }
    onChangeMedia(null);
    setFileError(null);
    setStatusFeedback('Media detached from post editor. The file remains available in your Media Library.');
  };

  const handleGenerateSampleVideo = async () => {
    setFileError(null);
    setStatusFeedback(null);
    setPublishError(null);
    setIsGeneratingSample(true);

    try {
      const canvas = document.createElement('canvas');
      canvas.width = 720;
      canvas.height = 1280;
      const ctx = canvas.getContext('2d');

      if (
        ctx &&
        typeof canvas.captureStream === 'function' &&
        typeof MediaRecorder !== 'undefined'
      ) {
        const stream = canvas.captureStream(30);
        const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
          ? 'video/webm;codecs=vp9'
          : MediaRecorder.isTypeSupported('video/webm')
          ? 'video/webm'
          : '';

        const recorder = mimeType
          ? new MediaRecorder(stream, { mimeType })
          : new MediaRecorder(stream);

        const chunks: BlobPart[] = [];
        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) chunks.push(ev.data);
        };

        const recordingPromise = new Promise<Blob>((resolve) => {
          recorder.onstop = () => {
            resolve(new Blob(chunks, { type: mimeType || 'video/webm' }));
          };
        });

        recorder.start();

        let frame = 0;
        const totalFrames = 36;
        const drawInterval = window.setInterval(() => {
          frame += 1;
          ctx.fillStyle = '#0F1018';
          ctx.fillRect(0, 0, canvas.width, canvas.height);

          ctx.strokeStyle = '#7C3AED';
          ctx.lineWidth = 6;
          ctx.strokeRect(48, 48, canvas.width - 96, canvas.height - 96);

          ctx.fillStyle = '#8B5CF6';
          const barWidth = ((canvas.width - 192) * frame) / totalFrames;
          ctx.fillRect(96, canvas.height - 160, barWidth, 16);

          ctx.fillStyle = '#F4F4F5';
          ctx.font = 'bold 42px sans-serif';
          ctx.fillText('CM STUDIO REEL CLIP', 96, 540);

          ctx.fillStyle = '#A1A1AA';
          ctx.font = '28px monospace';
          ctx.fillText(
            `9:16 VERTICAL · FRAME ${frame}/${totalFrames}`,
            96,
            605
          );

          if (frame >= totalFrames) {
            window.clearInterval(drawInterval);
            recorder.stop();
          }
        }, 30);

        const blob = await recordingPromise;
        if (media?.previewUrl && media.previewUrl.startsWith('blob:')) {
          URL.revokeObjectURL(media.previewUrl);
        }
        const previewUrl = URL.createObjectURL(blob);
        await uploadToBackendStorage({
          kind: 'video',
          name: 'cm_studio_reel_preview_9x16.webm',
          sizeBytes: blob.size || 245760,
          type: 'video/webm',
          previewUrl,
          durationSeconds: 1.2,
          width: 720,
          height: 1280,
          isSampleClip: true,
        });
      } else {
        throw new Error('Canvas stream unavailable');
      }
    } catch {
      await uploadToBackendStorage({
        kind: 'video',
        name: 'cm_studio_reel_preview_9x16.mp4',
        sizeBytes: 4823449,
        type: 'video/mp4',
        previewUrl: '',
        durationSeconds: 15,
        width: 1080,
        height: 1920,
        isSampleClip: true,
      });
    } finally {
      setIsGeneratingSample(false);
    }
  };

  const handleGenerateSampleImage = async () => {
    setFileError(null);
    setStatusFeedback(null);
    setPublishError(null);

    const canvas = document.createElement('canvas');
    canvas.width = 1080;
    canvas.height = 1080;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#11131A';
      ctx.fillRect(0, 0, 1080, 1080);

      ctx.strokeStyle = '#8B5CF6';
      ctx.lineWidth = 8;
      ctx.strokeRect(64, 64, 952, 952);

      ctx.fillStyle = '#7C3AED';
      ctx.fillRect(120, 120, 160, 12);

      ctx.fillStyle = '#F4F4F5';
      ctx.font = 'bold 54px sans-serif';
      ctx.fillText("CREATOR'S MAKER", 120, 480);

      ctx.fillStyle = '#A1A1AA';
      ctx.font = '34px monospace';
      ctx.fillText('1:1 SQUARE IMAGE POST · 1080x1080', 120, 555);
    }

    const dataUrl = canvas.toDataURL('image/png');
    await uploadToBackendStorage(
      {
        kind: 'image',
        name: 'cm_studio_square_card_1080p.png',
        sizeBytes: 184320,
        type: 'image/png',
        previewUrl: dataUrl,
        durationSeconds: null,
        width: 1080,
        height: 1080,
        isSampleClip: true,
      },
      dataUrl
    );
  };

  const handleSaveDraftClick = async () => {
    setShowValidationErrors(true);
    setPublishError(null);
    if (
      missingMedia &&
      missingPlatform &&
      !caption.trim() &&
      !title.trim() &&
      !internalNotes.trim() &&
      !firstComment.trim()
    ) {
      setStatusFeedback(
        'Please attach media, enter a title/caption, or choose a target platform before saving a draft.'
      );
      return;
    }

    setIsSavingDraft(true);
    try {
      await onSaveDraft();
      setStatusFeedback(
        'Draft saved to PostgreSQL backend. You can edit, preview, schedule, or publish it anytime.'
      );
    } catch (err: unknown) {
      setPublishError(
        err instanceof Error ? err.message : 'Failed to save draft to server.'
      );
    } finally {
      setIsSavingDraft(false);
    }
  };

  const handleVerifyReadinessClick = () => {
    setShowValidationErrors(true);
    setPublishError(null);
    if (!isPostValid) {
      setStatusFeedback(
        'Please resolve the highlighted validation items before submitting this post.'
      );
      return;
    }
    setStatusFeedback(
      publishMode === 'scheduled'
        ? `Post validated for scheduled dispatch (${scheduledDate} at ${scheduledTime} ${settings.timezone}). Click "Schedule Post" to queue it in the backend scheduler.`
        : 'All pre-flight checks passed (Media + Target Platform + Caption constraints). Click "Publish Now" to submit to the publishing engine.'
    );
  };

  const handleInitiatePublishClick = () => {
    setShowValidationErrors(true);
    setPublishError(null);
    setStatusFeedback(null);

    if (!isPostValid) {
      setPublishError(
        missingMedia
          ? 'Please attach a valid video or image before publishing.'
          : missingPlatform
          ? 'Please select at least one target platform (Instagram or Facebook).'
          : missingScheduleDateTime
          ? 'Please select both a scheduled publication date and time.'
          : 'Please resolve caption, hashtag, or first-comment character limits before publishing.'
      );
      return;
    }

    setConfirmingPublish(true);
  };

  const handleConfirmPublishSubmit = async () => {
    if (!onPublishOrSchedule) return;
    setConfirmingPublish(false);
    setIsSubmittingPublish(true);
    setPublishError(null);
    setStatusFeedback(null);

    try {
      const result = await onPublishOrSchedule();
      setLatestSubmittedJobs(result.jobs || []);

      if (publishMode === 'scheduled') {
        setStatusFeedback(
          `Post scheduled in PostgreSQL for ${scheduledDate} at ${scheduledTime} (${settings.timezone}). The backend scheduler will process it automatically without requiring this tab to remain open.`
        );
      } else {
        const currentJobs = result.draft.platformJobs || result.jobs || [];
        const publishedCount = currentJobs.filter(
          (j) => j.status === 'published'
        ).length;
        const failedCount = currentJobs.filter(
          (j) => j.status === 'failed'
        ).length;

        if (publishedCount > 0 && failedCount === 0) {
          setStatusFeedback(
            `Published successfully to ${publishedCount} platform${
              publishedCount === 1 ? '' : 's'
            }.`
          );
        } else if (publishedCount > 0 && failedCount > 0) {
          setStatusFeedback(
            `Partial completion: ${publishedCount} platform succeeded and ${failedCount} failed. Review per-platform status below.`
          );
        } else if (failedCount > 0) {
          setPublishError(
            'Publishing halted on selected platform(s). Inspect the per-platform diagnostic details below.'
          );
        } else {
          setStatusFeedback(
            'Publishing job queued and processing in backend engine.'
          );
        }
      }
    } catch (err: unknown) {
      setPublishError(
        err instanceof Error
          ? err.message
          : 'Failed to submit publishing request.'
      );
    } finally {
      setIsSubmittingPublish(false);
    }
  };

  const handleRetrySingleJobClick = async (jobId: string) => {
    if (!onRetryJob) return;
    setRetryingJobId(jobId);
    setPublishError(null);
    try {
      const updated = await onRetryJob(jobId);
      setLatestSubmittedJobs((prev) =>
        prev.map((j) => (j.id === updated.id ? updated : j))
      );
      if (updated.status === 'published') {
        setStatusFeedback(
          `Retry succeeded for ${
            updated.platform === 'instagram' ? 'Instagram' : 'Facebook'
          }.`
        );
      }
    } catch (err: unknown) {
      setPublishError(
        err instanceof Error ? err.message : 'Failed to retry platform job.'
      );
    } finally {
      setRetryingJobId(null);
    }
  };

  const handleCancelScheduleClick = async () => {
    if (!activeDraftId || !onCancelScheduledDraft) return;
    setIsCancellingSchedule(true);
    setPublishError(null);
    try {
      await onCancelScheduledDraft(activeDraftId);
      setLatestSubmittedJobs([]);
      setStatusFeedback(
        'Scheduled publication cancelled. Your post remains saved as an editable draft.'
      );
    } catch (err: unknown) {
      setPublishError(
        err instanceof Error ? err.message : 'Failed to cancel scheduled post.'
      );
    } finally {
      setIsCancellingSchedule(false);
    }
  };

  const handleInsertLineBreak = () => {
    const next = caption ? `${caption}\n\n` : '';
    if (next.length <= MAX_CAPTION_LENGTH) {
      onChangeCaption(next);
    }
  };

  const handleRequestResetOrNewPost = () => {
    if (hasEditorContent && (settings.confirmBeforeReset || autosaveStatus === 'unsaved')) {
      setConfirmDiscardChanges(true);
      return;
    }
    executeResetComposer();
  };

  const executeResetComposer = () => {
    setFileError(null);
    setShowValidationErrors(false);
    setStatusFeedback(null);
    setPublishError(null);
    setConfirmDeleteDraft(false);
    setConfirmDiscardChanges(false);
    setConfirmingPublish(false);
    setLatestSubmittedJobs([]);
    onResetComposer();
  };

  const handleSaveCurrentCaptionAsTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onSaveCurrentAsTemplate || !newTemplateTitle.trim() || !caption.trim()) {
      return;
    }
    setIsSavingTemplate(true);
    try {
      const scope: TemplatePlatformScope =
        selectedPlatforms.length === 1
          ? selectedPlatforms[0]
          : 'both';
      await onSaveCurrentAsTemplate({
        title: newTemplateTitle.trim(),
        category: newTemplateCategory.trim() || 'General',
        caption,
        firstComment,
        platformScope: scope,
        instagramCaptionOverride: '',
        facebookCaptionOverride: '',
      });
      setIsSaveTemplateModalOpen(false);
      setNewTemplateTitle('');
      setStatusFeedback(`Saved "${newTemplateTitle.trim()}" to Caption Templates.`);
    } catch (err) {
      setPublishError(
        err instanceof Error ? err.message : 'Failed to save caption template.'
      );
    } finally {
      setIsSavingTemplate(false);
    }
  };

  const filteredLibraryItems = mediaLibrary.filter((item) => {
    if (libraryKindFilter !== 'all' && item.mediaKind !== libraryKindFilter) {
      return false;
    }
    if (librarySearch.trim()) {
      return item.originalFilename
        .toLowerCase()
        .includes(librarySearch.trim().toLowerCase());
    }
    return true;
  });

  const filteredCaptionTemplates = captionTemplates.filter((tpl) => {
    if (!templateSearch.trim()) return true;
    const q = templateSearch.trim().toLowerCase();
    return (
      tpl.title.toLowerCase().includes(q) ||
      tpl.category.toLowerCase().includes(q) ||
      tpl.caption.toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-8">
      {/* Header */}
      <section className="relative overflow-hidden rounded-2xl border border-zinc-200 bg-gradient-to-br from-violet-600/[0.07] via-white to-fuchsia-600/[0.05] p-6 dark:border-zinc-800/80 dark:from-violet-500/[0.10] dark:via-[#11131A] dark:to-fuchsia-500/[0.06]">
        <div aria-hidden="true" className="pointer-events-none absolute -top-24 -right-24 h-64 w-64 rounded-full bg-violet-500/10 blur-3xl" />
        <div className="relative flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
            <span>Studio Composer</span>
            <span aria-hidden="true">·</span>
            {activeDraft?.status === 'scheduled' || hasActiveScheduledJobs ? (
              <span className="inline-flex items-center gap-1 rounded-md bg-violet-500/15 px-2 py-0.5 font-medium text-violet-600 dark:text-violet-300">
                <Calendar className="h-3 w-3" />
                Scheduled Post ({scheduledDate || activeDraft?.scheduledDate})
              </span>
            ) : activeDraft?.status === 'published' ? (
              <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-2 py-0.5 font-medium text-emerald-600 dark:text-emerald-300">
                <CheckCircle2 className="h-3 w-3" />
                Published Post
              </span>
            ) : activeDraftId ? (
              <span className="inline-flex items-center gap-1 rounded-md bg-zinc-200 px-2 py-0.5 font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                Saved Draft
              </span>
            ) : (
              <span>New Multi-Platform Post</span>
            )}
            <span aria-hidden="true">·</span>

            {/* Autosave Status Indicator */}
            {autosaveStatus === 'saving' && (
              <span className="inline-flex items-center gap-1.5 text-violet-400 font-medium">
                <Loader2 className="h-3 w-3 animate-spin" />
                <span>Saving...</span>
              </span>
            )}
            {autosaveStatus === 'saved' && (
              <span className="inline-flex items-center gap-1 text-emerald-500 dark:text-emerald-400 font-medium">
                <CheckCircle2 className="h-3 w-3" />
                <span>
                  Saved{lastAutosavedAt ? ` at ${lastAutosavedAt}` : ''}
                </span>
              </span>
            )}
            {autosaveStatus === 'unsaved' && (
              <span className="inline-flex items-center gap-1.5 text-amber-500 dark:text-amber-400 font-medium">
                <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                <span>Unsaved changes</span>
              </span>
            )}
            {autosaveStatus === 'failed' && (
              <span className="inline-flex items-center gap-1.5 text-red-500 dark:text-red-400 font-medium">
                <AlertCircle className="h-3 w-3" />
                <span>Save Failed</span>
                {onRetryAutosave && (
                  <button
                    type="button"
                    onClick={onRetryAutosave}
                    className="underline hover:no-underline ml-1 cursor-pointer"
                  >
                    Retry
                  </button>
                )}
              </span>
            )}
            {autosaveStatus === 'idle' && (
              <span>
                {storageStatus?.cloudinaryConfigured
                  ? 'Cloudinary Storage Active'
                  : 'Local Dev Storage Fallback'}
              </span>
            )}
          </div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100 sm:text-3xl">
            Create Post
          </h1>
          <p className="max-w-2xl text-sm text-zinc-600 dark:text-zinc-400">
            Upload or reuse media from your library, insert caption templates, and publish or schedule across Instagram and Facebook.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => setIsPreviewOpen(true)}
            className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Eye className="h-3.5 w-3.5 text-violet-500" />
            <span>Preview Post</span>
          </button>

          {activeDraftId && (
            <>
              {!confirmDeleteDraft ? (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteDraft(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs font-medium text-red-600 transition-colors hover:bg-red-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-red-400 dark:hover:bg-red-950/30 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Delete Draft</span>
                </button>
              ) : (
                <div className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/30 bg-red-500/10 p-1">
                  <button
                    type="button"
                    onClick={async () => {
                      await onDeleteDraft(activeDraftId);
                      setConfirmDeleteDraft(false);
                      setLatestSubmittedJobs([]);
                      onResetComposer();
                      setStatusFeedback('Draft deleted from database.');
                    }}
                    className="rounded-md bg-red-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-red-500 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Confirm Delete
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteDraft(false)}
                    className="rounded-md px-2 py-1 text-xs font-medium text-zinc-600 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </>
          )}

          {!confirmDiscardChanges ? (
            <button
              type="button"
              onClick={handleRequestResetOrNewPost}
              className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>{activeDraftId ? 'New Blank Post' : 'Reset Form'}</span>
            </button>
          ) : (
            <div className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 p-1">
              <span className="px-2 text-[11px] font-medium text-amber-300">
                {activeDraftId ? 'Start new blank post?' : 'Discard changes?'}
              </span>
              <button
                type="button"
                onClick={executeResetComposer}
                className="rounded-md bg-amber-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-amber-500 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Confirm
              </button>
              <button
                type="button"
                onClick={() => setConfirmDiscardChanges(false)}
                className="rounded-md px-2 py-1 text-xs font-medium text-zinc-600 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          )}

          <button
            type="button"
            disabled={isSavingDraft}
            onClick={() => void handleSaveDraftClick()}
            className="inline-flex items-center gap-2 rounded-lg border border-violet-500/40 bg-violet-600/10 px-4 py-2 text-xs font-medium text-violet-700 transition-colors hover:bg-violet-600/20 disabled:opacity-60 dark:text-violet-300 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Save className="h-3.5 w-3.5" />
            <span>
              {isSavingDraft
                ? 'Saving...'
                : activeDraftId
                ? 'Update Draft'
                : 'Save as Draft'}
            </span>
          </button>
        </div>
        </div>
      </section>

      {/* Main Two-Column Composer Layout */}
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 items-start">
        {/* Left Column: Media Upload + Caption + First Comment + Title/Notes (7 cols) */}
        <div className="space-y-6 lg:col-span-7">
          {/* 1. Video & Image Upload & Preview Card */}
          <section
            aria-labelledby="media-upload-heading"
            className="rounded-2xl border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-[#11131A]"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-4">
              <div>
                <h2
                  id="media-upload-heading"
                  className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100"
                >
                  <span className="mr-2 inline-flex h-6 w-6 items-center justify-center rounded-lg bg-gradient-to-br from-violet-600 to-fuchsia-600 align-middle font-sans text-[11px] font-bold text-white shadow-sm shadow-violet-600/30">1</span> Media Asset (Video or Image)
                </h2>
                <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                  Upload a file or select an existing asset from your Media Library
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIsLibraryPickerOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <FolderOpen className="h-3.5 w-3.5 text-violet-500" />
                  <span>Choose from Library ({mediaLibrary.length})</span>
                </button>

                {media && (
                  <button
                    type="button"
                    onClick={handleClearMediaSelection}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0 cursor-pointer"
                    title="Detach media from this post (keeps file in Media Library)"
                  >
                    <X className="h-3.5 w-3.5" />
                    <span>Clear Selection</span>
                  </button>
                )}
              </div>
            </div>

            {/* Hidden File Picker Input */}
            <input
              ref={fileInputRef}
              type="file"
              accept="video/mp4,video/quicktime,video/webm,video/*,image/jpeg,image/png,image/webp,image/gif,image/*"
              onChange={handleFileInputChange}
              className="hidden"
              aria-label="Select video or image file"
            />

            {/* Media Upload Progress & Validation Bar */}
            {uploadProgress !== null && (
              <div
                role="status"
                aria-live="polite"
                className="mb-4 rounded-xl border border-violet-500/30 bg-violet-500/10 p-4"
              >
                <div className="flex items-center justify-between text-xs font-medium text-violet-900 dark:text-violet-200">
                  <span>{uploadStageText || 'Uploading media file...'}</span>
                  <span className="font-mono tabular-nums">{uploadProgress}%</span>
                </div>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-violet-950/20 dark:bg-violet-950/60">
                  <div
                    className="h-full rounded-full bg-violet-500 transition-all duration-150"
                    style={{ width: `${uploadProgress}%` }}
                  />
                </div>
              </div>
            )}

            {/* Invalid File Error Alert */}
            {fileError && (
              <div
                role="alert"
                className="mb-4 flex items-start justify-between gap-3 rounded-lg border border-red-500/30 bg-red-500/10 p-3.5 text-xs text-red-700 dark:text-red-300"
              >
                <div className="flex items-start gap-2.5">
                  <FileWarning className="h-4 w-4 shrink-0 mt-0.5 text-red-500" />
                  <div>
                    <p className="font-semibold">Media Validation Error</p>
                    <p className="mt-0.5 leading-relaxed">{fileError}</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setFileError(null)}
                  className="text-xs font-medium underline hover:no-underline whitespace-nowrap shrink-0"
                >
                  Dismiss
                </button>
              </div>
            )}

            {/* Drop Zone or Media Preview */}
            {!media ? (
              <div
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                onClick={() => fileInputRef.current?.click()}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                className={`group flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-12 text-center transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-500 ${
                  isDragging
                    ? 'border-violet-500 bg-violet-500/10'
                    : showValidationErrors && missingMedia
                    ? 'border-amber-500/60 bg-amber-500/5 hover:border-amber-500'
                    : 'border-zinc-300 bg-zinc-50/60 hover:border-violet-500/60 hover:bg-zinc-100/60 dark:border-zinc-800 dark:bg-[#0D0F14] dark:hover:border-violet-500/50 dark:hover:bg-zinc-900/60'
                }`}
              >
                <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-zinc-200 bg-white text-violet-600 shadow-2xs transition-transform duration-150 group-hover:scale-105 dark:border-zinc-800 dark:bg-zinc-900 dark:text-violet-400">
                  <Upload className="h-5 w-5" />
                </div>

                <p className="mt-4 font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Drag and drop your video or image here, or click to browse
                </p>
                <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                  Supports MP4, MOV, WebM videos and JPG, PNG, WEBP, GIF images
                </p>

                <div
                  className="mt-6 flex flex-wrap items-center justify-center gap-2.5"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-violet-500 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>Upload New File</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setIsLibraryPickerOpen(true)}
                    className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <FolderOpen className="h-3.5 w-3.5 text-violet-500" />
                    <span>Select from Media Library</span>
                  </button>

                  <button
                    type="button"
                    disabled={isGeneratingSample}
                    onClick={() => void handleGenerateSampleVideo()}
                    className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Clapperboard className="h-3.5 w-3.5 text-violet-500" />
                    <span>
                      {isGeneratingSample ? 'Generating...' : 'Sample Video'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleGenerateSampleImage()}
                    className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <ImageIcon className="h-3.5 w-3.5 text-violet-500" />
                    <span>Sample Image</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {/* Media Preview Container */}
                <div className="relative overflow-hidden rounded-xl border border-zinc-200 bg-black dark:border-zinc-800">
                  {media.previewUrl ? (
                    media.kind === 'image' ? (
                      <img
                        src={media.previewUrl}
                        alt={media.name}
                        referrerPolicy="no-referrer"
                        className="mx-auto max-h-[380px] w-full object-contain bg-black"
                      />
                    ) : (
                      <video
                        src={media.previewUrl}
                        controls
                        playsInline
                        onLoadedMetadata={handleVideoLoadedMetadata}
                        className="mx-auto max-h-[380px] w-full object-contain bg-black"
                      />
                    )
                  ) : (
                    <div className="flex h-60 flex-col items-center justify-center bg-zinc-950 p-6 text-center text-zinc-400">
                      {media.kind === 'image' ? (
                        <ImageIcon className="h-8 w-8 text-violet-400" />
                      ) : (
                        <Film className="h-8 w-8 text-violet-400" />
                      )}
                      <p className="mt-2 text-xs font-medium text-zinc-200">
                        {media.name}
                      </p>
                      <p className="mt-1 text-[11px] text-zinc-500">
                        Restored from draft metadata · Click &ldquo;Replace File&rdquo; or &ldquo;Choose from Library&rdquo;
                      </p>
                    </div>
                  )}
                </div>

                {/* Media File & Storage Provider Metadata Strip */}
                <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-zinc-200 bg-zinc-50 px-4 py-3 text-xs dark:border-zinc-800/80 dark:bg-[#0D0F14]">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                        {media.name}
                      </p>
                      {media.isPermanentCloud ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                          <Cloud className="h-3 w-3" />
                          <span>Cloudinary Permanent Storage</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                          <HardDrive className="h-3 w-3" />
                          <span>Local Dev Storage (Saved in Media Library)</span>
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                      <span className="uppercase">{media.kind}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatBytes(media.sizeBytes)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{media.type}</span>
                      {media.publicId && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>ID: {media.publicId}</span>
                        </>
                      )}
                      {media.kind === 'video' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>Duration {formatDuration(media.durationSeconds)}</span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setIsLibraryPickerOpen(true)}
                      className="rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Swap from Library
                    </button>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Upload Replacement
                    </button>
                  </div>
                </div>
              </div>
            )}

            {showValidationErrors && missingMedia && (
              <p className="mt-3 flex items-center gap-1.5 text-xs font-medium text-amber-600 dark:text-amber-400">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span>Please select or drop a video or image file before publishing.</span>
              </p>
            )}
          </section>

          {/* 2. Caption Input Card */}
          <section
            aria-labelledby="caption-heading"
            className="rounded-2xl border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-[#11131A]"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-4">
              <div>
                <label
                  htmlFor="post-caption-textarea"
                  id="caption-heading"
                  className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100"
                >
                  <span className="mr-2 inline-flex h-6 w-6 items-center justify-center rounded-lg bg-gradient-to-br from-violet-600 to-fuchsia-600 align-middle font-sans text-[11px] font-bold text-white shadow-sm shadow-violet-600/30">2</span> Post Caption
                </label>
                <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                  Shared across selected platforms · Insert or save reusable Caption Templates
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIsTemplatePickerOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-violet-500/30 bg-violet-500/10 px-2.5 py-1 text-xs font-medium text-violet-600 dark:text-violet-300 transition-colors hover:bg-violet-500/20 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <BookTemplate className="h-3.5 w-3.5" />
                  <span>Insert Template ({captionTemplates.length})</span>
                </button>

                {caption.trim().length > 0 && onSaveCurrentAsTemplate && (
                  <button
                    type="button"
                    onClick={() => {
                      setNewTemplateTitle(title.trim() || '');
                      setIsSaveTemplateModalOpen(true);
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-zinc-200 px-2.5 py-1 text-xs font-medium text-zinc-600 transition-colors hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Plus className="h-3 w-3" />
                    <span>Save as Template</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleInsertLineBreak}
                  className="rounded-md border border-zinc-200 px-2.5 py-1 text-xs font-medium text-zinc-600 transition-colors hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  + Line Break
                </button>
              </div>
            </div>

            <textarea
              id="post-caption-textarea"
              rows={6}
              value={caption}
              onChange={(e) => onChangeCaption(e.target.value)}
              placeholder="Write your post caption here..."
              className="w-full resize-y rounded-xl border border-zinc-200 bg-zinc-50/50 p-4 text-sm leading-relaxed text-zinc-900 placeholder:text-zinc-400 focus:border-violet-500 focus:bg-white focus:outline-none dark:border-zinc-800 dark:bg-[#0D0F14] dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-violet-500 dark:focus:bg-[#0D0F14]"
            />

            {/* Live Character Counter & Clear Caption Action Below Textarea */}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div
                aria-live="polite"
                className="flex flex-wrap items-center gap-2.5 font-mono tabular-nums text-zinc-500 dark:text-zinc-400"
              >
                <span
                  className={
                    isCaptionOverLimit
                      ? 'font-semibold text-red-600 dark:text-red-400'
                      : caption.length > MAX_CAPTION_LENGTH * 0.9
                      ? 'font-medium text-amber-600 dark:text-amber-400'
                      : 'text-zinc-600 dark:text-zinc-300'
                  }
                >
                  {caption.length.toLocaleString()} / {MAX_CAPTION_LENGTH.toLocaleString()} characters
                </span>

                {settings.showHashtagCounter && (
                  <>
                    <span
                      className="text-zinc-300 dark:text-zinc-700"
                      aria-hidden="true"
                    >
                      ·
                    </span>
                    <span
                      className={
                        isHashtagOverLimit
                          ? 'font-semibold text-red-600 dark:text-red-400'
                          : 'text-zinc-500 dark:text-zinc-400'
                      }
                    >
                      {hashtagCount} / {MAX_HASHTAGS} hashtags
                    </span>
                  </>
                )}
              </div>

              <button
                type="button"
                onClick={() => onChangeCaption('')}
                disabled={caption.length === 0}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-40 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5 text-zinc-400" />
                <span>Clear Caption</span>
              </button>
            </div>

            {(isCaptionOverLimit || isHashtagOverLimit) && (
              <p className="mt-3 flex items-center gap-1.5 text-xs font-medium text-red-600 dark:text-red-400">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span>
                  {isCaptionOverLimit
                    ? `Caption exceeds the ${MAX_CAPTION_LENGTH.toLocaleString()}-character Meta API limit.`
                    : `Caption exceeds the ${MAX_HASHTAGS}-hashtag Instagram limit.`}
                </span>
              </p>
            )}
          </section>

          {/* 3. Optional First Comment & Internal Studio Notes Card */}
          <section
            aria-labelledby="first-comment-notes-heading"
            className="rounded-2xl border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-[#11131A] space-y-6"
          >
            {/* Optional First Comment */}
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
                <div>
                  <label
                    htmlFor="first-comment-textarea"
                    id="first-comment-notes-heading"
                    className="flex items-center gap-2 font-display text-base font-semibold text-zinc-900 dark:text-zinc-100"
                  >
                    <MessageSquare className="h-4 w-4 text-violet-500" />
                    <span className="flex items-center"><span className="mr-2 inline-flex h-6 w-6 items-center justify-center rounded-lg bg-gradient-to-br from-violet-600 to-fuchsia-600 align-middle font-sans text-[11px] font-bold text-white shadow-sm shadow-violet-600/30">3</span> Optional First Comment</span>
                  </label>
                  <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                    Automatically posted as a follow-up comment after the main container publishes
                  </p>
                </div>

                {firstComment.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onChangeFirstComment('')}
                    className="text-xs font-medium text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Clear comment
                  </button>
                )}
              </div>

              <textarea
                id="first-comment-textarea"
                rows={3}
                value={firstComment}
                onChange={(e) => onChangeFirstComment(e.target.value)}
                placeholder="Optional: Add a follow-up comment or hashtag block to post immediately after publishing..."
                className="w-full resize-y rounded-xl border border-zinc-200 bg-zinc-50/50 p-3.5 text-xs leading-relaxed text-zinc-900 placeholder:text-zinc-400 focus:border-violet-500 focus:bg-white focus:outline-none dark:border-zinc-800 dark:bg-[#0D0F14] dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-violet-500"
              />

              <div className="mt-2 flex items-center justify-between font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                <span>Optional · Persisted in PostgreSQL draft record</span>
                <span
                  className={
                    isFirstCommentOverLimit
                      ? 'font-semibold text-red-600 dark:text-red-400'
                      : ''
                  }
                >
                  {firstComment.length.toLocaleString()} / {MAX_FIRST_COMMENT_LENGTH.toLocaleString()} characters
                </span>
              </div>
            </div>

            {/* Post Title & Internal Studio Notes */}
            <div className="border-t border-zinc-100 pt-6 dark:border-zinc-800/60 space-y-4">
              <div>
                <div className="flex items-center gap-2">
                  <FileText className="h-4 w-4 text-zinc-400" />
                  <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    Working Title &amp; Internal Studio Notes
                  </h3>
                </div>
                <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                  Private workspace organization fields (Video title also sent on Facebook Page video uploads)
                </p>
              </div>

              <div className="grid grid-cols-1 gap-4">
                <div>
                  <label
                    htmlFor="post-working-title"
                    className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                  >
                    Post Title / Working Label
                  </label>
                  <input
                    id="post-working-title"
                    type="text"
                    value={title}
                    onChange={(e) => onChangeTitle(e.target.value)}
                    maxLength={80}
                    placeholder="e.g., Studio Breakdown Episode 04 — Lighting Setup"
                    className="mt-1.5 w-full rounded-lg border border-zinc-200 bg-zinc-50/50 px-3.5 py-2 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-violet-500 focus:bg-white focus:outline-none dark:border-zinc-800 dark:bg-[#0D0F14] dark:text-zinc-100 dark:placeholder:text-zinc-500"
                  />
                </div>

                <div>
                  <label
                    htmlFor="post-internal-notes"
                    className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                  >
                    Internal Production Notes
                  </label>
                  <textarea
                    id="post-internal-notes"
                    rows={2}
                    value={internalNotes}
                    onChange={(e) => onChangeInternalNotes(e.target.value)}
                    maxLength={500}
                    placeholder="Add production notes, sponsor reminders, or asset approvals..."
                    className="mt-1.5 w-full resize-y rounded-lg border border-zinc-200 bg-zinc-50/50 p-3 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-violet-500 focus:bg-white focus:outline-none dark:border-zinc-800 dark:bg-[#0D0F14] dark:text-zinc-100 dark:placeholder:text-zinc-500"
                  />
                </div>
              </div>
            </div>
          </section>
        </div>

        {/* Right Column: Target Platforms + Schedule Interface + Readiness Validation & Publish (5 cols) */}
        <div className="space-y-6 lg:col-span-5">
          {/* 4. Platform Selection Cards */}
          <section
            aria-labelledby="platform-selection-heading"
            className="rounded-2xl border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-[#11131A]"
          >
            <div className="flex items-center justify-between pb-4">
              <div>
                <h2
                  id="platform-selection-heading"
                  className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100"
                >
                  <span className="mr-2 inline-flex h-6 w-6 items-center justify-center rounded-lg bg-gradient-to-br from-violet-600 to-fuchsia-600 align-middle font-sans text-[11px] font-bold text-white shadow-sm shadow-violet-600/30">4</span> Target Platforms
                </h2>
                <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                  Independent publishing per selected channel
                </p>
              </div>
              <span className="font-mono text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
                {selectedPlatforms.length} of 2 selected
              </span>
            </div>

            <div className="space-y-3">
              {/* Instagram Selection Card */}
              {(() => {
                const isSelected = selectedPlatforms.includes('instagram');
                const igAccount = getAccountForPlatform('instagram');
                const isConnected = igAccount?.status === 'connected';
                return (
                  <button
                    type="button"
                    onClick={() => onTogglePlatform('instagram')}
                    aria-pressed={isSelected}
                    className={`flex w-full items-start justify-between gap-4 rounded-xl border p-4 text-left transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-500 cursor-pointer ${
                      isSelected
                        ? 'border-violet-500 bg-gradient-to-br from-violet-600/15 to-fuchsia-600/10 ring-1 ring-violet-500/40 dark:border-violet-400 dark:from-violet-500/20 dark:to-fuchsia-500/10'
                        : 'border-zinc-200 bg-zinc-50/50 hover:border-zinc-300 dark:border-zinc-800 dark:bg-[#0D0F14] dark:hover:border-zinc-700'
                    }`}
                  >
                    <div className="flex items-start gap-3.5 min-w-0">
                      <div
                        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border ${
                          isSelected
                            ? 'border-transparent bg-gradient-to-br from-violet-600 to-fuchsia-600 text-white shadow-md shadow-violet-600/30'
                            : 'border-zinc-200 bg-white text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400'
                        }`}
                      >
                        <Instagram className="h-5 w-5" />
                      </div>
                      <div className="min-w-0">
                        <p className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                          Instagram
                        </p>
                        <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                          Creator Account · Reels, Video &amp; Image Container API
                        </p>
                        <p className="mt-1.5 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                          {isConnected
                            ? `Connected: ${igAccount.accountHandle || igAccount.accountName || 'Creator Account'}`
                            : metaOAuthConfig && !metaOAuthConfig.isConfigured
                            ? 'Configuration Required · Account Not Connected'
                            : 'Account Not Connected'}
                        </p>
                      </div>
                    </div>

                    <div
                      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border transition-colors ${
                        isSelected
                          ? 'border-violet-600 bg-violet-600 text-white'
                          : 'border-zinc-300 bg-white dark:border-zinc-700 dark:bg-zinc-900'
                      }`}
                    >
                      {isSelected && <Check className="h-3.5 w-3.5" />}
                    </div>
                  </button>
                );
              })()}

              {/* Facebook Selection Card */}
              {(() => {
                const isSelected = selectedPlatforms.includes('facebook');
                const fbAccount = getAccountForPlatform('facebook');
                const isConnected = fbAccount?.status === 'connected';
                return (
                  <button
                    type="button"
                    onClick={() => onTogglePlatform('facebook')}
                    aria-pressed={isSelected}
                    className={`flex w-full items-start justify-between gap-4 rounded-xl border p-4 text-left transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-500 cursor-pointer ${
                      isSelected
                        ? 'border-violet-500 bg-gradient-to-br from-violet-600/15 to-fuchsia-600/10 ring-1 ring-violet-500/40 dark:border-violet-400 dark:from-violet-500/20 dark:to-fuchsia-500/10'
                        : 'border-zinc-200 bg-zinc-50/50 hover:border-zinc-300 dark:border-zinc-800 dark:bg-[#0D0F14] dark:hover:border-zinc-700'
                    }`}
                  >
                    <div className="flex items-start gap-3.5 min-w-0">
                      <div
                        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border ${
                          isSelected
                            ? 'border-transparent bg-gradient-to-br from-violet-600 to-fuchsia-600 text-white shadow-md shadow-violet-600/30'
                            : 'border-zinc-200 bg-white text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400'
                        }`}
                      >
                        <Facebook className="h-5 w-5" />
                      </div>
                      <div className="min-w-0">
                        <p className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                          Facebook
                        </p>
                        <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                          Facebook Page · Official Page Videos &amp; Photos API
                        </p>
                        <p className="mt-1.5 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                          {isConnected
                            ? `Connected: ${fbAccount.selectedFacebookPageName || fbAccount.accountName || 'Facebook Page'}`
                            : metaOAuthConfig && !metaOAuthConfig.isConfigured
                            ? 'Configuration Required · Account Not Connected'
                            : 'Account Not Connected'}
                        </p>
                      </div>
                    </div>

                    <div
                      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border transition-colors ${
                        isSelected
                          ? 'border-violet-600 bg-violet-600 text-white'
                          : 'border-zinc-300 bg-white dark:border-zinc-700 dark:bg-zinc-900'
                      }`}
                    >
                      {isSelected && <Check className="h-3.5 w-3.5" />}
                    </div>
                  </button>
                );
              })()}
            </div>

            {missingPlatform && (
              <p
                className={`mt-3 flex items-center gap-1.5 text-xs font-medium ${
                  showValidationErrors
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-zinc-500 dark:text-zinc-400'
                }`}
              >
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span>At least one target platform (Instagram or Facebook) is required.</span>
              </p>
            )}
          </section>

          {/* 5. Schedule Post Interface */}
          <section
            aria-labelledby="schedule-post-heading"
            className="rounded-2xl border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-[#11131A]"
          >
            <div className="flex items-center justify-between pb-4">
              <div>
                <h2
                  id="schedule-post-heading"
                  className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100"
                >
                  <span className="mr-2 inline-flex h-6 w-6 items-center justify-center rounded-lg bg-gradient-to-br from-violet-600 to-fuchsia-600 align-middle font-sans text-[11px] font-bold text-white shadow-sm shadow-violet-600/30">5</span> Publishing Timing &amp; Schedule
                </h2>
                <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                  Choose immediate dispatch or backend-scheduled execution ({settings.timezone})
                </p>
              </div>
              <button
                type="button"
                onClick={() => onSelectSection('content-calendar')}
                className="text-xs font-medium text-violet-600 hover:underline dark:text-violet-400 cursor-pointer"
              >
                Open Calendar
              </button>
            </div>

            {/* Segmented Mode Switch */}
            <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-zinc-200 bg-zinc-100/70 p-1 dark:border-zinc-800 dark:bg-[#0D0F14]">
              <button
                type="button"
                onClick={() => onChangePublishMode('immediate')}
                className={`flex items-center justify-center gap-2 rounded-lg py-2 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  publishMode === 'immediate'
                    ? 'bg-white text-zinc-900 shadow-2xs dark:bg-zinc-800 dark:text-zinc-100'
                    : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                }`}
              >
                <Clock className="h-3.5 w-3.5" />
                <span>Publish Immediately</span>
              </button>
              <button
                type="button"
                onClick={() => onChangePublishMode('scheduled')}
                className={`flex items-center justify-center gap-2 rounded-lg py-2 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  publishMode === 'scheduled'
                    ? 'bg-white text-zinc-900 shadow-2xs dark:bg-zinc-800 dark:text-zinc-100'
                    : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                }`}
              >
                <Calendar className="h-3.5 w-3.5" />
                <span>Schedule Post</span>
              </button>
            </div>

            {publishMode === 'scheduled' && (
              <div className="mt-4 space-y-4 rounded-xl border border-zinc-200 bg-zinc-50/50 p-4 dark:border-zinc-800 dark:bg-[#0D0F14]">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="schedule-date-input"
                      className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                    >
                      Publication Date
                    </label>
                    <input
                      id="schedule-date-input"
                      type="date"
                      value={scheduledDate}
                      onChange={(e) => onChangeScheduledDate(e.target.value)}
                      className="mt-1.5 w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 font-mono text-xs text-zinc-900 focus:border-violet-500 focus:outline-none dark:border-zinc-800 dark:bg-[#11131A] dark:text-zinc-100"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="schedule-time-input"
                      className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                    >
                      Publication Time ({settings.timezone})
                    </label>
                    <input
                      id="schedule-time-input"
                      type="time"
                      value={scheduledTime}
                      onChange={(e) => onChangeScheduledTime(e.target.value)}
                      className="mt-1.5 w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 font-mono text-xs text-zinc-900 focus:border-violet-500 focus:outline-none dark:border-zinc-800 dark:bg-[#11131A] dark:text-zinc-100"
                    />
                  </div>
                </div>

                {showValidationErrors && missingScheduleDateTime && (
                  <p className="flex items-center gap-1.5 text-xs font-medium text-amber-600 dark:text-amber-400">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    <span>Please select both a target date and time for your scheduled post.</span>
                  </p>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                  <span>
                    Processed by backend scheduler in {settings.timezone} · No open browser tab required
                  </span>
                  {hasActiveScheduledJobs && activeDraftId && (
                    <button
                      type="button"
                      disabled={isCancellingSchedule}
                      onClick={() => void handleCancelScheduleClick()}
                      className="inline-flex items-center gap-1 font-medium text-red-600 hover:underline dark:text-red-400 cursor-pointer"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      <span>
                        {isCancellingSchedule
                          ? 'Cancelling...'
                          : 'Cancel Active Schedule'}
                      </span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </section>

          {/* 6. Pre-Flight Validation & Publish Control Card */}
          <section
            aria-labelledby="publish-readiness-heading"
            className="rounded-2xl border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-[#11131A]"
          >
            <h2
              id="publish-readiness-heading"
              className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100"
            >
              <span className="mr-2 inline-flex h-6 w-6 items-center justify-center rounded-lg bg-gradient-to-br from-violet-600 to-fuchsia-600 align-middle font-sans text-[11px] font-bold text-white shadow-sm shadow-violet-600/30">6</span> Validation &amp; Publishing Engine
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              Pre-flight checklist and independent platform dispatch
            </p>

            {/* Validation Checklist */}
            <ul className="mt-4 space-y-2.5 border-y border-zinc-100 py-4 text-xs dark:border-zinc-800/60">
              <li className="flex items-center justify-between gap-2">
                <span className="text-zinc-600 dark:text-zinc-400">
                  Media storage status
                </span>
                {media ? (
                  <span
                    className={`inline-flex items-center gap-1 font-medium ${
                      media.isPermanentCloud
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>
                      {media.isPermanentCloud
                        ? 'Cloudinary Stored'
                        : 'Local Dev Staged'}
                    </span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400">
                    <AlertCircle className="h-3.5 w-3.5" />
                    <span>Missing media</span>
                  </span>
                )}
              </li>

              <li className="flex items-center justify-between gap-2">
                <span className="text-zinc-600 dark:text-zinc-400">
                  Target platform chosen
                </span>
                {selectedPlatforms.length > 0 ? (
                  <span className="inline-flex items-center gap-1 font-medium text-emerald-600 dark:text-emerald-400">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>
                      {selectedPlatforms
                        .map((p) => (p === 'instagram' ? 'Instagram' : 'Facebook'))
                        .join(' + ')}
                    </span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400">
                    <AlertCircle className="h-3.5 w-3.5" />
                    <span>Missing platform</span>
                  </span>
                )}
              </li>

              <li className="flex items-center justify-between gap-2">
                <span className="text-zinc-600 dark:text-zinc-400">
                  Caption &amp; comment limits
                </span>
                {!isCaptionOverLimit &&
                !isHashtagOverLimit &&
                !isFirstCommentOverLimit ? (
                  <span className="inline-flex items-center gap-1 font-medium text-emerald-600 dark:text-emerald-400">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>Valid ({caption.length} chars)</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 font-medium text-red-600 dark:text-red-400">
                    <AlertCircle className="h-3.5 w-3.5" />
                    <span>Limit exceeded</span>
                  </span>
                )}
              </li>

              <li className="flex items-center justify-between gap-2">
                <span className="text-zinc-600 dark:text-zinc-400">
                  Meta OAuth channel connection
                </span>
                <button
                  type="button"
                  onClick={() => onSelectSection('connected-platforms')}
                  className="font-medium text-zinc-600 underline hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white cursor-pointer"
                >
                  {metaOAuthConfig && !metaOAuthConfig.isConfigured
                    ? 'Configuration Required'
                    : connectedCount > 0
                    ? `${connectedCount} / 2 Connected`
                    : 'Account Not Connected'}
                </button>
              </li>
            </ul>

            {/* Error Alert */}
            {publishError && (
              <div
                role="alert"
                className="mt-4 flex items-start gap-2.5 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs leading-relaxed text-red-700 dark:text-red-300"
              >
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-red-500" />
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">Publishing Notice</p>
                  <p className="mt-0.5">{publishError}</p>
                </div>
              </div>
            )}

            {/* Feedback message */}
            {statusFeedback && (
              <div className="mt-4 rounded-lg border border-violet-500/30 bg-violet-500/10 p-3 text-xs leading-relaxed text-violet-800 dark:text-violet-200">
                {statusFeedback}
              </div>
            )}

            {/* Per-Platform Publishing Status Breakdown */}
            {displayedPlatformJobs.length > 0 && (
              <div className="mt-4 space-y-2.5 rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5 dark:border-zinc-800 dark:bg-[#0D0F14]">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                    Platform Publishing Status
                  </span>
                  <button
                    type="button"
                    onClick={() => onSelectSection('upload-history')}
                    className="text-[11px] font-medium text-violet-600 hover:underline dark:text-violet-400 cursor-pointer"
                  >
                    Open Upload History
                  </button>
                </div>

                <div className="space-y-2">
                  {displayedPlatformJobs.map((job) => (
                    <div
                      key={job.id}
                      className="rounded-lg border border-zinc-200 bg-white p-3 text-xs dark:border-zinc-800 dark:bg-[#11131A]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 font-medium text-zinc-900 dark:text-zinc-100">
                          {job.platform === 'instagram' ? (
                            <Instagram className="h-3.5 w-3.5 text-violet-500" />
                          ) : (
                            <Facebook className="h-3.5 w-3.5 text-violet-500" />
                          )}
                          <span className="capitalize">{job.platform}</span>
                          <span aria-hidden="true">·</span>
                          <span
                            className={
                              job.status === 'published'
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : job.status === 'failed'
                                ? 'text-red-600 dark:text-red-400'
                                : job.status === 'processing'
                                ? 'text-violet-600 dark:text-violet-400'
                                : 'text-zinc-500 dark:text-zinc-400'
                            }
                          >
                            {job.status === 'scheduled'
                              ? 'Scheduled'
                              : job.status === 'pending'
                              ? 'Pending'
                              : job.status === 'processing'
                              ? 'Processing'
                              : job.status === 'published'
                              ? 'Published'
                              : job.status === 'cancelled'
                              ? 'Cancelled'
                              : 'Failed'}
                          </span>
                        </div>

                        <div className="flex items-center gap-2">
                          {job.publishedUrl && (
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

                          {job.status === 'failed' && onRetryJob && (
                            <button
                              type="button"
                              disabled={retryingJobId === job.id}
                              onClick={() => void handleRetrySingleJobClick(job.id)}
                              className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-zinc-50 px-2 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 cursor-pointer"
                            >
                              <RotateCw
                                className={`h-3 w-3 ${
                                  retryingJobId === job.id ? 'animate-spin' : ''
                                }`}
                              />
                              <span>
                                {retryingJobId === job.id ? 'Retrying...' : 'Retry'}
                              </span>
                            </button>
                          )}
                        </div>
                      </div>

                      {job.scheduledFor && job.status === 'scheduled' && (
                        <p className="mt-1.5 font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                          Scheduled for: {new Date(job.scheduledFor).toLocaleString()} ({job.timezone})
                        </p>
                      )}

                      {job.errorMessage && (
                        <div className="mt-1.5 text-[11px] leading-relaxed text-red-600 dark:text-red-400">
                          <p>{job.errorMessage}</p>
                          {(job.errorCode === 'ACCOUNT_NOT_CONNECTED' ||
                            job.errorCode === 'CONFIGURATION_REQUIRED' ||
                            job.errorCode === 'PAGE_SELECTION_REQUIRED' ||
                            job.errorCode === 'TOKEN_EXPIRED') && (
                            <button
                              type="button"
                              onClick={() => onSelectSection('connected-platforms')}
                              className="mt-1 font-medium underline hover:no-underline cursor-pointer"
                            >
                              Configure in Connected Platforms →
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Confirmation Dialog or Primary Publish Button */}
            <div className="mt-5 space-y-3">
              {!confirmingPublish ? (
                <button
                  type="button"
                  disabled={isSubmittingPublish}
                  onClick={handleInitiatePublishClick}
                  className="flex w-full items-center justify-between rounded-xl bg-gradient-to-r from-violet-600 to-fuchsia-600 px-4 py-3 text-xs font-semibold text-white shadow-md shadow-violet-600/25 transition-all hover:shadow-lg hover:shadow-violet-600/30 hover:brightness-110 disabled:opacity-60 cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    {isSubmittingPublish ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : publishMode === 'scheduled' ? (
                      <Calendar className="h-4 w-4" />
                    ) : (
                      <Send className="h-4 w-4" />
                    )}
                    <span>
                      {isSubmittingPublish
                        ? publishMode === 'scheduled'
                          ? 'Scheduling Post...'
                          : 'Publishing to Selected Platforms...'
                        : publishMode === 'scheduled'
                        ? 'Schedule Post for Publication'
                        : 'Publish Now to Selected Platforms'}
                    </span>
                  </span>
                  <span className="font-mono text-[11px] font-normal text-violet-100">
                    {selectedPlatforms.length > 0
                      ? selectedPlatforms
                          .map((p) => (p === 'instagram' ? 'IG' : 'FB'))
                          .join(' + ')
                      : 'Select Channel'}
                  </span>
                </button>
              ) : (
                <div className="rounded-xl border border-violet-500/40 bg-violet-500/10 p-4 space-y-3">
                  <div className="text-xs">
                    <p className="font-semibold text-zinc-900 dark:text-zinc-100">
                      {publishMode === 'scheduled'
                        ? `Confirm Scheduled Publication (${scheduledDate} ${scheduledTime} ${settings.timezone})?`
                        : 'Confirm Immediate Publication?'}
                    </p>
                    <p className="mt-1 text-zinc-600 dark:text-zinc-300">
                      Target platforms:{' '}
                      <span className="font-medium">
                        {selectedPlatforms
                          .map((p) =>
                            p === 'instagram'
                              ? 'Instagram Creator Account'
                              : 'Facebook Page'
                          )
                          .join(' + ')}
                      </span>
                      . Each platform will be processed and tracked independently.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleConfirmPublishSubmit()}
                      className="flex-1 rounded-lg bg-gradient-to-r from-violet-600 to-fuchsia-600 px-3 py-2 text-xs font-semibold text-white shadow-sm shadow-violet-600/25 hover:brightness-110 cursor-pointer"
                    >
                      {publishMode === 'scheduled'
                        ? 'Confirm Schedule'
                        : 'Confirm & Publish Now'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmingPublish(false)}
                      className="rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-3 gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleVerifyReadinessClick}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-2.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <CheckCircle2 className="h-3.5 w-3.5 text-violet-500" />
                  <span>Validate</span>
                </button>

                <button
                  type="button"
                  onClick={() => setIsPreviewOpen(true)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-2.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Eye className="h-3.5 w-3.5 text-violet-500" />
                  <span>Preview</span>
                </button>

                <button
                  type="button"
                  disabled={isSavingDraft}
                  onClick={() => void handleSaveDraftClick()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-2.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-60 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Save className="h-3.5 w-3.5 text-violet-500" />
                  <span>{activeDraftId ? 'Update' : 'Save Draft'}</span>
                </button>
              </div>
            </div>
          </section>
        </div>
      </div>

      {/* Media Library Picker Modal */}
      {isLibraryPickerOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-zinc-900 border border-zinc-800 rounded-2xl max-w-3xl w-full overflow-hidden shadow-2xl flex flex-col max-h-[85vh]">
            <div className="px-6 py-4 border-b border-zinc-800 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <FolderOpen className="w-5 h-5 text-violet-400" />
                <div>
                  <h3 className="text-base font-semibold text-zinc-100">
                    Select Media from Library
                  </h3>
                  <p className="text-xs text-zinc-400">
                    Reuse any uploaded video or image asset in this post
                  </p>
                </div>
              </div>
              <button
                onClick={() => setIsLibraryPickerOpen(false)}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 border-b border-zinc-800/80 bg-zinc-950/50 flex flex-wrap items-center justify-between gap-3">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={librarySearch}
                  onChange={(e) => setLibrarySearch(e.target.value)}
                  placeholder="Search media by filename..."
                  className="w-full pl-9 pr-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-violet-500"
                />
              </div>
              <div className="flex items-center gap-1">
                {(['all', 'video', 'image'] as const).map((k) => (
                  <button
                    key={k}
                    onClick={() => setLibraryKindFilter(k)}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium capitalize cursor-pointer ${
                      libraryKindFilter === k
                        ? 'bg-violet-600 text-white'
                        : 'bg-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {k}
                  </button>
                ))}
              </div>
            </div>

            <div className="p-5 overflow-y-auto flex-1">
              {filteredLibraryItems.length === 0 ? (
                <div className="text-center py-12">
                  <p className="text-sm font-medium text-zinc-300">
                    {mediaLibrary.length === 0
                      ? 'Your Media Library is empty'
                      : 'No matching media found'}
                  </p>
                  <p className="text-xs text-zinc-500 mt-1">
                    Upload a video or image directly in the editor or in the Media Library section.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5">
                  {filteredLibraryItems.map((item) => (
                    <div
                      key={item.id}
                      onClick={() => {
                        if (onSelectMediaFromLibrary) {
                          onSelectMediaFromLibrary(item);
                        } else {
                          onChangeMedia({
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
                        }
                        setIsLibraryPickerOpen(false);
                        setStatusFeedback(
                          `Attached "${item.originalFilename}" from Media Library.`
                        );
                      }}
                      className="group rounded-xl border border-zinc-800 bg-zinc-950/80 hover:border-violet-500/60 overflow-hidden cursor-pointer transition-all flex flex-col justify-between"
                    >
                      <div className="h-32 bg-black flex items-center justify-center relative overflow-hidden">
                        {item.storageUrl && item.mediaKind === 'image' ? (
                          <img
                            src={item.storageUrl}
                            alt={item.originalFilename}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <div className="flex flex-col items-center text-zinc-500">
                            {item.mediaKind === 'video' ? (
                              <Film className="w-7 h-7 text-violet-400" />
                            ) : (
                              <ImageIcon className="w-7 h-7 text-emerald-400" />
                            )}
                          </div>
                        )}
                        <span className="absolute top-2 left-2 px-2 py-0.5 rounded bg-black/75 text-[10px] font-mono uppercase text-zinc-200">
                          {item.mediaKind}
                        </span>
                      </div>
                      <div className="p-3">
                        <p className="text-xs font-medium text-zinc-100 truncate">
                          {item.originalFilename}
                        </p>
                        <div className="flex items-center justify-between mt-1 text-[11px] text-zinc-400 font-mono">
                          <span>{formatBytes(item.fileSizeBytes)}</span>
                          <span className="text-violet-400 font-sans font-medium">
                            Select →
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Insert Caption Template Modal */}
      {isTemplatePickerOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-zinc-900 border border-zinc-800 rounded-2xl max-w-2xl w-full overflow-hidden shadow-2xl flex flex-col max-h-[82vh]">
            <div className="px-6 py-4 border-b border-zinc-800 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <BookTemplate className="w-5 h-5 text-violet-400" />
                <div>
                  <h3 className="text-base font-semibold text-zinc-100">
                    Insert Caption Template
                  </h3>
                  <p className="text-xs text-zinc-400">
                    Choose a saved caption template to populate your post editor
                  </p>
                </div>
              </div>
              <button
                onClick={() => setIsTemplatePickerOpen(false)}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 border-b border-zinc-800/80 bg-zinc-950/50 flex items-center justify-between gap-3">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={templateSearch}
                  onChange={(e) => setTemplateSearch(e.target.value)}
                  placeholder="Search templates by title, category, or content..."
                  className="w-full pl-9 pr-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-violet-500"
                />
              </div>
              <button
                onClick={() => {
                  setIsTemplatePickerOpen(false);
                  onSelectSection('caption-templates');
                }}
                className="text-xs font-medium text-violet-400 hover:text-violet-300 whitespace-nowrap cursor-pointer"
              >
                Manage All Templates →
              </button>
            </div>

            <div className="p-5 overflow-y-auto flex-1 space-y-3">
              {filteredCaptionTemplates.length === 0 ? (
                <div className="text-center py-10">
                  <p className="text-sm font-medium text-zinc-300">
                    {captionTemplates.length === 0
                      ? 'No caption templates saved yet'
                      : 'No matching templates'}
                  </p>
                  <p className="text-xs text-zinc-500 mt-1">
                    Create reusable caption templates in the Caption Templates section or click &ldquo;Save as Template&rdquo; after writing a caption.
                  </p>
                </div>
              ) : (
                filteredCaptionTemplates.map((tpl) => (
                  <div
                    key={tpl.id}
                    className="p-4 rounded-xl border border-zinc-800 bg-zinc-950/70 hover:border-violet-500/40 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-colors"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded bg-zinc-800 text-[10px] font-medium text-zinc-300">
                          {tpl.category}
                        </span>
                        <h4 className="text-xs font-semibold text-zinc-100 truncate">
                          {tpl.title}
                        </h4>
                      </div>
                      <p className="text-xs text-zinc-400 mt-1.5 line-clamp-2 whitespace-pre-wrap">
                        {tpl.caption}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (onInsertCaptionTemplate) {
                          onInsertCaptionTemplate(tpl);
                        } else {
                          onChangeCaption(tpl.caption);
                          if (tpl.firstComment?.trim()) {
                            onChangeFirstComment(tpl.firstComment);
                          }
                        }
                        setIsTemplatePickerOpen(false);
                        setStatusFeedback(`Inserted template "${tpl.title}".`);
                      }}
                      className="px-3.5 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-medium shrink-0 cursor-pointer"
                    >
                      Insert Template
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Save Current Caption as Template Modal */}
      {isSaveTemplateModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-zinc-900 border border-zinc-800 rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-zinc-100">
                Save Current Caption as Template
              </h3>
              <button
                onClick={() => setIsSaveTemplateModalOpen(false)}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveCurrentCaptionAsTemplate} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1">
                  Template Title <span className="text-red-400">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={newTemplateTitle}
                  onChange={(e) => setNewTemplateTitle(e.target.value)}
                  placeholder="e.g., Launch Announcement Framework"
                  className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1">
                  Category
                </label>
                <input
                  type="text"
                  value={newTemplateCategory}
                  onChange={(e) => setNewTemplateCategory(e.target.value)}
                  placeholder="e.g., Product Launch"
                  className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
                />
              </div>
              <div className="p-3 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-400 line-clamp-3 whitespace-pre-wrap">
                {caption}
              </div>
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsSaveTemplateModalOpen(false)}
                  className="px-3.5 py-2 rounded-lg bg-zinc-800 text-zinc-300 text-xs font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingTemplate || !newTemplateTitle.trim()}
                  className="px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
                >
                  {isSavingTemplate ? 'Saving...' : 'Save Template'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Complete Post Preview Modal */}
      <PostPreviewModal
        isOpen={isPreviewOpen}
        onClose={() => setIsPreviewOpen(false)}
        title={title}
        internalNotes={internalNotes}
        caption={caption}
        firstComment={firstComment}
        platforms={selectedPlatforms}
        media={media}
        publishMode={publishMode}
        scheduledDate={scheduledDate}
        scheduledTime={scheduledTime}
        creatorHandle={settings.creatorHandle}
        workspaceName={settings.workspaceName}
      />
    </div>
  );
};
