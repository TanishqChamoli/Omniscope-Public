import { useCallback, useEffect, useMemo, useRef } from 'react';
import { OctagonAlert } from 'lucide-react';
import { useAirspaceStore } from '@/store/useAirspaceStore';
import { clearOtherSelections } from '@/lib/selection/clearOtherSelections';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { DataCard, InspectorShell, InspectorHeader } from '@/components/inspector/shared';
import {
  AIRSPACE_CATEGORY_LABELS,
  AIRSPACE_COLORS,
  classifyAirspace,
  formatAltBand,
  type Airspace,
  type AirspaceCategory,
} from '@/lib/airspace/types';

const CATEGORY_BADGE_CLASS: Record<AirspaceCategory, string> = {
  prohibited: 'border-red-500/40 bg-red-500/10 text-red-400',
  restricted: 'border-orange-500/40 bg-orange-500/10 text-orange-400',
  danger: 'border-yellow-500/40 bg-yellow-500/10 text-yellow-400',
  military: 'border-teal-500/40 bg-teal-500/10 text-teal-400',
  control: 'border-sky-500/40 bg-sky-500/10 text-sky-400',
  other: 'border-purple-500/40 bg-purple-500/10 text-purple-400',
};

const CATEGORY_MEANING: Record<AirspaceCategory, string> = {
  prohibited:
    'Prohibited airspace. Entry is forbidden to all aircraft outside narrow exemptions; violation triggers an immediate intercept response.',
  restricted:
    'Restricted airspace. Entry requires explicit clearance from the controlling agency; often active during military operations or sensitive activity.',
  danger:
    'Hazard / warning area. Activity may pose a danger to aircraft (e.g. live-fire ranges, hazardous chemical activity, unmanned operations).',
  military:
    'Military operating / reserved area (MOA / TRA / TSA / MATZ). Active during military exercises; civilian entry is restricted or prohibited while activated — check NOTAM for hours.',
  control:
    'Managed control airspace (CTR / TMA / CTA). Entry requires ATC clearance and adherence to ICAO class rules.',
  other:
    'Special-use airspace. Refer to the country AIP / NOTAM for activation hours and entry rules.',
};

function MissingState({ onClear }: { onClear: () => void }) {
  return (
    <div className="relative z-10 flex flex-1 flex-col items-center justify-center px-6 text-center">
      <p className="font-mono text-xs text-[--text-muted]">
        This airspace is no longer in the current dataset. The cache may have refreshed.
      </p>
      <Button variant="outline" size="sm" onClick={onClear} className="mt-2">
        CLEAR SELECTION
      </Button>
    </div>
  );
}

/**
 * Inspector for a selected restricted / special-use airspace.
 *
 * Reads `selectedId` from {@link useAirspaceStore} and pulls the matching
 * {@link Airspace} from the loaded set. Renders nothing when no airspace is
 * selected; shows a "no longer in dataset" fallback when the id resolves to
 * nothing (e.g. after a cache refresh dropped the polygon).
 *
 * On open, clears every other entity-selection store so only one inspector
 * panel is ever visible at a time — matching the {@link NoFlyInspector}
 * convention.
 */
export function AirspaceInspector() {
  const selectedId = useAirspaceStore((s) => s.selectedId);
  const airspaces = useAirspaceStore((s) => s.airspaces);
  const setSelectedId = useAirspaceStore((s) => s.setSelectedId);
  const panelRef = useRef<HTMLDivElement>(null);

  const airspace = useMemo<Airspace | null>(
    () => (selectedId ? airspaces.find((a) => a.id === selectedId) ?? null : null),
    [selectedId, airspaces],
  );

  const close = useCallback(() => setSelectedId(null), [setSelectedId]);

  // Single-panel invariant: clear every other layer's selection on open.
  useEffect(() => {
    if (selectedId) clearOtherSelections('airspace');
  }, [selectedId]);

  // Esc closes
  useEffect(() => {
    if (!selectedId) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [selectedId, close]);

  const category = airspace ? classifyAirspace(airspace) : 'other';
  const accentColor = AIRSPACE_COLORS[category];
  const badgeClass = CATEGORY_BADGE_CLASS[category];
  const altBand = airspace ? formatAltBand(airspace.lowerAlt, airspace.upperAlt) : '—';
  const classDisplay = airspace?.class && airspace.class.trim() !== '' ? airspace.class : '—';

  return (
    <InspectorShell
      panelKey="airspace-inspector-panel"
      isOpen={!!selectedId}
      panelRef={panelRef}
      ariaLabel="Restricted airspace inspector"
      className="border-l-2"
    >
      {airspace === null ? (
        <MissingState onClear={close} />
      ) : (
        <>
          <InspectorHeader
            icon={OctagonAlert}
            eyebrow="RESTRICTED AIRSPACE"
            accentColor={accentColor}
            title={airspace.name && airspace.name.trim() !== '' ? airspace.name : `Airspace ${airspace.id}`}
            subtitle={airspace.country ? `Country: ${airspace.country}` : undefined}
            onClose={close}
          >
            <span
              className={cn(
                'inline-flex items-center gap-1.5 rounded-sm border px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider',
                badgeClass,
              )}
            >
              {AIRSPACE_CATEGORY_LABELS[category]}
            </span>
          </InspectorHeader>

          <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">
            <div className="grid grid-cols-2 gap-2">
              <DataCard
                label="TYPE"
                primary={airspace.type}
                secondary={airspace.typeCode != null ? `code ${airspace.typeCode}` : undefined}
              />
              <DataCard
                label="ICAO CLASS"
                primary={classDisplay}
                secondary={
                  airspace.icaoClass != null ? `code ${airspace.icaoClass}` : 'unspecified'
                }
              />
              <DataCard label="ALTITUDE BAND" primary={altBand} secondary="lower – upper" />
              <DataCard
                label="COUNTRY"
                primary={airspace.country ?? '—'}
                secondary={airspace.country ? 'ISO 3166-1' : 'unknown'}
              />
            </div>

            <div className="mt-3">
              <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                What this means
              </span>
              <div className="mt-1.5 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-3 py-2">
                <p className="font-mono text-[11px] leading-relaxed text-[--text-primary]">
                  {CATEGORY_MEANING[category]}
                </p>
              </div>
            </div>

            <div className="mt-3">
              <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                Source
              </span>
              <div className="mt-1.5 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-3 py-2">
                <p className="font-mono text-[11px] leading-relaxed text-[--text-muted]">
                  OpenAIP — id {airspace.id}
                </p>
              </div>
            </div>
          </div>
        </>
      )}
    </InspectorShell>
  );
}
