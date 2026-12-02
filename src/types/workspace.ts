export type NavSection =
  | 'dashboard'
  | 'create-post'
  | 'content-calendar'
  | 'media-library'
  | 'caption-templates'
  | 'upload-history'
  | 'connected-platforms'
  | 'settings';

export type PlatformId = 'instagram' | 'facebook';

export type ThemeMode = 'dark' | 'light' | 'system';

export type MediaKind = 'video' | 'image';

export type UploadStatusType =
  | 'draft'
  | 'scheduled'
  | 'processing'
  | 'published'
  | 'failed';

export type PublishingJobStatus =
  | 'draft'
  | 'pending'
  | 'scheduled'
  | 'processing'
  | 'published'
  | 'failed'
  | 'cancelled';

export type StorageProviderType = 'cloudinary' | 'local_dev_fallback';

export type SocialAccountStatus =
  | 'connected'
  | 'pending_page_selection'
  | 'expired'
  | 'disconnected'
  | 'error';

export type AutosaveStatus =
  | 'idle'
  | 'unsaved'
  | 'saving'
  | 'saved'
  | 'failed';

export interface MediaFileMetadata {
  file?: File;
  mediaStorageId?: string | null;
  kind: MediaKind;
  name: string;
  sizeBytes: number;
  type: string;
  previewUrl: string;
  storageUrl?: string;
  publicId?: string;
  provider?: StorageProviderType;
  isPermanentCloud?: boolean;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  isSampleClip?: boolean;
}

export type VideoFileMetadata = MediaFileMetadata;

export interface MediaLibraryItemDTO {
  id: string;
  workspaceId: string;
  provider: StorageProviderType;
  publicId: string;
  storageUrl: string;
  originalFilename: string;
  mimeType: string;
  mediaKind: MediaKind;
  fileSizeBytes: number;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  isPermanentCloud: boolean;
  createdAt: string;
  inUseByActiveJobs: boolean;
  activeJobCount: number;
  linkedDraftCount: number;
  linkedDraftIds: string[];
}

export type TemplatePlatformScope = 'both' | 'instagram' | 'facebook';

export interface CaptionTemplateDTO {
  id: string;
  workspaceId: string;
  title: string;
  category: string;
  caption: string;
  firstComment: string;
  platformScope: TemplatePlatformScope;
  instagramCaptionOverride: string;
  facebookCaptionOverride: string;
  createdAt: string;
  updatedAt: string;
}

export type NotificationCategory =
  | 'publishing_success'
  | 'publishing_failure'
  | 'scheduled_processing'
  | 'media_upload'
  | 'account_connection';

export type NotificationSeverity = 'success' | 'warning' | 'error' | 'info';

export interface WorkspaceNotificationDTO {
  id: string;
  workspaceId: string;
  category: NotificationCategory;
  severity: NotificationSeverity;
  title: string;
  message: string;
  relatedDraftId: string | null;
  relatedJobId: string | null;
  relatedMediaId: string | null;
  platform: PlatformId | null;
  isRead: boolean;
  createdAt: string;
}

