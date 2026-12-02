import React, { useRef, useState } from 'react';
import { useDialogA11y } from './Modal';
import {
  X,
  Instagram,
  Facebook,
  Film,
  Image as ImageIcon,
  MessageSquare,
  Calendar,
  FileText,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import { MediaFileMetadata, PlatformId } from '../types/workspace';

interface PostPreviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  internalNotes: string;
  caption: string;
  firstComment: string;
  platforms: PlatformId[];
  media: MediaFileMetadata | null;
  publishMode: 'immediate' | 'scheduled';
  scheduledDate: string;
  scheduledTime: string;
  creatorHandle: string;
  workspaceName: string;
}

export const PostPreviewModal: React.FC<PostPreviewModalProps> = ({
  isOpen,
  onClose,
  title,
  internalNotes,
  caption,
  firstComment,
  platforms,
  media,
  publishMode,
  scheduledDate,
  scheduledTime,
  creatorHandle,
  workspaceName,
}) => {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useDialogA11y(isOpen, onClose, dialogRef);

  const [previewPlatform, setPreviewPlatform] = useState<PlatformId>(
    platforms.includes('instagram')
      ? 'instagram'
      : platforms.includes('facebook')
      ? 'facebook'
      : 'instagram'
  );

  if (!isOpen) return null;

  const isTargetSelected = platforms.includes(previewPlatform);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="post-preview-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl outline-none dark:border-zinc-800 dark:bg-[#11131A]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between border-b border-zinc-200 px-6 py-4 dark:border-zinc-800/80">
          <div>
            <h2
              id="post-preview-modal-title"
              className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100"
            >
              Pre-Publish Post Preview
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              {title ? title : 'Untitled Post'} · Inspect how your media, caption, and first comment will appear
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close preview"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Platform Switcher Bar */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 bg-zinc-50/70 px-6 py-3 dark:border-zinc-800/80 dark:bg-[#0D0F14]">
          <div className="flex items-center gap-1 rounded-lg border border-zinc-200 bg-white p-1 dark:border-zinc-800 dark:bg-[#11131A]">
            <button
              type="button"
              onClick={() => setPreviewPlatform('instagram')}
              className={`inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                previewPlatform === 'instagram'
                  ? 'bg-violet-600 text-white'
                  : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'
              }`}
            >
              <Instagram className="h-3.5 w-3.5" />
              <span>Instagram Preview</span>
            </button>

            <button
              type="button"
              onClick={() => setPreviewPlatform('facebook')}
              className={`inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                previewPlatform === 'facebook'
                  ? 'bg-violet-600 text-white'
                  : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'
              }`}
            >
              <Facebook className="h-3.5 w-3.5" />
              <span>Facebook Page Preview</span>
            </button>
          </div>

          <div className="text-xs">
            {isTargetSelected ? (
              <span className="inline-flex items-center gap-1.5 font-medium text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>
                  {previewPlatform === 'instagram' ? 'Instagram' : 'Facebook'} is selected for this post
                </span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 font-medium text-amber-600 dark:text-amber-400">
                <AlertCircle className="h-3.5 w-3.5" />
                <span>
                  {previewPlatform === 'instagram' ? 'Instagram' : 'Facebook'} is not currently selected
                </span>
              </span>
            )}
          </div>
        </div>

        {/* Modal Body */}
        <div className="grid flex-1 grid-cols-1 gap-6 overflow-y-auto p-6 lg:grid-cols-12">
          {/* Left: Simulated Media Container (7 cols) */}
          <div className="flex flex-col justify-between rounded-xl border border-zinc-200 bg-zinc-950 overflow-hidden lg:col-span-7 dark:border-zinc-800">
            {/* Post Author Header */}
            <div className="flex items-center justify-between border-b border-zinc-800 bg-zinc-900/90 px-4 py-3 text-xs text-zinc-200">
              <div className="flex items-center gap-2.5">
                <div className="flex h-7 w-7 items-center justify-center rounded-full bg-violet-600 font-display text-[11px] font-bold text-white">
                  {workspaceName.slice(0, 2).toUpperCase()}
                </div>
                <div>
                  <p className="font-semibold text-white">{creatorHandle}</p>
                  <p className="text-[11px] text-zinc-400">
                    {previewPlatform === 'instagram'
                      ? 'Instagram Creator Account'
                      : `${workspaceName} · Facebook Page`}
                  </p>
                </div>
              </div>
              <span className="font-mono text-[11px] text-zinc-400">
                {media?.kind === 'image' ? 'Image Post' : 'Video / Reel'}
              </span>
            </div>

            {/* Media Viewport */}
            <div className="flex min-h-[280px] flex-1 items-center justify-center bg-black p-2">
              {media?.previewUrl ? (
                media.kind === 'image' ? (
                  <img
                    src={media.previewUrl}
                    alt={media.name}
                    referrerPolicy="no-referrer"
                    className="max-h-[340px] w-full object-contain"
                  />
                ) : (
                  <video
                    src={media.previewUrl}
                    controls
                    playsInline
                    className="max-h-[340px] w-full object-contain"
                  />
                )
              ) : (
                <div className="flex flex-col items-center justify-center p-8 text-center text-zinc-500">
                  {media?.kind === 'image' ? (
                    <ImageIcon className="h-9 w-9 text-zinc-600" />
                  ) : (
                    <Film className="h-9 w-9 text-zinc-600" />
                  )}
                  <p className="mt-2.5 text-xs font-medium text-zinc-300">
                    {media ? media.name : 'No media file attached yet'}
                  </p>
                  <p className="mt-1 text-[11px] text-zinc-500">
                    {media
                      ? 'Re-attach local file to preview live stream'
                      : 'Select a video or image in the editor to preview media'}
                  </p>
                </div>
              )}
            </div>

            {/* Media Footer Specs */}
            <div className="flex items-center justify-between border-t border-zinc-800 bg-zinc-900/90 px-4 py-2.5 font-mono text-[11px] tabular-nums text-zinc-400">
              <span className="truncate">{media?.name || 'No file selected'}</span>
              <span>
                {media?.width && media?.height
                  ? `${media.width}×${media.height}px`
                  : media?.type || 'Unassigned'}
              </span>
            </div>
          </div>

          {/* Right: Caption, First Comment & Internal Studio Metadata (5 cols) */}
          <div className="flex flex-col justify-between space-y-4 lg:col-span-5">
            <div className="space-y-4">
              {/* Public Caption Box */}
              <div className="rounded-xl border border-zinc-200 bg-zinc-50/60 p-4 dark:border-zinc-800 dark:bg-[#0D0F14]">
                <div className="flex items-center justify-between text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  <span>Post Caption</span>
                  <span className="font-mono text-[11px] font-normal tabular-nums text-zinc-500">
                    {caption.length} chars
                  </span>
                </div>
                <div className="mt-2 max-h-40 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-zinc-700 dark:text-zinc-300">
                  {caption.trim() ? (
                    caption
                  ) : (
                    <span className="italic text-zinc-400 dark:text-zinc-500">
                      No caption written yet...
                    </span>
                  )}
                </div>
              </div>

              {/* First Comment Box */}
              <div className="rounded-xl border border-zinc-200 bg-zinc-50/60 p-4 dark:border-zinc-800 dark:bg-[#0D0F14]">
                <div className="flex items-center justify-between text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  <span className="flex items-center gap-1.5">
                    <MessageSquare className="h-3.5 w-3.5 text-violet-500" />
                    <span>Optional First Comment</span>
                  </span>
                  <span className="font-mono text-[11px] font-normal tabular-nums text-zinc-500">
                    {firstComment.length} chars
                  </span>
                </div>
                <div className="mt-2 max-h-28 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-zinc-700 dark:text-zinc-300">
                  {firstComment.trim() ? (
                    firstComment
                  ) : (
                    <span className="italic text-zinc-400 dark:text-zinc-500">
                      No first comment configured.
                    </span>
                  )}
                </div>
              </div>

              {/* Internal Studio Context (Never published publicly) */}
              <div className="rounded-xl border border-zinc-200 bg-zinc-50/60 p-4 dark:border-zinc-800 dark:bg-[#0D0F14]">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  <FileText className="h-3.5 w-3.5 text-zinc-400" />
                  <span>Internal Studio Context (Private)</span>
                </div>
                <dl className="mt-2.5 space-y-1.5 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <dt className="text-zinc-500 dark:text-zinc-400">Title:</dt>
                    <dd className="font-medium text-zinc-800 dark:text-zinc-200 text-right">
                      {title.trim() || 'Untitled Post'}
                    </dd>
                  </div>
                  <div className="flex items-start justify-between gap-2">
                    <dt className="text-zinc-500 dark:text-zinc-400">Timing:</dt>
                    <dd className="font-mono text-[11px] text-zinc-800 dark:text-zinc-200 text-right">
                      {publishMode === 'scheduled' && (scheduledDate || scheduledTime) ? (
                        <span className="inline-flex items-center gap-1">
                          <Calendar className="h-3 w-3 text-violet-500" />
                          <span>
                            {scheduledDate || 'Date unset'} {scheduledTime || ''}
                          </span>
                        </span>
                      ) : (
                        'Standard Dispatch'
                      )}
                    </dd>
                  </div>
                  {internalNotes.trim() && (
                    <div className="pt-1 border-t border-zinc-200/70 dark:border-zinc-800">
                      <dt className="text-zinc-500 dark:text-zinc-400">Notes:</dt>
                      <dd className="mt-1 text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap">
                        {internalNotes}
                      </dd>
                    </div>
                  )}
                </dl>
              </div>
            </div>

            <div className="flex items-center justify-end border-t border-zinc-200 pt-4 dark:border-zinc-800">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg bg-gradient-to-r from-violet-600 to-fuchsia-600 px-4 py-2 text-xs font-medium text-white shadow-sm shadow-violet-600/25 hover:brightness-110 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Return to Editor
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
