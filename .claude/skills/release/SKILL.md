---
name: release
description: Cut a FeedZero release and take it to production — derive the version from conventional commits, draft and lint the notes, land the bump on main (staging), open the promotion PR into production for the owner to merge, then verify the app and landing are live.
argument-hint: "[X.Y.Z to force a version] [--dry-run]"
---

# /release

Production changes only through a release or a hotfix (ADR 034). Vercel puts
the `production` branch live; `main` is staging. A release is two pull
requests: the **release PR** lands the notes and the version bump on `main`
(staging, may auto-merge), and the **promotion PR** moves `main` into
`production`. **The owner merges the promotion PR. Claude never does.** That
merge is the release.

For a single urgent fix on top of what is live, use `/hotfix` instead.

## Inputs

- Optional explicit version `X.Y.Z` (else derived from conventional commits).
- `--dry-run`: compute, draft and lint; print everything; make NO writes.

## Preconditions (ABORT if any fail)

1. Working tree clean and up to date (`git fetch && git status`).
2. `npm test` and `npx tsc --noEmit` green.
3. `production` holds nothing `main` lacks, apart from promotion merge
   commits: `git log --oneline --no-merges origin/main..origin/production`
   prints nothing. If it prints commits, a hotfix has not been merged back:
   ABORT and merge it back first (`/hotfix` step 7), or the release would
   drop the fix.

## Steps

1. **Last version**:
   `node -e "import('./release-notes.mjs').then(m=>console.log(m.releases[0].version))"`.
2. **Commits since**: find the boundary — the `release: v<last>` commit or the
   `v<last>` tag — then `git log --pretty=%s <boundary>..HEAD`.
3. **Version**: `computeVersion(last, subjects)` from
   `scripts/release/compute-version.ts`. `null` → ABORT "nothing to release".
   An explicit `X.Y.Z` argument wins.
4. **Draft notes**: `draftNotes(subjects, { version, date: <now ISO> })` from
   `scripts/release/draft-notes.ts`.
