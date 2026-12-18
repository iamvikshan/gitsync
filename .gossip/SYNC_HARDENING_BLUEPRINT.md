# gitsync hardening & PR stack blueprint

context: `iamvikshan/gitsync` is winding down in favor of `iamvikshan/dmrzl`. rather than shipping bandaid patches, this stack resolves all open functional bugs (`#96`, `#97`, `#98`, `#95`, `#4`), adds unit test coverage (`#99`), and strips emoji/ANSI logging debt in small, reviewable stacked PRs.

## constraints & engineering rules

- **zero bandaid fixes**: fix root causes cleanly, keep `.github/sync-config.yml` backward-compatible.
- **small stacked PRs**: one focused chunk per PR, stacked cleanly on top of this base branch.
- **verification per PR**: `bun run typecheck`, `bun run lint`, `bun test` (once wired in chunk 4 or incrementally), and `qodo review --async` loop before moving upstack.
- **clean logging**: zero emojis, zero raw ANSI escape codes, mask secrets with `core.setSecret`, demote noisy trace output to `core.debug`.
- **post-merge**: migrate `#95` architectural requirements (decoupled entity/comment sync + hidden metadata markers) to a tracking issue on `iamvikshan/dmrzl`.

---

## stack plan

### PR 0 (this branch): `docs/sync-hardening-blueprint`
- land `.gossip/SYNC_HARDENING_BLUEPRINT.md` as the base of the stack.

---

### PR 1: `fix/core-direction-urls-and-repo-init` (`#96`, `#97`, `#4` + validator/loader fixes)

#### scope & root causes
1. **inverted direction guards (`#96`)**
   - `src/helpers/issueHelper.ts:30,80`: `syncGitHubIssues` checks `config.gitlab.sync?.issues.enabled` instead of `github`, and `syncGitLabIssues` checks `github` instead of `gitlab`.
   - `src/helpers/pullRequestHelper.ts:28,101`: exact same inversion for `syncGitHubPullRequests` and `syncGitLabMergeRequests`.
   - `src/sync/branchSync.ts:575-576`: `syncBranches(source, target)` always reads `source.config.github.sync?.branches.{protected,pattern}` even when `source` is `GitLabClient`.

2. **`projectId` metadata & URL resolution (`#97`)**
   - `src/structures/GitLab.ts:133-155`: cache resolved project metadata (`id`, `pathWithNamespace`, `webUrl`) via `gitlab.Projects.show(...)` so `getRepoInfo()` returns valid URLs/owner/repo when `projectId` is configured (and normalize host URL).
   - `src/structures/GitLab.ts:144,153`: await `this.getProjectId()` in `getProjectDescription` and `updateProjectDescription` instead of assuming `this.projectId!` is populated.
   - `src/helpers/issueHelper.ts:186`: build GitLab comment `sourceUrl` from resolved project URL rather than raw `config.gitlab.owner`/`repo`.
   - `src/sync/issueSync.ts:70`: use `/-/issues/` for GitLab source links (and `/-/merge_requests/` for MRs).
   - `src/helpers/branchHelper.ts:217-219`: resolve `path_with_namespace` `.git` URL with oauth2 auth instead of pointing `git remote` at `/api/v4/projects/:id`.

3. **GitLab project creation without code (`#4`)**
   - `src/helpers/repoHelper.ts:144`: set `initialize_with_readme: false` so a freshly created GitLab project does not generate a README commit timestamped newer than GitHub's `main` (and does not lock the default branch before the first push).
   - `src/helpers/repoHelper.ts:236-244`: stop catching and swallowing the explicit `Namespace mismatch` error in `findGitLabNamespace`.
   - `src/sync/branchSync.ts`: handle empty target repositories cleanly on first run.

4. **validator & loader correctness**
   - `src/handlers/validator/configValidator.ts:67-78,142-155`: only auto-enable `branches.enabled` when `pullRequests.enabled` is true, not when only `issues.enabled` is true.
   - `src/handlers/loader.ts:84,116`: throw immediately after `core.setFailed` on empty/invalid config instead of falling through.

---

### PR 2: `fix/idempotent-sync-metadata-and-comments` (`#98` + comment sync plumbing)

