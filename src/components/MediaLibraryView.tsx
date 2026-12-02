import React, { useCallback, useMemo, useRef, useState } from 'react';
import { useDialogA11y } from './Modal';
import {
  Search,
  Upload,
  Film,
  Image as ImageIcon,
  LayoutGrid,
  List,
  Trash2,
  Eye,
  PlusCircle,
  Cloud,
  HardDrive,
  Lock,
  AlertCircle,
  CheckCircle2,
  X,
  Clapperboard,
} from 'lucide-react';
import {
  MediaFileMetadata,
  MediaKind,
  MediaLibraryItemDTO,
  StorageStatusInfo,
} from '../types/workspace';

interface MediaLibraryViewProps {
  mediaLibrary: MediaLibraryItemDTO[];
  storageStatus: StorageStatusInfo | null;
  onUseMediaInPost: (media: MediaFileMetadata) => void;
  onDeleteMediaAsset: (mediaId: string) => Promise<void>;
  onUploadNewMediaAsset: (payload: {
    file?: File;
    originalFilename: string;
    mimeType: string;
    fileSizeBytes: number;
    base64Data?: string;
    durationSeconds: number | null;
    width: number | null;
    height: number | null;
  }) => Promise<MediaLibraryItemDTO>;
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(2)} MB`;
  const kb = bytes / 1024;
  return `${kb.toFixed(1)} KB`;
}

function fileToBase64IfSmall(
  file: File,
  maxBytes = 8 * 1024 * 1024
): Promise<string | undefined> {
  if (file.size > maxBytes) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve(typeof reader.result === 'string' ? reader.result : undefined);
    reader.onerror = () => resolve(undefined);
    reader.readAsDataURL(file);
  });
}

export const MediaLibraryView: React.FC<MediaLibraryViewProps> = ({
  mediaLibrary,
  storageStatus,
  onUseMediaInPost,
  onDeleteMediaAsset,
  onUploadNewMediaAsset,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [searchQuery, setSearchQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | MediaKind>('all');
  const [selectedPreviewItem, setSelectedPreviewItem] =
    useState<MediaLibraryItemDTO | null>(null);
  const previewDialogRef = useRef<HTMLDivElement | null>(null);
  const closePreviewDialog = useCallback(() => setSelectedPreviewItem(null), []);
  useDialogA11y(selectedPreviewItem !== null, closePreviewDialog, previewDialogRef);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [isDeletingId, setIsDeletingId] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const filteredMedia = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return mediaLibrary.filter((item) => {
      if (kindFilter !== 'all' && item.mediaKind !== kindFilter) {
        return false;
      }
      if (q && !item.originalFilename.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [mediaLibrary, kindFilter, searchQuery]);

  const videoCount = mediaLibrary.filter((m) => m.mediaKind === 'video').length;
  const imageCount = mediaLibrary.filter((m) => m.mediaKind === 'image').length;

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setErrorMsg(null);
    setFeedback(null);
    setIsUploading(true);

    try {
      const base64Data = storageStatus?.cloudinaryConfigured
        ? undefined
        : await fileToBase64IfSmall(file);
      const uploaded = await onUploadNewMediaAsset({
        file,
        originalFilename: file.name,
        mimeType: file.type || 'video/mp4',
        fileSizeBytes: file.size,
        base64Data,
        durationSeconds: null,
        width: null,
        height: null,
      });
      setFeedback(
        `Uploaded "${uploaded.originalFilename}" to your Media Library.`
      );
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed to upload media file.'
      );
    } finally {
      setIsUploading(false);
    }
  };

  const handleCreateSampleStudioImage = async () => {
    setErrorMsg(null);
    setFeedback(null);
    setIsUploading(true);
    try {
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
        ctx.fillStyle = '#F4F4F5';
        ctx.font = 'bold 52px sans-serif';
        ctx.fillText('CM STUDIO ASSET', 120, 480);
        ctx.fillStyle = '#A1A1AA';
        ctx.font = '32px monospace';
        ctx.fillText('1080x1080 · MEDIA LIBRARY', 120, 550);
      }
      const dataUrl = canvas.toDataURL('image/png');
      const filename = `cm_library_visual_${Date.now().toString().slice(-4)}.png`;
      const uploaded = await onUploadNewMediaAsset({
        originalFilename: filename,
        mimeType: 'image/png',
        fileSizeBytes: 184320,
        base64Data: dataUrl,
        durationSeconds: null,
        width: 1080,
        height: 1080,
      });
      setFeedback(
        `Added sample asset "${uploaded.originalFilename}" to your Media Library.`
      );
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed to create sample asset.'
      );
    } finally {
      setIsUploading(false);
    }
  };

  const handleConfirmDelete = async (item: MediaLibraryItemDTO) => {
    setErrorMsg(null);
    setFeedback(null);
    setIsDeletingId(item.id);
    try {
      await onDeleteMediaAsset(item.id);
      setConfirmDeleteId(null);
      if (selectedPreviewItem?.id === item.id) {
        setSelectedPreviewItem(null);
      }
      setFeedback(`Deleted "${item.originalFilename}" from Media Library.`);
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed to delete media asset.'
      );
      setConfirmDeleteId(null);
    } finally {
      setIsDeletingId(null);
    }
  };

  const handleReuseInPost = (item: MediaLibraryItemDTO) => {
    onUseMediaInPost({
      mediaStorageId: item.id,
      kind: item.mediaKind,
      name: item.originalFilename,
      sizeBytes: item.fileSizeBytes,
      type: item.mimeType,
      previewUrl: item.storageUrl,
      storageUrl: item.storageUrl,
      publicId: item.publicId,
      provider: item.provider,
      isPermanentCloud: item.isPermanentCloud,
      durationSeconds: item.durationSeconds,
      width: item.width,
      height: item.height,
    });
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <section className="relative flex flex-col justify-between gap-4 overflow-hidden rounded-2xl border border-zinc-200 bg-gradient-to-br from-violet-600/[0.07] via-white to-fuchsia-600/[0.05] p-6 dark:border-zinc-800/80 dark:from-violet-500/[0.10] dark:via-[#11131A] dark:to-fuchsia-500/[0.06] sm:flex-row sm:items-end">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
            <span>Centralized Asset Repository</span>
            <span aria-hidden="true">·</span>
            <span>
              {storageStatus?.cloudinaryConfigured
                ? 'Cloudinary Cloud Storage'
                : 'Local Dev Storage Fallback'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {videoCount} Videos · {imageCount} Images
            </span>
          </div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100 sm:text-3xl">
            Media Library
          </h1>
          <p className="max-w-2xl text-sm text-zinc-600 dark:text-zinc-400">
            Browse, preview, upload, and reuse your validated videos and images across new posts. Media locked by active publishing jobs is automatically protected from accidental deletion.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <input
            ref={fileInputRef}
            type="file"
            accept="video/mp4,video/quicktime,video/webm,video/*,image/jpeg,image/png,image/webp,image/gif,image/*"
            onChange={handleFileSelect}
            className="hidden"
            aria-label="Upload media to library"
          />

          <button
            type="button"
            disabled={isUploading}
            onClick={() => void handleCreateSampleStudioImage()}
            className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3.5 py-2.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0"
          >
            <Clapperboard className="h-3.5 w-3.5 text-violet-500" />
            <span>+ Sample Image</span>
          </button>

          <button
            type="button"
            disabled={isUploading}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2.5 text-xs font-medium text-white shadow-xs transition-colors hover:bg-violet-500 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Upload className="h-4 w-4" />
            <span>{isUploading ? 'Uploading...' : 'Upload Media'}</span>
          </button>
        </div>
      </section>

      {/* Status & Error Notices */}
      {feedback && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-800 dark:text-emerald-200">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
            <span>{feedback}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="font-medium underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-700 dark:text-red-300"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-red-500" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="font-medium underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Search, Filter & View Mode Toolbar */}
      <section className="flex flex-col justify-between gap-3 rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800/80 dark:bg-[#11131A] sm:flex-row sm:items-center">
        <div className="relative flex-1 max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search media by filename..."
            aria-label="Search media by filename"
            className="w-full rounded-lg border border-zinc-200 bg-zinc-50/60 py-2 pl-9 pr-3.5 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-violet-500 focus:bg-white focus:outline-none dark:border-zinc-800 dark:bg-[#0D0F14] dark:text-zinc-100"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Media Kind Filter */}
          <div
            role="group"
            aria-label="Filter by media type"
            className="flex items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-50 p-1 dark:border-zinc-800 dark:bg-[#0D0F14]"
          >
            {(
              [
                { id: 'all', label: `All (${mediaLibrary.length})` },
                { id: 'video', label: `Videos (${videoCount})` },
                { id: 'image', label: `Images (${imageCount})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setKindFilter(tab.id)}
                className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                  kindFilter === tab.id
                    ? 'bg-white text-zinc-900 shadow-2xs dark:bg-zinc-800 dark:text-zinc-100'
                    : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Grid / List View Switcher */}
          <div
            role="group"
            aria-label="Media library layout view"
            className="flex items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-50 p-1 dark:border-zinc-800 dark:bg-[#0D0F14]"
          >
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              aria-label="Grid view"
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                viewMode === 'grid'
                  ? 'bg-violet-600 text-white'
                  : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400'
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              <span>Grid</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              aria-label="List view"
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                viewMode === 'list'
                  ? 'bg-violet-600 text-white'
                  : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400'
              }`}
            >
              <List className="h-3.5 w-3.5" />
              <span>List</span>
            </button>
          </div>
        </div>
      </section>

      {/* Empty State */}
      {filteredMedia.length === 0 ? (
        <section className="flex flex-col items-center justify-center rounded-2xl border border-zinc-200 bg-white py-16 px-6 text-center dark:border-zinc-800/80 dark:bg-[#11131A]">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-zinc-200 bg-zinc-50 text-zinc-400 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-500">
            <Film className="h-5 w-5" />
          </div>
          <h2 className="mt-4 font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
            {mediaLibrary.length === 0
              ? 'Your Media Library is empty'
              : 'No media assets match your filter'}
          </h2>
          <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
            {mediaLibrary.length === 0
              ? 'Upload videos or images to validate and store them for reuse across Instagram and Facebook posts.'
              : 'Try clearing your filename search query or switching media type filters.'}
          </p>
          <div className="mt-5 flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-xs font-medium text-white hover:bg-violet-500"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Upload First Asset</span>
            </button>
          </div>
        </section>
      ) : viewMode === 'grid' ? (
        /* GRID VIEW */
        <section
          aria-label="Media assets grid"
          className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
        >
          {filteredMedia.map((item) => {
            const isConfirming = confirmDeleteId === item.id;
            return (
              <div
                key={item.id}
                className="flex flex-col justify-between overflow-hidden rounded-2xl border border-zinc-200 bg-white transition-colors hover:border-zinc-300 dark:border-zinc-800/80 dark:bg-[#11131A] dark:hover:border-zinc-700"
              >
                <div>
                  {/* Thumbnail / Preview Area */}
                  <div
                    onClick={() => setSelectedPreviewItem(item)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedPreviewItem(item);
                      }
                    }}
                    className="group relative flex h-44 cursor-pointer items-center justify-center overflow-hidden border-b border-zinc-100 bg-zinc-950 dark:border-zinc-800/60"
                  >
                    {item.mediaKind === 'image' && item.storageUrl ? (
                      <img
                        src={item.storageUrl}
                        alt={item.originalFilename}
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover transition-transform duration-150 group-hover:scale-105"
                      />
                    ) : (
                      <div className="flex flex-col items-center justify-center text-zinc-400">
                        <Film className="h-8 w-8 text-violet-400" />
                        <span className="mt-2 font-mono text-[11px] uppercase">
                          {item.mimeType}
                        </span>
                      </div>
                    )}

                    <div className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition-opacity group-hover:opacity-100">
                      <span className="inline-flex items-center gap-1.5 rounded-lg bg-white/95 px-3 py-1.5 text-xs font-medium text-zinc-900">
                        <Eye className="h-3.5 w-3.5" />
                        <span>Preview</span>
                      </span>
                    </div>
                  </div>

                  {/* Metadata */}
                  <div className="p-4">
                    <p
                      className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100"
                      title={item.originalFilename}
                    >
                      {item.originalFilename}
                    </p>

                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                      <span className="uppercase">{item.mediaKind}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatBytes(item.fileSizeBytes)}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {new Date(item.createdAt).toLocaleDateString()}
                      </span>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
                      {item.isPermanentCloud ? (
                        <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                          <Cloud className="h-3 w-3" />
                          <span>Cloudinary</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
                          <HardDrive className="h-3 w-3" />
                          <span>Local Dev Storage</span>
                        </span>
                      )}

                      {item.inUseByActiveJobs && (
                        <>
                          <span aria-hidden="true" className="text-zinc-400">
                            ·
                          </span>
                          <span className="inline-flex items-center gap-1 font-medium text-violet-600 dark:text-violet-400">
                            <Lock className="h-3 w-3" />
                            <span>Active Job Lock</span>
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                {/* Actions Footer */}
                <div className="border-t border-zinc-100 px-4 py-3 dark:border-zinc-800/60">
                  {!isConfirming ? (
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => handleReuseInPost(item)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-violet-500 whitespace-nowrap"
                      >
                        <PlusCircle className="h-3.5 w-3.5" />
                        <span>Use in Post</span>
                      </button>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setSelectedPreviewItem(item)}
                          className="rounded-lg border border-zinc-200 px-2.5 py-1.5 text-xs font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
                        >
                          Preview
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (item.inUseByActiveJobs) {
                              setErrorMsg(
                                `Cannot delete "${item.originalFilename}" while it is used by an active or scheduled publishing job.`
                              );
                              return;
                            }
                            setConfirmDeleteId(item.id);
                          }}
                          aria-label={`Delete ${item.originalFilename}`}
                          className={`rounded-lg p-1.5 transition-colors ${
                            item.inUseByActiveJobs
                              ? 'cursor-not-allowed text-zinc-300 dark:text-zinc-700'
                              : 'text-zinc-400 hover:bg-red-500/10 hover:text-red-500'
                          }`}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-1.5">
                      <span className="text-[11px] font-medium text-red-700 dark:text-red-300">
                        Delete asset?
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isDeletingId === item.id}
                          onClick={() => void handleConfirmDelete(item)}
                          className="rounded bg-red-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-red-500 disabled:opacity-50"
                        >
                          {isDeletingId === item.id ? 'Deleting...' : 'Confirm'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="rounded px-2 py-0.5 text-[11px] font-medium text-zinc-600 dark:text-zinc-300"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </section>
      ) : (
        /* LIST VIEW */
        <section
          aria-label="Media assets list"
          className="overflow-hidden rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-[#11131A]"
        >
          <ul className="divide-y divide-zinc-100 dark:divide-zinc-800/60">
            {filteredMedia.map((item) => {
              const isConfirming = confirmDeleteId === item.id;
              return (
                <li
                  key={item.id}
                  className="flex flex-col justify-between gap-4 p-4 sm:flex-row sm:items-center"
                >
                  <div className="flex items-center gap-3.5 min-w-0 flex-1">
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-zinc-200 bg-zinc-50 text-violet-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-violet-400">
                      {item.mediaKind === 'image' ? (
                        <ImageIcon className="h-5 w-5" />
                      ) : (
                        <Film className="h-5 w-5" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                        {item.originalFilename}
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                        <span className="uppercase">{item.mediaKind}</span>
                        <span aria-hidden="true">·</span>
                        <span>{formatBytes(item.fileSizeBytes)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{item.mimeType}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          Uploaded {new Date(item.createdAt).toLocaleString()}
                        </span>
                        {item.inUseByActiveJobs && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-1 font-sans font-medium text-violet-600 dark:text-violet-400">
                              <Lock className="h-3 w-3" />
                              <span>Used by active publishing job</span>
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {!isConfirming ? (
                      <>
                        <button
                          type="button"
                          onClick={() => setSelectedPreviewItem(item)}
                          className="rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300"
                        >
                          Preview
                        </button>
                        <button
                          type="button"
                          onClick={() => handleReuseInPost(item)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500"
                        >
                          <PlusCircle className="h-3.5 w-3.5" />
                          <span>Use in Post</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (item.inUseByActiveJobs) {
                              setErrorMsg(
                                `Cannot delete "${item.originalFilename}" while it is used by an active or scheduled publishing job.`
                              );
                              return;
                            }
                            setConfirmDeleteId(item.id);
                          }}
                          className={`rounded-lg p-1.5 ${
                            item.inUseByActiveJobs
                              ? 'cursor-not-allowed text-zinc-300 dark:text-zinc-700'
                              : 'text-zinc-400 hover:bg-red-500/10 hover:text-red-500'
                          }`}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </>
                    ) : (
                      <div className="flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-1.5">
                        <span className="text-xs font-medium text-red-700 dark:text-red-300">
                          Confirm delete?
                        </span>
                        <button
                          type="button"
                          disabled={isDeletingId === item.id}
                          onClick={() => void handleConfirmDelete(item)}
                          className="rounded bg-red-600 px-2.5 py-0.5 text-xs font-medium text-white hover:bg-red-500"
                        >
                          Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="rounded px-2 py-0.5 text-xs font-medium text-zinc-600 dark:text-zinc-300"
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
        </section>
      )}

      {/* Media Preview Modal */}
      {selectedPreviewItem && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="media-preview-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          onClick={closePreviewDialog}
        >
          <div
            ref={previewDialogRef}
            tabIndex={-1}
            className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-zinc-200 bg-white p-6 shadow-xl outline-none dark:border-zinc-800 dark:bg-[#11131A]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 border-b border-zinc-100 pb-4 dark:border-zinc-800">
              <div className="min-w-0">
                <h3
                  id="media-preview-modal-title"
                  className="truncate font-display text-base font-bold text-zinc-900 dark:text-zinc-100"
                >
                  {selectedPreviewItem.originalFilename}
                </h3>
                <p className="mt-0.5 font-mono text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
                  {selectedPreviewItem.mediaKind.toUpperCase()} ·{' '}
                  {formatBytes(selectedPreviewItem.fileSizeBytes)} ·{' '}
                  {selectedPreviewItem.mimeType}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedPreviewItem(null)}
                aria-label="Close media preview"
                className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
              >
                <X className="h-4.5 w-4.5" />
              </button>
            </div>

            <div className="mt-4 overflow-hidden rounded-xl border border-zinc-200 bg-black dark:border-zinc-800">
              {selectedPreviewItem.mediaKind === 'image' ? (
                <img
                  src={selectedPreviewItem.storageUrl}
                  alt={selectedPreviewItem.originalFilename}
                  referrerPolicy="no-referrer"
                  className="mx-auto max-h-[420px] w-full object-contain"
                />
              ) : (
                <video
                  src={selectedPreviewItem.storageUrl}
                  controls
                  playsInline
                  className="mx-auto max-h-[420px] w-full object-contain"
                />
              )}
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-zinc-100 pt-4 text-xs dark:border-zinc-800">
              <div className="text-zinc-500 dark:text-zinc-400">
                <span>
                  Uploaded{' '}
                  {new Date(selectedPreviewItem.createdAt).toLocaleString()}
                </span>
                {selectedPreviewItem.inUseByActiveJobs && (
                  <span className="ml-2 inline-flex items-center gap-1 font-medium text-violet-600 dark:text-violet-400">
                    <Lock className="h-3.5 w-3.5" />
                    <span>Protected by active publishing job</span>
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const item = selectedPreviewItem;
                    setSelectedPreviewItem(null);
                    handleReuseInPost(item);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-4 py-2 text-xs font-medium text-white hover:bg-violet-500"
                >
                  <PlusCircle className="h-3.5 w-3.5" />
                  <span>Use in Post Editor</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
