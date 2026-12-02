import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { getConfig, redactSensitiveText } from '../config/env.ts';
import {
  dbRepository,
  type MediaKind,
  type MediaStorageRecord,
} from '../db/repository.ts';
import { generateSecureRandomToken } from './cryptoService.ts';

const ALLOWED_VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.m4v']);
const ALLOWED_IMAGE_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
]);

const ALLOWED_VIDEO_MIMES = new Set([
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-m4v',
]);

const ALLOWED_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
]);

const MAX_VIDEO_SIZE_BYTES = 1024 * 1024 * 1024; // 1 GB
const MAX_IMAGE_SIZE_BYTES = 30 * 1024 * 1024; // 30 MB
const CLOUDINARY_TIMEOUT_MS = 120000;

function sanitizeWorkspaceFolderSegment(workspaceId: string): string {
  return workspaceId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'default';
}

export interface SignedCloudinaryUploadPayload {
  cloudName: string;
  apiKey: string;
  timestamp: number;
  folder: string;
  publicId: string;
  resourceType: 'image' | 'video';
  signature: string;
  uploadUrl: string;
}

export interface RegisterCloudinaryMediaPayload extends MediaValidationInput {
  workspaceId: string;
  publicId: string;
  storageUrl: string;
  durationSeconds?: number | null;
  width?: number | null;
  height?: number | null;
}

export interface MediaValidationInput {
  originalFilename: string;
  mimeType: string;
  fileSizeBytes: number;
}

export interface MediaValidationResult {
  valid: boolean;
  mediaKind?: MediaKind;
  normalizedExtension?: string;
  error?: string;
}

export interface UploadMediaPayload extends MediaValidationInput {
  workspaceId: string;
  base64Data?: string;
  durationSeconds?: number | null;
  width?: number | null;
  height?: number | null;
}

export interface StorageProvider {
  readonly name: 'cloudinary' | 'local_dev_fallback';
  readonly isPermanentCloud: boolean;
  upload(params: {
    publicId: string;
    workspaceId?: string;
    mediaKind: MediaKind;
    mimeType: string;
    extension: string;
    buffer: Buffer;
  }): Promise<{
    storageUrl: string;
    publicId: string;
    width?: number | null;
    height?: number | null;
    durationSeconds?: number | null;
  }>;
  delete(params: { publicId: string; mediaKind: MediaKind }): Promise<void>;
}

const LOCAL_UPLOAD_DIR = path.resolve(process.cwd(), 'uploads_dev');

/**
 * Normalizes a browser-reported MIME type for allowlist comparison.
 * Strips parameters such as `;codecs=vp9` (MediaRecorder WebM) and trims whitespace.
 */
export function normalizeMimeType(rawMime: string): string {
  return (rawMime || '').split(';')[0].trim().toLowerCase();
}

/**
 * Validates file extension, MIME type, and file size on the server.
 */
export function validateMediaOnServer(
  input: MediaValidationInput
): MediaValidationResult {
  const filename = (input.originalFilename || '').trim();
  if (!filename) {
    return { valid: false, error: 'Filename is required for media upload.' };
  }

  const ext = path.extname(filename).toLowerCase();
  const mime = normalizeMimeType(input.mimeType || '');

  const isVideoExt = ALLOWED_VIDEO_EXTENSIONS.has(ext);
  const isImageExt = ALLOWED_IMAGE_EXTENSIONS.has(ext);
  const isVideoMime = ALLOWED_VIDEO_MIMES.has(mime);
  const isImageMime = ALLOWED_IMAGE_MIMES.has(mime);

  if (!isVideoExt && !isImageExt) {
    return {
      valid: false,
      error: `Unsupported file extension "${ext || 'none'}". Allowed: MP4, MOV, WebM, JPG, PNG, WEBP, GIF.`,
    };
  }

  // Browsers inconsistently report MIME types (e.g. empty string for some
  // .mov/.webm files, or `video/webm;codecs=vp9` from MediaRecorder).
  // When the MIME is empty, the allowlisted extension is authoritative and
  // Cloudinary validates the actual content on upload. When a MIME is
  // present, it must match the extension family.
  if (isVideoExt && mime !== '' && !isVideoMime) {
    return {
      valid: false,
      error: `Invalid MIME type "${mime}" for video extension "${ext}".`,
    };
  }

  if (isImageExt && mime !== '' && !isImageMime) {
    return {
      valid: false,
      error: `Invalid MIME type "${mime}" for image extension "${ext}".`,
    };
  }

  const size = Number(input.fileSizeBytes);
  if (!Number.isFinite(size) || size <= 0) {
    return {
      valid: false,
      error: 'Uploaded media file cannot be empty (0 bytes).',
    };
  }

  const mediaKind: MediaKind = isVideoExt ? 'video' : 'image';
  if (mediaKind === 'video' && size > MAX_VIDEO_SIZE_BYTES) {
    return {
      valid: false,
      error: 'Video file exceeds the 1 GB maximum server upload limit.',
    };
  }

  if (mediaKind === 'image' && size > MAX_IMAGE_SIZE_BYTES) {
    return {
      valid: false,
      error: 'Image file exceeds the 30 MB maximum server upload limit.',
    };
  }

  return {
    valid: true,
    mediaKind,
    normalizedExtension: ext,
  };
}