5. **Lint**: `lintNotes(entry)` from `scripts/release/lint-notes.ts`. Auto-fix
   `fixable` violations (append period, em-dash→comma, strip `!`); anything
   else → ABORT and show it. Hand-edit for tone — the lint only enforces
   mechanics.
   **Landing impact** — decide both before the PR, because the entry carries
   one of them:
   - **`affects`**: the landing homepage stamps a NEW badge on every feature
     whose id is listed in the newest entry's `affects` array. List the ids
     and set the ones this release materially adds or changes; omit the field
     only if none apply. `draftNotes` never sets it.

     ```bash
     git -C ~/builder/feedzero-landing fetch -q origin
     git -C ~/builder/feedzero-landing show origin/main:content/home.md | grep -E '^\s*- id:'
     ```
   - **Copy**: read the release's `added` / `changed` / `removed` bullets
     against `content/home.md` and `content/pricing.md` in landing. If a
     claim there is now false or a headline feature is missing, open a PR in
     `feedzero-landing` (author email must be the GitHub noreply address, or
     Vercel silently skips the deploy). Say in the report which it was:
     "landing copy checked, no change needed" or the landing PR link.
   - **Promoted features**: landing's `features.items` and `features.minis`
     are what the product is sold on. Compare them with what shipped (the
     `shipped` entries of `src/core/features/tier-matrix.ts` and this
     release's `added` bullets) and report to the user, as a short list:
     anything promoted that is not shipped or no longer true, and anything
     shipped in this release that deserves a slot. Which features to promote
     is the user's decision; the release does not wait for it, but the list
     must be in the report.
   - **Screenshots**: refresh them every release, in a PR of their own that
     merges before step 11 so the landing release picks them up.
     - Per-feature shots live in this repo and landing mirrors them from
       `main` at build time: `node scripts/capture-marketing.mjs`, then
       commit `docs/marketing/screenshots/`. Needs `pngquant` and a free
       port 3001.
     - The homepage hero lives in landing: in a `feedzero-landing` worktree,
       `node take-screenshot.mjs --scene landing`, commit `screenshot.png`
       (see that repo's `release-screenshot` skill).
     - Look at every image before committing it. A scene that no longer
       matches the UI produces a wrong picture, not an error.
6. **--dry-run?** print the version and entry, then STOP.
7. **Open the release PR** — one worktree, one commit, both changes together:

```bash
git -C ~/builder/feedzero worktree add ~/builder/feedzero-wt-release-<version> \
  -b release/v<version> origin/main
cd ~/builder/feedzero-wt-release-<version>
ln -s ~/builder/feedzero/node_modules node_modules

# Prepend the entry to the `releases` array in release-notes.mjs, then:
npm version <version> --no-git-tag-version

# Regenerate the feed and refresh the fixture the byte-compatibility tests
# compare against. Skip this and two tests in
# tests/scripts/release/build-feed.test.ts fail.
npm run build:feed
cp public/releases.xml tests/fixtures/release-feed.xml
git diff -- tests/fixtures/release-feed.xml | grep '^-[^-]'
# ^ must print ONLY the feed's <updated> line. Any other removed line means
#   an existing entry changed: STOP (see "Never change existing <id> values").

npm test                    # the version-lock test proves notes == package.json

git add release-notes.mjs package.json package-lock.json tests/fixtures/release-feed.xml
git commit -m "release: v<version>"
git push -u origin release/v<version>
gh pr create --head release/v<version> --base main \
  --title "release: v<version>" \
  --body "Release notes entry plus the version bump. This lands on main (staging) only; production follows the promotion PR."
gh pr merge --squash --auto --delete-branch
```

8. **Wait for the release PR to land on `main`** (staging):

```bash
gh pr checks <release-pr> --watch --interval 30
gh pr view <release-pr> --json state --jq .state   # MERGED
```

9. **Open the promotion PR, then STOP.** `main` into `production`, merge
   commit only (the `production protection` ruleset allows nothing else).
   Never pass `--delete-branch`: the head is `main`.

```bash
git fetch -q origin
git log --oneline origin/production..origin/main   # what users will get
gh pr create --base production --head main \
  --title "promote: v<version>" \
  --body "<the release notes entry, as user-facing bullets>

Staging: https://feedzero-git-main-githubsudokus-projects.vercel.app
Merge with a merge commit. Merging this puts v<version> live."
```

   Report the promotion PR link and the commit list to the owner. Do not
   merge it and do not arm auto-merge, whatever permissions allow. Wait:
   `gh event listen --resource <promotion-pr-url> --event com.github.pull_request.state.changed.v1`.

10. **Verify production** once the owner has merged it:

```bash
git fetch -q origin
SHA=$(git rev-parse origin/production)
node scripts/ship/verify-deploy.mjs https://my.feedzero.app "$SHA"
gh run watch "$(gh run list --workflow=release-tag.yml -L1 --json databaseId --jq '.[0].databaseId')" --exit-status
curl -sSL https://my.feedzero.app/releases.xml | grep -c "feedzero:release:<version>"
docker run --rm --entrypoint sh ghcr.io/forcingfx/feedzero:v<version> \
  -c 'node -p "require(\"/app/package.json\").version"'
SMOKE_TESTS=1 npx vitest run tests/smoke
```

   The image is built per architecture on native runners, then joined under
   the tags by the publish job. If one architecture's build fails,
   `gh run rerun <run-id> --failed` redoes only that one; nothing is tagged
   until both exist. A smoke failure after promotion: report it at once with
   the failing test; rolling back (Vercel, Deployments, "Promote previous
   deployment") is the owner's call.

11. **Release the landing site.** `feedzero.app` also goes live only from
    its `production` branch, and its homepage reads
    `https://my.feedzero.app/releases.json` at build time, so it always goes
    after step 10.

```bash
git -C ~/builder/feedzero-landing fetch -q origin
git -C ~/builder/feedzero-landing log --oneline origin/production..origin/main
```

    - **Commits listed**: open a promotion PR in landing
      (`gh pr create -R forcingfx/feedzero-landing --base production --head main --title "promote: v<version>"`),
      list the commits in its body, and STOP for the owner to merge it, as
      in step 9.
    - **Nothing listed**: rebuild landing's current production deployment so
      the homepage picks up the new version. This ships no new landing code.

```bash
cd /tmp   # any directory that is not a linked Vercel project
vercel redeploy "$(vercel ls feedzero-landing --prod 2>/dev/null | grep -oE 'https://[^ ]+' | head -1)" \
  --target production
```

    Either way, finish with
    `SMOKE_TESTS=1 npx vitest run tests/smoke/landing-version.test.ts`.

12. **Report and tear down.** State the version live on my.feedzero.app,
    the image tag, the landing result, and anything that failed or was
    retried. Then remove the worktree and the release branch:

```bash
git -C ~/builder/feedzero worktree remove ~/builder/feedzero-wt-release-<version>
git -C ~/builder/feedzero branch -D release/v<version>
git ls-remote --exit-code --heads origin release/v<version> \
  && git push origin --delete release/v<version>
```

## Notes

- **Never change existing `<id>` values** (`feedzero:release:*`,
  `feedzero:changelog`). Changing one makes every subscriber re-import every
  old entry as new.
- **Never `git tag` by hand.** `release-tag.yml` derives the tag from
  `package.json` on `production` and refuses if the notes disagree. Hand-tagging is
  the v0.11.0 shape, whose published image reported 0.9.0 (#211/#212).
- **The feed is served from this repo.** `scripts/release/build-feed.mjs`
  emits `public/releases.xml` during the build; landing rewrites
  `feedzero.app/releases.xml` to it, so the public URL and every entry id are
  unchanged. The feed needs no landing step; only the homepage does (step 11).
- **Landing's homepage** (version string and release-notes accordion) is built
  from `https://my.feedzero.app/releases.json` when landing deploys. It is
  not on the path subscribers read, so a stale page never affects the feed,
  but nothing rebuilds it after a release: v0.15.0 was live for an hour while
  the homepage still said v0.14.0. Step 11 is that rebuild.
- **Why the bump and the promotion are PRs and not CI pushes:** `forcingfx`
  is a *user* account, so neither the `main protection` nor the
  `production protection` ruleset can grant the GitHub Actions app a
  bypass — GitHub only allows Integration bypass actors on org-owned repos.
  Every CI push to either branch is rejected with `GH013`. The predecessor
  `release.yml` pushed directly and could never have succeeded.
- **The promotion PR is the release gate.** Merging to `main` reaches
  staging only. Ship authority in `.claude/settings.local.json` covers
  merges into `main`; it never covers a PR whose base is `production`, in
  this repo or in landing.
- **`computeVersion` turns a breaking change on 0.x into 1.0.0.** That is a
  product statement, not a mechanical one. While the product is pre-1.0, pass
  an explicit `X.Y.Z` instead (v0.14.0 was cut this way).
- **`draftNotes` output is a starting point.** It emits one sentence per
  commit subject, PR numbers included. Rewrite it to the house style at the
  top of `release-notes.mjs`: user-facing changes only, verb-led past tense,
  no em-dashes, sorted into added / changed / fixed / removed. Run `lintNotes`
  on the final entry, not only on the draft.
- **Resume after partial failure**: if `release-notes.mjs` already has an entry
  for `<version>`, skip steps 4–5 and resume at step 7. If that entry is
  already on `main`, resume at step 9. If `production` already has it,
  resume at step 10.
- Bento cards and social posts are out of scope; run those separately.
