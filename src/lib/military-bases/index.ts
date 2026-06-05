export {
  type MilitaryBase,
  type MilitaryBasesResponse,
  militaryBasesResponseSchema,
  MILITARY_KIND_LABELS,
  militaryKindRank,
  militaryKindLabel,
  normalizeMilitaryBasesResponse,
} from './types';
export { fetchMilitaryBases } from './client';
