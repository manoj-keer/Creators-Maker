import React, { useEffect, useState } from 'react';
import {
  Moon,
  Sun,
  Monitor,
  Check,
  RotateCcw,
  Save,
  UserCheck,
  LogIn,
  UserPlus,
  LogOut,
} from 'lucide-react';
import {
  PlatformId,
  StudioUserDTO,
  ThemeMode,
  WorkspaceSettings,
} from '../types/workspace';
import {
  apiFetch,
  clearCachedCsrfToken,
  ensureCsrfToken,
} from '../utils/apiClient';

interface SettingsViewProps {
  settings: WorkspaceSettings;
  onUpdateSettings: (next: WorkspaceSettings) => Promise<void>;
  onResetWorkspaceData: () => Promise<void>;
  draftCount: number;
  currentUser: StudioUserDTO | null;
  onAuthChanged: () => Promise<void>;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  onUpdateSettings,
  onResetWorkspaceData,
  draftCount,
  currentUser,
  onAuthChanged,
}) => {
  const [workspaceNameInput, setWorkspaceNameInput] = useState(
    settings.workspaceName
  );
  const [creatorHandleInput, setCreatorHandleInput] = useState(
    settings.creatorHandle
  );
  const [subtitleInput, setSubtitleInput] = useState(
    settings.workspaceSubtitle
  );
  const [timezoneInput, setTimezoneInput] = useState(settings.timezone);
  const [saveBanner, setSaveBanner] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    setWorkspaceNameInput(settings.workspaceName);
    setCreatorHandleInput(settings.creatorHandle);
    setSubtitleInput(settings.workspaceSubtitle);
    setTimezoneInput(settings.timezone);
  }, [settings.workspaceName, settings.creatorHandle, settings.workspaceSubtitle, settings.timezone]);

  // Account Registration / Login state
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authDisplayName, setAuthDisplayName] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  const handleThemeChange = (theme: ThemeMode) => {
    void onUpdateSettings({
      ...settings,
      theme,
    });
  };

  const handleToggleDefaultPlatform = (platform: PlatformId) => {
    const exists = settings.defaultPlatforms.includes(platform);
    const nextPlatforms = exists
      ? settings.defaultPlatforms.filter((p) => p !== platform)
      : [...settings.defaultPlatforms, platform];

    void onUpdateSettings({
      ...settings,
      defaultPlatforms: nextPlatforms,
    });
  };

  const handleSaveWorkspaceInfo = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedName = workspaceNameInput.trim() || 'CM Studio';
    const cleanedHandle = creatorHandleInput.trim() || '@creator';
    const cleanedSubtitle = subtitleInput.trim().slice(0, 80);

    setWorkspaceNameInput(cleanedName);
    setCreatorHandleInput(cleanedHandle);
    setSubtitleInput(cleanedSubtitle);

    await onUpdateSettings({
      ...settings,
      workspaceName: cleanedName,
      workspaceSubtitle: cleanedSubtitle,
      creatorHandle: cleanedHandle,
      timezone: timezoneInput,
    });

    setSaveBanner('Workspace identity and preferences persisted to database.');
    window.setTimeout(() => setSaveBanner(null), 3500);
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthBusy(true);

    try {
      const endpoint =
        authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const res = await apiFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          email: authEmail,
          password: authPassword,
          displayName: authDisplayName,
          workspaceName: workspaceNameInput,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Authentication failed.');
      }

      setAuthEmail('');
      setAuthPassword('');
      setAuthDisplayName('');
      await onAuthChanged();
      setSaveBanner(
        authMode === 'register'
          ? `Registered and signed in as ${data.user.email}`
          : `Signed in as ${data.user.email}`
      );
    } catch (err: unknown) {
      setAuthError(
        err instanceof Error ? err.message : 'Authentication request failed.'
      );
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    setAuthBusy(true);
    try {
      await apiFetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'include',
      });
      clearCachedCsrfToken();
      void ensureCsrfToken(true);
      await onAuthChanged();
      setSaveBanner('Session refreshed.');
    } finally {
      setAuthBusy(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Header */}
      <section className="relative flex flex-col justify-between gap-4 overflow-hidden rounded-2xl border border-zinc-200 bg-gradient-to-br from-violet-600/[0.07] via-white to-fuchsia-600/[0.05] p-6 dark:border-zinc-800/80 dark:from-violet-500/[0.10] dark:via-[#11131A] dark:to-fuchsia-500/[0.06] sm:flex-row sm:items-end">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
            <span>Studio Configuration</span>
            <span aria-hidden="true">·</span>
            <span>Database-Backed Preferences &amp; Auth</span>
          </div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100 sm:text-3xl">
            Settings
          </h1>
          <p className="max-w-2xl text-sm text-zinc-600 dark:text-zinc-400">
            Customize appearance, workspace identity, studio account credentials, and composer behavior for Creator&apos;s Maker (CM Studio).
          </p>
        </div>

        {saveBanner && (
          <div className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-300">
            <Check className="h-3.5 w-3.5" />
            <span>{saveBanner}</span>
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 items-start">
        {/* Left Column: Appearance + Interface Preferences (6 cols) */}
        <div className="space-y-6 lg:col-span-6">
          {/* 1. Appearance Preference */}
          <section
            aria-labelledby="appearance-heading"
            className="rounded-2xl border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-[#11131A]"
          >
            <h2
              id="appearance-heading"
              className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100"
            >
              Appearance Preference
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              CM Studio is crafted dark-first for distraction-free video review, with full light and system theme support.
            </p>

            <div className="mt-5 grid grid-cols-3 gap-3">
              {(
                [
                  { id: 'dark', label: 'Dark Studio', icon: Moon },
                  { id: 'light', label: 'Light Canvas', icon: Sun },
                  { id: 'system', label: 'System Sync', icon: Monitor },
                ] as const
              ).map((option) => {
                const Icon = option.icon;
                const active = settings.theme === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => handleThemeChange(option.id)}
                    aria-pressed={active}
                    className={`flex flex-col items-center justify-center gap-2 rounded-xl border p-4 text-xs font-medium transition-colors ${
                      active
                        ? 'border-violet-500 bg-violet-600/10 text-violet-700 dark:border-violet-500 dark:bg-violet-500/15 dark:text-violet-300'
                        : 'border-zinc-200 bg-zinc-50/50 text-zinc-600 hover:border-zinc-300 hover:text-zinc-900 dark:border-zinc-800 dark:bg-[#0D0F14] dark:text-zinc-400 dark:hover:border-zinc-700 dark:hover:text-zinc-200'
                    }`}
                  >
                    <Icon className="h-4.5 w-4.5" />
                    <span className="whitespace-nowrap">{option.label}</span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* 2. Basic Interface Preferences */}
          <section
            aria-labelledby="interface-prefs-heading"
            className="rounded-2xl border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-[#11131A]"
          >
            <h2
              id="interface-prefs-heading"
              className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100"
            >
              Basic Interface Preferences
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              Control editor counters, default channel pre-selection, and workspace behavior.
            </p>

            <div className="mt-5 divide-y divide-zinc-100 dark:divide-zinc-800/60">
              {/* Toggle 1: Show Hashtag Limit Counter */}
              <div className="flex items-center justify-between gap-4 py-3.5">
                <div>
                  <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                    Show Instagram Hashtag Counter
                  </p>
                  <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                    Display live hashtag count against the 30-tag Instagram Graph API limit
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.showHashtagCounter}
                  onClick={() =>
                    void onUpdateSettings({
                      ...settings,
                      showHashtagCounter: !settings.showHashtagCounter,
                    })
                  }
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-150 ${
                    settings.showHashtagCounter
                      ? 'bg-violet-600'
                      : 'bg-zinc-300 dark:bg-zinc-700'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-xs transition duration-150 ${
                      settings.showHashtagCounter
                        ? 'translate-x-5'
                        : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              {/* Toggle 2: Compact Workspace Padding */}
              <div className="flex items-center justify-between gap-4 py-3.5">
                <div>
                  <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                    Compact Studio Density
                  </p>
                  <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                    Slightly tighter container spacing for smaller laptop viewports
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.compactLayout}
                  onClick={() =>
                    void onUpdateSettings({
                      ...settings,
                      compactLayout: !settings.compactLayout,
                    })
                  }
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-150 ${
                    settings.compactLayout
                      ? 'bg-violet-600'
                      : 'bg-zinc-300 dark:bg-zinc-700'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-xs transition duration-150 ${
                      settings.compactLayout
                        ? 'translate-x-5'
                        : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              {/* Toggle: Reduced Motion */}
              <div className="flex items-center justify-between gap-4 py-3.5">
                <div>
                  <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                    Reduced Motion
                  </p>
                  <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                    Disable interface animations and transitions across the studio
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.reducedMotion}
                  onClick={() =>
                    void onUpdateSettings({
                      ...settings,
                      reducedMotion: !settings.reducedMotion,
                    })
                  }
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-150 ${
                    settings.reducedMotion
                      ? 'bg-violet-600'
                      : 'bg-zinc-300 dark:bg-zinc-700'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-xs transition duration-150 ${
                      settings.reducedMotion
                        ? 'translate-x-5'
                        : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              {/* Toggle 3: Default Target Platforms for New Posts */}
              <div className="py-3.5">
                <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  Default Selected Platforms for New Posts
                </p>
                <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                  Pre-select these destinations whenever you open or reset the Create Post editor
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2.5">
                  {(['instagram', 'facebook'] as const).map((platform) => {
                    const selected =
                      settings.defaultPlatforms.includes(platform);
                    return (
                      <button
                        key={platform}
                        type="button"
                        onClick={() => handleToggleDefaultPlatform(platform)}
                        className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                          selected
                            ? 'border-violet-500 bg-violet-600/12 text-violet-700 dark:text-violet-300'
                            : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400'
                        }`}
                      >
                        <span>
                          {platform === 'instagram'
                            ? 'Instagram Creator Account'
                            : 'Facebook Page'}
                        </span>
                        {selected && <Check className="h-3.5 w-3.5" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </section>
        </div>

        {/* Right Column: Workspace Information + Studio Account Auth + Session Reset (6 cols) */}
        <div className="space-y-6 lg:col-span-6">
          {/* 3. Workspace Information */}
          <section
            aria-labelledby="workspace-info-heading"
            className="rounded-2xl border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-[#11131A]"
          >
            <h2
              id="workspace-info-heading"
              className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100"
            >
              Workspace Information
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              Identity shown in your sidebar navigation and studio header breadcrumbs.
            </p>

            <form
              onSubmit={(e) => void handleSaveWorkspaceInfo(e)}
              className="mt-5 space-y-4"
            >
              <div>
                <label
                  htmlFor="workspace-name-input"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  Workspace Name
                </label>
                <input
                  id="workspace-name-input"
                  type="text"
                  value={workspaceNameInput}
                  onChange={(e) => setWorkspaceNameInput(e.target.value)}
                  maxLength={40}
                  placeholder="CM Studio"
                  className="mt-1.5 w-full rounded-lg border border-zinc-200 bg-zinc-50/50 px-3.5 py-2 text-xs text-zinc-900 focus:border-violet-500 focus:bg-white focus:outline-none dark:border-zinc-800 dark:bg-[#0D0F14] dark:text-zinc-100"
                />
              </div>

              <div>
                <label
                  htmlFor="workspace-subtitle-input"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  Workspace Tagline
                </label>
                <input
                  id="workspace-subtitle-input"
                  type="text"
                  value={subtitleInput}
                  onChange={(e) => setSubtitleInput(e.target.value)}
                  maxLength={80}
                  placeholder="e.g. Weekly reels & product launches"
                  className="mt-1.5 w-full rounded-lg border border-zinc-200 bg-zinc-50/50 px-3.5 py-2 text-xs text-zinc-900 focus:border-violet-500 focus:bg-white focus:outline-none dark:border-zinc-800 dark:bg-[#0D0F14] dark:text-zinc-100"
                />
                <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                  Shown under your workspace name in the sidebar.
                </p>
              </div>

              <div>
                <label
                  htmlFor="creator-handle-input"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  Creator / Studio Handle
                </label>
                <input
                  id="creator-handle-input"
                  type="text"
                  value={creatorHandleInput}
                  onChange={(e) => setCreatorHandleInput(e.target.value)}
                  maxLength={32}
                  placeholder="@creatorstudio"
                  className="mt-1.5 w-full rounded-lg border border-zinc-200 bg-zinc-50/50 px-3.5 py-2 text-xs text-zinc-900 focus:border-violet-500 focus:bg-white focus:outline-none dark:border-zinc-800 dark:bg-[#0D0F14] dark:text-zinc-100"
                />
              </div>

              <div>
                <label
                  htmlFor="timezone-select"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  Publishing Reference Timezone
                </label>
                <select
                  id="timezone-select"
                  value={timezoneInput}
                  onChange={(e) => setTimezoneInput(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-zinc-200 bg-zinc-50/50 px-3.5 py-2 text-xs text-zinc-900 focus:border-violet-500 focus:bg-white focus:outline-none dark:border-zinc-800 dark:bg-[#0D0F14] dark:text-zinc-100"
                >
                  <option value="UTC">UTC (Coordinated Universal Time)</option>
                  <option value="America/New_York">America/New_York (EST/EDT)</option>
                  <option value="America/Los_Angeles">America/Los_Angeles (PST/PDT)</option>
                  <option value="Europe/London">Europe/London (GMT/BST)</option>
                  <option value="Asia/Kolkata">Asia/Kolkata (IST)</option>
                  <option value="Asia/Tokyo">Asia/Tokyo (JST)</option>
                </select>
              </div>

              <div className="pt-2">
                <button
                  type="submit"
                  className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-xs font-medium text-white shadow-xs transition-colors hover:bg-violet-500 whitespace-nowrap shrink-0"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>Save Workspace Info</span>
                </button>
              </div>
            </form>
          </section>

          {/* 4. Studio Account & HTTP-Only Session Security */}
          <section
            aria-labelledby="studio-auth-heading"
            className="rounded-2xl border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-[#11131A]"
          >
            <div className="flex items-center justify-between">
              <div>
                <h2
                  id="studio-auth-heading"
                  className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100"
                >
                  Studio Account &amp; Session
                </h2>
                <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                  Secured via HTTP-only session cookies and scrypt password hashing
                </p>
              </div>

              {currentUser && (
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                  <UserCheck className="h-3.5 w-3.5" />
                  <span>{currentUser.email}</span>
                </span>
              )}
            </div>

            <div className="mt-4 flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-zinc-50 p-1 dark:border-zinc-800 dark:bg-[#0D0F14]">
              <button
                type="button"
                onClick={() => {
                  setAuthMode('login');
                  setAuthError(null);
                }}
                className={`flex-1 rounded-md py-1.5 text-xs font-medium transition-colors ${
                  authMode === 'login'
                    ? 'bg-white text-zinc-900 shadow-2xs dark:bg-zinc-800 dark:text-zinc-100'
                    : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400'
                }`}
              >
                Switch / Sign In
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthMode('register');
                  setAuthError(null);
                }}
                className={`flex-1 rounded-md py-1.5 text-xs font-medium transition-colors ${
                  authMode === 'register'
                    ? 'bg-white text-zinc-900 shadow-2xs dark:bg-zinc-800 dark:text-zinc-100'
                    : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400'
                }`}
              >
                Register New Account
              </button>
            </div>

            {authError && (
              <p className="mt-3 text-xs font-medium text-red-600 dark:text-red-400">
                {authError}
              </p>
            )}

            <form
              onSubmit={(e) => void handleAuthSubmit(e)}
              className="mt-4 space-y-3"
            >
              {authMode === 'register' && (
                <div>
                  <label
                    htmlFor="auth-display-name"
                    className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                  >
                    Creator Name
                  </label>
                  <input
                    id="auth-display-name"
                    type="text"
                    value={authDisplayName}
                    onChange={(e) => setAuthDisplayName(e.target.value)}
                    placeholder="Alex Rivera"
                    className="mt-1 w-full rounded-lg border border-zinc-200 bg-zinc-50/50 px-3 py-2 text-xs text-zinc-900 focus:border-violet-500 focus:outline-none dark:border-zinc-800 dark:bg-[#0D0F14] dark:text-zinc-100"
                  />
                </div>
              )}

              <div>
                <label
                  htmlFor="auth-email-input"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  Email Address
                </label>
                <input
                  id="auth-email-input"
                  type="email"
                  required
                  value={authEmail}
                  onChange={(e) => setAuthEmail(e.target.value)}
                  placeholder="creator@example.com"
                  className="mt-1 w-full rounded-lg border border-zinc-200 bg-zinc-50/50 px-3 py-2 text-xs text-zinc-900 focus:border-violet-500 focus:outline-none dark:border-zinc-800 dark:bg-[#0D0F14] dark:text-zinc-100"
                />
              </div>

              <div>
                <label
                  htmlFor="auth-password-input"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  Password (min 8 chars)
                </label>
                <input
                  id="auth-password-input"
                  type="password"
                  required
                  minLength={8}
                  value={authPassword}
                  onChange={(e) => setAuthPassword(e.target.value)}
                  placeholder="••••••••"
                  className="mt-1 w-full rounded-lg border border-zinc-200 bg-zinc-50/50 px-3 py-2 text-xs text-zinc-900 focus:border-violet-500 focus:outline-none dark:border-zinc-800 dark:bg-[#0D0F14] dark:text-zinc-100"
                />
              </div>

              <div className="flex items-center justify-between gap-3 pt-1">
                <button
                  type="submit"
                  disabled={authBusy}
                  className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-50"
                >
                  {authMode === 'register' ? (
                    <UserPlus className="h-3.5 w-3.5" />
                  ) : (
                    <LogIn className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {authBusy
                      ? 'Processing...'
                      : authMode === 'register'
                      ? 'Create Account'
                      : 'Sign In'}
                  </span>
                </button>

                {currentUser && (
                  <button
                    type="button"
                    disabled={authBusy}
                    onClick={() => void handleLogout()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 px-3 py-2 text-xs font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    <span>Sign Out</span>
                  </button>
                )}
              </div>
            </form>
          </section>

          {/* 5. Database Workspace Reset */}
          <section
            aria-labelledby="workspace-reset-heading"
            className="rounded-2xl border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-[#11131A]"
          >
            <h2
              id="workspace-reset-heading"
              className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100"
            >
              Workspace Data &amp; Defaults
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              Clear persisted database drafts ({draftCount} active) and restore default studio settings.
            </p>

            <div className="mt-4 flex flex-wrap items-center gap-3">
              {!confirmClear ? (
                <button
                  type="button"
                  onClick={() => setConfirmClear(true)}
                  className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 bg-zinc-50 px-3.5 py-2 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Reset Workspace Drafts</span>
                </button>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      await onResetWorkspaceData();
                      setConfirmClear(false);
                      setSaveBanner('Workspace database drafts cleared.');
                    }}
                    className="rounded-lg bg-red-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-red-500 whitespace-nowrap shrink-0"
                  >
                    Confirm Reset
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="rounded-lg border border-zinc-200 px-3.5 py-2 text-xs font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
