import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clapperboard, Info, Pause, Play, UploadCloud, XCircle } from 'lucide-react';
import { apiFetch } from '../utils/apiClient';
import {
  formatBytes,
  formatDuration,
  SHORTS_ALLOWED_MIME_TYPES,
  validateShortsFile,
  validateShortsMetadata,
} from '../../shared/youtubeShorts';
import {
  fromDatetimeLocalValue,
  parseYoutubeErrorResponse,
  probeVideoFile,
  pumpUploadChunks,
  YoutubePumpError,
} from '../utils/youtubeUploadClient';
import type {
  YoutubeAccount,
  YoutubeCategoryOption,
  YoutubeUpload,
} from '../types/youtube';

interface ShortsComposerProps {
  accounts: YoutubeAccount[];
  categories: YoutubeCategoryOption[];
  chunkSizeBytes: number;
  onFileSelected: (file: File | null) => void;
  onUploadsChanged: () => void;
}

type Phase = 'idle' | 'creating' | 'uploading' | 'done' | 'error';

const ACCEPT = [...SHORTS_ALLOWED_MIME_TYPES].join(',');

export function ShortsComposer({
  accounts,
  categories,
  chunkSizeBytes,
  onFileSelected,
  onUploadsChanged,
}: ShortsComposerProps) {
  const connected = useMemo(
    () => accounts.filter((a) => a.connectionStatus === 'connected'),
    [accounts]
  );
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [probe, setProbe] = useState<{ durationSeconds: number | null; width: number | null; height: number | null }>({
    durationSeconds: null,
    width: null,
    height: null,
  });
  const [probing, setProbing] = useState(false);
  const [accountId, setAccountId] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [tagsInput, setTagsInput] = useState('');
  const [categoryId, setCategoryId] = useState('22');
  const [privacyStatus, setPrivacyStatus] = useState('unlisted');
  const [publishAtLocal, setPublishAtLocal] = useState('');
  const [phase, setPhase] = useState<Phase>('idle');
  const [paused, setPaused] = useState(false);
  const [progress, setProgress] = useState({ received: 0, total: 0 });
  const [formError, setFormError] = useState<string | null>(null);
  const [serverWarnings, setServerWarnings] = useState<string[]>([]);
  const [finished, setFinished] = useState<YoutubeUpload | null>(null);
  const cancelRef = useRef(false);
  const pauseRef = useRef(false);
  const activeUploadIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!accountId && connected.length > 0) {
      setAccountId(connected[0].id);
    }
  }, [accountId, connected]);

  useEffect(() => {
    pauseRef.current = paused;
  }, [paused]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const fileValidation = useMemo(() => {
    if (!file) return null;
    return validateShortsFile({
      fileName: file.name,
      mimeType: file.type,
      fileSizeBytes: file.size,
      durationSeconds: probe.durationSeconds,
      width: probe.width,
      height: probe.height,
    });
  }, [file, probe]);

  const metadataValidation = useMemo(
    () =>
      validateShortsMetadata({
        title: title.trim(),
        description,
        tags: tagsInput.split(',').map((t) => t.trim()).filter(Boolean),
        categoryId,
        privacyStatus,
        publishAt: privacyStatus === 'private' ? fromDatetimeLocalValue(publishAtLocal) : null,
      }),
    [title, description, tagsInput, categoryId, privacyStatus, publishAtLocal]
  );

  const busy = phase === 'creating' || phase === 'uploading';

  const handleFileChange = async (next: File | null) => {
    if (busy) return;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(next ? URL.createObjectURL(next) : null);
    setFile(next);
    onFileSelected(next);
    setFinished(null);
    setFormError(null);
    setServerWarnings([]);
    setProgress({ received: 0, total: next ? next.size : 0 });
    if (!next) {
      setProbe({ durationSeconds: null, width: null, height: null });
      return;
    }
    setProbing(true);
    try {
      const probed = await probeVideoFile(next);
      setProbe(probed);
    } finally {
      setProbing(false);
    }
  };

  const handleCancel = async () => {
    cancelRef.current = true;
    setPaused(false);
    const id = activeUploadIdRef.current;
    if (id) {
      try {
        await apiFetch(`/api/youtube/uploads/${encodeURIComponent(id)}/cancel`, {
          method: 'POST',
          credentials: 'include',
        });
      } catch {
        // Local cancel wins even if the server call fails.
      }
    }
    onUploadsChanged();
  };

  const handleStart = async () => {
    setFormError(null);
    setServerWarnings([]);
    setFinished(null);
    if (!file) {
      setFormError('Choose a vertical video file first.');
      return;
    }
    if (connected.length === 0 || !accountId) {
      setFormError('Connect a YouTube channel before uploading.');
      return;
    }
    const fileErrors = fileValidation?.errors || [];
    if (fileErrors.length > 0) {
      setFormError(fileErrors[0]);
      return;
    }
    if (metadataValidation.errors.length > 0) {
      setFormError(metadataValidation.errors[0]);
      return;
    }
    const tags = tagsInput.split(',').map((t) => t.trim()).filter(Boolean);
    const publishAt =
      privacyStatus === 'private' ? fromDatetimeLocalValue(publishAtLocal) : null;

    cancelRef.current = false;
    pauseRef.current = false;
    setPaused(false);
    setPhase('creating');
    setProgress({ received: 0, total: file.size });

    try {
      const createRes = await apiFetch('/api/youtube/uploads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          accountId,
          title: title.trim(),
          description,
          tags,
          categoryId,
          privacyStatus,
          publishAt,
          fileName: file.name,
          mimeType: file.type,
          fileSizeBytes: file.size,
          durationSeconds: probe.durationSeconds,
          width: probe.width,
          height: probe.height,
        }),
      });
      if (!createRes.ok) {
        const parsed = await parseYoutubeErrorResponse(createRes, 'Could not start the upload.');
        throw new YoutubePumpError(parsed.message, { code: parsed.code });
      }
      const created = (await createRes.json()) as {
        upload?: YoutubeUpload;
        chunkSizeBytes?: number;
        warnings?: string[];
      };
      if (!created.upload) throw new YoutubePumpError('Server did not return an upload.');
      if (Array.isArray(created.warnings)) setServerWarnings(created.warnings);
      activeUploadIdRef.current = created.upload.id;
      setPhase('uploading');
      const result = await pumpUploadChunks({
        uploadId: created.upload.id,
        file,
        startByte: 0,
        chunkSize: created.chunkSizeBytes || chunkSizeBytes,
        onProgress: (received, total) => setProgress({ received, total }),
        isCancelled: () => cancelRef.current,
        isPaused: () => pauseRef.current,
      });
      activeUploadIdRef.current = null;
      setFinished(result.upload);
      setPhase('done');
      onUploadsChanged();
    } catch (err) {
      activeUploadIdRef.current = null;
      if (err instanceof YoutubePumpError && err.code === 'CLIENT_CANCELLED') {
        setPhase('idle');
        setProgress({ received: 0, total: file ? file.size : 0 });
        return;
      }
      setPhase('error');
      setFormError(err instanceof Error ? err.message : 'Upload failed.');
      onUploadsChanged();
    }
  };

  const handleReset = () => {
    setPhase('idle');
    setFinished(null);
    setFormError(null);
    setTitle('');
    setDescription('');
    setTagsInput('');
    void handleFileChange(null);
  };

  const pct = progress.total > 0 ? Math.round((progress.received / progress.total) * 100) : 0;

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      {/* File + preview */}
      <section className="rounded-2xl border border-zinc-200/80 bg-white/80 p-5 dark:border-zinc-800/80 dark:bg-[#11131A]/80">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          <Clapperboard className="h-4 w-4 text-violet-500" />
          1 · Source video
        </h3>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          Vertical or square MP4/MOV/WebM, 3 minutes or shorter, up to 512 MB.
        </p>
        <label
          className={`mt-4 flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-8 text-center transition-colors ${
            busy
              ? 'cursor-not-allowed border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900/40'
              : 'border-violet-300 bg-violet-50/50 hover:border-violet-400 hover:bg-violet-50 dark:border-violet-800/60 dark:bg-violet-950/20 dark:hover:border-violet-700'
          }`}
        >
          <UploadCloud className="h-8 w-8 text-violet-500" />
          <span className="mt-2 text-sm font-semibold text-zinc-800 dark:text-zinc-200">
            {file ? file.name : 'Choose a Shorts video'}
          </span>
          <span className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            {file ? `${formatBytes(file.size)} · click to replace` : 'MP4, MOV, or WebM from this device'}
          </span>
          <input
            type="file"
            accept={ACCEPT}
            className="sr-only"
            disabled={busy}
            onChange={(e) => void handleFileChange(e.target.files?.[0] || null)}
          />
        </label>

        {previewUrl && (
          <video
            key={previewUrl}
            src={previewUrl}
            controls
            playsInline
            className="mx-auto mt-4 max-h-72 w-auto max-w-full rounded-xl border border-zinc-200 bg-black dark:border-zinc-800"
          />
        )}

        {file && (
          <dl className="mt-4 grid grid-cols-3 gap-2 text-center">
            {[
              { label: 'Duration', value: probing ? '…' : probe.durationSeconds !== null ? formatDuration(probe.durationSeconds) : 'Unknown' },
              { label: 'Size', value: formatBytes(file.size) },
              {
                label: 'Shape',
                value:
                  probe.width !== null && probe.height !== null
                    ? probe.width === probe.height
                      ? 'Square'
                      : probe.width < probe.height
                        ? 'Vertical'
                        : 'Landscape'
                    : probing
                      ? '…'
                      : 'Unknown',
              },
            ].map((stat) => (
              <div
                key={stat.label}
                className="rounded-xl border border-zinc-200/70 bg-zinc-50/80 px-2 py-2 dark:border-zinc-800/70 dark:bg-zinc-900/50"
              >
                <dt className="text-[11px] font-medium tracking-wide text-zinc-500 uppercase dark:text-zinc-400">
                  {stat.label}
                </dt>
                <dd className="mt-0.5 text-sm font-semibold text-zinc-900 dark:text-zinc-100">{stat.value}</dd>
              </div>
            ))}
          </dl>
        )}

        {fileValidation && fileValidation.errors.length > 0 && (
          <ul className="mt-4 space-y-1.5">
            {fileValidation.errors.map((e) => (
              <li
                key={e}
                className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300"
              >
                <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
                {e}
              </li>
            ))}
          </ul>
        )}
        {fileValidation && fileValidation.warnings.length > 0 && (
          <ul className="mt-4 space-y-1.5">
            {fileValidation.warnings.map((w) => (
              <li
                key={w}
                className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                {w}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Metadata + upload */}
      <section className="rounded-2xl border border-zinc-200/80 bg-white/80 p-5 dark:border-zinc-800/80 dark:bg-[#11131A]/80">
        <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">2 · Details &amp; upload</h3>

        <div className="mt-4 space-y-4">
          <div>
            <label htmlFor="shorts-account" className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
              YouTube channel
            </label>
            <select
              id="shorts-account"
              value={accountId}
              disabled={busy || connected.length === 0}
              onChange={(e) => setAccountId(e.target.value)}
              className="mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
            >
              {connected.length === 0 && <option value="">No connected channel</option>}
              {connected.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.channelTitle}
                </option>
              ))}
            </select>
          </div>

          <div>
            <div className="flex items-baseline justify-between">
              <label htmlFor="shorts-title" className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                Title
              </label>
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400">{title.trim().length}/100</span>
            </div>
            <input
              id="shorts-title"
              value={title}
              disabled={busy}
              maxLength={120}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Give your Short a title"
              className="mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
            />
          </div>

          <div>
            <div className="flex items-baseline justify-between">
              <label htmlFor="shorts-desc" className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                Description
              </label>
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400">{description.length}/5000</span>
            </div>
            <textarea
              id="shorts-desc"
              value={description}
              disabled={busy}
              rows={3}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Hashtags, links, credits…"
              className="mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="shorts-tags" className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                Tags (comma-separated)
              </label>
              <input
                id="shorts-tags"
                value={tagsInput}
                disabled={busy}
                onChange={(e) => setTagsInput(e.target.value)}
                placeholder="shorts, tutorial"
                className="mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </div>
            <div>
              <label htmlFor="shorts-category" className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                Category
              </label>
              <select
                id="shorts-category"
                value={categoryId}
                disabled={busy}
                onChange={(e) => setCategoryId(e.target.value)}
                className="mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <fieldset>
            <legend className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">Visibility</legend>
            <div className="mt-1 grid grid-cols-3 gap-2">
              {[
                { value: 'public', label: 'Public' },
                { value: 'unlisted', label: 'Unlisted' },
                { value: 'private', label: 'Private' },
              ].map((opt) => (
                <label
                  key={opt.value}
                  className={`cursor-pointer rounded-xl border px-3 py-2 text-center text-sm font-medium transition-colors ${
                    privacyStatus === opt.value
                      ? 'border-violet-500 bg-violet-500/10 text-violet-700 dark:text-violet-300'
                      : 'border-zinc-200 text-zinc-600 hover:border-zinc-300 dark:border-zinc-700 dark:text-zinc-400'
                  } ${busy ? 'pointer-events-none opacity-60' : ''}`}
                >
                  <input
                    type="radio"
                    name="shorts-privacy"
                    value={opt.value}
                    checked={privacyStatus === opt.value}
                    disabled={busy}
                    onChange={() => setPrivacyStatus(opt.value)}
                    className="sr-only"
                  />
                  {opt.label}
                </label>
              ))}
            </div>
          </fieldset>

          {privacyStatus === 'private' && (
            <div>
              <label htmlFor="shorts-publish-at" className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                Schedule publication (optional)
              </label>
              <input
                id="shorts-publish-at"
                type="datetime-local"
                value={publishAtLocal}
                disabled={busy}
                onChange={(e) => setPublishAtLocal(e.target.value)}
                className="mt-1 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
              <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                Scheduled Shorts upload as private first; YouTube publishes them at this time.
              </p>
            </div>
          )}

          {metadataValidation.errors.length > 0 && (
            <p className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
              {metadataValidation.errors[0]}
            </p>
          )}

          {formError && phase !== 'uploading' && (
            <p role="alert" className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
              {formError}
            </p>
          )}

          {serverWarnings.length > 0 && (
            <ul className="space-y-1.5">
              {serverWarnings.map((w) => (
                <li
                  key={w}
                  className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  {w}
                </li>
              ))}
            </ul>
          )}

          {finished && (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-3 text-xs text-emerald-800 dark:text-emerald-200">
              <p className="flex items-center gap-2 font-semibold">
                <CheckCircle2 className="h-4 w-4" />
                Upload complete — YouTube is processing your Short.
              </p>
              {finished.youtubeUrl && (
                <a
                  href={finished.youtubeUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-1 inline-block font-medium underline underline-offset-2"
                >
                  Open on YouTube
                </a>
              )}
              <div>
                <button
                  type="button"
                  onClick={handleReset}
                  className="mt-2 rounded-lg border border-emerald-500/40 px-3 py-1.5 font-semibold transition-colors hover:bg-emerald-500/10"
                >
                  Upload another
                </button>
              </div>
            </div>
          )}

          {(busy || phase === 'error') && progress.total > 0 && (
            <div>
              <div className="flex items-center justify-between text-xs text-zinc-600 dark:text-zinc-400">
                <span>
                  {phase === 'creating' ? 'Starting resumable session…' : `${formatBytes(progress.received)} of ${formatBytes(progress.total)}`}
                </span>
                <span className="font-semibold">{pct}%</span>
              </div>
              <div
                role="progressbar"
                aria-valuenow={pct}
                aria-valuemin={0}
                aria-valuemax={100}
                className="mt-1 h-2.5 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800"
              >
                <div
                  className={`h-full rounded-full transition-all ${paused ? 'bg-amber-500' : 'bg-gradient-to-r from-violet-600 to-fuchsia-600'}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            {!busy && phase !== 'done' && (
              <button
                type="button"
                onClick={() => void handleStart()}
                disabled={!file || probing}
                className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-fuchsia-600 px-4 py-2.5 text-xs font-semibold text-white shadow-md shadow-violet-600/25 transition-all hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <UploadCloud className="h-4 w-4" />
                Upload Short
              </button>
            )}
            {phase === 'uploading' && (
              <>
                <button
                  type="button"
                  onClick={() => setPaused((p) => !p)}
                  className="inline-flex items-center gap-2 rounded-xl border border-zinc-300 px-4 py-2.5 text-xs font-semibold text-zinc-700 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  {paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
                  {paused ? 'Resume' : 'Pause'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleCancel()}
                  className="inline-flex items-center gap-2 rounded-xl border border-red-500/40 px-4 py-2.5 text-xs font-semibold text-red-600 transition-colors hover:bg-red-500/10 dark:text-red-300"
                >
                  Cancel
                </button>
              </>
            )}
            {phase === 'error' && (
              <button
                type="button"
                onClick={() => void handleStart()}
                className="inline-flex items-center gap-2 rounded-xl border border-zinc-300 px-4 py-2.5 text-xs font-semibold text-zinc-700 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                Try again
              </button>
            )}
          </div>

          <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            Uploads use YouTube resumable sessions through this server — your Google tokens never
            leave the backend. Each upload consumes YouTube API quota; failed chunks retry
            automatically and pause/resume never loses progress.
          </p>
        </div>
      </section>
    </div>
  );
}
