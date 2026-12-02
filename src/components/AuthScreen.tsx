import React, { useEffect, useState } from 'react';
import {
  Clapperboard,
  Lock,
  Mail,
  User,
  ArrowRight,
  AlertCircle,
  Eye,
  EyeOff,
  ShieldCheck,
  Building2,
} from 'lucide-react';
import { apiFetch, ensureCsrfToken } from '../utils/apiClient';

interface AuthScreenProps {
  onAuthenticated: () => Promise<void>;
  sessionNotice?: string | null;
}

const EMAIL_VALIDATION_REGEX =
  /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

export const AuthScreen: React.FC<AuthScreenProps> = ({
  onAuthenticated,
  sessionNotice,
}) => {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [workspaceName, setWorkspaceName] = useState('CM Studio');
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    void ensureCsrfToken();
  }, []);

  const switchMode = (nextMode: 'login' | 'register') => {
    setMode(nextMode);
    setErrorMessage(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setErrorMessage('Please enter your email address.');
      return;
    }

    if (
      !EMAIL_VALIDATION_REGEX.test(trimmedEmail) ||
      trimmedEmail.includes('..')
    ) {
      setErrorMessage('Please enter a valid email address.');
      return;
    }

    if (!password) {
      setErrorMessage('Please enter your password.');
      return;
    }

    if (mode === 'register' && password.trim().length < 8) {
      setErrorMessage('Password must be at least 8 characters long.');
      return;
    }

    setIsSubmitting(true);
    try {
      const endpoint =
        mode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const payload =
        mode === 'register'
          ? {
              email: trimmedEmail,
              password,
              displayName:
                displayName.trim() || trimmedEmail.split('@')[0] || 'Creator',
              workspaceName: workspaceName.trim() || 'CM Studio',
            }
          : {
              email: trimmedEmail,
              password,
            };

      const res = await apiFetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'CMStudioFetch',
        },
        credentials: 'include',
        body: JSON.stringify(payload),
      });

      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success || !data?.user) {
        setErrorMessage(
          data?.error ||
            (mode === 'register'
              ? 'Could not create account. Please verify your details and try again.'
              : 'Invalid email or password.')
        );
        return;
      }

      setPassword('');
      await onAuthenticated();
    } catch {
      setErrorMessage(
        'Network error while contacting the studio authentication server.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col justify-center bg-zinc-50 px-4 py-12 text-zinc-900 dark:bg-[#0B0C10] dark:text-zinc-100 sm:px-6 lg:px-8">
      <div className="mx-auto w-full max-w-md">
        {/* Brand Identity Header */}
        <div className="flex flex-col items-center text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-600 via-violet-600 to-fuchsia-600 text-white shadow-md shadow-violet-600/25">
            <Clapperboard className="h-6 w-6" />
          </div>
          <h1 className="mt-4 font-display text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100">
            Creator&apos;s Maker Studio
          </h1>
          <p className="mt-1.5 text-sm text-zinc-600 dark:text-zinc-400">
            {mode === 'login'
              ? 'Sign in with your verified studio credentials to access your workspace.'
              : 'Create a dedicated creator account with isolated workspace storage.'}
          </p>
        </div>

        {/* Auth Card */}
        <div className="mt-8 rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800/90 dark:bg-[#11131A] sm:p-8">
          {/* Mode Switcher */}
          <div
            role="tablist"
            aria-label="Authentication mode"
            className="mb-6 grid grid-cols-2 gap-1 rounded-xl border border-zinc-200 bg-zinc-100/80 p-1 dark:border-zinc-800 dark:bg-zinc-900/90"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              onClick={() => switchMode('login')}
              className={`rounded-lg py-2 text-xs font-semibold transition-colors cursor-pointer ${
                mode === 'login'
                  ? 'bg-white text-zinc-900 shadow-2xs dark:bg-[#181B24] dark:text-zinc-100'
                  : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'register'}
              onClick={() => switchMode('register')}
              className={`rounded-lg py-2 text-xs font-semibold transition-colors cursor-pointer ${
                mode === 'register'
                  ? 'bg-white text-zinc-900 shadow-2xs dark:bg-[#181B24] dark:text-zinc-100'
                  : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              Create Account
            </button>
          </div>

          {sessionNotice && !errorMessage && (
            <div
              role="status"
              aria-live="polite"
              className="mb-5 flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-800 dark:text-amber-200"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
              <span>{sessionNotice}</span>
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              aria-live="assertive"
              className="mb-5 flex items-start gap-2.5 rounded-xl border border-red-500/30 bg-red-500/10 p-3.5 text-xs text-red-700 dark:text-red-300"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-500" />
              <span>{errorMessage}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            {mode === 'register' && (
              <>
                <div>
                  <label
                    htmlFor="auth-display-name"
                    className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                  >
                    Display Name
                  </label>
                  <div className="relative">
                    <User className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-400" />
                    <input
                      id="auth-display-name"
                      type="text"
                      autoComplete="name"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="Alex Creator"
                      className="w-full rounded-xl border border-zinc-200 bg-zinc-50 py-2.5 pr-3.5 pl-10 text-sm text-zinc-900 focus:border-violet-500 focus:bg-white focus:outline-none dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-100 dark:focus:bg-zinc-900"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="auth-workspace-name"
                    className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                  >
                    Workspace Name
                  </label>
                  <div className="relative">
                    <Building2 className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-400" />
                    <input
                      id="auth-workspace-name"
                      type="text"
                      value={workspaceName}
                      onChange={(e) => setWorkspaceName(e.target.value)}
                      placeholder="CM Studio"
                      className="w-full rounded-xl border border-zinc-200 bg-zinc-50 py-2.5 pr-3.5 pl-10 text-sm text-zinc-900 focus:border-violet-500 focus:bg-white focus:outline-none dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-100 dark:focus:bg-zinc-900"
                    />
                  </div>
                </div>
              </>
            )}

            <div>
              <label
                htmlFor="auth-email"
                className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300"
              >
                Email Address
              </label>
              <div className="relative">
                <Mail className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-400" />
                <input
                  id="auth-email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="creator@domain.com"
                  className="w-full rounded-xl border border-zinc-200 bg-zinc-50 py-2.5 pr-3.5 pl-10 text-sm text-zinc-900 focus:border-violet-500 focus:bg-white focus:outline-none dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-100 dark:focus:bg-zinc-900"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="auth-password"
                className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300"
              >
                Password
              </label>
              <div className="relative">
                <Lock className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-400" />
                <input
                  id="auth-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={8}
                  autoComplete={
                    mode === 'register' ? 'new-password' : 'current-password'
                  }
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={
                    mode === 'register'
                      ? 'Minimum 8 characters'
                      : 'Enter your password'
                  }
                  className="w-full rounded-xl border border-zinc-200 bg-zinc-50 py-2.5 pr-10 pl-10 text-sm text-zinc-900 focus:border-violet-500 focus:bg-white focus:outline-none dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-100 dark:focus:bg-zinc-900"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute top-1/2 right-3 -translate-y-1/2 rounded-md p-1 text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200 cursor-pointer"
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={isSubmitting}
              className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-fuchsia-600 px-4 py-2.5 text-sm font-semibold text-white shadow-md shadow-violet-600/25 transition-all hover:brightness-110 disabled:opacity-50 cursor-pointer"
            >
              <span>
                {isSubmitting
                  ? mode === 'register'
                    ? 'Creating Studio Account...'
                    : 'Verifying Credentials...'
                  : mode === 'register'
                  ? 'Create Studio Account'
                  : 'Sign In to Workspace'}
              </span>
              {!isSubmitting && <ArrowRight className="h-4 w-4" />}
            </button>
          </form>

          {/* Security Footer Note */}
          <div className="mt-6 flex items-center gap-2.5 border-t border-zinc-200/80 pt-4 text-[11px] text-zinc-500 dark:border-zinc-800/80 dark:text-zinc-400">
            <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-500" />
            <span>
              Protected by scrypt password hashing, HTTP-only session tokens,
              and strict workspace data isolation.
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
