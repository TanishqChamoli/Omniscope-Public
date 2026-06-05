import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { LatLon } from '@/lib/draw/geometry';
import type { GeofenceMember, InsideEntity, GeofenceEntityKind } from '@/lib/draw/geofence';
import type { ChokepointPreset } from '@/lib/draw/chokepoints';

/** Maximum number of recent entry/exit events retained in the rolling log. */
export const MAX_GEOFENCE_LOG = 120;

/** How a geofence came to exist. */
export type GeofenceSource = 'drawn' | 'chokepoint';

/** A single recorded geofence entry or exit. */
export interface GeofenceEvent {
  /** Unique id for React keys. */
  id: string;
  /** Owning zone id. */
  zoneId: string;
  /** Zone name captured at event time (survives the zone being deleted). */
  zoneName: string;
  /** Source entity id (MMSI for ships, ICAO24 for flights). */
  entityId: string;
  /** Human-readable label (vessel name / callsign, falling back to the id). */
  entityLabel: string;
  /** Entity kind. */
  type: GeofenceEntityKind;
  /** Whether the entity entered or left the zone. */
  kind: 'entry' | 'exit';
  /** Wall-clock time of the transition (ms since epoch). */
  ts: number;
  /**
   * Latitude of the entity at the transition (decimal degrees). Logged so a
   * click on the event row can fly the camera there and show a snapshot even
   * after the entity has panned out of view / aged out of the live store.
   */
  lat: number;
  /** Longitude of the entity at the transition (decimal degrees). */
  lon: number;
}

/** A transient "something entered an alerting zone" flag for the toast. */
export interface GeofenceAlert {
  id: string;
  zoneId: string;
  zoneName: string;
  entityLabel: string;
  type: GeofenceEntityKind;
  /** How many entities entered this zone on the triggering poll. */
  count: number;
  ts: number;
}

/**
 * A monitored geofence zone — either user-drawn or a toggled-on choke-point.
 *
 * `members` is the live set of entities currently inside (entityId → member),
 * the single source of truth for both the current head-count and per-entity
 * dwell. It is persisted alongside the cumulative `totalEntries`/`totalExits`
 * tallies so a reload restores the zone on the globe and resumes counting.
 */
export interface Geofence {
  /** Stable id — `zone-<n>` for drawn zones, `cp-<presetId>` for choke-points. */
  id: string;
  /** Display name (e.g. "Zone 3" or "Strait of Hormuz"). */
  name: string;
  /** Polygon vertices (decimal degrees), implicitly closed. */
  ring: LatLon[];
  /** Whether this zone was drawn or seeded from a choke-point preset. */
  source: GeofenceSource;
  /** For choke-points, the originating preset id (enables toggle dedupe). */
  presetId?: string;
  /** When set, an entry into this zone raises the alert toast. */
  alertOnEntry: boolean;
  /** Creation time (ms since epoch). */
  createdAt: number;
  /** Entities currently inside (entityId → member with continuous-since). */
  members: Record<string, GeofenceMember>;
  /** Cumulative entry count since the zone was created / last reset. */
  totalEntries: number;
  /** Cumulative exit count since the zone was created / last reset. */
  totalExits: number;
}

/** One zone's reconciled membership for a single poll (built by the watcher). */
export interface ZonePollUpdate {
  zoneId: string;
  members: Record<string, GeofenceMember>;
  entered: InsideEntity[];
  exited: GeofenceMember[];
}

export interface GeofenceState {
  /** All active monitored zones (drawn + choke-points). Persisted. */
  zones: Geofence[];
  /** Rolling entry/exit log, newest first, capped at {@link MAX_GEOFENCE_LOG}. Persisted. */
  events: GeofenceEvent[];
  /** Monotonic counter for auto-naming drawn zones ("Zone 1", "Zone 2", …). Persisted. */
  nextZoneNum: number;
  /** Most recent entry into an alerting zone (drives the toast). Not persisted. */
  lastAlert: GeofenceAlert | null;
}

export interface GeofenceActions {
  /** Add a user-drawn zone from a finished polygon ring (≥ 3 vertices). */
  addDrawnZone: (ring: LatLon[]) => void;
  /** Toggle a choke-point preset on (adds a zone) — no-op if already active. */
  addChokepoint: (preset: ChokepointPreset) => void;
  /** Toggle a choke-point preset off (removes its zone). */
  removeChokepoint: (presetId: string) => void;
  /** Remove a single zone (and its members/tallies) by id. */
  removeZone: (id: string) => void;
  /** Toggle the per-zone "alert on entry" flag. */
  toggleAlert: (id: string) => void;
  /** Zero a zone's members + tallies but KEEP the polygon (re-seeds next poll). */
  resetCounts: (id: string) => void;
  /** Remove every zone, event, and alert. */
  clearAll: () => void;
  /**
   * Apply a poll's reconciled membership for every zone at once.
   *
   * On the `seed` pass (first poll after mount / mode change / geometry change)
   * only the member maps are written — no events are logged, no tallies bump and
   * no alerts fire — so a restored zone re-establishes its baseline without
   * replaying historical crossings. On subsequent passes entries/exits are
   * appended to the log, tallies bump, and alerting zones raise the toast.
   */
  applyPoll: (updates: ZonePollUpdate[], ts: number, seed: boolean) => void;
  /** Clear the active alert toast. */
  dismissAlert: () => void;
}