/**
 * Generates a signed SHA-1 signature for Cloudinary signed upload / destroy requests.
 */
export function generateCloudinarySignature(
  paramsToSign: Record<string, string | number>,
  apiSecret: string
): string {
  const sortedEntries = Object.keys(paramsToSign)
    .sort()
    .map((k) => `${k}=${paramsToSign[k]}`)
    .join('&');
  return crypto
    .createHash('sha1')
    .update(`${sortedEntries}${apiSecret}`)
    .digest('hex');
}

class CloudinaryStorageProvider implements StorageProvider {
  readonly name = 'cloudinary' as const;
  readonly isPermanentCloud = true;

  async upload(params: {
    publicId: string;
    workspaceId?: string;
    mediaKind: MediaKind;
    mimeType: string;
    extension: string;
    buffer: Buffer;
  }) {
    const { cloudinary } = getConfig();
    if (!cloudinary.isConfigured) {
      throw new Error('Cloudinary storage credentials are not configured.');
    }

    const timestamp = Math.floor(Date.now() / 1000);
    const folder = params.workspaceId
      ? `cm_studio_media/${sanitizeWorkspaceFolderSegment(params.workspaceId)}`
      : 'cm_studio_media';
    const signParams = {
      folder,
      public_id: params.publicId,
      timestamp,
    };
    const signature = generateCloudinarySignature(
      signParams,
      cloudinary.apiSecret
    );

    const resourceType = params.mediaKind === 'video' ? 'video' : 'image';
    const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(
      cloudinary.cloudName
    )}/${resourceType}/upload`;

    const dataUri = `data:${params.mimeType};base64,${params.buffer.toString(
      'base64'
    )}`;

    const body = new URLSearchParams({
      file: dataUri,
      api_key: cloudinary.apiKey,
      timestamp: String(timestamp),
      folder,
      public_id: params.publicId,
      signature,
    });

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
      signal: AbortSignal.timeout(CLOUDINARY_TIMEOUT_MS),
    });

    if (!response.ok) {
      const errText = await response.text();
      console.error(
        'Cloudinary upload failed:',
        redactSensitiveText(errText.slice(0, 300))
      );
      throw new Error(
        `Cloudinary upload failed with HTTP status ${response.status}.`
      );
    }

    const data = (await response.json()) as {
      secure_url: string;
      public_id: string;
      width?: number;
      height?: number;
      duration?: number;
    };

    return {
      storageUrl: data.secure_url,
      publicId: data.public_id,
      width: data.width ?? null,
      height: data.height ?? null,
      durationSeconds: data.duration ?? null,
    };
  }

  async delete(params: { publicId: string; mediaKind: MediaKind }) {
    const { cloudinary } = getConfig();
    if (!cloudinary.isConfigured) return;

    const timestamp = Math.floor(Date.now() / 1000);
    const signature = generateCloudinarySignature(
      {
        public_id: params.publicId,
        timestamp,
      },
      cloudinary.apiSecret
    );

    const resourceType = params.mediaKind === 'video' ? 'video' : 'image';
    const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(
      cloudinary.cloudName
    )}/${resourceType}/destroy`;

    const body = new URLSearchParams({
      public_id: params.publicId,
      api_key: cloudinary.apiKey,
      timestamp: String(timestamp),
      signature,
    });

    await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
      signal: AbortSignal.timeout(CLOUDINARY_TIMEOUT_MS),
    });
  }
}

class LocalDevFallbackStorageProvider implements StorageProvider {
  readonly name = 'local_dev_fallback' as const;
  readonly isPermanentCloud = false;

  async upload(params: {
    publicId: string;
    mediaKind: MediaKind;
    mimeType: string;
    extension: string;
    buffer: Buffer;
  }) {
    if (!fs.existsSync(LOCAL_UPLOAD_DIR)) {
      fs.mkdirSync(LOCAL_UPLOAD_DIR, { recursive: true });
    }
    const safeFile = `${params.publicId}${params.extension}`;
    const fullPath = path.join(LOCAL_UPLOAD_DIR, safeFile);

    try {
      fs.writeFileSync(fullPath, params.buffer);
    } catch (err) {
      // Cleanup partial file if write failed
      if (fs.existsSync(fullPath)) {
        try {
          fs.unlinkSync(fullPath);
        } catch {
          // ignore
        }
      }
      throw new Error('Failed to write file to local development storage.', {
        cause: err,
      });
    }

    return {
      storageUrl: `/api/media/raw/${encodeURIComponent(safeFile)}`,
      publicId: safeFile,
    };
  }

