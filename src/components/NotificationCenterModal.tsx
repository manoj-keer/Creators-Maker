import React, { useRef, useState } from 'react';
import { useDialogA11y } from './Modal';
import {
  Bell,
  X,
  CheckCircle2,
  AlertTriangle,
  Clock,
  UploadCloud,
  Share2,
  CheckCheck,
  Trash2,
  ExternalLink,
} from 'lucide-react';
import {
  WorkspaceNotificationDTO,
  NotificationCategory,
  NavSection,
} from '../types/workspace';

interface NotificationCenterModalProps {
  isOpen: boolean;
  notifications: WorkspaceNotificationDTO[];
  onClose: () => void;
  onMarkRead: (notificationId: string) => Promise<void>;
  onMarkAllRead: () => Promise<void>;
  onDeleteNotification: (notificationId: string) => Promise<void>;
  onNavigate: (section: NavSection) => void;
}

export const NotificationCenterModal: React.FC<NotificationCenterModalProps> = ({
  isOpen,
  notifications,
  onClose,
  onMarkRead,
  onMarkAllRead,
  onDeleteNotification,
  onNavigate,
}) => {
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useDialogA11y(isOpen, onClose, dialogRef);

  if (!isOpen) return null;

  const unreadCount = notifications.filter((n) => !n.isRead).length;
  const visibleNotifications =
    filter === 'unread' ? notifications.filter((n) => !n.isRead) : notifications;

  const renderCategoryIcon = (category: NotificationCategory, severity: string) => {
    switch (category) {
      case 'publishing_success':
        return (
          <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
            <CheckCircle2 className="w-4 h-4" />
          </div>
        );
      case 'publishing_failure':
        return (
          <div className="w-8 h-8 rounded-lg bg-red-500/15 border border-red-500/30 flex items-center justify-center text-red-400 shrink-0">
            <AlertTriangle className="w-4 h-4" />
          </div>
        );
      case 'scheduled_processing':
        return (
          <div className="w-8 h-8 rounded-lg bg-violet-500/15 border border-violet-500/30 flex items-center justify-center text-violet-400 shrink-0">
            <Clock className="w-4 h-4" />
          </div>
        );
      case 'media_upload':
        return (
          <div className="w-8 h-8 rounded-lg bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400 shrink-0">
            <UploadCloud className="w-4 h-4" />
          </div>
        );
      case 'account_connection':
        return (
          <div
            className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
              severity === 'error' || severity === 'warning'
                ? 'bg-amber-500/15 border border-amber-500/30 text-amber-400'
                : 'bg-emerald-500/15 border border-emerald-500/30 text-emerald-400'
            }`}
          >
            <Share2 className="w-4 h-4" />
          </div>
        );
    }
  };

  const getTargetSection = (category: NotificationCategory): { section: NavSection; label: string } => {
    switch (category) {
      case 'publishing_success':
      case 'publishing_failure':
        return { section: 'upload-history', label: 'View Job History' };
      case 'scheduled_processing':
        return { section: 'content-calendar', label: 'Open Calendar' };
      case 'media_upload':
        return { section: 'media-library', label: 'Open Media Library' };
      case 'account_connection':
        return { section: 'connected-platforms', label: 'Check Accounts' };
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Workspace Notifications"
      className="fixed inset-0 z-[60] bg-black/70 backdrop-blur-sm flex justify-end"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="bg-zinc-900 border-l border-zinc-800 w-full max-w-md h-full flex flex-col shadow-2xl outline-none"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Bell className="w-4 h-4 text-violet-400" />
            <h2 className="text-base font-semibold text-zinc-100">Workspace Notifications</h2>
            {unreadCount > 0 && (
              <span className="px-2 py-0.5 rounded-md bg-violet-600/20 border border-violet-500/30 text-violet-300 text-xs font-medium tabular-nums">
                {unreadCount} new
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close notifications"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Sub-toolbar */}
        <div className="px-5 py-2.5 border-b border-zinc-800/80 bg-zinc-950/40 flex items-center justify-between">
          <div className="inline-flex items-center p-0.5 rounded-lg bg-zinc-900 border border-zinc-800">
            <button
              onClick={() => setFilter('all')}
              className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                filter === 'all' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              All ({notifications.length})
            </button>
            <button
              onClick={() => setFilter('unread')}
              className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                filter === 'unread' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Unread ({unreadCount})
            </button>
          </div>

          {unreadCount > 0 && (
            <button
              onClick={onMarkAllRead}
              className="inline-flex items-center gap-1.5 text-xs text-violet-400 hover:text-violet-300 font-medium cursor-pointer"
            >
              <CheckCheck className="w-3.5 h-3.5" />
              Mark all read
            </button>
          )}
        </div>

        {/* Notification List */}
        <div className="flex-1 overflow-y-auto divide-y divide-zinc-800/60">
          {visibleNotifications.length === 0 ? (
            <div className="p-12 text-center">
              <div className="w-11 h-11 rounded-xl bg-zinc-800/60 border border-zinc-700/50 flex items-center justify-center mx-auto mb-3 text-zinc-500">
                <Bell className="w-5 h-5" />
              </div>
              <p className="text-sm font-medium text-zinc-300">
                {filter === 'unread' ? 'No unread notifications' : 'No workspace notifications yet'}
              </p>
              <p className="text-xs text-zinc-500 mt-1 max-w-xs mx-auto">
                Persistent alerts for publishing results, scheduled post execution, media uploads, and account status appear here.
              </p>
            </div>
          ) : (
            visibleNotifications.map((item) => {
              const target = getTargetSection(item.category);
              return (
                <div
                  key={item.id}
                  className={`p-4 transition-colors ${
                    item.isRead ? 'bg-transparent hover:bg-zinc-800/20' : 'bg-violet-500/[0.04] hover:bg-violet-500/[0.07]'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    {renderCategoryIcon(item.category, item.severity)}

                    <div className="flex-1 min-w-0">
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-xs font-semibold text-zinc-100 leading-snug">
                          {item.title}
                        </p>
                        {!item.isRead && (
                          <span className="w-2 h-2 rounded-full bg-violet-400 shrink-0 mt-1" title="Unread" />
                        )}
                      </div>

                      <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
                        {item.message}
                      </p>

                      <div className="flex items-center justify-between gap-2 mt-3">
                        <span className="text-[11px] text-zinc-500">{item.createdAt}</span>

                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => {
                              if (!item.isRead) {
                                onMarkRead(item.id);
                              }
                              onNavigate(target.section);
                              onClose();
                            }}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-violet-400 hover:text-violet-300 cursor-pointer"
                          >
                            <span>{target.label}</span>
                            <ExternalLink className="w-3 h-3" />
                          </button>

                          {!item.isRead && (
                            <button
                              onClick={() => onMarkRead(item.id)}
                              className="text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer"
                            >
                              Mark read
                            </button>
                          )}

                          <button
                            onClick={() => onDeleteNotification(item.id)}
                            className="p-1 rounded text-zinc-500 hover:text-red-400 transition-colors cursor-pointer"
                            title="Delete notification"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
