import { z } from 'zod';

/**
 * Volcano status indicating current activity level.
 * - `erupting`: Confirmed ongoing eruption
 * - `unrest`: Elevated seismic/thermal activity
 * - `quiet`: No significant current activity (historical or background)
 */
export type VolcanoStatus = 'erupting' | 'unrest' | 'quiet';

/**
 * USGS Volcano Alert levels (US volcanoes only).
 */
export type VolcanoAlertLevel = 'Warning' | 'Watch' | 'Advisory' | 'Normal' | null;

/**
 * Normalized volcano record used throughout Omniscope.
 */
export interface Volcano {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  elevation: number;
  country: string;
  status: VolcanoStatus;
  lastEruption: string | null;
  alertLevel: VolcanoAlertLevel;
  source: 'eonet' | 'smithsonian' | 'usgs' | 'fallback';
  /** Smithsonian GVP volcano number, used to build a GVP profile URL. */
  smithsonianNumber?: string | null;
  /** Smithsonian volcano type (e.g. `Stratovolcano`, `Shield`, `Caldera`). */
  volcanoType?: string | null;
  /** Free-text activity bulletin/remarks from the weekly report, if provided. */
  description?: string | null;
}

/**
 * Schema for a single NASA EONET event (volcanoes category).
 *
 * EONET is the primary global activity feed. Only currently-open events are
 * requested (`?status=open`), so every event maps to an active volcano.
 * Coordinates use GeoJSON order `[lon, lat]`; the last `geometry` entry is the
 * most recent observation. The `sources` array sometimes cross-references the
 * Smithsonian GVP volcano number via a `vn=NNNNNN` query parameter, which is
 * extracted into `smithsonianNumber` for the inspector deep-link.
 */
export const eonetEventSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string().nullable().optional(),
  closed: z.string().nullable().optional(),
  categories: z
    .array(z.object({ id: z.union([z.number(), z.string()]), title: z.string() }))
    .optional(),
  sources: z
    .array(z.object({ id: z.string(), url: z.string() }))
    .optional(),
  geometry: z.array(
    z.object({
      date: z.string().optional(),
      type: z.string().optional(),
      coordinates: z.array(z.number()),
    }),
  ),
});

export type EonetEvent = z.infer<typeof eonetEventSchema>;

/**
 * Schema for the NASA EONET events response envelope.
 */
export const eonetResponseSchema = z.object({
  events: z.array(z.unknown()),
});

/**
 * Schema for the USGS Volcano Hazards "elevated" API response entries.
 *
 * Endpoint: `volcanoes.usgs.gov/vsc/api/volcanoApi/elevated`. Note the field
 * names are `lat` / `long` (not `latitude` / `longitude`). `vnum` is the
 * Smithsonian GVP volcano number, used as the merge join key against EONET.
 */
export const usgsVolcanoSchema = z.object({
  vName: z.string(),
  vnum: z.union([z.number(), z.string()]).optional(),
  lat: z.union([z.number(), z.string()]),
  long: z.union([z.number(), z.string()]),
  alertLevel: z.string().optional(),
  colorCode: z.string().optional(),
  noticeSynopsis: z.string().optional(),
});

export type UsgsVolcano = z.infer<typeof usgsVolcanoSchema>;

/**
 * Status filter mode for layer panel controls.
 */
export type VolcanoFilterMode = 'active' | 'unrest' | 'all';