export type GeofenceStore = GeofenceState & GeofenceActions;

function eventId(zoneId: string, entityId: string, kind: 'entry' | 'exit', ts: number): string {
  return `${zoneId}:${entityId}:${kind}:${ts}`;
}

export const useGeofenceStore = create<GeofenceStore>()(
  persist(
    (set) => ({
      zones: [],
      events: [],
      nextZoneNum: 1,
      lastAlert: null,

      addDrawnZone: (ring) =>
        set((state) => {
          if (ring.length < 3) return state;
          const n = state.nextZoneNum;
          const zone: Geofence = {
            id: `zone-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            name: `Zone ${n}`,
            ring,
            source: 'drawn',
            alertOnEntry: false,
            createdAt: Date.now(),
            members: {},
            totalEntries: 0,
            totalExits: 0,
          };
          return { zones: [...state.zones, zone], nextZoneNum: n + 1 };
        }),

      addChokepoint: (preset) =>
        set((state) => {
          if (state.zones.some((z) => z.presetId === preset.id)) return state;
          const zone: Geofence = {
            id: `cp-${preset.id}`,
            name: preset.name,
            ring: preset.ring,
            source: 'chokepoint',
            presetId: preset.id,
            alertOnEntry: false,
            createdAt: Date.now(),
            members: {},
            totalEntries: 0,
            totalExits: 0,
          };
          return { zones: [...state.zones, zone] };
        }),

      removeChokepoint: (presetId) =>
        set((state) => ({ zones: state.zones.filter((z) => z.presetId !== presetId) })),

      removeZone: (id) => set((state) => ({ zones: state.zones.filter((z) => z.id !== id) })),

      toggleAlert: (id) =>
        set((state) => ({
          zones: state.zones.map((z) =>
            z.id === id ? { ...z, alertOnEntry: !z.alertOnEntry } : z,
          ),
        })),

      resetCounts: (id) =>
        set((state) => ({
          zones: state.zones.map((z) =>
            z.id === id ? { ...z, members: {}, totalEntries: 0, totalExits: 0 } : z,
          ),
          events: state.events.filter((e) => e.zoneId !== id),
        })),

      clearAll: () => set({ zones: [], events: [], lastAlert: null }),

      applyPoll: (updates, ts, seed) =>
        set((state) => {
          if (updates.length === 0) return state;
          const byId = new Map(updates.map((u) => [u.zoneId, u]));

          const zones = state.zones.map((z) => {
            const u = byId.get(z.id);
            if (!u) return z;
            if (seed) return { ...z, members: u.members };
            return {
              ...z,
              members: u.members,
              totalEntries: z.totalEntries + u.entered.length,
              totalExits: z.totalExits + u.exited.length,
            };
          });

          if (seed) return { zones };

          const newEvents: GeofenceEvent[] = [];
          let lastAlert: GeofenceAlert | null = state.lastAlert;

          for (const z of state.zones) {
            const u = byId.get(z.id);
            if (!u) continue;
            for (const e of u.entered) {
              newEvents.push({
                id: eventId(z.id, e.entityId, 'entry', ts),
                zoneId: z.id,
                zoneName: z.name,
                entityId: e.entityId,
                entityLabel: e.entityLabel,
                type: e.type,
                kind: 'entry',
                ts,
                lat: e.lat,
                lon: e.lon,
              });
            }
            for (const e of u.exited) {
              newEvents.push({
                id: eventId(z.id, e.entityId, 'exit', ts),
                zoneId: z.id,
                zoneName: z.name,
                entityId: e.entityId,
                entityLabel: e.entityLabel,
                type: e.type,
                kind: 'exit',
                ts,
                lat: e.lat,
                lon: e.lon,
              });
            }
            if (z.alertOnEntry && u.entered.length > 0) {
              const lead = u.entered[0]!;
              lastAlert = {
                id: `${z.id}:${ts}`,
                zoneId: z.id,
                zoneName: z.name,
                entityLabel: lead.entityLabel,
                type: lead.type,
                count: u.entered.length,
                ts,
              };
            }
          }

          if (newEvents.length === 0) return { zones };

          // Newest first; entries before exits within the same poll for readability.
          newEvents.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'entry' ? -1 : 1));
          const events = [...newEvents, ...state.events].slice(0, MAX_GEOFENCE_LOG);
          return { zones, events, lastAlert };
        }),

      dismissAlert: () => set({ lastAlert: null }),
    }),
    {
      name: 'omniscope-geofence',
      version: 1,
      // Persist zones (with members + tallies + ring + alert flag), the recent
      // log, and the name counter so a reload restores the zones on the globe and
      // resumes counting on top of the restored membership. lastAlert is a
      // transient UI flag and is intentionally not persisted.
      partialize: (state) => ({
        zones: state.zones,
        events: state.events,
        nextZoneNum: state.nextZoneNum,
      }),
    },
  ),
);
