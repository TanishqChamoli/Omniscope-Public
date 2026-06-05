/**
 * Pure ranking for unified entity search.
 *
 * Nothing here imports React, Zustand, Cesium, or the DOM — given a query and a
 * pre-built list of {@link EntityCandidate}s it returns the best matches, so the
 * scoring is fully unit-testable in a plain Node environment. The SearchBox
 * component owns building the candidate list from the live stores and feeds it
 * in here on every keystroke.
 */
import type { EntityCandidate, EntityKind, RankedEntity } from './types';

/** Query exactly equals a term (case-insensitive). Best possible match. */
export const SCORE_EXACT = 1000;
/** A term starts with the query (e.g. `"UAL"` → `"UAL123"`). */
export const SCORE_PREFIX = 500;
/** A word inside a term starts with the query (e.g. `"angel"` → `"Los Angeles"`). */
export const SCORE_WORD_PREFIX = 250;
/** The query appears anywhere inside a term. */
export const SCORE_SUBSTRING = 100;
/** No match — the candidate is excluded from results. */
export const NO_MATCH = 0;

/**
 * Per-kind tie-breaker applied only when two candidates share the same match
 * tier. Flights rank above ships above satellites above ports because a
 * same-quality callsign/MMSI/name hit on a moving aircraft is the most common
 * intent, while ports are static infrastructure. Always smaller than the gap
 * between tiers so it never reorders a better textual match. (When the grouped
 * {@link import('./entitySearch').searchEntities} ranks one kind at a time this
 * bonus is inert; it only matters for a mixed-kind {@link rankEntities} call.)
 */
const KIND_BONUS: Record<EntityKind, number> = {
  flight: 3,
  ship: 2,
  satellite: 1,
  port: 0,
};

/** Lowercase + trim a raw query string into its canonical comparison form. */
export function normalizeQuery(query: string): string {
  return query.trim().toLowerCase();
}

/** Split a term into word tokens on whitespace and common separators. */
function words(term: string): string[] {
  return term.split(/[\s\-_/.,]+/).filter(Boolean);
}

/**
 * Score a single term against an already-normalized query.
 *
 * Returns the highest applicable tier:
 * exact > whole-term prefix > word prefix > substring > {@link NO_MATCH}.
 *
 * @param term            Raw (any-case) candidate term.
 * @param normalizedQuery Query already lowercased + trimmed via {@link normalizeQuery}.
 * @returns One of the `SCORE_*` tier constants.
 */
export function scoreTerm(term: string, normalizedQuery: string): number {
  if (!normalizedQuery || !term) return NO_MATCH;
  const t = term.toLowerCase();
  if (t === normalizedQuery) return SCORE_EXACT;
  if (t.startsWith(normalizedQuery)) return SCORE_PREFIX;
  for (const w of words(t)) {
    if (w.startsWith(normalizedQuery)) return SCORE_WORD_PREFIX;
  }
  if (t.includes(normalizedQuery)) return SCORE_SUBSTRING;
  return NO_MATCH;
}

/**
 * Best match tier for a candidate across all of its {@link EntityCandidate.terms}.
 *
 * @param candidate       Candidate to score.
 * @param normalizedQuery Query already lowercased + trimmed.
 * @returns The highest `SCORE_*` tier any term achieves, or {@link NO_MATCH}.
 */
export function bestTier(candidate: EntityCandidate, normalizedQuery: string): number {
  let best = NO_MATCH;
  for (const term of candidate.terms) {
    const s = scoreTerm(term, normalizedQuery);
    if (s > best) best = s;
    if (best === SCORE_EXACT) break;
  }
  return best;
}

/**
 * Rank candidates for a query, best first.
 *
 * Candidates with no matching term are dropped. Ordering is, in priority order:
 * 1. match tier (exact → prefix → word-prefix → substring), descending;
 * 2. per-kind bonus (flight > ship > satellite) for same-tier ties;
 * 3. shorter label (a tighter, less ambiguous match), ascending;
 * 4. alphabetical label, for a fully stable deterministic order.
 *
 * The returned `score` field is the raw match tier (the kind/length tie-breakers
 * affect ordering only, never the reported score).
 *
 * @param query      Raw query string (normalized internally).
 * @param candidates Pre-built entity candidates to rank.
 * @param limit      Maximum number of results to return (default 20).
 * @returns Ranked results, length ≤ `limit`. Empty when the query is blank.
 */
export function rankEntities(
  query: string,
  candidates: EntityCandidate[],
  limit = 20,
): RankedEntity[] {
  const nq = normalizeQuery(query);
  if (!nq) return [];

  const scored: RankedEntity[] = [];
  for (const c of candidates) {
    const tier = bestTier(c, nq);
    if (tier > NO_MATCH) scored.push({ ...c, score: tier });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const kindDelta = KIND_BONUS[b.kind] - KIND_BONUS[a.kind];
    if (kindDelta !== 0) return kindDelta;
    if (a.label.length !== b.label.length) return a.label.length - b.label.length;
    return a.label.localeCompare(b.label);
  });

  return limit >= 0 ? scored.slice(0, limit) : scored;
}
