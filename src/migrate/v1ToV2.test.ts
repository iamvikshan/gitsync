import { describe, expect, mock, test } from 'bun:test'
import {
  isLegacyMirroredComment,
  migrateLegacyComments,
  migrateLegacyIssues,
  migrateLegacyPullRequests,
} from './v1ToV2'
import { CommentFormatter, getCommentSyncOptions } from '../utils/commentUtils'
import {
  formatSyncMeta,
  parseSyncMeta,
  stripSyncFooter,
} from '../utils/syncMetadata'
import { prepareSourceLink, syncIssueComments } from '../sync/issueSync'
import { syncPRComments } from '../sync/prSync'
import { PullRequestHelper } from '../helpers/pullRequestHelper'
import { GitHubClient } from '../structures/GitHub'
import { GitLabClient } from '../structures/GitLab'
import { buildConfig, buildEnabledConfig } from '../testUtils'
import { Comment, Issue, PullRequest } from '../../types'

describe('v1ToV2 auto-migrator', () => {
  test('v1ToV2 auto-migrator upgrades legacy issues, PRs, and comments in place and is a 0-call no-op once migrated', async () => {
    const config = buildEnabledConfig({
      ghIssues: true,
      glIssues: true,
      ghIssueComments: true,
      glIssueComments: true,
      ghPRs: true,
      glPRs: true,
    })
    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const glClient = new GitLabClient(config, {
      owner: 'gl-user',
      repo: 'hello-world',
    })
    ghClient.getRepoInfo = mock(async () => ({
      owner: 'octocat',
      repo: 'hello-world',
      url: 'https://github.com/octocat/hello-world',
    }))

    // 1. Legacy issue footer (renamed on target!) migrates in place to v2 delimited footer + meta
    const updateIssueMock = mock(async () => {})
    glClient.updateIssue = updateIssueMock
    const sourceIssues: Issue[] = [
      {
        number: 12,
        title: 'Renamed issue',
        body: 'Body text',
        labels: ['synced'],
        state: 'open',
      },
    ]
    const targetIssues: Issue[] = [
      {
        number: 44,
        title: 'Old title',
        body: `Body text\n\n---\n\n**Synced from GitHub**\n- **Original Issue**: [Old title](https://github.com/octocat/hello-world/issues/12)\n> **Note**: legacy note`,
        labels: ['synced'],
        state: 'open',
      },
    ]

    const migratedIssues = await migrateLegacyIssues({
      source: ghClient,
      target: glClient,
      sourceIssues,
      targetIssues,
      sourcePlatform: 'github',
      targetPlatform: 'gitlab',
      allowReverseMeta: true,
      formatV2Body: async (_client, cleanBody, originIssue) =>
        `${cleanBody}\n\n${await prepareSourceLink(ghClient, originIssue)}`,
    })
    expect(migratedIssues).toBe(1)
    expect(updateIssueMock).toHaveBeenCalledTimes(1)
    expect(parseSyncMeta(targetIssues[0]!.body)).toEqual({
      platform: 'github',
      type: 'issue',
      id: 12,
    })

    // Second run is a 0-API-call no-op
    const secondRunIssues = await migrateLegacyIssues({
      source: ghClient,
      target: glClient,
      sourceIssues,
      targetIssues,
      sourcePlatform: 'github',
      targetPlatform: 'gitlab',
      allowReverseMeta: true,
      formatV2Body: async (_client, cleanBody, originIssue) =>
        `${cleanBody}\n\n${await prepareSourceLink(ghClient, originIssue)}`,
    })
    expect(secondRunIssues).toBe(0)
    expect(updateIssueMock).toHaveBeenCalledTimes(1)

    // 2. Legacy PR migrates in place by unambiguous (title + sourceBranch + targetBranch)
    const updatePRMock = mock(async () => {})
    glClient.updatePullRequestDescription = updatePRMock
    const sourcePRs: PullRequest[] = [
      {
        id: 1,
        number: 5,
        title: 'Legacy PR',
        description: 'PR body',
        sourceBranch: 'feat',
        targetBranch: 'main',
        labels: [],
        state: 'open',
      },
    ]
    const targetPRs: PullRequest[] = [
      {
        id: 2,
        number: 19,
        title: 'Legacy PR',
        description: 'PR body',
        sourceBranch: 'feat',
        targetBranch: 'main',
        labels: [],
        state: 'open',
      },
    ]
    const migratedPRs = await migrateLegacyPullRequests(
      glClient,
      sourcePRs,
      targetPRs,
      'github',
    )
    expect(migratedPRs).toBe(1)
    expect(updatePRMock).toHaveBeenCalledTimes(1)
    expect(parseSyncMeta(targetPRs[0]!.description)).toEqual({
      platform: 'github',
      type: 'pr',
      id: 5,
    })

    // 3. Legacy comments migrate on BOTH target (dedupe) and source (no echo loop)
    const updateGhComment = mock(async () => {})
    const updateGlComment = mock(async () => {})
    ghClient.issue.updateIssueComment = updateGhComment
    glClient.issues.updateIssueComment = updateGlComment

    const sourceComments = [
      {
        id: 101,
        body: '**Comment by @bob on GitLab** ([original](https://gitlab.com/gl-user/hello-world/-/issues/44#note_202))\n\n> mirrored from gl',
        author: 'bot',
        createdAt: '2026-01-01T00:00:00Z',
      },
    ]
    const targetComments = [
      {
        id: 303,
        body: '**Comment by @alice on GitHub** ([original](https://github.com/octocat/hello-world/issues/12#issuecomment_100))\n\n> mirrored from gh'.replace(
          'issuecomment_100',
          'issuecomment-100',
        ),
        author: 'bot',
        createdAt: '2026-01-01T00:00:00Z',
      },
    ]

    const migratedComments = await migrateLegacyComments({
      source: ghClient,
      target: glClient,
      entityType: 'issue',
      sourceEntityNumber: 12,
      targetEntityNumber: 44,
      sourceComments,
      targetComments,
      sourcePlatform: 'github',
      targetPlatform: 'gitlab',
    })
    expect(migratedComments.migratedCount).toBe(2)
    expect(updateGlComment).toHaveBeenCalledTimes(1)
    expect(updateGhComment).toHaveBeenCalledTimes(1)
    expect(CommentFormatter.isCommentSynced(sourceComments[0]!.body)).toBe(true)
    expect(parseSyncMeta(sourceComments[0]!.body)).toEqual({
      platform: 'gitlab',
      type: 'comment',
      id: 202,
    })
    expect(parseSyncMeta(targetComments[0]!.body)).toEqual({
      platform: 'github',
      type: 'comment',
      id: 100,
    })
  })

  test('v1ToV2 hardening: stacked footers, merged MR description-only update, 1-to-1 PR bijection, link-free comments, and failure duplicate guard', async () => {
    const config = buildEnabledConfig({
      ghIssues: true,
      glIssues: true,
      ghIssueComments: true,
      glIssueComments: true,
      ghPRs: true,
      glPRs: true,
      includeSourceLink: false,
    })
    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const glClient = new GitLabClient(config, {
      owner: 'gl-user',
      repo: 'hello-world',
    })
    ghClient.getRepoInfo = mock(async () => ({
      owner: 'octocat',
      repo: 'hello-world',
      url: 'https://github.com/octocat/hello-world',
    }))

    // 1. Stacked / ping-pong v1 footers with user note in between -> all stripped, note preserved
    let savedIssueBody = ''
    glClient.updateIssue = mock(async (_n: number, issue: Issue) => {
      savedIssueBody = issue.body
    })
    const stackedTarget: Issue[] = [
      {
        number: 50,
        title: 'Stacked',
        body: `Top text

---

**Synced from GitLab**
- **Original Issue**: [Stacked](https://gitlab.com/gl-user/hello-world/-/issues/50)

Middle user note

---

**Synced from GitHub**
- **Original Issue**: [Stacked](https://github.com/octocat/hello-world/issues/15)
> **Note**: old note`,
        labels: ['synced'],
        state: 'open',
      },
    ]
    const migratedStacked = await migrateLegacyIssues({
      source: ghClient,
      target: glClient,
      sourceIssues: [
        {
          number: 15,
          title: 'Stacked',
          body: 'Top text',
          labels: [],
          state: 'open',
        },
      ],
      targetIssues: stackedTarget,
      sourcePlatform: 'github',
      targetPlatform: 'gitlab',
      allowReverseMeta: false,
      formatV2Body: async (_client, cleanBody, originIssue) =>
        `${cleanBody}\n\n${await prepareSourceLink(ghClient, originIssue)}`,
    })
    expect(migratedStacked).toBe(1)
    expect(stripSyncFooter(savedIssueBody)).toBe('Top text\n\nMiddle user note')
    expect(savedIssueBody.match(/Synced from/g)?.length).toBe(1)

    // 2. Merged GitLab MR persists description via updatePullRequestDescription without stateEvent
    const editCalls: Array<Record<string, unknown>> = []
    const mockGitlab = {
      MergeRequests: {
        edit: mock(
          async (
            _pid: number,
            _iid: number,
            payload: Record<string, unknown>,
          ) => {
            editCalls.push(payload)
          },
        ),
      },
    }
    const glHelper = new PullRequestHelper(
      mockGitlab as never,
      'gitlab',
      { owner: 'gl-user', repo: 'hello-world' },
      config,
      async () => 42,
    )
    await glHelper.updatePullRequestDescription(
      77,
      'body\n\n<!-- gitsync:meta platform=github type=pr id=7 -->',
    )
    expect(editCalls).toEqual([
      {
        description:
          'body\n\n<!-- gitsync:meta platform=github type=pr id=7 -->',
      },
    ])

    // 3. Strict 1-to-1 PR bijection + already-referenced source exclusion
    const prDescUpdates: number[] = []
    glClient.updatePullRequestDescription = mock(async (num: number) => {
      prDescUpdates.push(num)
    })
    const ambigSources: PullRequest[] = [
      {
        id: 1,
        number: 1,
        title: 'Dup',
        description: '',
        sourceBranch: 'a',
        targetBranch: 'main',
        labels: [],
        state: 'open',
      },
      {
        id: 2,
        number: 2,
        title: 'AlreadyPaired',
        description: '',
        sourceBranch: 'b',
        targetBranch: 'main',
        labels: [],
        state: 'open',
      },
    ]
    const ambigTargets: PullRequest[] = [
      {
        id: 10,
        number: 10,
        title: 'Dup',
        description: '',
        sourceBranch: 'a',
        targetBranch: 'main',
        labels: [],
        state: 'closed',
      },
      {
        id: 11,
        number: 11,
        title: 'Dup',
        description: '',
        sourceBranch: 'a',
        targetBranch: 'main',
        labels: [],
        state: 'open',
      },
      {
        id: 12,
        number: 12,
        title: 'AlreadyPaired',
        description: formatSyncMeta({ platform: 'github', type: 'pr', id: 2 }),
        sourceBranch: 'b',
        targetBranch: 'main',
        labels: [],
        state: 'merged',
      },
      {
        id: 13,
        number: 13,
        title: 'AlreadyPaired',
        description: '',
        sourceBranch: 'b',
        targetBranch: 'main',
        labels: [],
        state: 'open',
      },
    ]
    const ambigMigrated = await migrateLegacyPullRequests(
      glClient,
      ambigSources,
      ambigTargets,
      'github',
    )
    expect(ambigMigrated).toBe(0)
    expect(prDescUpdates).toEqual([])

    // 4. Link-free legacy comments (1-to-1 match stamped, ambiguous +1 skipped, legacy source never echoed)
    const commentOptions = getCommentSyncOptions(config, 'issues', 'github')
    const ghOriginComments = [
      {
        id: 10,
        body: 'Unique feedback for @dev #1',
        author: 'alice',
        createdAt: '2026-01-01T00:00:00Z',
      },
      { id: 11, body: '+1', author: 'bob', createdAt: '2026-01-01T00:00:00Z' },
      { id: 12, body: '+1', author: 'bob', createdAt: '2026-01-01T00:00:00Z' },
      {
        id: 13,
        body: '**Comment by @carol on GitLab**\n\n> unpaired legacy copy',
        author: 'bot',
        createdAt: '2026-01-01T00:00:00Z',
      },
    ]
    const glTargetComments = [
      {
        id: 200,
        body: '**Comment by @alice on GitHub**\n\n> Unique feedback for \\@dev \\#1\n---\n*Synced from GitHub on 2026-01-01*',
        author: 'bot',
        createdAt: '2026-01-02T00:00:00Z',
      },
      {
        id: 201,
        body: '**Comment by @bob on GitHub**\n\n> +1\n---\n*Synced from GitHub on 2026-01-01*',
        author: 'bot',
        createdAt: '2026-01-02T00:00:00Z',
      },
    ]
    const updatedTargetIds: number[] = []
    glClient.issues.updateIssueComment = mock(
      async (_n: number, cid: number) => {
        updatedTargetIds.push(cid)
      },
    )
    const migratedLinkFree = await migrateLegacyComments({
      source: ghClient,
      target: glClient,
      entityType: 'issue',
      sourceEntityNumber: 1,
      targetEntityNumber: 2,
      sourceComments: ghOriginComments,
      targetComments: glTargetComments,
      sourcePlatform: 'github',
      targetPlatform: 'gitlab',
      commentSyncOptions: commentOptions,
    })
    expect(migratedLinkFree.migratedCount).toBe(1)
    expect(updatedTargetIds).toEqual([200])
    expect(parseSyncMeta(glTargetComments[0]!.body)?.id).toBe(10)
    expect(parseSyncMeta(glTargetComments[1]!.body)).toBeNull()
    expect(isLegacyMirroredComment(ghOriginComments[3]!.body, 'gitlab')).toBe(
      true,
    )
    // Native user comment citing a sync-date line in prose must NOT be classified as a legacy mirror
    expect(
      isLegacyMirroredComment(
        'In the old docs we wrote:\n\n*Synced from GitLab on 2024-01-01*\n\nPlease check if that still applies.',
        'gitlab',
      ),
    ).toBe(false)

    // 5. Transient write failure still stamps in memory so current run does not create a duplicate
    glClient.updatePullRequestDescription = mock(async () => {
      throw new Error('503 Service Unavailable')
    })
    const failSourcePRs: PullRequest[] = [
      {
        id: 3,
        number: 33,
        title: 'Transient',
        description: '',
        sourceBranch: 'feat-t',
        targetBranch: 'main',
        labels: [],
        state: 'open',
      },
    ]
    const failTargetPRs: PullRequest[] = [
      {
        id: 30,
        number: 300,
        title: 'Transient',
        description: '',
        sourceBranch: 'feat-t',
        targetBranch: 'main',
        labels: [],
        state: 'open',
      },
    ]
    const failMigrated = await migrateLegacyPullRequests(
      glClient,
      failSourcePRs,
      failTargetPRs,
      'github',
    )
    expect(failMigrated).toBe(0)
    expect(parseSyncMeta(failTargetPRs[0]!.description)).toEqual({
      platform: 'github',
      type: 'pr',
      id: 33,
    })
  })

  test('migrateLegacyComments matches unescaped link-free v1 GitLab inline and minimal comments with leading slashes', async () => {
    const config = buildConfig()
    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const glClient = new GitLabClient(config, {
      owner: 'gl-user',
      repo: 'hello-world',
    })

    const stampedBodies: Array<{ id: number; body: string }> = []
    glClient.issues.updateIssueComment = mock(
      async (_issueNumber: number, commentId: number, body: string) => {
        stampedBodies.push({ id: commentId, body })
      },
    )

    // Inline format: line 2 starts with /example
    const inlineMigrated = await migrateLegacyComments({
      source: ghClient,
      target: glClient,
      entityType: 'issue',
      sourceEntityNumber: 5,
      targetEntityNumber: 15,
      sourceComments: [
        { id: 301, author: 'alice', body: 'Details\n/example value' },
      ],
      targetComments: [
        {
          id: 801,
          author: 'bot',
          body: '**@alice** (GitHub): Details\n/example value',
        },
      ],
      sourcePlatform: 'github',
      targetPlatform: 'gitlab',
      commentSyncOptions: {
        enabled: true,
        attribution: {
          includeAuthor: true,
          includeTimestamp: false,
          includeSourceLink: false,
          format: 'inline',
        },
        handleUpdates: true,
        preserveFormatting: false,
        syncReplies: true,
      },
    })
    expect(inlineMigrated.migratedCount).toBe(1)
    expect(stampedBodies[0]?.id).toBe(801)
    expect(stampedBodies[0]?.body).toContain('Details\n\\/example value')
    expect(stampedBodies[0]?.body).toContain(
      formatSyncMeta({ platform: 'github', type: 'comment', id: 301 }),
    )

    // Minimal format: neutralizeQuickActions=false preserves legacy unescaped line 1 while default true escapes it
    const minimalOpts = {
      enabled: true,
      attribution: {
        includeAuthor: true,
        includeTimestamp: false,
        includeSourceLink: false,
        format: 'minimal' as const,
      },
      handleUpdates: true,
      preserveFormatting: false,
      syncReplies: true,
    }
    const legacyMinimal = CommentFormatter.formatSyncedComment(
      { author: 'alice', body: '/example value' },
      ghClient,
      5,
      minimalOpts,
      false,
    )
    expect(legacyMinimal).toBe('/example value\n\n— @alice')
    const safeMinimal = CommentFormatter.formatSyncedComment(
      { author: 'alice', body: '/example value' },
      ghClient,
      5,
      minimalOpts,
    )
    expect(safeMinimal).toBe('\\/example value\n\n— @alice')
  })

  test('link-free minimal comment migration prevents reverse echo loops for attributed minimal while failing closed on authorless LGTM and slash collisions', async () => {
    const config = buildConfig({
      ghIssues: true,
      ghIssueComments: false, // disabled forward direction still supplies attribution format for reverse migration
      glIssues: false,
      glIssueComments: true,
      ghPRs: true,
      ghPRComments: false,
      glPRs: false,
      glPRComments: true,
    })
    config.github.sync!.issues.comments!.attribution = {
      includeAuthor: true,
      includeTimestamp: false,
      includeSourceLink: false,
      format: 'minimal',
    }
    config.gitlab.sync!.issues.comments!.attribution = {
      includeAuthor: true,
      includeTimestamp: false,
      includeSourceLink: false,
      format: 'minimal',
    }
    config.github.sync!.pullRequests.comments!.attribution = {
      includeAuthor: true,
      includeTimestamp: false,
      includeSourceLink: false,
      format: 'minimal',
    }
    config.gitlab.sync!.pullRequests.comments!.attribution = {
      includeAuthor: true,
      includeTimestamp: false,
      includeSourceLink: false,
      format: 'minimal',
    }

    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const glClient = new GitLabClient(config, {
      owner: 'gl-user',
      repo: 'hello-world',
    })

    // 1. Reverse sync (GL -> GH) on issues: legacy minimal copy on GL gets stamped and does NOT echo back to GH
    const glIssueUpdates: Array<{ id: number; body: string }> = []
    const ghIssueCreates: string[] = []
    glClient.issues.updateIssueComment = mock(
      async (_issueId: number, commentId: number, body: string) => {
        glIssueUpdates.push({ id: commentId, body })
      },
    ) as never
    ghClient.issue.fetchIssueCommentsStrict = mock(async () => [
      {
        id: 101,
        author: 'alice',
        body: 'Original from GitHub (see issuecomment-999)',
      },
    ]) as never
    ghClient.issue.createIssueComment = mock(
      async (_issueId: number, body: string) => {
        ghIssueCreates.push(body)
      },
    ) as never

    await syncIssueComments(
      glClient,
      ghClient,
      {
        number: 5,
        title: 'Minimal Issue',
        body: formatSyncMeta({ platform: 'github', type: 'issue', id: 10 }),
        labels: [],
        state: 'open',
        comments: [
          {
            id: 201,
            author: 'bot',
            body: 'Original from GitHub (see issuecomment-999)\n\n— @alice',
          },
          { id: 202, author: 'bob', body: 'Native GitLab reply' },
        ],
      },
      10,
    )
    expect(glIssueUpdates).toHaveLength(1)
    expect(glIssueUpdates[0]?.id).toBe(201)
    expect(glIssueUpdates[0]?.body).toContain(
      formatSyncMeta({ platform: 'github', type: 'comment', id: 101 }),
    )
    expect(ghIssueCreates).toHaveLength(1)
    expect(ghIssueCreates[0]).toContain('Native GitLab reply')
    expect(ghIssueCreates[0]).not.toContain('Original from GitHub')

    // 2. Same migration-to-reverse-sync flow on PRs
    const glPRUpdates: Array<{ id: number; body: string }> = []
    const ghPRCreates: string[] = []
    glClient.mergeRequest.updatePullRequestComment = mock(
      async (_prId: number, commentId: number, body: string) => {
        glPRUpdates.push({ id: commentId, body })
      },
    ) as never
    ghClient.pullRequest.fetchPullRequestCommentsStrict = mock(async () => [
      { id: 301, author: 'alice', body: 'Original PR comment' },
    ]) as never
    ghClient.pullRequest.createPullRequestComment = mock(
      async (_prId: number, body: string) => {
        ghPRCreates.push(body)
      },
    ) as never

    await syncPRComments(
      glClient,
      ghClient,
      {
        number: 6,
        title: 'Minimal PR',
        description: formatSyncMeta({ platform: 'github', type: 'pr', id: 11 }),
        sourceBranch: 'feat',
        targetBranch: 'main',
        labels: [],
        state: 'open',
        comments: [
          { id: 401, author: 'bot', body: 'Original PR comment\n\n— @alice' },
          { id: 402, author: 'bob', body: 'Native GitLab MR reply' },
        ],
      },
      11,
    )
    expect(glPRUpdates).toHaveLength(1)
    expect(glPRUpdates[0]?.id).toBe(401)
    expect(ghPRCreates).toHaveLength(1)
    expect(ghPRCreates[0]).toContain('Native GitLab MR reply')

    // 3. Authorless minimal (`includeAuthor: false`): identical raw "LGTM" is NOT stamped
    const authorlessUpdates = mock(async () => {})
    glClient.issues.updateIssueComment = authorlessUpdates as never
    const authorlessMigrated = await migrateLegacyComments({
      source: ghClient,
      target: glClient,
      entityType: 'issue',
      sourceEntityNumber: 1,
      targetEntityNumber: 2,
      sourceComments: [{ id: 1, author: 'alice', body: 'LGTM' }],
      targetComments: [{ id: 2, author: 'bob', body: 'LGTM' }],
      sourcePlatform: 'github',
      targetPlatform: 'gitlab',
      commentSyncOptions: {
        enabled: true,
        attribution: {
          includeAuthor: false,
          includeTimestamp: false,
          includeSourceLink: false,
          format: 'minimal',
        },
        handleUpdates: true,
        preserveFormatting: false,
        syncReplies: true,
      },
    })
    expect(authorlessMigrated.migratedCount).toBe(0)
    expect(authorlessUpdates).not.toHaveBeenCalled()

    // 4. Bipartite collision checks: /close vs \/close (even if one is claimed) and raw+escaped target notes in either order both fail closed
    const inlineOpts = {
      enabled: true,
      attribution: {
        includeAuthor: true,
        includeTimestamp: false,
        includeSourceLink: false,
        format: 'inline' as const,
      },
      handleUpdates: true,
      preserveFormatting: false,
      syncReplies: true,
    }
    const collisionUpdates = mock(async () => {})
    glClient.issues.updateIssueComment = collisionUpdates as never

    const slashCollision = await migrateLegacyComments({
      source: ghClient,
      target: glClient,
      entityType: 'issue',
      sourceEntityNumber: 1,
      targetEntityNumber: 2,
      sourceComments: [
        { id: 10, author: 'alice', body: 'Details\n/close' },
        { id: 11, author: 'alice', body: 'Details\n\\/close' },
      ],
      targetComments: [
        {
          id: 20,
          author: 'bot',
          body: `**@alice** (GitHub): Details\n\\/close\n${formatSyncMeta({ platform: 'github', type: 'comment', id: 11 })}`,
        },
        {
          id: 21,
          author: 'bot',
          body: '**@alice** (GitHub): Details\n\\/close',
        },
      ],
      sourcePlatform: 'github',
      targetPlatform: 'gitlab',
      commentSyncOptions: inlineOpts,
    })
    expect(slashCollision.migratedCount).toBe(0)
    expect(collisionUpdates).not.toHaveBeenCalled()

    for (const order of [
      [
        { id: 30, author: 'bot', body: '**@alice** (GitHub): Details\n/close' },
        {
          id: 31,
          author: 'bot',
          body: '**@alice** (GitHub): Details\n\\/close',
        },
      ],
      [
        {
          id: 31,
          author: 'bot',
          body: '**@alice** (GitHub): Details\n\\/close',
        },
        { id: 30, author: 'bot', body: '**@alice** (GitHub): Details\n/close' },
      ],
    ]) {
      const orderUpdates = mock(async () => {})
      glClient.issues.updateIssueComment = orderUpdates as never
      const migratedCount = await migrateLegacyComments({
        source: ghClient,
        target: glClient,
        entityType: 'issue',
        sourceEntityNumber: 1,
        targetEntityNumber: 2,
        sourceComments: [{ id: 10, author: 'alice', body: 'Details\n/close' }],
        targetComments: order,
        sourcePlatform: 'github',
        targetPlatform: 'gitlab',
        commentSyncOptions: inlineOpts,
      })
      expect(migratedCount.migratedCount).toBe(0)
      expect(orderUpdates).not.toHaveBeenCalled()
    }
  })

  test('migrateLegacyComments joint conflict graph quarantines connected components across directions, URL/marker collisions, prose IDs, failed stamps, and missing IDs', async () => {
    const config = buildConfig({
      ghIssues: true,
      ghIssueComments: true,
      glIssues: true,
      glIssueComments: true,
      ghPRs: true,
      ghPRComments: true,
      glPRs: true,
      glPRComments: true,
    })
    const minimalOpts = {
      enabled: true,
      attribution: {
        includeAuthor: true,
        includeTimestamp: false,
        includeSourceLink: false,
        format: 'minimal' as const,
      },
      handleUpdates: true,
      preserveFormatting: false,
      syncReplies: true,
    }
    config.github.sync.issues.comments = { ...minimalOpts }
    config.gitlab.sync.issues.comments = { ...minimalOpts }
    config.github.sync.pullRequests.comments = { ...minimalOpts }
    config.gitlab.sync.pullRequests.comments = { ...minimalOpts }

    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const glClient = new GitLabClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
      projectId: 77,
    })

    // 1. Combined raw + escaped slash collision on both issues and PRs: neither stamped nor echoed in either direction
    const ghCombined: Comment[] = [
      { id: 10, author: 'alice', body: 'Details\n/close' },
      { id: 11, author: 'alice', body: 'Details\n\\/close' },
    ]
    const glCombined: Comment[] = [
      { id: 20, author: 'bot', body: 'Details\n/close\n\n— @alice' },
      { id: 21, author: 'bot', body: 'Details\n\\/close\n\n— @alice' },
    ]
    const ghUpdates1 = mock(async () => {})
    const glUpdates1 = mock(async () => {})
    const ghCreates1 = mock(async () => {})
    const glCreates1 = mock(async () => {})
    ghClient.issue.updateIssueComment = ghUpdates1 as never
    glClient.issues.updateIssueComment = glUpdates1 as never
    ghClient.issue.createIssueComment = ghCreates1 as never
    glClient.issues.createIssueComment = glCreates1 as never
    ghClient.issue.fetchIssueCommentsStrict = mock(
      async () => ghCombined,
    ) as never
    glClient.issues.fetchIssueCommentsStrict = mock(
      async () => glCombined,
    ) as never

    await syncIssueComments(
      ghClient,
      glClient,
      {
        number: 1,
        title: 'Slash collision',
        body: '',
        state: 'open',
        comments: ghCombined,
      } as Issue,
      2,
    )
    await syncIssueComments(
      glClient,
      ghClient,
      {
        number: 2,
        title: 'Slash collision',
        body: '',
        state: 'open',
        comments: glCombined,
      } as Issue,
      1,
    )
    expect(ghUpdates1).not.toHaveBeenCalled()
    expect(glUpdates1).not.toHaveBeenCalled()
    expect(ghCreates1).not.toHaveBeenCalled()
    expect(glCreates1).not.toHaveBeenCalled()

    // Same combined collision on PRs in both directions
    const ghPRUpdates = mock(async () => {})
    const glPRUpdates = mock(async () => {})
    const ghPRCreates = mock(async () => {})
    const glPRCreates = mock(async () => {})
    ghClient.pullRequest.updatePullRequestComment = ghPRUpdates as never
    glClient.mergeRequest.updatePullRequestComment = glPRUpdates as never
    ghClient.pullRequest.createPullRequestComment = ghPRCreates as never
    glClient.mergeRequest.createPullRequestComment = glPRCreates as never
    ghClient.pullRequest.fetchPullRequestCommentsStrict = mock(
      async () => ghCombined,
    ) as never
    glClient.mergeRequest.fetchPullRequestCommentsStrict = mock(
      async () => glCombined,
    ) as never

    await syncPRComments(
      ghClient,
      glClient,
      {
        number: 1,
        title: 'Slash PR',
        description: '',
        state: 'open',
        sourceBranch: 'feat',
        targetBranch: 'main',
        comments: ghCombined,
      } as PullRequest,
      2,
    )
    await syncPRComments(
      glClient,
      ghClient,
      {
        number: 2,
        title: 'Slash PR',
        description: '',
        state: 'open',
        sourceBranch: 'feat',
        targetBranch: 'main',
        comments: glCombined,
      } as PullRequest,
      1,
    )
    expect(ghPRUpdates).not.toHaveBeenCalled()
    expect(glPRUpdates).not.toHaveBeenCalled()
    expect(ghPRCreates).not.toHaveBeenCalled()
    expect(glPRCreates).not.toHaveBeenCalled()

    // 2. Cross-direction role conflict: GitLab #20 is mirror of GitHub #10 AND origin of GitHub #30
    const crossGh: Comment[] = [
      { id: 10, author: 'alice', body: 'Hi' },
      { id: 30, author: 'carol', body: 'Hi\n\n— @alice\n\n— @bob' },
    ]
    const crossGl: Comment[] = [
      { id: 20, author: 'bob', body: 'Hi\n\n— @alice' },
    ]
    const crossRes = await migrateLegacyComments({
      source: ghClient,
      target: glClient,
      entityType: 'issue',
      sourceEntityNumber: 1,
      targetEntityNumber: 2,
      sourceComments: crossGh,
      targetComments: crossGl,
      sourcePlatform: 'github',
      targetPlatform: 'gitlab',
      commentSyncOptions: minimalOpts,
      reverseCommentSyncOptions: minimalOpts,
    })
    expect(crossRes.migratedCount).toBe(0)
    expect(crossRes.quarantinedSourceIds).toEqual(new Set([10, 30]))
    expect(crossRes.quarantinedTargetIds).toEqual(new Set([20]))

    // 3. Duplicate URL claims and existing-marker + URL claim collision both fail closed & quarantine both endpoints
    const dupUrlRes = await migrateLegacyComments({
      source: ghClient,
      target: glClient,
      entityType: 'issue',
      sourceEntityNumber: 1,
      targetEntityNumber: 2,
      sourceComments: [{ id: 10, author: 'alice', body: 'Hello' }],
      targetComments: [
        {
          id: 20,
          author: 'bot',
          body: '**@alice** (GitHub): Hello [source](https://github.com/octocat/hello-world/issues/1#issuecomment-10)',
        },
        {
          id: 21,
          author: 'bot',
          body: '**@alice** (GitHub): Hello [source](https://github.com/octocat/hello-world/issues/1#issuecomment-10)',
        },
      ],
      sourcePlatform: 'github',
      targetPlatform: 'gitlab',
    })
    expect(dupUrlRes.migratedCount).toBe(0)
    expect(dupUrlRes.quarantinedSourceIds).toEqual(new Set([10]))
    expect(dupUrlRes.quarantinedTargetIds).toEqual(new Set([20, 21]))

    const markerPlusUrlRes = await migrateLegacyComments({
      source: ghClient,
      target: glClient,
      entityType: 'issue',
      sourceEntityNumber: 1,
      targetEntityNumber: 2,
      sourceComments: [{ id: 10, author: 'alice', body: 'Hello' }],
      targetComments: [
        {
          id: 20,
          author: 'bot',
          body: `**@alice** (GitHub): Hello\n${formatSyncMeta({ platform: 'github', type: 'comment', id: 10 })}`,
        },
        {
          id: 21,
          author: 'bot',
          body: '**@alice** (GitHub): Hello [source](https://github.com/octocat/hello-world/issues/1#issuecomment-10)',
        },
      ],
      sourcePlatform: 'github',
      targetPlatform: 'gitlab',
    })
    expect(markerPlusUrlRes.migratedCount).toBe(0)
    expect(markerPlusUrlRes.quarantinedSourceIds).toEqual(new Set([10]))
    expect(markerPlusUrlRes.quarantinedTargetIds).toEqual(new Set([20, 21]))

    // 4. Bare prose mentioning issuecomment-10 is NOT treated as a URL claim
    const proseUpdates = mock(async () => {})
    glClient.issues.updateIssueComment = proseUpdates as never
    const proseRes = await migrateLegacyComments({
      source: ghClient,
      target: glClient,
      entityType: 'issue',
      sourceEntityNumber: 1,
      targetEntityNumber: 2,
      sourceComments: [
        { id: 10, author: 'alice', body: 'See issuecomment-10 in logs' },
      ],
      targetComments: [
        {
          id: 20,
          author: 'bot',
          body: '**@alice** (GitHub): See issuecomment-10 in logs',
        },
      ],
      sourcePlatform: 'github',
      targetPlatform: 'gitlab',
    })
    expect(proseRes.migratedCount).toBe(0)
    expect(proseUpdates).not.toHaveBeenCalled()

    // 5. Failed stamp leaves in-memory comment.body truthful and quarantines both endpoints so writer does not duplicate
    const failGh: Comment[] = [
      { id: 40, author: 'alice', body: 'Persist fail test' },
    ]
    const failGl: Comment[] = [
      {
        id: 50,
        author: 'bot',
        body: 'Persist fail test\n\n— @alice',
      },
    ]
    const failCreates = mock(async () => {})
    glClient.issues.updateIssueComment = mock(async () => {
      throw new Error('500 Internal Server Error')
    }) as never
    glClient.issues.createIssueComment = failCreates as never
    glClient.issues.fetchIssueCommentsStrict = mock(async () => failGl) as never

    await syncIssueComments(
      ghClient,
      glClient,
      {
        number: 1,
        title: 'Fail stamp',
        body: '',
        state: 'open',
        comments: failGh,
      } as Issue,
      2,
    )
    expect(failGl[0]!.body).toBe('Persist fail test\n\n— @alice')
    expect(failCreates).not.toHaveBeenCalled()

    // 6. Conflicted comment missing a numeric ID sets skipSync=true and skips entity comment sync
    const missingIdRes = await migrateLegacyComments({
      source: ghClient,
      target: glClient,
      entityType: 'issue',
      sourceEntityNumber: 1,
      targetEntityNumber: 2,
      sourceComments: [{ id: 10, author: 'alice', body: 'Dup' }],
      targetComments: [
        { author: 'bot', body: 'Dup\n\n— @alice' },
        { id: 21, author: 'bot', body: 'Dup\n\n— @alice' },
      ],
      sourcePlatform: 'github',
      targetPlatform: 'gitlab',
      commentSyncOptions: minimalOpts,
    })
    expect(missingIdRes.skipSync).toBe(true)
    expect(missingIdRes.migratedCount).toBe(0)
  })
})
