---
name: hotfix
description: Ship one urgent fix on top of what is live, without anything else waiting on main — branch from production, red-green fix, patch bump and notes, a PR into production for the owner to merge, verify, then merge the fix back into main.
argument-hint: "\"<what is broken>\""
---

# /hotfix

A hotfix is a patch release cut from `production`, not from `main` (ADR 034).
It carries exactly one fix, so nothing else waiting on `main` reaches users
with it. **The owner merges the PR into `production`. Claude never does.**

Not urgent? Merge the fix to `main` as usual and let the next `/release`
carry it.

## Preconditions (ABORT if any fail)

1. The input names an observable symptom on my.feedzero.app (or in the
   self-host image). "Tidy X" is not a hotfix.
2. You can reproduce it, or write a test that fails for the same reason.

## Steps

1. **Worktree from what is live**:

```bash
git -C ~/builder/feedzero fetch -q origin
LAST=$(git -C ~/builder/feedzero show origin/production:package.json | node -p 'JSON.parse(require("fs").readFileSync(0)).version')
NEXT=$(node -p "const [a,b,c]='$LAST'.split('.').map(Number); [a,b,c+1].join('.')")
git -C ~/builder/feedzero worktree add ~/builder/feedzero-wt-hotfix-$NEXT \
  -b hotfix/v$NEXT origin/production
cd ~/builder/feedzero-wt-hotfix-$NEXT
ln -s ~/builder/feedzero/node_modules node_modules
```

   If `production`'s lockfile differs from `main`'s, run `npm ci` instead of
   the symlink.

2. **Red, green, refactor** — CLAUDE.md applies in full: a failing test
   first, the smallest fix, then refactor. Commit the fix on its own with the
   four bug-fix sections (What / Why / Fix / Prevention). Keep the diff to the
   fix: no drive-by changes, no dependency bumps unless the fix is one.

3. **Patch bump and notes** — one commit, as in `/release` step 7: prepend a
   `<NEXT>` entry to `release-notes.mjs` with a single `fixed` bullet (run
   `lintNotes` on it), then:

```bash
npm version $NEXT --no-git-tag-version
npm run build:feed
cp public/releases.xml tests/fixtures/release-feed.xml
git diff -- tests/fixtures/release-feed.xml | grep '^-[^-]'   # only <updated>
npm test && npx tsc --noEmit
git add release-notes.mjs package.json package-lock.json tests/fixtures/release-feed.xml
git commit -m "release: v$NEXT"
git push -u origin hotfix/v$NEXT
```

4. **Open the PR into `production`, then STOP.**

```bash
gh pr create --head hotfix/v$NEXT --base production \
  --title "hotfix: v$NEXT — <symptom>" \
  --body "<symptom, cause, fix, the test that proves it>

Only this fix goes live; main is not included.
Merge with a merge commit. Merging this puts v$NEXT live."
```

   Report the PR link to the owner. Do not merge it and do not arm
   auto-merge, whatever permissions allow. Wait with
   `gh event listen --resource <pr-url> --event com.github.pull_request.state.changed.v1`.

5. **Verify production** once merged — `/release` step 10 with
   `<version>` = `$NEXT`: `/api/health` reports `origin/production`, the
   `release-tag.yml` run tags `v$NEXT` and publishes the image, then
   `SMOKE_TESTS=1 npx vitest run tests/smoke`.

6. **Landing**: rebuild only, so the homepage shows `v$NEXT` — the
   "Nothing listed" branch of `/release` step 11. A hotfix never promotes
   landing's `main`.

7. **Merge the fix back into `main`** — without this the next `/release`
   ships without the fix and the bug returns.

```bash
gh pr create --head production --base main \
  --title "chore: merge hotfix v$NEXT back into main" \
  --body "Brings the v$NEXT fix and its notes entry back to main."
```

   Merge it with a **merge commit** (`gh pr merge <n> --merge`), never a
   squash: the hotfix commits must become part of `main`'s history, or the
   next `/release` precondition sees them as missing. Never pass
   `--delete-branch`: the head is `production`. This PR only reaches
   staging, so it may merge once green (ship authority covers `main`). If it conflicts — usually `release-notes.mjs` or `package.json`
   because `main` moved — resolve on a branch cut from `main`, keeping every
   notes entry and the higher version.

8. **Tear down**:

```bash
git -C ~/builder/feedzero worktree remove ~/builder/feedzero-wt-hotfix-$NEXT
git -C ~/builder/feedzero branch -D hotfix/v$NEXT
git ls-remote --exit-code --heads origin hotfix/v$NEXT \
  && git push origin --delete hotfix/v$NEXT
```

## Notes

- **Why from `production` and not `main`:** `main` holds whatever is waiting
  for the next release. A fix cut from `main` would ship all of it.
- **Rollback first, hotfix second.** If users are being hurt now, the owner
  can promote the previous deployment in Vercel (Deployments, "Promote
  previous deployment") at once; the hotfix then follows at normal pace.
- **Never `git tag` by hand.** `release-tag.yml` tags from `production`.
