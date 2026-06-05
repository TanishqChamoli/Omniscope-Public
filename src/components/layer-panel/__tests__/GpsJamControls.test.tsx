import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { GpsJamControlsBody } from '../GpsJamControls';
import { TooltipProvider } from '@/components/ui/tooltip';

/**
 * Problem 2 regression guard (the one genuine "controls without the shell" case).
 *
 * GPS Jamming was the only layer whose expanded controls (the external/live
 * source toggle + cadence note) rendered OUTSIDE the shared LayerControlShell —
 * so it read as borderless next to Flights / Ships. They now sit inside the
 * shell, giving GPS Jamming the same framed card as every other layer.
 *
 * The presentational body is gated on an explicit `expanded` prop (it is hidden
 * while the layer is off or during playback), mirroring the EventControlsBody
 * pattern so both branches are deterministic under SSR (which always reflects
 * props but ignores store setState).
 */
function render(expanded: boolean): string {
  return renderToStaticMarkup(
    <TooltipProvider>
      <GpsJamControlsBody expanded={expanded} />
    </TooltipProvider>,
  );
}

describe('GpsJamControlsBody — expanded controls live in the shared bordered shell', () => {
  it('renders nothing when collapsed (layer disabled / playback)', () => {
    expect(render(false)).toBe('');
  });

  it('wraps the source toggle + note in a LayerControlShell card (visible border + fill)', () => {
    const html = render(true);
    // The shared shell's frame classes — the visibly-bordered, filled card.
    expect(html).toContain('rounded-md');
    expect(html).toContain('border-[--border-subtle]');
    expect(html).toContain('bg-[--bg-base]/40');
    // The interactive source toggle (External / Live) renders INSIDE the shell.
    expect(html).toContain('GPS jamming data source');
    expect(html).toContain('External');
    expect(html).toContain('Live');
  });
});
