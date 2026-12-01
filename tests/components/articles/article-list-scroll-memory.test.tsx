/**
 * Each article list keeps its own scroll position (owner report,
 * 2026-12-01): one scroll container serves every list, so the offset of
 * the list you left used to carry over to the next one.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, act } from "@testing-library/react";
import { ArticleList } from "@/components/articles/article-list.tsx";
import { useArticleStore } from "@/stores/article-store.ts";
import { useFeedStore } from "@/stores/feed-store.ts";
import { useAppStore } from "@/stores/app-store.ts";
import { forgetListScrolls, LIST_SCROLL_TTL_MS } from "@/lib/list-scroll-memory.ts";
import {
  installVirtualizerShims,
  restoreVirtualizerShims,
} from "../../helpers/virtualizer-shims.ts";

const ARRIVED = 1_000;

function articlesFor(feedId: string, count: number, createdAt = ARRIVED) {
  return Array.from({ length: count }, (_, i) => ({
    id: `${feedId}-${i}`,
    feedId,
    guid: `${feedId}-${i}`,
    title: `${feedId} article ${i}`,
    link: `https://example.com/${feedId}/${i}`,
    content: "<p>content</p>",
    summary: "summary",
    author: "Author",
    publishedAt: createdAt - i,
    read: false,
    createdAt: createdAt - i,
  }));
}

function showList(feedId: string, articles = articlesFor(feedId, 60)) {
  act(() => {
    useFeedStore.setState({ selectedFeedId: feedId });
    useArticleStore.setState({ articles, selectedArticle: null, isLoading: false });
  });
}

function scroller(container: HTMLElement): HTMLElement {
  const el = container.querySelector<HTMLElement>(".overflow-y-auto");
  if (!el) throw new Error("no scroll container");
  return el;
}

function scrollTo(el: HTMLElement, top: number) {
  act(() => {
    el.scrollTop = top;
    el.dispatchEvent(new Event("scroll"));
  });
}

function renderList() {
  return render(<ArticleList />);
}

describe("ArticleList scroll memory", () => {
  beforeEach(() => {
    installVirtualizerShims();
    forgetListScrolls();
    useAppStore.setState({ groupArticleFloods: false });
    useFeedStore.setState({ feeds: [], folders: [], selectedFeedId: null });
    useArticleStore.setState({ articles: [], selectedArticle: null, isLoading: false });
  });

  afterEach(() => {
    vi.useRealTimers();
    restoreVirtualizerShims();
  });

  it("opens a list you have not scrolled at the top", () => {
    showList("feed-a");
    const { container } = renderList();
    scrollTo(scroller(container), 900);

    showList("feed-b");
    expect(scroller(container).scrollTop).toBe(0);
  });

  it("returns each list to where you left it", () => {
    showList("feed-a");
    const { container } = renderList();
    scrollTo(scroller(container), 900);

    showList("feed-b");
    scrollTo(scroller(container), 300);

    showList("feed-a");
    expect(scroller(container).scrollTop).toBe(900);
    showList("feed-b");
    expect(scroller(container).scrollTop).toBe(300);
  });

  it("restores the position once a list that was still loading shows its articles", () => {
    showList("feed-a");
    const { container } = renderList();
    scrollTo(scroller(container), 900);
    showList("feed-b");

    act(() => {
      useFeedStore.setState({ selectedFeedId: "feed-a" });
      useArticleStore.setState({ articles: [], isLoading: true });
    });
    showList("feed-a");
    expect(scroller(container).scrollTop).toBe(900);
  });

  it("opens at the top when new articles arrived since you left", () => {
    showList("feed-a");
    const { container } = renderList();
    scrollTo(scroller(container), 900);
    showList("feed-b");

    showList("feed-a", articlesFor("feed-a", 61, ARRIVED + 1));
    expect(scroller(container).scrollTop).toBe(0);
  });

  it("opens at the top when the list was left alone for 30 minutes", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    showList("feed-a");
    const { container } = renderList();
    scrollTo(scroller(container), 900);
    showList("feed-b");

    vi.setSystemTime(Date.now() + LIST_SCROLL_TTL_MS);
    showList("feed-a");
    expect(scroller(container).scrollTop).toBe(0);
  });
});
