/**
 * Unified Publisher content-inheritance model — framework-free, shared by the
 * Express backend and the React frontend (imported via relative path from
 * both sides, same pattern as shared/youtubeShorts.ts). No Node or DOM deps.
 *
 * PRODUCT RULES (locked):
 * - The master is only a starting template. Platform fields hold independent
 *   persisted values; editing any platform field NEVER touches the master or
 *   any other platform.
 * - Master edits NEVER propagate silently. Sync happens only through explicit
 *   "Copy from master" / "Reset to master" actions.
 * - Every platform field tracks overridden vs inherited-from-master, so the UI
 *   can badge "From master" vs "Custom" without guessing.
 * - YouTube metadata (title/description/tags/...) can never leak into Meta
 *   captions: derivation flows master -> platform only, through explicit calls.
 *
 * All helpers are immutable: they return new objects and never mutate inputs.
 */

export type UnifiedPlatform = 'instagram' | 'facebook' | 'youtube';

export type MetaContentField = 'caption' | 'firstComment';

export type YoutubeContentField =
  | 'title'
  | 'description'
  | 'tags'
  | 'categoryId'
  | 'privacyStatus'
  | 'firstComment';

export type UnifiedContentField = MetaContentField | YoutubeContentField;

/** Master starting template. Never written by platform edits. */
export interface UnifiedMasterContent {
  title: string;
  description: string;
  /** Raw hashtag block, e.g. "#shorts #filmmaking". */
  hashtags: string;
  firstComment: string;
}

/** Instagram / Facebook share one editor shape with independent values. */
export interface MetaPlatformContent {
  caption: string;
  firstComment: string;
  overriddenFields: MetaContentField[];
}

/** Dedicated YouTube metadata editor. Tags are separate from hashtags. */
export interface YoutubePlatformContent {
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
  privacyStatus: 'public' | 'unlisted' | 'private';
  firstComment: string;
  overriddenFields: YoutubeContentField[];
}

export interface UnifiedGroupContent {
  master: UnifiedMasterContent;
  instagram: MetaPlatformContent;
  facebook: MetaPlatformContent;
  youtube: YoutubePlatformContent;
}

/**
 * Starting-template defaults. These mirror the existing YouTube integration
 * defaults (category '22', privacy 'unlisted' — see youtubeUploadService /
 * youtubeRouter) so a fresh group matches current single-platform behavior.
 */
export const UNIFIED_DEFAULT_YOUTUBE_CATEGORY_ID = '22';
export const UNIFIED_DEFAULT_YOUTUBE_PRIVACY: YoutubePlatformContent['privacyStatus'] =
  'unlisted';

export function emptyMasterContent(): UnifiedMasterContent {
  return { title: '', description: '', hashtags: '', firstComment: '' };
}

/** Meta starting caption: description + hashtag block (documented join). */
export function deriveMetaCaption(master: UnifiedMasterContent): string {
  const desc = master.description.trim();
  const tags = master.hashtags.trim();
  if (desc && tags) return `${desc}\n\n${tags}`;
  return desc || tags;
}

/** YouTube starting description uses the same documented join as Meta. */
export function deriveYoutubeDescription(master: UnifiedMasterContent): string {
  return deriveMetaCaption(master);
}

