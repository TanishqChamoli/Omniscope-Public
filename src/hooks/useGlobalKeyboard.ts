import { useEffect } from 'react';

/**
 * Registers application-wide keyboard shortcuts. Mount once in App.tsx.
 *
 * Shortcuts:
 * - ⌘K / Ctrl+K  → toggle command palette
 * - ?             → toggle keyboard shortcuts overlay
 * - R             → reset camera to globe overview
 *
 * Communication is via window custom events so components stay decoupled:
 * - `omniscope:toggleCommandPalette`
 * - `omniscope:toggleShortcuts`
 * - `omniscope:flyToPreset` (with `{ presetId: 'globe-overview' }`)
 */
export function useGlobalKeyboard(): void {
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement;
      const isEditable =
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable;

      // ⌘K / Ctrl+K — command palette (fires even when typing, to allow toggle-close)
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('omniscope:toggleCommandPalette'));
        return;
      }

      // All remaining shortcuts are suppressed when an input is focused
      if (isEditable) return;

      // ? — keyboard shortcuts reference
      if (e.key === '?') {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('omniscope:toggleShortcuts'));
        return;
      }

      // R — reset camera to default globe overview
      if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        window.dispatchEvent(
          new CustomEvent('omniscope:flyToPreset', {
            detail: { presetId: 'globe-overview' },
          }),
        );
        return;
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);
}
