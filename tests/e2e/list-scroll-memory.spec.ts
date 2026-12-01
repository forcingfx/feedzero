/**
 * Each article list keeps its own scroll position (owner report,
 * 2026-12-01). Every list renders into one scroll container, so before
 * the fix the offset of the list you left carried into the next one.
 * Runs in a real browser because the restore depends on the virtualizer
 * measuring real rows, which happy-dom cannot do.
 */
import type { Page } from "@playwright/test";
import { test, expect, addFeedViaUI, selectFeedInSidebar } from "./fixtures";
import { readTargetUrlFromBody } from "./feed-fixtures";

function rssWith(title: string, slug: string, count: number): string {
  const items = Array.from({ length: count }, (_, i) => {
    const date = new Date(Date.now() - (i + 1) * 3_600_000).toUTCString();
    return `<item><title>${title} story ${i}</title><link>https://${slug}.example.com/${i}</link>` +
      `<guid>https://${slug}.example.com/${i}</guid><pubDate>${date}</pubDate>` +
      `<description>Summary ${i}</description></item>`;
  }).join("");
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>` +
    `<title>${title}</title><link>https://${slug}.example.com</link><description>d</description>` +
    `${items}</channel></rss>`;
}

const ALPHA = rssWith("Alpha Feed", "alpha", 60);
const BETA = rssWith("Beta Feed", "beta", 60);

async function mockTwoFeeds(page: Page) {
  await page.route("**/api/feed*", (route) => {
    const target = readTargetUrlFromBody(route.request().postData());
    if (target.includes("releases.xml")) {
      return route.fulfill({ status: 404, body: "not found in test" });
    }
    const body = target.includes("alpha") ? ALPHA : BETA;
    return route.fulfill({ status: 200, contentType: "text/xml", body });
  });
}

/** The article list's scroll container: the scrollable ancestor of its rows. */
function listScrollTop(page: Page): Promise<number> {
  return page.evaluate(() => {
    const row = document.querySelector('[role="option"]');
    const scroller = row?.closest<HTMLElement>(".overflow-y-auto");
    return scroller ? scroller.scrollTop : -1;
  });
}

/**
 * Scroll the list and return where it settles: the virtualizer measures
 * the rows that come into view and nudges the offset by a few pixels.
 */
async function scrollListTo(page: Page, top: number): Promise<number> {
  await page.evaluate((y) => {
    const row = document.querySelector('[role="option"]');
    const scroller = row?.closest<HTMLElement>(".overflow-y-auto");
    if (scroller) scroller.scrollTop = y;
  }, top);
  await expect.poll(() => listScrollTop(page)).toBeGreaterThan(top - 100);
  await page.waitForTimeout(300);
  return listScrollTop(page);
}

/** Close enough to `expected` that the same rows are on screen. */
async function expectListNear(page: Page, expected: number) {
  await expect.poll(async () => Math.abs((await listScrollTop(page)) - expected)).toBeLessThan(30);
}

async function openList(page: Page, name: string) {
  await selectFeedInSidebar(page, name);
  await expect(page.locator('[role="option"]', { hasText: `${name} story` }).first()).toBeAttached({
    timeout: 10000,
  });
}

/**
 * A list with no kept position. Desktop opens its first article once the
 * list loads, scrolling the list to keep that article in view; wait for
 * it so the test's own scroll is not undone by it.
 */
async function openListFirstTime(page: Page, name: string) {
  await openList(page, name);
  await waitForAutoOpen(page, name);
}

async function waitForAutoOpen(page: Page, name: string) {
  if (isPhone(page)) return;
  await expect(page.getByRole("heading", { name: `${name} story 0` })).toBeVisible();
}

function isPhone(page: Page): boolean {
  return (page.viewportSize()?.width ?? 0) < 1024;
}

/**
 * Go to a list visited before. Desktop uses the sidebar. A phone goes
 * back or forward through history: in emulation the feed drawer does not
 * open once a list is scrolled (it fails the same way on main), and the
 * history path is one a reader takes anyway.
 */
async function returnTo(page: Page, name: string, onPhone: "back" | "forward") {
  if (!isPhone(page)) return openList(page, name);
  if (onPhone === "back") await page.goBack();
  else await page.goForward();
  await expect(page.locator('[role="option"]', { hasText: `${name} story` }).first()).toBeAttached({
    timeout: 10000,
  });
}

test.describe("List scroll memory", () => {
  test("each list returns to where you left it; a new list opens at the top", async ({
    feedPage: page,
  }) => {
    await mockTwoFeeds(page);
    await addFeedViaUI(page, "https://alpha.example.com/feed");
    await addFeedViaUI(page, "https://beta.example.com/feed");
    // Adding a feed opens it a moment later; let that land first.
    await expect(page.locator('[role="option"]', { hasText: "Beta Feed story" }).first()).toBeAttached({
      timeout: 10000,
    });

    await openListFirstTime(page, "Alpha Feed");
    const alphaTop = await scrollListTo(page, 1500);

    await returnTo(page, "Beta Feed", "back");
    await waitForAutoOpen(page, "Beta Feed");
    await expect.poll(() => listScrollTop(page)).toBe(0);
    const betaTop = await scrollListTo(page, 600);

    await returnTo(page, "Alpha Feed", "forward");
    await expectListNear(page, alphaTop);
    await returnTo(page, "Beta Feed", "back");
    await expectListNear(page, betaTop);

    // A reload starts every list fresh.
    await page.reload();
    await expect(page.locator('[role="option"]').first()).toBeAttached({ timeout: 10000 });
    await expect.poll(() => listScrollTop(page)).toBe(0);
  });
});