/** Starting YouTube tags parsed from the master hashtag block. */
export function deriveYoutubeTags(master: UnifiedMasterContent): string[] {
  return master.hashtags
    .split(/[\s,]+/)
    .map((t) => t.replace(/^#+/, '').trim())
    .filter(Boolean)
    .slice(0, 30);
}

function cloneMaster(master: UnifiedMasterContent): UnifiedMasterContent {
  return {
    title: master.title,
    description: master.description,
    hashtags: master.hashtags,
    firstComment: master.firstComment,
  };
}

/**
 * Build a fresh group: every platform gets its own independent object
 * initialized from the master, all fields marked inherited (not overridden).
 */
export function createUnifiedContent(master: UnifiedMasterContent): UnifiedGroupContent {
  const caption = deriveMetaCaption(master);
  return {
    master: cloneMaster(master),
    instagram: {
      caption,
      firstComment: master.firstComment,
      overriddenFields: [],
    },
    facebook: {
      caption,
      firstComment: master.firstComment,
      overriddenFields: [],
    },
    youtube: {
      title: master.title,
      description: deriveYoutubeDescription(master),
      tags: deriveYoutubeTags(master),
      categoryId: UNIFIED_DEFAULT_YOUTUBE_CATEGORY_ID,
      privacyStatus: UNIFIED_DEFAULT_YOUTUBE_PRIVACY,
      firstComment: master.firstComment,
      overriddenFields: [],
    },
  };
}

function cloneGroup(content: UnifiedGroupContent): UnifiedGroupContent {
  return {
    master: cloneMaster(content.master),
    instagram: {
      caption: content.instagram.caption,
      firstComment: content.instagram.firstComment,
      overriddenFields: [...content.instagram.overriddenFields],
    },
    facebook: {
      caption: content.facebook.caption,
      firstComment: content.facebook.firstComment,
      overriddenFields: [...content.facebook.overriddenFields],
    },
    youtube: {
      title: content.youtube.title,
      description: content.youtube.description,
      tags: [...content.youtube.tags],
      categoryId: content.youtube.categoryId,
      privacyStatus: content.youtube.privacyStatus,
      firstComment: content.youtube.firstComment,
      overriddenFields: [...content.youtube.overriddenFields],
    },
  };
}

function markOverridden<T extends string>(flags: T[], field: T): T[] {
  return flags.includes(field) ? flags : [...flags, field];
}

function clearOverridden<T extends string>(flags: T[], field: T): T[] {
  return flags.filter((f) => f !== field);
}

export function isFieldOverridden(
  content: UnifiedGroupContent,
  platform: UnifiedPlatform,
  field: UnifiedContentField
): boolean {
  return (content[platform].overriddenFields as string[]).includes(field);
}

/**
 * Edit ONE platform field. Only that platform changes; the field is marked
 * overridden. Master and sibling platforms are byte-identical afterwards.
 */
export function editPlatformField(
  content: UnifiedGroupContent,
  platform: 'instagram' | 'facebook',
  field: MetaContentField,
  value: string
): UnifiedGroupContent;
export function editPlatformField(
  content: UnifiedGroupContent,
  platform: 'youtube',
  field: 'tags',
  value: string[]
): UnifiedGroupContent;
export function editPlatformField(
  content: UnifiedGroupContent,
  platform: 'youtube',
  field: Exclude<YoutubeContentField, 'tags'>,
  value: string
): UnifiedGroupContent;
export function editPlatformField(
  content: UnifiedGroupContent,
  platform: UnifiedPlatform,
  field: UnifiedContentField,
  value: string | string[]
): UnifiedGroupContent {
  const next = cloneGroup(content);
  if (platform === 'youtube') {
    if (!YOUTUBE_FIELDS.includes(field as YoutubeContentField)) {
      throw new Error(`Unsupported field for youtube: ${String(field)}`);
    }
    const yt = next.youtube;
    if (field === 'tags') {
      yt.tags = [...(value as string[])];
    } else if (field === 'privacyStatus') {
      if (value !== 'public' && value !== 'unlisted' && value !== 'private') {
        throw new Error(`Invalid YouTube privacyStatus: ${String(value)}`);
      }
      yt.privacyStatus = value;
    } else {
      (yt as unknown as Record<string, string>)[field] = value as string;
    }
    yt.overriddenFields = markOverridden(yt.overriddenFields, field as YoutubeContentField);
    return next;
  }
  if (!META_FIELDS.includes(field as MetaContentField)) {
    throw new Error(`Unsupported field for ${platform}: ${String(field)}`);
  }
  const meta = next[platform];
  meta[field as MetaContentField] = value as string;
  meta.overriddenFields = markOverridden(meta.overriddenFields, field as MetaContentField);
  return next;
}

/**
 * Edit ONE master field. Platform fields are NEVER touched (no silent
 * overwrite); previously derived values stay as-is until the user explicitly
 * copies from master again.
 */
export function editMasterField<K extends keyof UnifiedMasterContent>(
  content: UnifiedGroupContent,
  field: K,
  value: UnifiedMasterContent[K]
): UnifiedGroupContent {
  const next = cloneGroup(content);
  next.master[field] = value;
  return next;
}

const META_FIELDS: MetaContentField[] = ['caption', 'firstComment'];
const YOUTUBE_FIELDS: YoutubeContentField[] = [
  'title',
  'description',
  'tags',
  'categoryId',
  'privacyStatus',
  'firstComment',
];

function deriveField(
  master: UnifiedMasterContent,
  platform: UnifiedPlatform,
  field: UnifiedContentField
): string | string[] {
  if (platform === 'youtube') {
    switch (field) {
      case 'title':
        return master.title;
      case 'description':
        return deriveYoutubeDescription(master);
      case 'tags':
        return deriveYoutubeTags(master);
      case 'categoryId':
        return UNIFIED_DEFAULT_YOUTUBE_CATEGORY_ID;
      case 'privacyStatus':
        return UNIFIED_DEFAULT_YOUTUBE_PRIVACY;
      case 'firstComment':
        return master.firstComment;
      default:
        throw new Error(`Unsupported field for youtube: ${String(field)}`);
    }
  }
  switch (field) {
    case 'caption':
      return deriveMetaCaption(master);
    case 'firstComment':
      return deriveMetaComment(master);
    default:
      throw new Error(`Unsupported field for ${platform}: ${String(field)}`);
  }
}

function deriveMetaComment(master: UnifiedMasterContent): string {
  return master.firstComment;
}

/**
 * Explicit "Copy from master": re-derive the given fields (default: all of
 * the platform's fields) and mark them inherited again. Nothing else changes.
 */
export function copyMasterToPlatform(
  content: UnifiedGroupContent,
  platform: 'instagram' | 'facebook',
  fields?: MetaContentField[]
): UnifiedGroupContent;
export function copyMasterToPlatform(
  content: UnifiedGroupContent,
  platform: 'youtube',
  fields?: YoutubeContentField[]
): UnifiedGroupContent;
export function copyMasterToPlatform(
  content: UnifiedGroupContent,
  platform: UnifiedPlatform,
  fields?: UnifiedContentField[]
): UnifiedGroupContent {
  const next = cloneGroup(content);
  const targets: UnifiedContentField[] =
    fields || (platform === 'youtube' ? [...YOUTUBE_FIELDS] : [...META_FIELDS]);
  for (const field of targets) {
    const derived = deriveField(next.master, platform, field);
    if (platform === 'youtube') {
      const yt = next.youtube;
      if (field === 'tags') yt.tags = [...(derived as string[])];
      else if (field === 'privacyStatus')
        yt.privacyStatus = derived as YoutubePlatformContent['privacyStatus'];
      else (yt as unknown as Record<string, string>)[field] = derived as string;
      yt.overriddenFields = clearOverridden(yt.overriddenFields, field as YoutubeContentField);
    } else {
      const meta = next[platform];
      meta[field as MetaContentField] = derived as string;
      meta.overriddenFields = clearOverridden(meta.overriddenFields, field as MetaContentField);
    }
  }
  return next;
}

/** Explicit "Reset to master": copy every field of one platform from master. */
export function resetPlatformToMaster(
  content: UnifiedGroupContent,
  platform: UnifiedPlatform
): UnifiedGroupContent {
  if (platform === 'youtube') return copyMasterToPlatform(content, platform);
  return copyMasterToPlatform(content, platform);
}
