import { useEffect } from 'react';
import type { AppSection } from '../types/youtube';

const SECTION_ORDER: AppSection[] = [
  'dashboard',
  'create-post',
  'content-calendar',
  'media-library',
  'caption-templates',
  'upload-history',
  'connected-platforms',
  'settings',
  'youtube-shorts',
];

function parseHash(): AppSection | null {
  if (typeof window === 'undefined') return null;
  const raw = window.location.hash.replace(/^#\/?/, '').split('?')[0].trim();
  return (SECTION_ORDER as string[]).includes(raw) ? (raw as AppSection) : null;
}

function readHash(): string {
  return typeof window === 'undefined' ? '' : window.location.hash;
}

/**
 * Lightweight hash routing with zero dependencies.
 *
 * - On mount: adopts a valid `#/section` hash, otherwise writes the current
 *   section via replaceState (no extra history entry).
 * - Browser back/forward buttons navigate between sections.
 * - In-app navigation pushes a history entry per section change.
 *
 * No backend or API contract is involved; this only mirrors the existing
 * `activeSection` state into the URL so views become deep-linkable.
 */
export function useHashRoute(
  activeSection: AppSection,
  onSectionChange: (section: AppSection) => void
): void {
  // Mount: adopt hash if valid, else publish current section without
  // pushing history.
  useEffect(() => {
    const fromHash = parseHash();
    if (fromHash && fromHash !== activeSection) {
      onSectionChange(fromHash);
    } else if (!fromHash && typeof window !== 'undefined') {
      window.history.replaceState(null, '', `#/${activeSection}`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Back/forward button support.
  useEffect(() => {
    const handleHashChange = () => {
      const fromHash = parseHash();
      if (fromHash) {
        onSectionChange(fromHash);
      }
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, [onSectionChange]);

  // Mirror in-app navigation into the URL (pushes history entries).
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const desired = `#/${activeSection}`;
    if (readHash() !== desired) {
      window.location.hash = desired;
    }
  }, [activeSection]);
}

export const HASH_ROUTE_SECTIONS = SECTION_ORDER;
