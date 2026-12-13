/**
 * Pin-test for when the E2E workflow runs on a pull request.
 *
 * The trade-off it freezes: E2E stays off ordinary PRs to keep their checks
 * under about three minutes, but a PR that changes the E2E suite itself runs
 * it. Without that, a broken spec is only found after merge, as a red run on
 * every push to main and production (2026-12-13: two mobile refresh specs
 * failed seven pushes in a row before #414 fixed them).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";

type Trigger = { branches?: string[]; paths?: string[] } | null;
type Workflow = {
  on: Record<string, Trigger>;
  jobs: Record<string, { if?: string }>;
};

const workflow = parse(
  readFileSync(
    path.resolve(__dirname, "../../.github/workflows/e2e.yml"),
    "utf8",
  ),
) as Workflow;

describe("E2E workflow on pull requests", () => {
  it("runs on pull requests that change the E2E suite or its config", () => {
    expect(workflow.on.pull_request?.paths).toEqual(
      expect.arrayContaining(["tests/e2e/**", "playwright.config.js"]),
    );
  });

  it("runs on no other pull requests, to keep PR checks fast", () => {
    expect(workflow.on.pull_request?.paths).toHaveLength(3);
  });

  it("files the e2e-red tracking issue only for pushes, not for PRs", () => {
    expect(workflow.jobs["notify-red"].if).toContain(
      "github.event_name == 'push'",
    );
  });
});
