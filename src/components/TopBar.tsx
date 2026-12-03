import React, { memo } from 'react';
import { Menu, Plus, History } from 'lucide-react';
import type { AppSection } from '../types/youtube';

interface TopBarProps {
  activeSection: AppSection;
  onSelectSection: (section: AppSection) => void;
  onOpenMobileMenu: () => void;
  workspaceName: string;
}

const SECTION_META: Record<AppSection, { label: string; hint: string }> = {
  dashboard: { label: 'Dashboard', hint: 'Workspace overview & insights' },
  'create-post': { label: 'Create Post', hint: 'Compose, preview & publish' },
  'content-calendar': { label: 'Content Calendar', hint: 'Plan & reschedule' },
  'media-library': { label: 'Media Library', hint: 'Uploads & assets' },
  'caption-templates': { label: 'Caption Templates', hint: 'Reusable copy' },
  'upload-history': { label: 'Upload History', hint: 'Queue & delivery logs' },
  'connected-platforms': { label: 'Connected Platforms', hint: 'Accounts & health' },
  'youtube-shorts': { label: 'YouTube Shorts', hint: 'Shorts uploads & analytics' },
  settings: { label: 'Settings', hint: 'Workspace preferences' },
};

const QUICK_LINKS: Array<{ id: AppSection; label: string }> = [
  { id: 'dashboard', label: 'Overview' },
  { id: 'create-post', label: 'Studio Editor' },
  { id: 'content-calendar', label: 'Calendar' },
  { id: 'media-library', label: 'Media Library' },
  { id: 'upload-history', label: 'Queue & Logs' },
];

const TopBarInner: React.FC<TopBarProps> = ({
  activeSection,
  onSelectSection,
  onOpenMobileMenu,
  workspaceName,
}) => {
  const meta = SECTION_META[activeSection];

  return (
    <header className="sticky top-0 z-30 flex h-16 shrink-0 items-center justify-between gap-4 border-b border-zinc-200 bg-white/85 px-4 backdrop-blur-xl dark:border-zinc-800/80 dark:bg-[#0B0C10]/85 sm:px-6">
      {/* Zone 1: Mobile Menu Trigger + Breadcrumb Context */}
      <div className="flex min-w-0 items-center gap-3">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Open navigation menu"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-zinc-200 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800/60 dark:hover:text-zinc-100 lg:hidden"
        >
          <Menu className="h-5 w-5" />
        </button>

        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2 text-sm">
            <button
              type="button"
              onClick={() => onSelectSection('dashboard')}
              className="hidden max-w-[140px] truncate text-zinc-500 transition-colors hover:text-zinc-900 sm:block dark:text-zinc-400 dark:hover:text-zinc-200 cursor-pointer"
            >
              {workspaceName}
            </button>
            <span
              className="hidden text-zinc-300 sm:block dark:text-zinc-700"
              aria-hidden="true"
            >
              /
            </span>
            <span className="shrink-0 font-display text-[15px] font-bold tracking-tight whitespace-nowrap text-zinc-900 dark:text-zinc-100">
              {meta.label}
            </span>
          </div>
          <p className="hidden truncate text-[11px] text-zinc-500 md:block dark:text-zinc-500">
            {meta.hint}
          </p>
        </div>
      </div>

      {/* Zone 2: Quick Workspace Section Links (Desktop) */}
      <nav
        aria-label="Quick section jump"
        className="hidden items-center gap-1 text-xs font-medium text-zinc-500 xl:flex dark:text-zinc-400"
      >
        {QUICK_LINKS.map((link) => {
          const isActive = activeSection === link.id;
          return (
            <button
              key={link.id}
              type="button"
              onClick={() => onSelectSection(link.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`shrink-0 rounded-lg px-3 py-2 whitespace-nowrap transition-colors cursor-pointer ${
                isActive
                  ? 'bg-violet-600/10 text-violet-700 dark:bg-violet-500/15 dark:text-violet-200'
                  : 'hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800/60 dark:hover:text-zinc-100'
              }`}
            >
              {link.label}
            </button>
          );
        })}
      </nav>

      {/* Zone 3: 1 Primary Action Button */}
      <div className="flex shrink-0 items-center">
        {activeSection !== 'create-post' ? (
          <button
            type="button"
            onClick={() => onSelectSection('create-post')}
            className="inline-flex shrink-0 items-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-fuchsia-600 px-4 py-2.5 text-xs font-semibold whitespace-nowrap text-white shadow-md shadow-violet-600/25 transition-all duration-150 hover:shadow-lg hover:shadow-violet-600/30 hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-500 cursor-pointer"
          >
            <Plus className="h-4 w-4" strokeWidth={2.5} />
            <span className="hidden sm:inline">Create New Post</span>
            <span className="sm:hidden">Create</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onSelectSection('upload-history')}
            className="inline-flex shrink-0 items-center gap-2 rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-2.5 text-xs font-medium whitespace-nowrap text-zinc-700 transition-colors duration-150 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 cursor-pointer"
          >
            <History className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">View Upload History</span>
            <span className="sm:hidden">History</span>
          </button>
        )}
      </div>
    </header>
  );
};

export const TopBar = memo(TopBarInner);
