export {
  type AltLimit,
  type Airspace,
  type AirspacePolygon,
  type AirspaceResult,
  type AirspaceCategory,
  type AirspaceClassifyInput,
  AIRSPACE_COLORS,
  AIRSPACE_CATEGORY_LABELS,
  AIRSPACE_DEFAULT_ENABLED_CATEGORIES,
  airspaceResponseSchema,
  classifyAirspace,
  normalizePolygon,
  normalizeAirspace,
  parseAirspaceResponse,
  deriveAltLabel,
  formatAltBand,
} from './types';
export { fetchAirspaces } from './client';
