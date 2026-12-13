/**
 * Pin-test for ADR 034 (production changes only through a release).
 *
 * The trade-off it freezes: `production`, not `main`, is what users run, so
 * the version tag and Docker image follow `production`, and the required
 * checks must run on pull requests into `production`. Without them a
 * protected `production` could never accept a promotion or a hotfix.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";

type Trigger = { branches?: string[]; paths?: string[] } | null;
type Step = { uses?: string; with?: Record<string, unknown> };
type Workflow = {
  on: Record<string, Trigger>;
  jobs: Record<string, { steps?: Step[] }>;
};

function readWorkflow(name: string): Workflow {
  const file = path.resolve(__dirname, "../../.github/workflows", name);
  return parse(readFileSync(file, "utf8")) as Workflow;
}

/** A trigger with no branch filter fires for every branch. */
function firesFor(trigger: Trigger | undefined, branch: string): boolean {
  if (trigger === undefined) return false;
  return !trigger?.branches || trigger.branches.includes(branch);
}

describe("ADR 034: workflows follow the production branch", () => {
  it("tags a release only from pushes to production", () => {
    const { on } = readWorkflow("release-tag.yml");
    expect(on.push?.branches).toEqual(["production"]);
  });

  it.each(["ci.yml", "security.yml"])(
    "%s runs the required checks on pull requests into production",
    (name) => {
      const { on } = readWorkflow(name);
      expect(firesFor(on.pull_request, "production")).toBe(true);
    },
  );

  it.each(["ci.yml", "security.yml", "e2e.yml"])(
    "%s runs on pushes to production as well as main",
    (name) => {
      const { on } = readWorkflow(name);
      expect(firesFor(on.push, "production")).toBe(true);
      expect(firesFor(on.push, "main")).toBe(true);
    },
  );

  // Between a release PR merging to `main` and its promotion, `main` holds a
  // version that is not tagged yet. Rehearsing on `main` would then report a
  // pending tag as a defect every night.
  it("rehearses the release chain against production", () => {
    const { jobs } = readWorkflow("release-rehearsal.yml");
    const checkout = jobs.rehearse.steps?.find((s) => s.uses?.startsWith("actions/checkout"));
    expect(checkout?.with?.ref).toBe("production");
  });
});
