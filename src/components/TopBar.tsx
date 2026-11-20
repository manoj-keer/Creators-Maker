import React from 'react';
import { Menu, Plus, History } from 'lucide-react';
import { NavSection } from '../types/workspace';

interface TopBarProps {
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
  onOpenMobileMenu: () => void;
  workspaceName: string;
}

const SECTION_LABELS: Record<NavSection, string> = {
  dashboard: 'Dashboard',
  'create-post': 'Create Post',
  'content-calendar': 'Content Calendar',
  'media-library': 'Media Library',
  'caption-templates': 'Caption Templates',
  'upload-history': 'Upload History',
  'connected-platforms': 'Connected Platforms',
  settings: 'Settings',
};

export const TopBar: React.FC<TopBarProps> = ({
  activeSection,
  onSelectSection,
  onOpenMobileMenu,
  workspaceName,
}) => {
  return (
    <header className="sticky top-0 z-30 flex h-16 shrink-0 items-center justify-between gap-8 border-b border-zinc-200 bg-white/90 px-4 backdrop-blur-md dark:border-zinc-800/80 dark:bg-[#0B0C10]/90 sm:px-8">
      {/* Zone 1: Mobile Menu Trigger + Breadcrumb Context */}
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Open navigation menu"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-zinc-200 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800/60 dark:hover:text-zinc-100 lg:hidden"
        >
          <Menu className="h-5 w-5" />
        </button>

        <div className="flex items-center gap-2 text-sm min-w-0">
          <button
            type="button"
            onClick={() => onSelectSection('dashboard')}
            className="text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200 transition-colors truncate max-w-[140px] sm:max-w-none cursor-pointer"
          >
            {workspaceName}
          </button>
          <span className="text-zinc-300 dark:text-zinc-700" aria-hidden="true">
            /
          </span>
          <span className="font-medium text-zinc-900 dark:text-zinc-100 whitespace-nowrap shrink-0">
            {SECTION_LABELS[activeSection]}
          </span>
        </div>
      </div>

      {/* Zone 2: Quick Workspace Section Links (Desktop) */}
      <nav
        aria-label="Quick section jump"
        className="hidden xl:flex items-center gap-6 text-xs font-medium text-zinc-500 dark:text-zinc-400"
      >
        <button
          type="button"
          onClick={() => onSelectSection('dashboard')}
          className={`hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            activeSection === 'dashboard'
              ? 'text-zinc-900 dark:text-zinc-100 underline underline-offset-4 decoration-violet-500'
              : ''
          }`}
        >
          Overview
        </button>
        <button
          type="button"
          onClick={() => onSelectSection('create-post')}
          className={`hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            activeSection === 'create-post'
              ? 'text-zinc-900 dark:text-zinc-100 underline underline-offset-4 decoration-violet-500'
              : ''
          }`}
        >
          Studio Editor
        </button>
        <button
          type="button"
          onClick={() => onSelectSection('content-calendar')}
          className={`hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            activeSection === 'content-calendar'
              ? 'text-zinc-900 dark:text-zinc-100 underline underline-offset-4 decoration-violet-500'
              : ''
          }`}
        >
          Calendar
        </button>
        <button
          type="button"
          onClick={() => onSelectSection('media-library')}
          className={`hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            activeSection === 'media-library'
              ? 'text-zinc-900 dark:text-zinc-100 underline underline-offset-4 decoration-violet-500'
              : ''
          }`}
        >
          Media Library
        </button>
        <button
          type="button"
          onClick={() => onSelectSection('upload-history')}
          className={`hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            activeSection === 'upload-history'
              ? 'text-zinc-900 dark:text-zinc-100 underline underline-offset-4 decoration-violet-500'
              : ''
          }`}
        >
          Queue &amp; Logs
        </button>
      </nav>

      {/* Zone 3: 1 Primary Action Button */}
      <div className="flex items-center shrink-0">
        {activeSection !== 'create-post' ? (
          <button
            type="button"
            onClick={() => onSelectSection('create-post')}
            className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-xs font-medium text-white shadow-xs transition-colors duration-150 hover:bg-violet-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-500 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            <span>Create New Post</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onSelectSection('upload-history')}
            className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 bg-zinc-50 px-4 py-2 text-xs font-medium text-zinc-700 transition-colors duration-150 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <History className="h-3.5 w-3.5" />
            <span>View Upload History</span>
          </button>
        )}
      </div>
    </header>
  );
};