#### scope & root causes
1. **hidden metadata marker & idempotent issue/PR bodies (`#98`)**
   - define a hidden HTML marker format:
     `<!-- gitsync:meta platform=github|gitlab type=issue|pr|comment id=<number> -->`
   - provide parser/stripper helpers that recognize both the new HTML marker and legacy `Synced from GitHub|GitLab` footers so existing repos upgrade cleanly without duplicating footers.
   - `src/sync/issueSync.ts:34`: strip sync metadata/footers before comparing `sourceIssue.body` vs `targetIssue.body`.
   - `src/sync/issueSync.ts:142-149`: never double-append footers on update.

2. **fix broken comment sync plumbing (prerequisite for `#95`)**
   - `src/helpers/issueHelper.ts:197-248` & `src/helpers/pullRequestHelper.ts:172-256`: return the created target issue/PR number from `createIssue` and `createPullRequest`.
   - `src/sync/issueSync.ts:120-165`: pass the **target** issue number (not the source `.number`) to `syncIssueComments`.
   - `src/sync/issueSync.ts:263-301`: add echo-loop guard — skip source comments that carry a gitsync marker (`isCommentSynced`) so `GH -> GL -> GH` never loops.
   - `src/utils/commentUtils.ts:29`: fix missing `await` on `sourceClient.getRepoInfo()`.
   - `src/utils/commentUtils.ts:195-253`: update `isCommentSynced` and `extractOriginalCommentId` to rely on the hidden HTML marker first (works across `quoted`, `inline`, and `minimal` formats even when `includeSourceLink: false`), falling back to legacy regex patterns.
   - `src/helpers/issueHelper.ts:350-369`: unify `updateIssueComment(issueNumber, commentId, body)` signature and remove the `(target as unknown).getProjectId()` hack in `src/sync/issueSync.ts:325`.
   - `src/helpers/pullRequestHelper.ts` & `src/sync/prSync.ts`: add `createPullRequestComment` / `updatePullRequestComment`, filter `!note.system` on GitLab MR notes (`pullRequestHelper.ts:127`), and sync comments on existing/updated/skipped PRs rather than only on brand-new PR creation.

---

### PR 3: `feat/decoupled-bidirectional-comment-sync` (`#95`)

#### scope & design
1. **direction-aware comment options**
   - `src/utils/commentUtils.ts:259-282`: change `getCommentSyncOptions(config, platform, type)` so GitHub and GitLab comment configs are resolved independently instead of `github || gitlab`.

2. **decouple comment sync from entity sync**
   - allow `comments.enabled: true` on a platform even when `issues.enabled: false` or `pullRequests.enabled: false`.
   - `src/index.ts:161-189`:
     - when `entity.enabled` is true, run entity sync (which also syncs comments on `create`, `update`, and `skip` items).
     - when `entity.enabled` is false and `comments.enabled` is true, run a comment-only sync pass that matches existing paired issues/PRs (via sync-meta marker first, title fallback second) and syncs comments without creating, editing, or closing parent entities.
   - `src/sync/issueSync.ts:95-100,168-172` & `src/sync/prSync.ts`: ensure unchanged (`skip`) entities still run comment sync so new comments on idle issues/PRs always propagate.

3. **backward compatibility**
   - existing `.github/sync-config.yml` files continue to validate and run with zero breaking schema changes.

---

### PR 4: `test/unit-tests-and-log-cleanup` (`#99` + emoji/log debt)

#### scope
1. **unit test suite (`#99`)**
   - wire `"test": "bun test"` in `package.json`.
   - add focused unit tests under `tests/`:
     - direction guards (`#96`) for issues, PRs, and branches
     - `projectId` URL resolution & GitLab `/-/issues/` formatting (`#97`)
     - footer/marker idempotency & legacy footer stripping (`#98`)
     - decoupled bidirectional comment sync, target-number routing, echo-loop prevention, and PR comment updates (`#95`)
     - empty GitLab repo creation without README + namespace error propagation (`#4`)

2. **emoji, ANSI & secret hygiene**
   - remove all 177 emojis and raw ANSI escape codes across `src/`.
   - remove stray `console.log` in `src/helpers/branchHelper.ts:322`.
   - mask GitHub/GitLab tokens with `core.setSecret` and demote verbose per-item chatter to `core.debug`.

---

## post-merge follow-up
- open a tracking issue on `iamvikshan/dmrzl` capturing the `#95` decoupled entity/comment sync architecture and hidden metadata marker contract so `dmrzl` supports it natively from day one.
