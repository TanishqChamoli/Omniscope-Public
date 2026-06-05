/**
 * Pure grouped entity search for the ⌘K command palette.
 *
 * Given a query and pre-built per-kind {@link EntityCandidate} lists (from the
 * live in-memory stores), this returns ranked results grouped by entity kind
 * and capped per category — the shape the palette renders directly under its
 * Flights / Ships / Satellites / Ports headers.
 *
 * It is PURE: no React, Zustand, Cesium, or DOM. It composes the existing
 * {@link rankEntities} scorer (one kind at a time, so the cross-kind tie-break
 * is inert) so all the tier/length/alphabetical ordering rules are shared and
 * tested in one place. The palette owns building the candidate lists from the
 * stores and feeds them in here on every (debounced) keystroke.
 */
import type { EntityCandidate, EntityKind, RankedEntity } from './types';
import { rankEntities } from './ranking';

/** Per-kind candidate lists fed into the grouped search. Any kind may be omitted/empty. */
export interface EntitySearchInput {
  flights?: EntityCandidate[];
  ships?: EntityCandidate[];
  satellites?: EntityCandidate[];
  ports?: EntityCandidate[];
}

/** A ranked, capped block of one entity kind, ready to render under a header. */
export interface EntitySearchGroup {
  kind: EntityKind;
  results: RankedEntity[];
}

/** Default maximum results shown per category (keeps the palette compact + fast). */
export const DEFAULT_PER_GROUP_LIMIT = 5;

/**
 * Fixed display order of entity groups: moving entities first (most common
 * "find this live target" intent), static ports last. The palette renders and
 * the keyboard navigation flattens groups in exactly this order.
 */
export const ENTITY_GROUP_ORDER: readonly EntityKind[] = [
  'flight',
  'ship',
  'satellite',
  'port',
] as const;

/**
 * Rank every kind's candidates against `query` and return the non-empty groups
 * in {@link ENTITY_GROUP_ORDER}, each capped at `perGroupLimit`.
 *
 * Ranking one kind at a time keeps each group internally ordered by match
 * quality (exact → prefix → word-prefix → substring, then shorter/alphabetical
 * label) while the per-group cap bounds the work and the rendered list. A blank
 * query yields no groups (so the palette falls back to its commands/toggles).
 *
 * @param query         Raw query string (normalized inside {@link rankEntities}).
 * @param input         Per-kind candidate lists built from the live stores.
 * @param perGroupLimit Max results per category (default {@link DEFAULT_PER_GROUP_LIMIT}).
 * @returns Non-empty groups in display order; `[]` when nothing matches.
 */
export function searchEntities(
  query: string,
  input: EntitySearchInput,
  perGroupLimit: number = DEFAULT_PER_GROUP_LIMIT,
): EntitySearchGroup[] {
  const byKind: Record<EntityKind, EntityCandidate[]> = {
    flight: input.flights ?? [],
    ship: input.ships ?? [],
    satellite: input.satellites ?? [],
    port: input.ports ?? [],
  };

  const groups: EntitySearchGroup[] = [];
  for (const kind of ENTITY_GROUP_ORDER) {
    const results = rankEntities(query, byKind[kind], perGroupLimit);
    if (results.length > 0) groups.push({ kind, results });
  }
  return groups;
}

/** Total number of results across all groups (for nav bounds / empty checks). */
export function countEntityResults(groups: EntitySearchGroup[]): number {
  let total = 0;
  for (const g of groups) total += g.results.length;
  return total;
}
