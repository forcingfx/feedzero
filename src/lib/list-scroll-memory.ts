/**
 * Where the user was in each article list (All Items, a folder, a feed, a
 * filter), so switching between lists returns to the spot they left.
 *
 * The list's scroll container is one DOM node shared by every list, so
 * without this the browser carried one scroll offset from list to list.
 *
 * A kept position is dropped, and the list opens at the top, when:
 * - new articles arrived in that list since it was kept, or
 * - nobody has scrolled that list for LIST_SCROLL_TTL_MS.
 *
 * In memory only: a reload starts every list at the top.
 */

/** How long a list keeps its place after it was last scrolled. */
export const LIST_SCROLL_TTL_MS = 30 * 60 * 1000;

interface KeptPosition {
  offset: number;
  /** Newest `createdAt` in the list when the position was kept. */
  newestArrival: number;
  keptAt: number;
}

const positions = new Map<string, KeptPosition>();

export function rememberListScroll(
  listId: string,
  position: { offset: number; newestArrival: number },
  now: number = Date.now(),
): void {
  positions.set(listId, { ...position, keptAt: now });
}

/**
 * The offset to open `listId` at: its kept position, or 0 for the top.
 * Only reads: a caller may ask while the store still holds the previous
 * list's articles, and that answer must not cost the kept position.
 */
export function recallListScroll(
  listId: string,
  newestArrivalNow: number,
  now: number = Date.now(),
): number {
  const kept = positions.get(listId);
  if (!kept) return 0;
  const expired = now - kept.keptAt >= LIST_SCROLL_TTL_MS;
  const hasNewArticles = newestArrivalNow > kept.newestArrival;
  return expired || hasNewArticles ? 0 : kept.offset;
}

/** The latest `createdAt` among `articles`, or 0 for an empty list. */
export function newestArrival(articles: ReadonlyArray<{ createdAt: number }>): number {
  let newest = 0;
  for (const article of articles) if (article.createdAt > newest) newest = article.createdAt;
  return newest;
}

/** Drop every kept position. */
export function forgetListScrolls(): void {
  positions.clear();
}
