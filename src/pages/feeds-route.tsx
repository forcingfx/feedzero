import { useEffect, useRef, lazy, Suspense } from "react";
import { useParams, useNavigate } from "react-router";
import { useFeedStore } from "@/stores/feed-store.ts";
import { useArticleStore } from "@/stores/article-store.ts";
import { useIsDesktop } from "@/hooks/use-media-query.ts";
import { usePersistedPanelWidth } from "@/hooks/use-persisted-panel-width.ts";
import { PANEL_LAYOUT_ID } from "@feedzero/core/utils/constants";
import { findNextArticle, findPrevArticle } from "@/lib/next-article.ts";
import type { Article } from "@feedzero/core/types";
import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from "@/components/ui/resizable.tsx";
import { ArticleList } from "@/components/articles/article-list.tsx";
import { newestArrival, recallListScroll } from "@/lib/list-scroll-memory.ts";
import { ReaderPanel } from "@/components/reader/reader-panel.tsx";
import { StageView } from "@/pages/stage-view.tsx";
import { loadMobileReaderLayer } from "@/components/reader/load-mobile-reader-layer.ts";

// The swipe-back layer carries the `motion` library (about 50 kB gzipped).
// Desktop never mounts it and a phone needs it only once an article is
// open, so it loads on demand (audit 2026-Q4, finding 2).
const MobileReaderLayer = lazy(loadMobileReaderLayer);

const ExploreCatalog = lazy(() =>
  import("@/components/explore/explore-catalog.tsx").then((m) => ({
    default: m.ExploreCatalog,
  })),
);

/**
 * The feeds surface: article list + reader pane.
 *
 * Desktop: inner ResizablePanelGroup [article-list | reader].
 * Mobile: the list fills the viewport; the reader is an OVERLAY LAYER
 * on top of it whenever the URL carries an articleId. Tap goes in,
 * edge-swipe-right (or the back pill) goes out — the list never
 * horizontal-swipes into the reader and never unmounts, so its scroll
 * position survives reading. (Replaces the earlier snap-x pager,
 * which made the two panels feel physically connected and fought the
 * row swipe-actions — user feedback on PR #237.)
 *
 * Drives article selection from URL params and auto-selects the first
 * article on desktop.
 *
 * When the user has no feeds, redirects to /explore — the empty state
 * for "feeds" is the catalog itself.
 */
/**
 * localStorage key for the article list's preferred width in pixels. Kept
 * per device rather than synced: the right width depends on the screen.
 */
export const ARTICLE_LIST_WIDTH_STORAGE_KEY = "feedzero:article-list-width-px";

