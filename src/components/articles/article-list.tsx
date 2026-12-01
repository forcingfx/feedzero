import { useMemo, useState, useEffect, useRef, useCallback } from "react";
import { CheckCheck, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils.ts";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useArticleStore } from "@/stores/article-store.ts";
import { useFeedStore } from "@/stores/feed-store.ts";
import { useAppStore } from "@/stores/app-store.ts";
import { usePreferencesStore } from "@/stores/preferences-store.ts";
import { isAggregatedFeedId, fromFolderFeedId } from "@feedzero/core/utils/constants";
import { Button } from "@/components/ui/button.tsx";
import { ArticleItem } from "./article-item.tsx";
import { ArticleGroupSummaryRow } from "./article-group-summary-row.tsx";
import { SimilarStoriesRow } from "./similar-stories-row.tsx";
import { ArticleListControls } from "./article-list-controls.tsx";
import { groupArticles } from "@/lib/group-articles.ts";
import { collapseSimilarStories } from "@/lib/collapse-similar-stories.ts";
import { inheritedFolderValue } from "@/core/feeds/folder-tree.ts";
import { useIsDesktop } from "@/hooks/use-media-query.ts";
import { usePullToRefresh } from "@/hooks/use-pull-to-refresh.ts";
import { useListScrollMemory } from "@/hooks/use-list-scroll-memory.ts";
import { PullToRefreshIndicator } from "@/components/layout/pull-to-refresh-indicator.tsx";
import { ArticleListSkeleton } from "@/components/loading/article-list-skeleton.tsx";
import { SwipeToReadRow } from "./swipe-to-read-row.tsx";
import { CLEAR_MOBILE_CHROME, MOBILE_LIST_TITLE_PX } from "@/components/layout/mobile-chrome.ts";
import type { Article } from "@feedzero/core/types";
import { LIST_TEXT_SIZE_CLASS } from "./list-text-size.ts";

/**
 * Flat list-entry shape: every row the virtualizer renders is either a
 * real article (a normal ArticleItem) or a summary row (the "+N more
 * from <feed>" / "Collapse" toggle). Keeping these uniform-shape lets
 * the virtualizer treat all rows identically.
 */
type FlatEntry =
  | { kind: "article"; article: Article }
  | {
      kind: "summary";
      groupId: string;
      feedId: string;
      hiddenCount: number;
      open: boolean;
    }
  | {
      /** Near-duplicate copies folded under the lead article above (issue #343). */
      kind: "similar";
      leadId: string;
      hiddenCount: number;
      open: boolean;
    };

interface ArticleListProps {
  onArticleSelect?: (article: Article) => void;
}

/**
 * Fallback height used before a row has been measured. Tuned to the current
 * ArticleItem layout (title, two preview lines, metadata row, padding). The
 * virtualizer re-measures on mount, so accuracy only matters to avoid an
 * initial scrollbar jump.
 */
const ESTIMATED_ITEM_SIZE = 96;


/**
 * Rows rendered above and below the visible viewport. Large enough that
 * keyboard nav (j/k) can advance several steps before the next target leaves
 * the rendered range, so `moveArticle` in use-keyboard-nav.ts can keep
 * clicking the next [role="option"] without coordinating with the virtualizer.
 */
const OVERSCAN = 8;

/**
 * Returns true when the row for `articleId` is in the DOM and lies fully
 * within the scroll container's viewport. If the row hasn't been rendered
 * (e.g. selection restored from URL before the virtualizer mounts it), the
 * caller must treat the item as not visible and scroll to it.
 */
function isItemVisible(scrollEl: HTMLElement, articleId: string): boolean {
  const itemEl = scrollEl.querySelector<HTMLElement>(
    `[data-id="${CSS.escape(articleId)}"]`,
  );
  if (!itemEl) return false;
  const item = itemEl.getBoundingClientRect();
  const container = scrollEl.getBoundingClientRect();
  // The scroller's padding is the area under the glass bars: a row there
  // is behind the chrome, not in view.
  const style = getComputedStyle(scrollEl);
  const top = container.top + (parseFloat(style.paddingTop) || 0);
  const bottom = container.bottom - (parseFloat(style.paddingBottom) || 0);
  return item.top >= top && item.bottom <= bottom;
}

/**
 * Ids of the articles opened during the current visit to a view. The set
 * resets when the view changes, so read rows kept by Hide read leave on
 * the next visit rather than mid-reading.
 */
function useKeptReadThisVisit(viewId: string | null, openedId: string | undefined): ReadonlySet<string> {
  const kept = useRef<{ view: string | null; ids: Set<string> }>({ view: viewId, ids: new Set() });
  if (kept.current.view !== viewId) kept.current = { view: viewId, ids: new Set() };
  if (openedId) kept.current.ids.add(openedId);
  return kept.current.ids;
}

export function ArticleList({ onArticleSelect }: ArticleListProps) {
  const selectedFeedId = useFeedStore((s) => s.selectedFeedId);
  const folders = useFeedStore((s) => s.folders);
  const markAsRead = useArticleStore((s) => s.markAsRead);
  const isRefreshing = useFeedStore((s) => s.isRefreshingAll);
  const feeds = useFeedStore((s) => s.feeds);
  const articles = useArticleStore((s) => s.articles);
  const selectedArticle = useArticleStore((s) => s.selectedArticle);
  const selectArticle = useArticleStore((s) => s.selectArticle);
  const isLoading = useArticleStore((s) => s.isLoading);
  const articleSortMode = useArticleStore((s) => s.articleSortMode);
  const setArticleSortMode = useArticleStore((s) => s.setArticleSortMode);
  const groupArticleFloods = useAppStore((s) => s.groupArticleFloods);
  const hideReadArticles = usePreferencesStore(
    (s) => s.preferences.hideReadArticles ?? false,
  );
  const showArticleFeedIcons = usePreferencesStore(
    (s) => s.preferences.showArticleFeedIcons ?? true,
  );
  const showArticlePreview = usePreferencesStore(
    (s) => s.preferences.showArticlePreview ?? true,
  );
  const listTextSize = usePreferencesStore(
    (s) => s.preferences.listTextSize ?? "medium",
  );
  const articleImagePosition = usePreferencesStore(
    (s) => s.preferences.articleImagePosition ?? "left",
  );
  const showArticleImages = usePreferencesStore(
    (s) => s.preferences.showArticleImages ?? false,
  );
  const scrollRef = useRef<HTMLDivElement>(null);

  // Pull-to-refresh (touch only). Refreshes the current view exactly like
  // the header RefreshPill: scoped to the selected feed/folder/filter,
  // falling back to refresh-all when nothing is selected.
  const isDesktop = useIsDesktop();
  const refreshView = useFeedStore((s) => s.refreshView);
  const refreshAll = useFeedStore((s) => s.refreshAll);
  const handlePullRefresh = useCallback(
    () => (selectedFeedId ? refreshView(selectedFeedId) : refreshAll()),
    [selectedFeedId, refreshView, refreshAll],
  );
  const { pullPx, isRefreshing: isPullRefreshing } = usePullToRefresh({
    scrollRef,
    enabled: !isDesktop,
    onRefresh: handlePullRefresh,
  });

  // True for ALL_FEEDS_ID and folder-aggregated feed ids. Both render
  // articles from multiple feeds, so each article must show its own
  // feed title + favicon. Grouping is also gated on this — single-feed
  // views never collapse floods.
  const isAggregatedView = selectedFeedId
    ? isAggregatedFeedId(selectedFeedId)
    : false;

  // Per-feed expand state for flood groups. Keyed by stable group id so a
  // re-render with the same group (e.g. after a read flip) preserves the
  // user's choice. Switching feeds replaces the entries entirely, which
  // resets back to all-collapsed via the empty initial Set.
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(
    () => new Set(),
  );
  const toggleGroup = useCallback((groupId: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  }, []);

  // Expand state for folded near-duplicates, keyed by lead article id.
  const [expandedSimilar, setExpandedSimilar] = useState<Set<string>>(() => new Set());
  const toggleSimilar = useCallback((leadId: string) => {
    setExpandedSimilar((prev) => {
      const next = new Set(prev);
      if (next.has(leadId)) next.delete(leadId);
      else next.add(leadId);
      return next;
    });
  }, []);

  // Unread-only mode. Every article opened during this visit to the view
  // stays listed until you leave the view: opening an article marks it
  // read, and dropping it then (or when you open the next one) shifted
  // every row under the reader as it slid in (owner report, 2026-11-10).
  // The read rows go on the next visit, which is the point of the mode.
  const selectedArticleId = selectedArticle?.id;
  const keptRead = useKeptReadThisVisit(selectedFeedId, selectedArticleId);
  const visibleArticles = useMemo(() => {
    if (!hideReadArticles) return articles;
    return articles.filter((a) => !a.read || keptRead.has(a.id));
  }, [articles, hideReadArticles, keptRead, selectedArticleId]);

  const recordListScroll = useListScrollMemory(
    scrollRef,
    selectedFeedId,
    articles,
    visibleArticles.length > 0,
  );

  // Walk the sorted articles through groupArticles(), then flatten each
  // group into a sequence the virtualizer can iterate as uniform rows.
  // Collapsed group → [topArticle, summaryRow]. Expanded group →
  // [allArticles, collapseSummaryRow]. The summary row is interactive
  // but NOT role="option", so keyboard nav (j/k) walks article → article
  // and skips summaries.
  //
  // Grouping is gated on aggregated views ONLY (/feeds/all + folder
  // views). In a single-feed view the user has already chosen to focus
  // on that source, so collapsing floods would just hide content they
  // explicitly asked to see.
  // "Collapse similar stories" is a per-folder setting (inherited by
  // subfolders), so it only applies to folder views. Everything below
  // works on the leads; folded copies reappear under their lead.
  const collapseLevel = useMemo(() => {
    const folderId = selectedFeedId ? fromFolderFeedId(selectedFeedId) : null;
    return folderId
      ? inheritedFolderValue(folderId, folders, (f) => f.collapseSimilar)
      : undefined;
  }, [selectedFeedId, folders]);

  const { leads, duplicatesByLead } = useMemo(() => {
    if (!collapseLevel) {
      return { leads: visibleArticles, duplicatesByLead: new Map<string, Article[]>() };
    }
    const stories = collapseSimilarStories(visibleArticles, collapseLevel);
    const byLead = new Map<string, Article[]>();
    for (const story of stories) {
      if (story.duplicates.length > 0) byLead.set(story.lead.id, story.duplicates);
    }
    return { leads: stories.map((story) => story.lead), duplicatesByLead: byLead };
  }, [visibleArticles, collapseLevel]);

  const entries: FlatEntry[] = useMemo(() => {
    const out: FlatEntry[] = [];
    // Every rendered article may carry folded copies; they follow it as
    // hidden rows behind an "Also in N more sources" toggle, or inline
    // when expanded, with the collapse toggle after them.
    const pushArticle = (article: Article) => {
      out.push({ kind: "article", article });
      const duplicates = duplicatesByLead.get(article.id);
      if (!duplicates) return;
      const open = expandedSimilar.has(article.id);
      if (open) for (const dup of duplicates) out.push({ kind: "article", article: dup });
      out.push({ kind: "similar", leadId: article.id, hiddenCount: duplicates.length, open });
    };

    if (!groupArticleFloods || !isAggregatedView) {
      for (const article of leads) pushArticle(article);
      return out;
    }
    for (const grouped of groupArticles(leads)) {
      if (grouped.kind === "article") {
        pushArticle(grouped.article);
        continue;
      }
      const isOpen = expandedGroups.has(grouped.id);
      if (isOpen) {
        for (const article of grouped.articles) pushArticle(article);
      } else {
        pushArticle(grouped.articles[0]!);
      }
      out.push({
        kind: "summary",
        groupId: grouped.id,
        feedId: grouped.feedId,
        hiddenCount: grouped.articles.length - 1,
        open: isOpen,
      });
    }
    return out;
  }, [leads, duplicatesByLead, groupArticleFloods, isAggregatedView, expandedGroups, expandedSimilar]);


  const feedsById = useMemo(
    () => Object.fromEntries(feeds.map((f) => [f.id, f])),
    [feeds],
  );

  // Stable across renders as long as selectArticle (from Zustand) and
  // onArticleSelect (from props) are stable. Passing a stable handler into
  // memoized ArticleItem lets React skip re-rendering items whose props did
  // not change — critical when the list has thousands of entries.
  const handleSelect = useCallback(
    (article: Article) => {
      selectArticle(article);
      // Opening a lead reads its folded copies too (owner's call, 2026-11-09):
      // the user has seen the story. Expanded copies are visible rows and
      // keep their own read state.
      const folded = duplicatesByLead.get(article.id);
      if (folded && !expandedSimilar.has(article.id)) {
        for (const dup of folded) void markAsRead(dup.id);
      }
      if (onArticleSelect) onArticleSelect(article);
    },
    [selectArticle, onArticleSelect, duplicatesByLead, expandedSimilar, markAsRead],
  );

  // On a phone the title block sits above the rows inside the scroller,
  // so the list starts that far down the scroll element (scrollMargin).
  const listOffset = isDesktop ? 0 : MOBILE_LIST_TITLE_PX;
  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => scrollRef.current,
    scrollMargin: listOffset,
    estimateSize: () => ESTIMATED_ITEM_SIZE,
    overscan: OVERSCAN,
    getItemKey: (index) => {
      const entry = entries[index];
      if (!entry) return index;
      // Summary rows get a deterministic key per (group, open-state) so
      // the virtualizer remounts when toggling — otherwise React would
      // reuse the same node and the label/icon swap would still happen,
      // but a fresh remount is cheaper than the alternative of fighting
      // memoisation.
      if (entry.kind === "summary") {
        return `summary:${entry.groupId}:${entry.open ? "open" : "closed"}`;
      }
      if (entry.kind === "similar") {
        return `similar:${entry.leadId}:${entry.open ? "open" : "closed"}`;
      }
      return entry.article.id;
    },
  });

  // Keep the selected article in view, but only when the user can't already
  // see it. Selection changes flow in from many places — clicks, keyboard
  // nav, URL restoration, external store mutations during sync push or
  // auto-mark-as-read. A flag set in the click handler protects only one of
  // those paths; any other path would re-fire the effect and re-anchor the
  // virtualizer to the new selection, scrolling the user's viewport even
  // when the new article is already visible. Checking visibility before
  // scrolling is the invariant that holds across every call site.
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const selectedId = selectedArticle?.id;
  useEffect(() => {
    if (!selectedId) return;
    const scrollEl = scrollRef.current;
    if (!scrollEl) return;
    if (isItemVisible(scrollEl, selectedId)) return;
    const index = entriesRef.current.findIndex(
      (entry) => entry.kind === "article" && entry.article.id === selectedId,
    );
    if (index !== -1) virtualizer.scrollToIndex(index, { align: "auto" });
  }, [selectedId, virtualizer]);

  // Empty/loading states render inside the scroll wrapper so the panel
  // layout stays consistent whether or not there are articles — callers
  // (feeds-page) can rely on ArticleList always owning a scrollable region.
  if (!selectedFeedId) {
    return (
      <div ref={scrollRef} onScroll={recordListScroll} className={cn("h-full overflow-y-auto", CLEAR_MOBILE_CHROME)}>
        <div className="p-2 text-muted-foreground text-sm">
          Select a feed to view articles.
        </div>
      </div>
    );
  }

  if (visibleArticles.length === 0) {
    // Show the blank placeholder only during the initial silent load. Once a
    // load settles with nothing — or while a user-initiated refresh runs — the
    // empty state with its refresh affordance stays put so the user has a
    // prominent way to pull this feed/folder/filter again.
    //
    // Always mount ArticleListControls so the settings cog stays reachable
    // when a feed is selected — even when the article list is empty. Without
    // this, a failed-fetch placeholder feed has no settings entry point on
    // desktop, so the user can't refresh-with-cache-cleared or delete it.
    const showBlank = isLoading && !isRefreshing;
    return (
      <div ref={scrollRef} onScroll={recordListScroll} className={cn("h-full overflow-y-auto", CLEAR_MOBILE_CHROME)}>
        <PullToRefreshIndicator
          pullPx={pullPx}
          isRefreshing={isPullRefreshing}
        />
        <ArticleListControls
          sortMode={articleSortMode}
          onSortChange={setArticleSortMode}
        />
        {showBlank ? (
          <ArticleListSkeleton />
        ) : articles.length > 0 ? (
          <CaughtUpArticleList />
        ) : (
          <EmptyArticleList feedId={selectedFeedId} />
        )}
      </div>
    );
  }

  const virtualItems = virtualizer.getVirtualItems();
  const totalSize = virtualizer.getTotalSize();

  return (
    <div ref={scrollRef} onScroll={recordListScroll} className={cn("h-full overflow-y-auto relative", CLEAR_MOBILE_CHROME)}>
      <PullToRefreshIndicator pullPx={pullPx} isRefreshing={isPullRefreshing} />
      <ArticleListControls
        sortMode={articleSortMode}
        onSortChange={setArticleSortMode}
      />
      <ul
        role="listbox"
        aria-label="Articles"
        data-list-size={listTextSize}
        className={cn("list-none m-0 p-0 relative", LIST_TEXT_SIZE_CLASS[listTextSize])}
        style={{ height: totalSize }}
      >
        {virtualItems.map((virtualItem) => {
          const entry = entries[virtualItem.index];
          if (!entry) return null;
          const feedId =
            entry.kind === "article"
              ? entry.article.feedId
              : entry.kind === "summary"
                ? entry.feedId
                : undefined;
          // Always pass the source feed's title to the summary row so it
          // can render "+N more from <Feed>" regardless of view mode —
          // per-feed views skip the title on ArticleItem (redundant) but
          // the summary row benefits from it as the dominant
          // disambiguator.
          const summaryFeedTitle = feedId ? feedsById[feedId]?.title : undefined;
          const itemFeedTitle = isAggregatedView ? summaryFeedTitle : undefined;
          // Withholding the site URL is how "no icon" is expressed.
          const itemFeedSiteUrl =
            isAggregatedView && showArticleFeedIcons
              ? (feedId ? feedsById[feedId]?.siteUrl : undefined)
              : undefined;
          return (
            <div
              key={virtualItem.key}
              ref={virtualizer.measureElement}
              data-index={virtualItem.index}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                transform: `translateY(${virtualItem.start - listOffset}px)`,
              }}
            >
              {entry.kind === "article" ? (
                <SwipeToReadRow article={entry.article} enabled={!isDesktop}>
                  <ArticleItem
                    article={entry.article}
                    isSelected={entry.article.id === selectedArticle?.id}
                    // Mobile has no split view, so no persistent highlight:
                    // it would flash between rows as the reader opens and
                    // closes. aria-selected still marks the row for screen
                    // readers and j/k. Desktop shows the row the reader is on.
                    highlightSelected={isDesktop}
                    onSelect={handleSelect}
                    feedTitle={itemFeedTitle}
                    feedSiteUrl={itemFeedSiteUrl}
                    showPreview={showArticlePreview}
                    imageUrl={showArticleImages ? entry.article.imageUrl : undefined}
                    imagePosition={articleImagePosition}
                  />
                </SwipeToReadRow>
              ) : entry.kind === "summary" ? (
                <ArticleGroupSummaryRow
                  open={entry.open}
                  hiddenCount={entry.hiddenCount}
                  feedTitle={summaryFeedTitle}
                  onToggle={() => toggleGroup(entry.groupId)}
                />
              ) : (
                <SimilarStoriesRow
                  open={entry.open}
                  hiddenCount={entry.hiddenCount}
                  onToggle={() => toggleSimilar(entry.leadId)}
                />
              )}
            </div>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * Empty-list state. An empty feed is most often a feed that just hasn't been
 * fetched yet (or one whose cache was cleared), so the primary action is to
 * refresh — scoped to whatever the user is viewing via `refreshView`.
 *
 * When the selected single feed has never successfully fetched and has a
 * stored `lastError`, surface that error so the user sees *why* refresh keeps
 * doing nothing — the same red-X placeholder condition the sidebar uses.
 * Without this, a placeholder feed's refresh button silently re-runs the same
 * failing fetch on every tap. Use the cog above the list (always mounted now)
 * to delete the feed if recovery isn't possible.
 */
function EmptyArticleList({ feedId }: { feedId: string }) {
  const refreshView = useFeedStore((s) => s.refreshView);
  const isRefreshing = useFeedStore((s) => s.isRefreshingAll);
  const feed = useFeedStore((s) => s.feeds.find((f) => f.id === feedId));
  const hasNeverFetched =
    !!feed?.lastError && !feed.lastSuccessfulFetchAt;

  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
      <p className="text-sm text-muted-foreground">
        {hasNeverFetched ? "This feed hasn't loaded yet." : "No articles here yet."}
      </p>
      {hasNeverFetched && (
        <p
          data-testid="empty-last-error"
          className="text-xs text-destructive max-w-sm break-words"
        >
          {feed!.lastError}
        </p>
      )}
      <Button
        data-testid="empty-refresh"
        variant="secondary"
        size="sm"
        disabled={isRefreshing}
        onClick={() => void refreshView(feedId)}
      >
        <RefreshCw className={cn("size-4", isRefreshing && "animate-spin")} />
        {isRefreshing ? "Refreshing…" : "Refresh"}
      </Button>
      {hasNeverFetched && (
        <p className="text-xs text-muted-foreground max-w-sm">
          If refresh keeps failing, use the cog above the list to delete this feed.
        </p>
      )}
    </div>
  );
}

/**
 * Unread-only mode with everything read. Distinct from EmptyArticleList:
 * the view has articles, they are simply all read, so offering "Refresh"
 * as the primary action (let alone a lastError) would misdiagnose success
 * as a fetch problem.
 */
function CaughtUpArticleList() {
  return (
    <div
      data-testid="caught-up-empty"
      className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center"
    >
      <CheckCheck className="size-6 text-muted-foreground" />
      <p className="text-sm text-muted-foreground">You&apos;re all caught up.</p>
      <p className="text-xs text-muted-foreground max-w-xs">
        Read articles are hidden. Turn that off in Settings &rarr; List.
      </p>
    </div>
  );
}
