# Feature 027: List Scroll Memory

## Status
Implemented

## Summary

Each article list (All items, a folder, a feed, a smart filter) keeps its own scroll position while you move between lists. Every list renders into one scroll container, so before this the offset of the list you left carried into the next one (owner report, 2026-12-01). A list opens at the top again when new articles arrived in it, when it has not been scrolled for 30 minutes, or after a reload.

## Behaviour

```gherkin
Feature: List scroll memory

  Scenario: A list you have not scrolled opens at the top
    Given I scrolled far down "All items"
    When I open a feed I have not scrolled
    Then the feed's list is at the top

  Scenario: Each list returns to where you left it
    Given I scrolled "All items" down and then scrolled "Feed A" a little
    When I go back to "All items"
    Then it is where I left it
    And going back to "Feed A" returns to where I left that

  Scenario: New articles bring a list back to the top
    Given I left "Feed A" partway down
    And a refresh added new articles to "Feed A"
    When I open "Feed A"
    Then it is at the top

  Scenario: A list left alone for a while starts fresh
    Given I last scrolled "Feed A" 30 minutes ago or more
    When I open "Feed A"
    Then it is at the top

  Scenario: A reload starts every list at the top
    Given I left lists partway down
    When the app reloads
    Then every list opens at the top

  Scenario: Desktop does not undo a kept position
    Given I left "Feed A" partway down on desktop
    When I open "Feed A" again
    Then it is where I left it
    And its first article is not opened for me
```

## Architecture

### Flow

1. `useListScrollMemory` (in `ArticleList`) records the container's offset on each scroll, under the selected list id, with the newest `createdAt` in that list.
2. When the selected list changes, the hook waits until the list shows rows, then sets `scrollTop` from `recallListScroll`. Scroll events while it waits are the browser clamping the old offset and are not recorded.
3. `recallListScroll` returns 0 when the kept position is older than 30 minutes or the list now holds an article newer than the kept `newestArrival`.
4. On desktop, `FeedsRoute` skips opening the first article when the list has a kept position, because keeping that article in view would scroll the list to the top.

### Files

| File | Role |
|------|------|
| `src/lib/list-scroll-memory.ts` | In-memory positions per list id; the expiry and new-article rules |
| `src/hooks/use-list-scroll-memory.ts` | Records and restores the offset in the shared scroll container |
| `src/components/articles/article-list.tsx` | Mounts the hook on every branch's scroll container |
| `src/pages/feeds-route.tsx` | `shouldAutoOpenFirstArticle`: no desktop auto-open over a kept position |

### Tests

| File | Coverage |
|------|----------|
| `tests/lib/list-scroll-memory.test.ts` | Per-list positions, new-article and 30 minute rules, recall has no side effects |
| `tests/components/articles/article-list-scroll-memory.test.tsx` | Switching lists, restore after loading, both reset rules |
| `tests/pages/feeds-page-behavior.test.tsx` | Desktop skips auto-open over a kept position |
| `tests/e2e/list-scroll-memory.spec.ts` | Real browser, both viewports, with the virtualizer measuring rows |

## Design Decisions

- **Memory only, never storage** — A reload is the natural "fresh start", and nothing about reading position needs to survive it or leave the tab.
- **30 minutes since the last scroll** — Owner's choice (2026-12-01). Phones keep the page alive in the background, so a reload alone would not bring "open the app later, start at the top".
- **New articles reset on the next visit, not live** — Jumping to the top while you read would lose your place; the reset happens the next time you open the list.
- **Recall only reads** — `FeedsRoute` can ask while the store still holds the previous list's articles. A delete there wiped valid positions (found by the E2E spec).

## Limitations

- The restore uses a pixel offset. Rows that change height between visits (a preference change, images loading) can land a few rows off.
- On desktop, returning to a list with a kept position leaves the reader empty until you pick an article.