export function FeedsRoute() {
  const { feedId, articleId } = useParams();
  const navigate = useNavigate();
  const isDesktop = useIsDesktop();
  const articleListWidth = usePersistedPanelWidth(ARTICLE_LIST_WIDTH_STORAGE_KEY);
  const feeds = useFeedStore((s) => s.feeds);
  const feedsLoaded = useFeedStore((s) => s.feedsLoaded);
  const selectFeed = useFeedStore((s) => s.selectFeed);
  const loadArticles = useArticleStore((s) => s.loadArticles);
  const articles = useArticleStore((s) => s.articles);
  const selectArticle = useArticleStore((s) => s.selectArticle);
  const selectedArticle = useArticleStore((s) => s.selectedArticle);
  const isLoadingArticles = useArticleStore((s) => s.isLoading);

  // Track whether user explicitly navigated back (to suppress auto-select)
  const skipAutoSelectRef = useRef(false);

  // Track which articleId the article-sync effect last applied. Used to
  // skip re-syncing when `articles` mutates for unrelated reasons
  // (mark-as-read flush inside selectArticle, refresh, sync push) while
  // React Router's useParams hasn't yet caught up to a recent navigate().
  // Without this guard, the effect would clobber the freshly set
  // selection with the article matching the previous URL.
  const lastSyncedArticleIdRef = useRef<string | undefined>(undefined);

  // Track which feedId we last triggered a load for, to avoid redundant
  // loads when the effect re-fires for the same param.
  const loadedFeedRef = useRef<string | null>(null);

  // The URL as of the latest render. The load below resolves after the
  // user may already have opened an article (cached rows are clickable
  // while the view refreshes), so it must read the URL then, not the
  // value captured when loading started.
  const latestArticleIdRef = useRef(articleId);
  latestArticleIdRef.current = articleId;

  // Desktop opens a feed's first article only when the user has not chosen
  // one. The URL can lag a click: the router renders navigations as
  // transitions, so an effect for a stale /feeds/<id> render could replace
  // the user's article. A click selects the article in the store
  // synchronously, before it navigates, so the store is checked too.
  function userHasChosenArticle(): boolean {
    return Boolean(latestArticleIdRef.current || useArticleStore.getState().selectedArticle);
  }

  /**
   * Desktop opens a list's first article so the reader pane is not empty,
   * unless the user already picked one, or is back in a list they were
   * partway down: opening the first article would scroll the list to the
   * top to keep it in view.
   */
  function shouldAutoOpenFirstArticle(listId: string, loaded: Article[]): boolean {
    if (!isDesktop || skipAutoSelectRef.current || userHasChosenArticle()) return false;
    return recallListScroll(listId, newestArrival(loaded)) === 0;
  }

  // Phones open articles in the lazily loaded reader layer. Warm its chunk
  // once the list has shown, so the first article does not wait for it.
  useEffect(() => {
    if (isDesktop) return;
    const idle = window.requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 200));
    idle(() => void loadMobileReaderLayer().catch(() => {}));
  }, [isDesktop]);

  // Feed switch: select feed and start loading when feedId changes
  useEffect(() => {
    if (!feedId || feedId === loadedFeedRef.current) return;
    loadedFeedRef.current = feedId;
    lastSyncedArticleIdRef.current = undefined;
    selectFeed(feedId);
    selectArticle(null);
    loadArticles(feedId).then(() => {
      // Only auto-select the first article on desktop, where the 3-panel
      // layout would otherwise show an empty reader pane. On mobile the
      // article list is a first-class destination — tapping a feed should
      // land there, not skip past it into the reader.
      // The user moved to another feed while this one loaded.
      if (loadedFeedRef.current !== feedId) return;
      const { articles: loaded } = useArticleStore.getState();
      if (loaded.length > 0 && shouldAutoOpenFirstArticle(feedId, loaded)) {
        navigate(`/feeds/${feedId}/articles/${loaded[0].id}`, {
          replace: true,
        });
      }
    });
  }, [feedId, selectFeed, selectArticle, loadArticles, navigate, isDesktop]);

  // Article sync + auto-select. Waits until loading completes, then either
  // syncs articleId from URL or auto-selects the first article on desktop.
  useEffect(() => {
    if (!feedId || isLoadingArticles || articles.length === 0) return;

    if (articleId) {
      if (lastSyncedArticleIdRef.current === articleId) return;
      const article = articles.find((a) => a.id === articleId);
      if (article) {
        selectArticle(article);
        lastSyncedArticleIdRef.current = articleId;
      }
    } else if (shouldAutoOpenFirstArticle(feedId, articles)) {
      navigate(`/feeds/${feedId}/articles/${articles[0].id}`, {
        replace: true,
      });
    }
  }, [feedId, articleId, articles, isLoadingArticles, selectArticle, navigate, isDesktop]);

  // Phone: with the reader closed nothing is selected. The list is a
  // destination of its own there, and a selection left behind kept the
  // last article "current" for anything reading the store. Forgetting the
  // synced id lets the same article be opened again from the URL.
  useEffect(() => {
    if (isDesktop || articleId) return;
    lastSyncedArticleIdRef.current = undefined;
    selectArticle(null);
  }, [isDesktop, articleId, selectArticle]);

  // Reset skip flag when user navigates to an article
  useEffect(() => {
    if (articleId) {
      skipAutoSelectRef.current = false;
    }
  }, [articleId]);

  // Mobile: when the article being read disappears from the loaded set (e.g.
  // the user clears the article cache), the reader stage goes empty. Send them
  // back to the article list rather than stranding them on a blank reader.
  //
  // Tracked as a present→absent transition so a deeplink to an already-empty
  // feed still shows the reader's own empty state instead of bouncing — the
  // bounce only fires for an article that *was* on screen and then vanished.
  const viewedArticlePresentRef = useRef(false);
  useEffect(() => {
    if (isDesktop || !feedId || !articleId || isLoadingArticles) return;
    if (articles.some((a) => a.id === articleId)) {
      viewedArticlePresentRef.current = true;
      return;
    }
    if (!viewedArticlePresentRef.current) return;
    viewedArticlePresentRef.current = false;
    skipAutoSelectRef.current = true;
    navigate(`/feeds/${feedId}`, { replace: true });
  }, [isDesktop, feedId, articleId, articles, isLoadingArticles, navigate]);

  function handleArticleSelect(article: { id: string }) {
    if (!feedId) return;
    // Select article immediately for instant UI response, then sync URL
    const fullArticle = articles.find((a) => a.id === article.id);
    if (fullArticle) selectArticle(fullArticle);
    navigate(`/feeds/${feedId}/articles/${article.id}`);
  }

  const nextArticle = findNextArticle(articles, selectedArticle);
  const prevArticle = findPrevArticle(articles, selectedArticle);

  // Empty-feeds state: render the explore catalog inline. The URL stays
  // at /feeds/* so the header keeps its breadcrumb context. AppLayout's
  // useDefaultFeedsRedirect handles the *bare* /feeds → /explore hop;
  // here we cover /feeds/:feedId with no feeds in store (a stale URL
  // hit after the user deleted everything).
  if (feedsLoaded && feeds.length === 0) {
    return (
      <StageView>
        <Suspense>
          <ExploreCatalog onFeedAdded={(id) => navigate(`/feeds/${id}`)} />
        </Suspense>
      </StageView>
    );
  }

  if (!isDesktop) {
    const closeReader = () => {
      skipAutoSelectRef.current = true;
      navigate(`/feeds/${feedId}`);
    };
    return (
      <div className="relative flex-1 min-h-0 overflow-hidden">
        {/* The list fills the viewport and stays mounted while reading,
            so its scroll position survives the round trip. */}
        <main role="main" className="h-full">
          <ArticleList onArticleSelect={handleArticleSelect} />
        </main>

        {/* No cover while the chunk loads: the list stays on screen until the
            reader can slide in. A blank cover here made the first open on a
            phone flicker (list, blank, list, reader). */}
        {articleId && feedId && (
          <Suspense fallback={null}>
            <MobileReaderLayer onBack={closeReader}>
              <div data-testid="reader-scroll-mobile" className="h-full">
                <ReaderPanel
                  nextArticle={nextArticle}
                  prevArticle={prevArticle}
                  onNavigate={handleArticleSelect}
                  onBack={closeReader}
                />
              </div>
            </MobileReaderLayer>
          </Suspense>
        )}
      </div>
    );
  }

  return (
    <ResizablePanelGroup
      id={PANEL_LAYOUT_ID.STAGE_INNER}
      direction="horizontal"
      className="h-full"
    >
      <ResizablePanel
        id="article-list"
        defaultSize={articleListWidth.defaultSize ?? "40%"}
        onResize={articleListWidth.onResize}
        minSize="180px"
        className="overflow-hidden"
      >
        <ArticleList onArticleSelect={handleArticleSelect} />
      </ResizablePanel>
      <ResizableHandle />
      <ResizablePanel
        id="reader"
        // With a restored list width the reader must take the remainder. A
        // fixed 60% beside a pixel width leaves space unassigned, and the
        // library spreads it over both panels, widening the restored list.
        defaultSize={articleListWidth.defaultSize ? undefined : "60%"}
        minSize="200px"
        className="overflow-hidden"
      >
        <ReaderPanel
          nextArticle={nextArticle}
          prevArticle={prevArticle}
          onNavigate={handleArticleSelect}
        />
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}