export interface PublishingJobDTO {
  id: string;
  workspaceId: string;
  draftId: string | null;
  platform: PlatformId;
  status: PublishingJobStatus;
  publishMode: 'immediate' | 'scheduled';
  scheduledFor: string | null;
  timezone: string;
  title: string;
  caption: string;
  firstComment: string;
  mediaKind: MediaKind;
  mediaName: string;
  mediaMimeType: string;
  mediaSizeBytes: number;
  mediaStorageUrl: string;
  mediaProvider: StorageProviderType;
  isPermanentCloud: boolean;
  attemptCount: number;
  maxAttempts: number;
  nextRetryAt: string | null;
  externalContainerId: string | null;
  containerStatusCode: string | null;
  externalPostId: string | null;
  publishedUrl: string | null;
  firstCommentId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  retryEligible: boolean;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DraftPost {
  id: string;
  title: string;
  internalNotes: string;
  caption: string;
  firstComment: string;
  platforms: PlatformId[];
  publishMode: 'immediate' | 'scheduled';
  scheduledDate: string;
  scheduledTime: string;
  mediaMeta: {
    mediaStorageId?: string | null;
    kind: MediaKind;
    name: string;
    sizeBytes: number;
    type: string;
    storageUrl?: string;
    publicId?: string;
    provider?: StorageProviderType;
    isPermanentCloud?: boolean;
    durationSeconds: number | null;
    width: number | null;
    height: number | null;
    previewDataUrl?: string;
  } | null;
  videoMeta?: {
    name: string;
    sizeBytes: number;
    type: string;
    durationSeconds: number | null;
    width: number | null;
    height: number | null;
  } | null;
  platformJobs?: PublishingJobDTO[];
  createdAt?: string;
  updatedAt: string;
  updatedAtIso?: string;
  status: UploadStatusType;
}

export interface ConnectedSocialAccountDTO {
  id: string;
  platform: PlatformId;
  status: SocialAccountStatus;
  platformAccountId: string | null;
  accountName: string | null;
  accountHandle: string | null;
  accountType: string | null;
  selectedFacebookPageId: string | null;
  selectedFacebookPageName: string | null;
  availablePages: Array<{
    id: string;
    name: string;
    category?: string;
    hasInstagramCreator?: boolean;
  }>;
  grantedScopes: string[];
  tokenExpiresAt: string | null;
  tokenType?: string | null;
  tokenIssuedAt?: string | null;
  dataAccessExpiresAt?: string | null;
  metaAppId?: string | null;
  lastValidatedAt?: string | null;
  lastRefreshAttemptAt?: string | null;
  lastRefreshResult?: string | null;
  connectedAt: string | null;
  disconnectedAt: string | null;
  lastErrorMessage: string | null;
  updatedAt: string;
}

export interface MetaPlatformDiagnostics {
  platform: PlatformId;
  status: string;
  tokenType: string | null;
  tokenExpiresAt: string | null;
  tokenDaysRemaining: number | null;
  tokenHasNoExpiry: boolean;
  dataAccessExpiresAt: string | null;
  dataAccessDaysRemaining: number | null;
  grantedScopes: string[];
  requiredScopes: string[];
  missingScopes: string[];
  metaAppIdMatch: 'match' | 'mismatch' | 'unknown';
  pageTokenPresent: boolean;
  userTokenPresent: boolean;
  instagramAssetPresent: boolean;
  redirectUriIsHttps: boolean;
  lastValidatedAt: string | null;
  lastRefreshAttemptAt: string | null;
  lastRefreshResult: string | null;
  action: 'none' | 'refresh_recommended' | 'reconnect_required';
  actionReason: string;
}

export interface StorageStatusInfo {
  activeProvider: StorageProviderType;
  cloudinaryConfigured: boolean;
  isPermanentCloudStorage: boolean;
}

export interface MetaOAuthConfigInfo {
  isConfigured: boolean;
  graphApiVersion: string;
  redirectUri: string;
  facebookScopes: string[];
  instagramScopes: string[];
  hasFacebookConfigId?: boolean;
  hasInstagramConfigId?: boolean;
  redirectUriIsHttps?: boolean;
  facebookAuthMode?: 'facebook_login_for_business' | 'classic_facebook_login';
  instagramAuthMode?: 'facebook_login_for_business' | 'classic_facebook_login';
}

export interface StudioUserDTO {
  id: string;
  email: string;
  displayName: string;
}

export interface ActivityItem {
  id: string;
  title: string;
  detail: string;
  timestamp: string;
  type: string;
}

export interface WorkspaceSettings {
  theme: ThemeMode;
  compactLayout: boolean;
  reducedMotion: boolean;
  workspaceName: string;
  workspaceSubtitle: string;
  creatorHandle: string;
  timezone: string;
  defaultPlatforms: PlatformId[];
  confirmBeforeReset: boolean;
  showHashtagCounter: boolean;
  enforceStrictVideoCheck: boolean;
  enableFirstCommentByDefault: boolean;
}
