import { describe, it, expect, beforeEach } from "vitest";
import {
  LIST_SCROLL_TTL_MS,
  forgetListScrolls,
  newestArrival,
  recallListScroll,
  rememberListScroll,
} from "@/lib/list-scroll-memory";

const NOW = 1_000_000_000;

describe("list scroll memory", () => {
  beforeEach(() => forgetListScrolls());

  it("starts a list nobody has scrolled at the top", () => {
    expect(recallListScroll("all", 100, NOW)).toBe(0);
  });

  it("keeps a separate position for each list", () => {
    rememberListScroll("all", { offset: 800, newestArrival: 100 }, NOW);
    rememberListScroll("feed-a", { offset: 240, newestArrival: 50 }, NOW);

    expect(recallListScroll("all", 100, NOW)).toBe(800);
    expect(recallListScroll("feed-a", 50, NOW)).toBe(240);
  });

  it("opens at the top when new articles arrived since the position was kept", () => {
    rememberListScroll("all", { offset: 800, newestArrival: 100 }, NOW);
    expect(recallListScroll("all", 101, NOW)).toBe(0);
  });

  it("a recall with newer articles does not discard the kept position", () => {
    rememberListScroll("all", { offset: 800, newestArrival: 100 }, NOW);
    recallListScroll("all", 500, NOW);
    expect(recallListScroll("all", 100, NOW)).toBe(800);
  });

  it("keeps the position when articles only went away", () => {
    rememberListScroll("all", { offset: 800, newestArrival: 100 }, NOW);
    expect(recallListScroll("all", 90, NOW)).toBe(800);
  });

  // Product decision (owner, 2026-12-01): a list left alone for 30 minutes
  // opens at the top, so coming back to the app later starts fresh even
  // when the phone kept the page alive in the background.
  it("forgets a position 30 minutes after the list was last scrolled", () => {
    rememberListScroll("all", { offset: 800, newestArrival: 100 }, NOW);
    expect(recallListScroll("all", 100, NOW + LIST_SCROLL_TTL_MS - 1)).toBe(800);
    expect(recallListScroll("all", 100, NOW + LIST_SCROLL_TTL_MS)).toBe(0);
    expect(LIST_SCROLL_TTL_MS).toBe(30 * 60 * 1000);
  });

  it("takes the newest arrival time from a list of articles", () => {
    expect(newestArrival([{ createdAt: 5 }, { createdAt: 9 }, { createdAt: 2 }])).toBe(9);
    expect(newestArrival([])).toBe(0);
  });
});
