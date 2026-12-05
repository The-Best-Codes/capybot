import fuzzysort from "fuzzysort";

/** Ranked fuzzy matches of `query` against string fields of `items`. */
export function fuzzySearch<T>(
  items: T[],
  keys: (keyof T & string)[],
  query: string,
  limit: number,
): { item: T; score: number }[] {
  return fuzzysort
    .go(query, items, { keys, limit, threshold: 0 })
    .map((result) => ({ item: result.obj, score: result.score }));
}

export function clampLimit(limit: number | undefined, fallback: number): number {
  return Math.min(Math.max(limit ?? fallback, 1), 100);
}
