import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import {
  newestArrival,
  recallListScroll,
  rememberListScroll,
} from "@/lib/list-scroll-memory.ts";

/**
 * Gives each article list its own scroll position in the one scroll
 * container they share. Records the offset as the user scrolls, and on a
 * list switch puts the new list back where it was left (or at the top;
 * see list-scroll-memory.ts for when).
 *
 * The restore waits until the list shows rows: while a list loads, the
 * container holds a skeleton too short to scroll to the kept offset.
 *
 * Returns the handler to attach as the container's `onScroll`.
 */
export function useListScrollMemory(
  scrollRef: RefObject<HTMLElement | null>,
  listId: string | null,
  articles: ReadonlyArray<{ createdAt: number }>,
  isShowingRows: boolean,
): () => void {
  const currentList = useRef<string | null>(null);
  const awaitingRestore = useRef<string | null>(null);
  const articlesRef = useRef(articles);
  articlesRef.current = articles;

  useLayoutEffect(() => {
    if (listId === currentList.current) return;
    currentList.current = listId;
    awaitingRestore.current = listId;
  }, [listId]);

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    const list = awaitingRestore.current;
    if (!scroller || !list || !isShowingRows) return;
    awaitingRestore.current = null;
    scroller.scrollTop = recallListScroll(list, newestArrival(articles));
  }, [scrollRef, listId, isShowingRows, articles]);

  return useCallback(() => {
    const scroller = scrollRef.current;
    const list = currentList.current;
    // Scroll events while a list waits for its rows are the browser
    // clamping the previous list's offset, not the user moving.
    if (!scroller || !list || awaitingRestore.current) return;
    rememberListScroll(list, {
      offset: scroller.scrollTop,
      newestArrival: newestArrival(articlesRef.current),
    });
  }, [scrollRef]);
}
