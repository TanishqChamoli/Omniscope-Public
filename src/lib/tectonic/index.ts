export {
  type BoundaryType,
  type TectonicBoundary,
  type TectonicResponse,
  BOUNDARY_COLORS,
  BOUNDARY_LABELS,
  classifyBoundaryType,
  extractSegments,
  parseTectonicResponse,
  tectonicResponseSchema,
} from './types';
export { fetchTectonicBoundaries } from './client';
