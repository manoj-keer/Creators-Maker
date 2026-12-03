import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ExternalLink,
  History,
  ImagePlus,
  Pencil,
  RefreshCw,
  RotateCcw,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../utils/apiClient';
import { formatBytes, formatDuration } from '../../shared/youtubeShorts';
import {
  fromDatetimeLocalValue,
  parseYoutubeErrorResponse,
  pumpUploadChunks,
  toDatetimeLocalValue,
  YoutubePumpError,
} from '../utils/youtubeUploadClient';
import type {
  YoutubeCategoryOption,
  YoutubeUpload,
  YoutubeUploadStatus,
} from '../types/youtube';

interface YoutubeUploadsPanelProps {
  categories: YoutubeCategoryOption[];
  chunkSizeBytes: number;
  refreshToken: number;
  getPendingFile: () => File | null;
  onUploadsChanged: () => void;
}

const STATUS_STYLES: Record<YoutubeUploadStatus, string> = {
  draft: 'bg-zinc-500/10 text-zinc-600 dark:text-zinc-400 border-zinc-500/30',
  queued: 'bg-violet-500/10 text-violet-700 dark:text-violet-300 border-violet-500/30',
  uploading: 'bg-violet-500/10 text-violet-700 dark:text-violet-300 border-violet-500/30',
  paused: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30',
  uploaded: 'bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/30',
  processing: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30',
  scheduled: 'bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-500/30',
  published: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  failed: 'bg-red-500/10 text-red-700 dark:text-red-300 border-red-500/30',
  cancelled: 'bg-zinc-500/10 text-zinc-600 dark:text-zinc-400 border-zinc-500/30',
};

interface EditForm {
  title: string;
  description: string;
  tags: string;
  categoryId: string;
  privacyStatus: string;
  publishAtLocal: string;
}

