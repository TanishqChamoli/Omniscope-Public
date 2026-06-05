import { useCallback, useEffect, useMemo, useRef } from 'react';
import { PlaneTakeoff } from 'lucide-react';
import { useTfrStore } from '@/store/useTfrStore';
import { clearOtherSelections } from '@/lib/selection/clearOtherSelections';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { DataCard, InspectorShell, InspectorHeader } from '@/components/inspector/shared';
import {
  TFR_CATEGORY_LABELS,
  TFR_COLORS,
  classifyTfr,
  formatTfrTs,
  formatTfrWindow,
  hasGeometry,
  type TfrCategory,
  type TfrRecord,
} from '@/lib/tfr/types';

const CATEGORY_BADGE_CLASS: Record<TfrCategory, string> = {
  security: 'border-red-500/40 bg-red-500/10 text-red-400',
  hazard: 'border-orange-500/40 bg-orange-500/10 text-orange-400',
  vip: 'border-purple-500/40 bg-purple-500/10 text-purple-400',
  sport: 'border-cyan-500/40 bg-cyan-500/10 text-cyan-400',
  other: 'border-yellow-500/40 bg-yellow-500/10 text-yellow-400',
};

const CATEGORY_MEANING: Record<TfrCategory, string> = {
  security:
    'Security TFR — national-defense / sensitive-site restriction. Civilian aircraft are prohibited; violation can trigger an immediate intercept.',
  hazard:
    'Hazard TFR — wildfire, disaster, or emergency-response area. Entry impedes firefighting / SAR aircraft and may be hazardous.',
  vip:
    'VIP movement TFR — typically a Presidential / dignitary protection zone. Active during the protectee\'s arrival, ground time, and departure.',
  sport:
    'Sporting / event TFR — over stadiums, airshows, or major outdoor events. Active during the announced event window only.',
  other:
    'Temporary Flight Restriction. Refer to the FAA NOTAM for activation rules and entry exemptions.',
};

function MissingState({ onClear }: { onClear: () => void }) {
  return (
    <div className="relative z-10 flex flex-1 flex-col items-center justify-center px-6 text-center">
      <p className="font-mono text-xs text-[--text-muted]">
        This TFR is no longer active or has rolled out of the dataset. The data may have refreshed.
      </p>
      <Button variant="outline" size="sm" onClick={onClear} className="mt-2">
        CLEAR SELECTION
      </Button>
    </div>
  );
}

/**
 * Inspector for a selected Temporary Flight Restriction.
 *
 * Reads `selectedId` (the FAA `notam_id`) from {@link useTfrStore} and pulls
 * the matching {@link TfrRecord} from the currently-displayed set (live active
 * in LIVE mode, windowed-active-at-cursor in PLAYBACK). Renders nothing when no
 * TFR is selected; shows a "no longer in dataset" fallback when the id resolves
 * to nothing (e.g. the TFR expired between selection and a poll/window refresh).
 */
export function TfrInspector() {
  const selectedId = useTfrStore((s) => s.selectedId);
  const tfrs = useTfrStore((s) => s.tfrs);
  const setSelectedId = useTfrStore((s) => s.setSelectedId);
  const panelRef = useRef<HTMLDivElement>(null);

  const tfr = useMemo<TfrRecord | null>(
    () => (selectedId ? tfrs.find((t) => t.notam_id === selectedId) ?? null : null),
    [selectedId, tfrs],
  );

  const close = useCallback(() => setSelectedId(null), [setSelectedId]);

  // Single-panel invariant: clear every other layer's selection on open.
  useEffect(() => {
    if (selectedId) clearOtherSelections('tfr');
  }, [selectedId]);

  useEffect(() => {
    if (!selectedId) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [selectedId, close]);

  const category = tfr ? classifyTfr(tfr.type) : 'other';
  const accentColor = TFR_COLORS[category];
  const badgeClass = CATEGORY_BADGE_CLASS[category];
  const title =
    tfr && tfr.name && tfr.name.trim() !== '' ? tfr.name : tfr ? `TFR ${tfr.notam_id}` : '';

  return (
    <InspectorShell
      panelKey="tfr-inspector-panel"
      isOpen={!!selectedId}
      panelRef={panelRef}
      ariaLabel="Temporary Flight Restriction inspector"
      className="border-l-2"
    >
      {tfr === null ? (
        <MissingState onClear={close} />
      ) : (
        <>
          <InspectorHeader
            icon={PlaneTakeoff}
            eyebrow="ACTIVE TFR"
            accentColor={accentColor}
            title={title}
            subtitle={`NOTAM ${tfr.notam_id}`}
            onClose={close}
          >
            <span
              className={cn(
                'inline-flex items-center gap-1.5 rounded-sm border px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider',
                badgeClass,
              )}
            >
              {TFR_CATEGORY_LABELS[category]}
            </span>
            {!hasGeometry(tfr) && (
              <span className="inline-flex items-center gap-1.5 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-[--text-muted]">
                no geometry
              </span>
            )}
          </InspectorHeader>

          <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">
            <div className="grid grid-cols-2 gap-2">
              <DataCard
                label="TYPE"
                primary={tfr.type ?? '—'}
                secondary={`${TFR_CATEGORY_LABELS[category]}`}
              />
              <DataCard
                label="EFFECTIVE"
                primary={formatTfrTs(tfr.effectiveTs)}
                secondary="UTC"
              />
              <DataCard
                label="EXPIRES"
                primary={formatTfrTs(tfr.expireTs)}
                secondary="UTC"
              />
              <DataCard
                label="INGESTED"
                primary={formatTfrTs(tfr.ingestedAt)}
                secondary={tfr.ingestedAt != null ? 'first seen' : '—'}
              />
            </div>

            <div className="mt-3">
              <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                Active window
              </span>
              <div className="mt-1.5 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-3 py-2">
                <p className="font-mono text-[11px] leading-relaxed text-[--text-primary]">
                  {formatTfrWindow(tfr)}
                </p>
              </div>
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
                  FAA TFR / NOTAM — id {tfr.notam_id}
                </p>
              </div>
            </div>
          </div>
        </>
      )}
    </InspectorShell>
  );
}
