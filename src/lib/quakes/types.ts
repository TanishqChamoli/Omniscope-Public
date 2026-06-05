import { z } from 'zod';

/**
 * Normalized earthquake record used throughout Omniscope.
 * Derived from USGS GeoJSON Feature properties + geometry.
 */
export interface Earthquake {
  id: string;
  magnitude: number;
  place: string;
  title: string;
  time: number; // ms epoch
  longitude: number;
  latitude: number;
  depthKm: number;
  url: string;
  tsunami: boolean;
  alert: 'green' | 'yellow' | 'orange' | 'red' | null;
  type: string;
}

const featurePropertiesSchema = z.object({
  mag: z.number().nullable(),
  place: z.string().nullable(),
  time: z.number(),
  updated: z.number().optional(),
  url: z.string(),
  title: z.string(),
  tsunami: z.number(),
  type: z.string(),
  alert: z.enum(['green', 'yellow', 'orange', 'red']).nullable(),
});

const featureGeometrySchema = z.object({
  type: z.literal('Point'),
  coordinates: z.tuple([z.number(), z.number(), z.number()]),
});

const featureSchema = z.object({
  type: z.literal('Feature'),
  properties: featurePropertiesSchema,
  geometry: featureGeometrySchema,
  id: z.string(),
});

export const usgsResponseSchema = z.object({
  type: z.literal('FeatureCollection'),
  features: z.array(featureSchema),
});

export type UsgsResponse = z.infer<typeof usgsResponseSchema>;

/**
 * Convert a validated USGS GeoJSON Feature into our flat Earthquake type.
 */
export function normalizeFeature(
  feature: z.infer<typeof featureSchema>,
): Earthquake {
  const { properties, geometry, id } = feature;
  const [longitude, latitude, depthKm] = geometry.coordinates;

  return {
    id,
    magnitude: properties.mag ?? 0,
    place: properties.place ?? 'Unknown location',
    title: properties.title,
    time: properties.time,
    longitude,
    latitude,
    depthKm,
    url: properties.url,
    tsunami: properties.tsunami === 1,
    alert: properties.alert,
    type: properties.type,
  };
}
