import React from 'react';
import {
  LayoutDashboard,
  FilePlus2,
  Calendar,
  FolderOpen,
  FileText,
  History,
  Share2,
  Settings,
  Clapperboard,
  Bell,
  X,
  LogOut,
} from 'lucide-react';
import {
  NavSection,
  StudioUserDTO,
  WorkspaceSettings,
} from '../types/workspace';

interface SidebarProps {
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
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
  id: NavSection;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  count?: number;
}

export const Sidebar: React.FC<SidebarProps> = ({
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
  const navItems: NavItemConfig[] = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'create-post', label: 'Create Post', icon: FilePlus2 },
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
    { id: 'connected-platforms', label: 'Connected Platforms', icon: Share2 },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  const handleNavClick = (section: NavSection) => {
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
        className={`fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r border-zinc-200 bg-white transition-transform duration-150 ease-out dark:border-zinc-800/80 dark:bg-[#0E1016] lg:static lg:translate-x-0 ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        {/* Brand Lockup */}
        <div className="flex h-16 items-center justify-between border-b border-zinc-200 px-5 dark:border-zinc-800/80">
          <button
            type="button"
            onClick={() => handleNavClick('dashboard')}
            className="flex items-center gap-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-500 rounded-lg"
          >
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-violet-600 text-white shadow-xs">
              <Clapperboard className="h-4.5 w-4.5" />
            </div>
            <div className="min-w-0">
              <p className="font-display text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 truncate">
                Creator&apos;s Maker
              </p>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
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

        {/* Navigation Links */}
        <nav className="flex-1 space-y-1 px-3 py-5 overflow-y-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavClick(item.id)}
                className={`group flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition-colors duration-150 whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-500 cursor-pointer ${
                  isActive
                    ? 'bg-violet-600/12 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300'
                    : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800/50 dark:hover:text-zinc-100'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Icon
                    className={`h-4.5 w-4.5 shrink-0 transition-colors ${
                      isActive
                        ? 'text-violet-600 dark:text-violet-400'
                        : 'text-zinc-400 group-hover:text-zinc-700 dark:text-zinc-500 dark:group-hover:text-zinc-300'
                    }`}
                  />
                  <span className="truncate">{item.label}</span>
                </span>

                {typeof item.count === 'number' && (
                  <span className="font-mono text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}

          {/* Persistent Notification Center Trigger */}
          {onOpenNotifications && (
            <div className="pt-3 mt-3 border-t border-zinc-200 dark:border-zinc-800/80">
              <button
                type="button"
                onClick={() => {
                  onOpenNotifications();
                  onCloseMobile();
                }}
                className="group flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800/50 dark:hover:text-zinc-100 transition-colors cursor-pointer"
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Bell className="h-4.5 w-4.5 shrink-0 text-zinc-400 group-hover:text-violet-500 dark:text-zinc-500 dark:group-hover:text-violet-400" />
                  <span className="truncate">Notifications</span>
                </span>
                {unreadNotificationsCount > 0 && (
                  <span className="px-1.5 py-0.5 rounded bg-violet-600 text-white font-mono text-[11px] font-semibold tabular-nums">
                    {unreadNotificationsCount}
                  </span>
                )}
              </button>
            </div>
          )}
        </nav>

        {/* Bottom Workspace Identity & Sign Out */}
        <div className="border-t border-zinc-200 p-4 dark:border-zinc-800/80 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => handleNavClick('settings')}
              className="flex min-w-0 flex-1 items-center gap-3 rounded-lg p-2 text-left transition-colors hover:bg-zinc-100 dark:hover:bg-zinc-800/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-500 cursor-pointer"
            >
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-zinc-200 font-display text-xs font-semibold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                {initials}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-200">
                  {settings.workspaceName}
                </p>
                <p className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                  {currentUser?.email || settings.creatorHandle}
                </p>
              </div>
            </button>

            {onLogout && (
              <button
                type="button"
                onClick={onLogout}
                title="Sign out of CM Studio"
                aria-label="Sign out of CM Studio"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-zinc-200 text-zinc-500 transition-colors hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-600 dark:border-zinc-800 dark:text-zinc-400 dark:hover:border-red-500/40 dark:hover:bg-red-500/15 dark:hover:text-red-300 cursor-pointer"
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
