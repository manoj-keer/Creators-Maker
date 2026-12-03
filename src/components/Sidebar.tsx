import React, { memo } from 'react';
import {
  LayoutDashboard,
  FilePlus2,
  Calendar,
  FolderOpen,
  FileText,
  History,
  Share2,
  Youtube,
  Settings,
  Clapperboard,
  Bell,
  X,
  LogOut,
} from 'lucide-react';
import {
  StudioUserDTO,
  WorkspaceSettings,
} from '../types/workspace';
import type { AppSection } from '../types/youtube';

interface SidebarProps {
  activeSection: AppSection;
  onSelectSection: (section: AppSection) => void;
  draftCount: number;
  scheduledCount?: number;
  mediaCount?: number;
  templateCount?: number;
  unreadNotificationsCount?: number;
  onOpenNotifications?: () => void;
  settings: WorkspaceSettings;
  currentUser?: StudioUserDTO | null;
  onLogout?: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

interface NavItemConfig {
  id: AppSection;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  count?: number;
}

interface NavGroup {
  label: string;
  items: NavItemConfig[];
}

const SidebarInner: React.FC<SidebarProps> = ({
  activeSection,
  onSelectSection,
  draftCount,
  scheduledCount = 0,
  mediaCount = 0,
  templateCount = 0,
  unreadNotificationsCount = 0,
  onOpenNotifications,
  settings,
  currentUser,
  onLogout,
  mobileOpen,
  onCloseMobile,
}) => {
  const navGroups: NavGroup[] = [
    {
      label: 'Workspace',
      items: [
        { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
        { id: 'create-post', label: 'Create Post', icon: FilePlus2 },
      ],
    },
    {
      label: 'Plan',
      items: [
        {
          id: 'content-calendar',
          label: 'Content Calendar',
          icon: Calendar,
          count: scheduledCount > 0 ? scheduledCount : undefined,
        },
        {
          id: 'media-library',
          label: 'Media Library',
          icon: FolderOpen,
          count: mediaCount > 0 ? mediaCount : undefined,
        },
        {
          id: 'caption-templates',
          label: 'Caption Templates',
          icon: FileText,
          count: templateCount > 0 ? templateCount : undefined,
        },
        {
          id: 'upload-history',
          label: 'Upload History',
          icon: History,
          count: draftCount > 0 ? draftCount : undefined,
        },
      ],
    },
    {
      label: 'Connect',
      items: [
        { id: 'connected-platforms', label: 'Connected Platforms', icon: Share2 },
        { id: 'youtube-shorts', label: 'YouTube Shorts', icon: Youtube },
        { id: 'settings', label: 'Settings', icon: Settings },
      ],
    },
  ];

  const handleNavClick = (section: AppSection) => {
    onSelectSection(section);
    onCloseMobile();
  };

  const initials =
    settings.workspaceName
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((word) => word[0]?.toUpperCase() ?? '')
      .join('') || 'CM';

  const renderNavItem = (item: NavItemConfig) => {
    const Icon = item.icon;
    const isActive = activeSection === item.id;
    return (
      <button
        key={item.id}
        type="button"
        onClick={() => handleNavClick(item.id)}
        aria-current={isActive ? 'page' : undefined}
        className={`group relative flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-sm font-medium transition-all duration-150 whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-500 cursor-pointer ${
          isActive
            ? 'bg-gradient-to-r from-violet-600/15 to-fuchsia-600/10 text-violet-700 dark:from-violet-500/20 dark:to-fuchsia-500/10 dark:text-violet-200'
            : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800/50 dark:hover:text-zinc-100'
        }`}
      >
        {isActive && (
          <span
            aria-hidden="true"
            className="absolute top-1/2 left-0 h-5 w-1 -translate-y-1/2 rounded-r-full bg-gradient-to-b from-violet-500 to-fuchsia-500"
          />
        )}
        <span className="flex min-w-0 items-center gap-3">
          <Icon
            className={`h-4.5 w-4.5 shrink-0 transition-colors ${
              isActive
                ? 'text-violet-600 dark:text-violet-300'
                : 'text-zinc-400 group-hover:text-zinc-700 dark:text-zinc-500 dark:group-hover:text-zinc-300'
            }`}
          />
          <span className="truncate">{item.label}</span>
        </span>

        {typeof item.count === 'number' && (
          <span
            className={`rounded-md px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums ${
              isActive
                ? 'bg-violet-600/15 text-violet-700 dark:bg-violet-500/20 dark:text-violet-200'
                : 'bg-zinc-100 text-zinc-500 dark:bg-zinc-800/80 dark:text-zinc-400'
            }`}
          >
            {item.count}
          </span>
        )}
      </button>
    );
  };

  return (
    <>
      {/* Mobile Backdrop */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/60 backdrop-blur-xs lg:hidden"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}

      {/* Sidebar Container */}
      <aside
        aria-label="Primary Workspace Navigation"
        className={`fixed inset-y-0 left-0 z-50 flex w-[268px] flex-col border-r border-zinc-200 bg-white transition-transform duration-200 ease-out dark:border-zinc-800/80 dark:bg-[#0E1016] lg:static lg:translate-x-0 ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        {/* Brand Lockup */}
        <div className="flex h-16 items-center justify-between border-b border-zinc-200 px-5 dark:border-zinc-800/80">
          <button
            type="button"
            onClick={() => handleNavClick('dashboard')}
            className="flex min-w-0 items-center gap-3 rounded-lg text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-500"
          >
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-violet-600 via-violet-600 to-fuchsia-600 text-white shadow-md shadow-violet-600/25">
              <Clapperboard className="h-4.5 w-4.5" />
            </div>
            <div className="min-w-0">
              <p className="truncate font-display text-sm font-bold tracking-tight text-zinc-900 dark:text-zinc-100">
                Creator&apos;s Maker
              </p>
              <p className="truncate text-[11px] font-medium tracking-wide text-zinc-500 uppercase dark:text-zinc-400">
                CM Studio
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close navigation menu"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800/60 dark:hover:text-zinc-100 lg:hidden"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        {/* Grouped Navigation Links */}
        <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-5">
          {navGroups.map((group) => (
            <div key={group.label}>
              <p className="mb-1.5 px-3 text-[10px] font-semibold tracking-[0.12em] text-zinc-400 uppercase dark:text-zinc-500">
                {group.label}
              </p>
              <div className="space-y-0.5">
                {group.items.map(renderNavItem)}
              </div>
            </div>
          ))}

          {/* Persistent Notification Center Trigger */}
          {onOpenNotifications && (
            <div className="border-t border-zinc-200 pt-3 dark:border-zinc-800/80">
              <button
                type="button"
                onClick={() => {
                  onOpenNotifications();
                  onCloseMobile();
                }}
                className="group flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-sm font-medium whitespace-nowrap text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800/50 dark:hover:text-zinc-100 cursor-pointer"
              >
                <span className="flex min-w-0 items-center gap-3">
                  <span className="relative shrink-0">
                    <Bell className="h-4.5 w-4.5 text-zinc-400 group-hover:text-violet-500 dark:text-zinc-500 dark:group-hover:text-violet-400" />
                    {unreadNotificationsCount > 0 && (
                      <span
                        aria-hidden="true"
                        className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-violet-500 ring-2 ring-white dark:ring-[#0E1016]"
                      />
                    )}
                  </span>
                  <span className="truncate">Notifications</span>
                </span>
                {unreadNotificationsCount > 0 && (
                  <span className="rounded-md bg-violet-600 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-white tabular-nums">
                    {unreadNotificationsCount}
                  </span>
                )}
              </button>
            </div>
          )}
        </nav>

        {/* Bottom Workspace Identity & Sign Out */}
        <div className="space-y-2 border-t border-zinc-200 p-3 dark:border-zinc-800/80">
          <div className="flex items-center gap-2 rounded-xl bg-zinc-50 p-2 dark:bg-zinc-900/60">
            <button
              type="button"
              onClick={() => handleNavClick('settings')}
              className="flex min-w-0 flex-1 items-center gap-3 rounded-lg p-1 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-500 cursor-pointer"
            >
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-violet-600 to-fuchsia-600 font-display text-xs font-bold text-white">
                {initials}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-200">
                  {settings.workspaceName}
                </p>
                {settings.workspaceSubtitle?.trim() ? (
                  <p className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                    {settings.workspaceSubtitle}
                  </p>
                ) : (
                  <p className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                    {currentUser?.email || settings.creatorHandle}
                  </p>
                )}
              </div>
            </button>

            {onLogout && (
              <button
                type="button"
                onClick={onLogout}
                title="Sign out of CM Studio"
                aria-label="Sign out of CM Studio"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-red-500/10 hover:text-red-600 dark:text-zinc-400 dark:hover:bg-red-500/15 dark:hover:text-red-300 cursor-pointer"
              >
                <LogOut className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </aside>
    </>
  );
};

export const Sidebar = memo(SidebarInner);
