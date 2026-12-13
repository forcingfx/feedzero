# ADR 034: Production Changes Only Through a Release

## Status
Accepted (2026-12-13).

## Context

Until now, `main` was production. Vercel's GitHub connection deploys every
commit on `main` to `my.feedzero.app`, so every merge went live: `/ship`
(later `/golive`) merges, merges made on request, and Dependabot pull
requests that `dependabot-automerge.yml` lands on its own. `/release` only
labelled code that was already live: by the time the release pull request
merged, every change in it had been serving users for days.

The same was true of the landing site. `feedzero.app` deploys every push
to `feedzero-landing`'s `main`.

The owner wants a smaller, deliberate set of moments when users' software
changes: production changes when a release is cut, and otherwise only
through a hotfix.

Two platform facts shape the design:

- **CI cannot push to a protected branch here.** `forcingfx` is a user
  account, so a ruleset cannot list GitHub Actions as a bypass actor (see
  the note in `release-tag.yml`). A workflow that "moves the production
  branch" would be rejected exactly as the old `release.yml` was.
- **`feedzero-landing` is private on the free plan**, which has no
  rulesets. Its branches cannot be protected unless the repository is
  made public or the account moves to GitHub Pro.

## Decision

### A `production` branch is the only thing Vercel puts live

- In both Vercel projects (`feedzero` and `feedzero-landing`), the
  Production Branch becomes `production`. Commits on `main` build as
  preview deployments, reachable at the stable branch address Vercel
  gives `main`. That address is **staging**.
- In `feedzero`, a second ruleset protects `production`: pull request
  required, the same seven required checks as `main`, no deletion, no
  force-push, and **merge commits only**. Merge commits keep `main`'s
  commits in `production`'s history, so a release tag on `main` is an
  ancestor of what is live and the next promotion diffs cleanly.
- Nothing pushes to `production` directly. It moves only when the owner
  merges a pull request into it. That merge is the approval.

### Release: `/release`

1. Claude computes the version, drafts and lints the notes, and opens the
   release pull request into `main` as today. It may auto-merge: `main`
   is staging now, so this puts the bump on staging, not in front of users.
2. Claude opens a **promotion pull request** from `main` into
   `production`, titled `promote: v<version>`, whose body is the release
   notes and the staging address. Claude stops here.
3. The owner merges the promotion pull request. This is the only step
   that changes production.
4. A push to `production` triggers `release-tag.yml` (moved from `main`
   to `production`): it tags `v<version>` and publishes the Docker image.
   Self-hosters therefore get the same versions, at the same moment, as
   `my.feedzero.app`.
5. Claude verifies `/api/health` reports the promoted commit and runs the
   smoke suite against production.
6. **Landing.** Claude opens a promotion pull request from landing's
   `main` into its `production` for any landing changes waiting, and the
   owner merges it. If nothing is waiting, Claude redeploys landing's
   current production build so the homepage reads the new
   `releases.json`. Either way, landing goes live after the app, because
   its build reads the app's release data. Claude then runs
   `tests/smoke/landing-version.test.ts`.

### Hotfix: `/hotfix "<what is broken>"`

1. Claude branches from `production` in a worktree, writes the failing
   test, fixes the bug, bumps the patch version, and adds a one-line notes
   entry.
2. Claude opens a pull request into `production` holding only that fix,
   and stops. Nothing waiting on `main` goes with it.
3. The owner merges it. Tag, image, verification and smoke run as for a
   release.
4. Claude opens a pull request merging `production` back into `main`, so
   the next release keeps the fix. It targets staging, so it may
   auto-merge once green.

### What retires

- **`/golive`** (formerly `/ship`) is deleted. Its purpose was to put a
  change live without a release, which this decision forbids. Day-to-day
  merges go to `main`, which is staging. Claude Code's built-in `/ship`,
  which never merges, is fine for opening pull requests.
- **"Merged means live" rules** in CLAUDE.md move to "promoted means
  live": the verify-the-outcome table, step 7 (SMOKE), and the
  verification steps in both skills.

## Consequences

- **Every change users run has a version and release notes.** Debugging a
  user report starts from a tag, not from "whatever `main` was that day".
- **Fixes reach users more slowly.** A fix waits for the next release
  unless it is worth a hotfix. That is the intended cost.
- **Staging runs against production data.** The Preview environment shares
  production's `BLOB_READ_WRITE_TOKEN` (vaults), Redis/KV, Stripe secret
  key and `LICENSE_SIGNING_KEY`. That was already true of every pull
  request preview, but `main` will now run unreleased code against real
  vaults for days, not minutes. Staging stays behind Vercel Authentication,
  so only the owner can open it. Giving Preview its own blob store and
  Stripe test-mode keys is a separate decision, recorded as an open item.
- **Landing's `production` branch is unprotected** until the repository is
  public or on GitHub Pro. Anyone with push access could push to it
  directly. Today that is only the owner.
- **The version-lock invariant is unchanged.** `release-tag.yml` still
  derives the tag from `package.json` on the branch it reacts to and
  refuses when the notes disagree; it now reacts to `production`.

## Alternatives considered

- **Vercel CLI deploy from CI on tag.** Turn off Git deploys and run
  `vercel deploy --prod` in `release-tag.yml`. Rejected: it needs a
  long-lived Vercel token in GitHub secrets, and production would be
  whatever CI built, not a branch anyone can inspect.
- **Release PR merge as the gate, keep `main` as production.** Rejected:
  every other merge would still go live.
- **CI fast-forwards `production` after the release PR merges.** Rejected:
  impossible under a ruleset on a user-owned repository, and an
  unprotected `production` defeats the purpose.