  async delete(params: { publicId: string }) {
    const safeName = path.basename(params.publicId);
    const fullPath = path.join(LOCAL_UPLOAD_DIR, safeName);
    if (fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }
  }
}

export function getActiveStorageProvider(): StorageProvider {
  const { cloudinary } = getConfig();
  if (cloudinary.isConfigured) {
    return new CloudinaryStorageProvider();
  }
  return new LocalDevFallbackStorageProvider();
}

export class MediaDeletionLockedError extends Error {
  readonly errorCode = 'MEDIA_IN_ACTIVE_PUBLISHING_JOB';
  readonly activeJobIds: string[];
  constructor(message: string, activeJobIds: string[]) {
    super(message);
    this.name = 'MediaDeletionLockedError';
    this.activeJobIds = activeJobIds;
  }
}

export const storageService = {
  getStorageStatus() {
    const { cloudinary } = getConfig();
    return {
      activeProvider: cloudinary.isConfigured
        ? ('cloudinary' as const)
        : ('local_dev_fallback' as const),
      cloudinaryConfigured: cloudinary.isConfigured,
      isPermanentCloudStorage: cloudinary.isConfigured,
    };
  },

  createCloudinaryUploadSignature(params: {
    workspaceId: string;
    originalFilename: string;
    mimeType: string;
    fileSizeBytes: number;
  }): SignedCloudinaryUploadPayload {
    const config = getConfig();
    if (!config.cloudinary.isConfigured) {
      throw new Error(
        'Cloudinary storage is not configured on the server. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET.'
      );
    }

    const validation = validateMediaOnServer({
      originalFilename: params.originalFilename,
      mimeType: params.mimeType,
      fileSizeBytes: params.fileSizeBytes,
    });
    if (!validation.valid || !validation.mediaKind) {
      throw new Error(validation.error || 'Invalid media file.');
    }

    const timestamp = Math.floor(Date.now() / 1000);
    const folder = `cm_studio_media/${sanitizeWorkspaceFolderSegment(
      params.workspaceId
    )}`;
    const uniqueToken = generateSecureRandomToken(8);
    const publicId = `cm_${Date.now()}_${uniqueToken}`;
    const resourceType = validation.mediaKind === 'video' ? 'video' : 'image';

    const signature = generateCloudinarySignature(
      {
        folder,
        public_id: publicId,
        timestamp,
      },
      config.cloudinary.apiSecret
    );

    return {
      cloudName: config.cloudinary.cloudName,
      apiKey: config.cloudinary.apiKey,
      timestamp,
      folder,
      publicId,
      resourceType,
      signature,
      uploadUrl: `https://api.cloudinary.com/v1_1/${encodeURIComponent(
        config.cloudinary.cloudName
      )}/${resourceType}/upload`,
    };
  },

  async registerCloudinaryUploadedMedia(
    payload: RegisterCloudinaryMediaPayload
  ): Promise<MediaStorageRecord> {
    const config = getConfig();
    if (!config.cloudinary.isConfigured) {
      throw new Error('Cloudinary storage is not configured on the server.');
    }

    const validation = validateMediaOnServer({
      originalFilename: payload.originalFilename,
      mimeType: payload.mimeType,
      fileSizeBytes: payload.fileSizeBytes,
    });
    if (!validation.valid || !validation.mediaKind) {
      throw new Error(validation.error || 'Invalid media file.');
    }

    const expectedPrefix = `cm_studio_media/${sanitizeWorkspaceFolderSegment(
      payload.workspaceId
    )}/`;
    const cleanPublicId = String(payload.publicId || '').trim();
    if (!cleanPublicId.startsWith(expectedPrefix)) {
      throw new Error(
        'Cloudinary public_id does not belong to the authenticated workspace folder.'
      );
    }

    const cleanUrl = String(payload.storageUrl || '').trim();
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(cleanUrl);
    } catch {
      throw new Error('Invalid Cloudinary storage URL.');
    }

    const expectedPathPrefix = `/${config.cloudinary.cloudName}/`;
    if (
      parsedUrl.protocol !== 'https:' ||
      parsedUrl.hostname !== 'res.cloudinary.com' ||
      !parsedUrl.pathname.startsWith(expectedPathPrefix)
    ) {
      throw new Error(
        'Uploaded media URL must be an HTTPS Cloudinary asset hosted under the configured cloud name.'
      );
    }

    const recordId = `med_${Date.now()}_${generateSecureRandomToken(4)}`;
    return dbRepository.createMediaStorageRecord({
      id: recordId,
      workspaceId: payload.workspaceId,
      provider: 'cloudinary',
      publicId: cleanPublicId,
      storageUrl: parsedUrl.toString(),
      originalFilename: payload.originalFilename,
      mimeType: payload.mimeType,
      mediaKind: validation.mediaKind,
      fileSizeBytes: payload.fileSizeBytes,
      durationSeconds: payload.durationSeconds ?? null,
      width: payload.width ?? null,
      height: payload.height ?? null,
      isPermanentCloud: true,
    });
  },

  async uploadMedia(payload: UploadMediaPayload): Promise<MediaStorageRecord> {
    const validation = validateMediaOnServer({
      originalFilename: payload.originalFilename,
      mimeType: payload.mimeType,
      fileSizeBytes: payload.fileSizeBytes,
    });

    if (!validation.valid || !validation.mediaKind) {
      throw new Error(validation.error || 'Invalid media file.');
    }

    const config = getConfig();
    const provider = getActiveStorageProvider();

    if (
      !provider.isPermanentCloud &&
      config.isProduction &&
      !config.allowLocalMediaFallbackInProd
    ) {
      throw new Error(
        'Cloudinary cloud storage is required in production. Configure CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET.'
      );
    }

    const uniqueToken = generateSecureRandomToken(8);
    const publicId = `cm_${Date.now()}_${uniqueToken}`;

    let buffer: Buffer;
    if (payload.base64Data) {
      const cleaned = payload.base64Data.replace(/^data:[^;]+;base64,/, '');
      buffer = Buffer.from(cleaned, 'base64');
    } else if (provider.isPermanentCloud || config.isProduction) {
      throw new Error(
        'Binary file content is required for cloud media uploads. Use signed direct Cloudinary upload (/api/media/cloudinary-signature) for large files.'
      );
    } else {
      // Development-only metadata stub for large local preview files without Cloudinary
      buffer = Buffer.from(`CM_STUDIO_MEDIA_HEADER:${payload.originalFilename}`);
    }

    const uploaded = await provider.upload({
      publicId,
      workspaceId: payload.workspaceId,
      mediaKind: validation.mediaKind,
      mimeType: payload.mimeType,
      extension: validation.normalizedExtension || '.bin',
      buffer,
    });

    const recordId = `med_${Date.now()}_${uniqueToken.slice(0, 8)}`;
    const record = await dbRepository.createMediaStorageRecord({
      id: recordId,
      workspaceId: payload.workspaceId,
      provider: provider.name,
      publicId: uploaded.publicId,
      storageUrl: uploaded.storageUrl,
      originalFilename: payload.originalFilename,
      mimeType: payload.mimeType,
      mediaKind: validation.mediaKind,
      fileSizeBytes: payload.fileSizeBytes,
      durationSeconds:
        uploaded.durationSeconds ?? payload.durationSeconds ?? null,
      width: uploaded.width ?? payload.width ?? null,
      height: uploaded.height ?? payload.height ?? null,
      isPermanentCloud: provider.isPermanentCloud,
    });

    return record;
  },

  async deleteMedia(
    mediaId: string,
    workspaceId: string
  ): Promise<MediaStorageRecord | null> {
    const existing = await dbRepository.getMediaStorageRecordById(
      mediaId,
      workspaceId
    );
    if (!existing) return null;

    // Prevent deletion of media currently used by active publishing jobs
    const activeJobs = await dbRepository.findActiveJobsUsingMedia(
      mediaId,
      workspaceId
    );
    if (activeJobs.length > 0) {
      const platforms = Array.from(
        new Set(
          activeJobs.map((j) =>
            j.platform === 'instagram' ? 'Instagram' : 'Facebook'
          )
        )
      ).join(' & ');
      throw new MediaDeletionLockedError(
        `Cannot delete "${existing.originalFilename}" because it is currently used by ${
          activeJobs.length
        } active or scheduled publishing job${
          activeJobs.length === 1 ? '' : 's'
        } (${platforms}). Cancel the scheduled job or wait for publishing to complete first.`,
        activeJobs.map((j) => j.id)
      );
    }

    const provider =
      existing.provider === 'cloudinary'
        ? new CloudinaryStorageProvider()
        : new LocalDevFallbackStorageProvider();

    try {
      await provider.delete({
        publicId: existing.publicId,
        mediaKind: existing.mediaKind,
      });
    } catch (err) {
      console.error('Error cleaning up storage file:', err);
    }

    return dbRepository.deleteMediaStorageRecord(mediaId, workspaceId);
  },

  resolveLocalFallbackFilePath(safeFilename: string): string | null {
    const clean = path.basename(safeFilename);
    const fullPath = path.join(LOCAL_UPLOAD_DIR, clean);
    if (!fs.existsSync(fullPath)) return null;
    return fullPath;
  },
};