export function YoutubeUploadsPanel({
  categories,
  chunkSizeBytes,
  refreshToken,
  getPendingFile,
  onUploadsChanged,
}: YoutubeUploadsPanelProps) {
  const [uploads, setUploads] = useState<YoutubeUpload[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actingId, setActingId] = useState<string | null>(null);
  const [pumpProgress, setPumpProgress] = useState<Record<string, { received: number; total: number }>>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<EditForm>({
    title: '', description: '', tags: '', categoryId: '22', privacyStatus: 'unlisted', publishAtLocal: '',
  });
  const cancelPumpRef = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch('/api/youtube/uploads?limit=25', { credentials: 'include' });
      if (!res.ok) {
        const parsed = await parseYoutubeErrorResponse(res, 'Could not load upload history.');
        throw new Error(parsed.message);
      }
      const data = (await res.json()) as { uploads?: YoutubeUpload[] };
      setUploads(Array.isArray(data.uploads) ? data.uploads : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load upload history.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshToken]);

  const updateOne = (next: YoutubeUpload) =>
    setUploads((prev) => prev.map((u) => (u.id === next.id ? next : u)));

  const runAction = async (id: string, path: string, method: string, body?: unknown) => {
    setActingId(id);
    setNotice(null);
    try {
      const res = await apiFetch(path, {
        method,
        credentials: 'include',
        ...(body !== undefined
          ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
          : {}),
      });
      if (!res.ok) {
        const parsed = await parseYoutubeErrorResponse(res, 'Action failed.');
        throw new Error(parsed.message);
      }
      const data = (await res.json()) as { upload?: YoutubeUpload };
      if (data.upload) updateOne(data.upload);
      onUploadsChanged();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setActingId(null);
    }
  };

  const handleRetryWithResume = async (upload: YoutubeUpload) => {
    setActingId(upload.id);
    setNotice(null);
    try {
      const res = await apiFetch(`/api/youtube/uploads/${encodeURIComponent(upload.id)}/retry`, {
        method: 'POST',
        credentials: 'include',
      });
      if (!res.ok) {
        const parsed = await parseYoutubeErrorResponse(res, 'Retry failed.');
        throw new Error(parsed.message);
      }
      const data = (await res.json()) as {
        upload?: YoutubeUpload;
        resumeFromByte?: number;
        chunkSizeBytes?: number;
      };
      if (data.upload) updateOne(data.upload);
      const resumeFrom = data.resumeFromByte || 0;
      const pending = getPendingFile();
      const total = upload.fileSizeBytes || 0;
      if (resumeFrom >= total) {
        onUploadsChanged();
        return;
      }
      if (!pending || pending.name !== upload.fileName || pending.size !== total) {
        setNotice(
          'Re-queued on the server. Re-select the same file in the Upload tab to send the remaining bytes.'
        );
        onUploadsChanged();
        return;
      }
      cancelPumpRef.current = false;
      const result = await pumpUploadChunks({
        uploadId: upload.id,
        file: pending,
        startByte: resumeFrom,
        chunkSize: data.chunkSizeBytes || chunkSizeBytes,
        onProgress: (received, totalBytes) =>
          setPumpProgress((prev) => ({ ...prev, [upload.id]: { received, total: totalBytes } })),
        isCancelled: () => cancelPumpRef.current,
        isPaused: () => false,
      });
      updateOne(result.upload);
      setPumpProgress((prev) => {
        const next = { ...prev };
        delete next[upload.id];
        return next;
      });
      onUploadsChanged();
    } catch (err) {
      if (!(err instanceof YoutubePumpError && err.code === 'CLIENT_CANCELLED')) {
        setNotice(err instanceof Error ? err.message : 'Resume failed.');
      }
      setPumpProgress((prev) => {
        const next = { ...prev };
        delete next[upload.id];
        return next;
      });
      void load();
    } finally {
      setActingId(null);
    }
  };

  const openEditor = (upload: YoutubeUpload) => {
    setEditingId(upload.id);
    setEditForm({
      title: upload.title,
      description: upload.description,
      tags: upload.tags.join(', '),
      categoryId: upload.categoryId,
      privacyStatus: upload.privacyStatus,
      publishAtLocal: upload.privacyStatus === 'private' ? toDatetimeLocalValue(upload.publishAt) : '',
    });
  };

  const saveMetadata = async (upload: YoutubeUpload) => {
    setActingId(upload.id);
    setNotice(null);
    try {
      const res = await apiFetch(`/api/youtube/uploads/${encodeURIComponent(upload.id)}/metadata`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          title: editForm.title.trim(),
          description: editForm.description,
          tags: editForm.tags.split(',').map((t) => t.trim()).filter(Boolean),
          categoryId: editForm.categoryId,
          privacyStatus: editForm.privacyStatus,
          publishAt:
            editForm.privacyStatus === 'private'
              ? fromDatetimeLocalValue(editForm.publishAtLocal)
              : null,
        }),
      });
      if (!res.ok) {
        const parsed = await parseYoutubeErrorResponse(res, 'Could not save metadata.');
        throw new Error(parsed.message);
      }
      const data = (await res.json()) as { upload?: YoutubeUpload; syncedToYoutube?: boolean };
      if (data.upload) updateOne(data.upload);
      setEditingId(null);
      setNotice(
        data.syncedToYoutube
          ? 'Saved and synced to YouTube.'
          : 'Saved locally — it will ship with the upload.'
      );
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not save metadata.');
    } finally {
      setActingId(null);
    }
  };

  const uploadThumbnail = async (upload: YoutubeUpload, image: File) => {
    setActingId(upload.id);
    setNotice(null);
    try {
      const res = await apiFetch(`/api/youtube/uploads/${encodeURIComponent(upload.id)}/thumbnail`, {
        method: 'POST',
        headers: { 'Content-Type': image.type || 'image/jpeg' },
        credentials: 'include',
        body: image,
      });
      if (!res.ok) {
        const parsed = await parseYoutubeErrorResponse(res, 'Thumbnail upload failed.');
        throw new Error(parsed.message);
      }
      const data = (await res.json()) as { upload?: YoutubeUpload };
      if (data.upload) updateOne(data.upload);
      setNotice('Custom thumbnail set on YouTube.');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Thumbnail upload failed.');
    } finally {
      setActingId(null);
    }
  };

  if (loading) {
    return (
      <div role="status" aria-live="polite" className="space-y-3">
        {[0, 1].map((i) => (
          <div
            key={i}
            className="h-28 animate-pulse rounded-2xl border border-zinc-200/70 bg-white/70 dark:border-zinc-800/70 dark:bg-[#11131A]/70"
          />
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div role="alert" className="rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-6 text-center text-sm text-red-700 dark:text-red-300">
        <p>{error}</p>
        <button
          type="button"
          onClick={() => void load()}
          className="mt-3 rounded-xl border border-red-500/40 px-4 py-2 text-xs font-semibold transition-colors hover:bg-red-500/10"
        >
          Retry
        </button>
      </div>
    );
  }

  if (uploads.length === 0) {
    return (
      <div className="rounded-2xl border border-zinc-200/80 bg-white/80 px-4 py-10 text-center dark:border-zinc-800/80 dark:bg-[#11131A]/80">
        <History className="mx-auto h-8 w-8 text-zinc-400" />
        <p className="mt-3 text-sm font-semibold text-zinc-800 dark:text-zinc-200">No Shorts uploads yet</p>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          Uploads, retries, and publishing states will appear here.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {notice && (
        <p role="status" className="flex items-start gap-2 rounded-xl border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs text-sky-800 dark:text-sky-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          {notice}
        </p>
      )}
      {uploads.map((upload) => {
        const total = upload.fileSizeBytes || 0;
        const pump = pumpProgress[upload.id];
        const received = pump ? pump.received : upload.bytesReceived;
        const pct = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0;
        const showProgress = ['queued', 'uploading', 'paused'].includes(upload.status) || pump;
        const busy = actingId === upload.id;
        return (
          <article
            key={upload.id}
            className="rounded-2xl border border-zinc-200/80 bg-white/80 p-4 sm:p-5 dark:border-zinc-800/80 dark:bg-[#11131A]/80"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  {upload.title || upload.fileName}
                </h3>
                <p className="mt-0.5 truncate text-xs text-zinc-500 dark:text-zinc-400">
                  {upload.channelTitle || 'Channel removed'} · {upload.fileName}
                  {upload.durationSeconds !== null && upload.durationSeconds !== undefined
                    ? ` · ${formatDuration(upload.durationSeconds)}`
                    : ''}
                  {total > 0 ? ` · ${formatBytes(total)}` : ''}
                </p>
              </div>
              <span
                className={`inline-flex shrink-0 items-center rounded-full border px-2.5 py-1 text-[11px] font-semibold tracking-wide uppercase ${STATUS_STYLES[upload.status] || STATUS_STYLES.draft}`}
              >
                {upload.status}
              </span>
            </div>

            {showProgress && (
              <div className="mt-3">
                <div className="flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400">
                  <span>{formatBytes(received)} of {formatBytes(total)}</span>
                  <span className="font-semibold">{pct}%</span>
                </div>
                <div className="mt-1 h-2 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-violet-600 to-fuchsia-600 transition-all"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            )}

            {upload.errorMessage && (
              <p className="mt-3 flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
                {upload.errorMessage}
              </p>
            )}

            {upload.processingStatus && !upload.errorMessage && (
              <p className="mt-3 text-[11px] text-zinc-500 dark:text-zinc-400">
                YouTube processing: <span className="font-semibold">{upload.processingStatus}</span>
                {upload.privacyStatus ? ` · ${upload.privacyStatus}` : ''}
              </p>
            )}

            <div className="mt-3 flex flex-wrap items-center gap-2">
              {upload.youtubeUrl && (
                <a
                  href={upload.youtubeUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-300 px-3 py-1.5 text-xs font-semibold text-zinc-700 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  Watch
                </a>
              )}
              {upload.youtubeVideoId && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void runAction(upload.id, `/api/youtube/uploads/${encodeURIComponent(upload.id)}/refresh`, 'POST')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-300 px-3 py-1.5 text-xs font-semibold text-zinc-700 transition-colors hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Check status
                </button>
              )}
              {['failed', 'cancelled'].includes(upload.status) && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRetryWithResume(upload)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-violet-500/50 px-3 py-1.5 text-xs font-semibold text-violet-700 transition-colors hover:bg-violet-500/10 disabled:opacity-50 dark:text-violet-300"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Retry / resume
                </button>
              )}
              {['queued', 'uploading', 'paused', 'failed'].includes(upload.status) && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void runAction(upload.id, `/api/youtube/uploads/${encodeURIComponent(upload.id)}/cancel`, 'POST')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-red-500/40 px-3 py-1.5 text-xs font-semibold text-red-600 transition-colors hover:bg-red-500/10 disabled:opacity-50 dark:text-red-300"
                >
                  Cancel
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => (editingId === upload.id ? setEditingId(null) : openEditor(upload))}
                className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-300 px-3 py-1.5 text-xs font-semibold text-zinc-700 transition-colors hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <Pencil className="h-3.5 w-3.5" />
                {editingId === upload.id ? 'Close editor' : 'Edit details'}
              </button>
              {upload.youtubeVideoId && (
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-zinc-300 px-3 py-1.5 text-xs font-semibold text-zinc-700 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800">
                  <ImagePlus className="h-3.5 w-3.5" />
                  Thumbnail
                  <input
                    type="file"
                    accept="image/jpeg,image/png"
                    className="sr-only"
                    disabled={busy}
                    onChange={(e) => {
                      const image = e.target.files?.[0];
                      e.target.value = '';
                      if (image) void uploadThumbnail(upload, image);
                    }}
                  />
                </label>
              )}
            </div>

            {editingId === upload.id && (
              <div className="mt-4 space-y-3 rounded-xl border border-zinc-200/70 bg-zinc-50/60 p-4 dark:border-zinc-800/70 dark:bg-zinc-900/40">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">Title</label>
                    <input
                      value={editForm.title}
                      onChange={(e) => setEditForm((f) => ({ ...f, title: e.target.value }))}
                      className="mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">Description</label>
                    <textarea
                      value={editForm.description}
                      rows={2}
                      onChange={(e) => setEditForm((f) => ({ ...f, description: e.target.value }))}
                      className="mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">Tags</label>
                    <input
                      value={editForm.tags}
                      onChange={(e) => setEditForm((f) => ({ ...f, tags: e.target.value }))}
                      className="mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">Category</label>
                    <select
                      value={editForm.categoryId}
                      onChange={(e) => setEditForm((f) => ({ ...f, categoryId: e.target.value }))}
                      className="mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                    >
                      {categories.map((c) => (
                        <option key={c.id} value={c.id}>{c.label}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">Visibility</label>
                    <select
                      value={editForm.privacyStatus}
                      onChange={(e) => setEditForm((f) => ({ ...f, privacyStatus: e.target.value }))}
                      className="mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                    >
                      <option value="public">Public</option>
                      <option value="unlisted">Unlisted</option>
                      <option value="private">Private</option>
                    </select>
                  </div>
                  {editForm.privacyStatus === 'private' && (
                    <div>
                      <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">Scheduled time</label>
                      <input
                        type="datetime-local"
                        value={editForm.publishAtLocal}
                        onChange={(e) => setEditForm((f) => ({ ...f, publishAtLocal: e.target.value }))}
                        className="mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                      />
                    </div>
                  )}
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void saveMetadata(upload)}
                    className="rounded-xl bg-gradient-to-r from-violet-600 to-fuchsia-600 px-4 py-2 text-xs font-semibold text-white shadow-md shadow-violet-600/25 transition-all hover:brightness-110 disabled:opacity-50"
                  >
                    Save changes
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingId(null)}
                    className="rounded-xl border border-zinc-300 px-4 py-2 text-xs font-semibold text-zinc-700 dark:border-zinc-700 dark:text-zinc-200"
                  >
                    Discard
                  </button>
                </div>
                {upload.youtubeVideoId && (
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    Saving syncs to YouTube immediately (costs API quota).
                  </p>
                )}
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}
