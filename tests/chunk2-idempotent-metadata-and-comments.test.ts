import { describe, expect, test, mock } from 'bun:test'
import { mapWithConcurrency } from '../src/utils/concurrency'
import {
  closeUnclosedCodeFence,
  formatSyncMeta,
  normalizeSyncedBody,
  parseSyncMeta,
  stripSyncFooter,
  wrapSyncFooter,
} from '../src/utils/syncMetadata'
import {
  isLegacyMirroredComment,
  migrateLegacyComments,
  migrateLegacyIssues,
  migrateLegacyPullRequests,
} from '../src/migrate/v1ToV2'
import {
  CommentFormatter,
  getCommentSyncOptions,
} from '../src/utils/commentUtils'
import {
  compareIssues,
  prepareSourceLink,
  syncIssues,
} from '../src/sync/issueSync'
import { syncPullRequests } from '../src/sync/prSync'
import { IssueHelper } from '../src/helpers/issueHelper'
import { PullRequestHelper } from '../src/helpers/pullRequestHelper'
import { GitHubClient } from '../src/structures/GitHub'
import { GitLabClient } from '../src/structures/GitLab'
import { getDefaultConfig } from '../src/utils/defaults'
import { Config, Issue, PullRequest } from '../types'

function buildConfig(overrides?: {
  ghIssues?: boolean
  glIssues?: boolean
  ghIssueComments?: boolean
  glIssueComments?: boolean
  ghPRs?: boolean
  glPRs?: boolean
  ghPRComments?: boolean
  glPRComments?: boolean
  format?: 'quoted' | 'inline' | 'minimal'
  includeSourceLink?: boolean
}): Config {
  const base = getDefaultConfig()
  base.github.enabled = true
  base.github.token = 'gh-test-token'
  base.github.owner = 'octocat'
  base.github.repo = 'hello-world'

  base.gitlab.enabled = true
  base.gitlab.token = 'gl-test-token'
  base.gitlab.host = 'https://gitlab.com'
  base.gitlab.owner = 'gl-user'
  base.gitlab.repo = 'hello-world'

  if (base.github.sync) {
    base.github.sync.issues.enabled = overrides?.ghIssues ?? true
    if (base.github.sync.issues.comments) {
      base.github.sync.issues.comments.enabled =
        overrides?.ghIssueComments ?? true
      if (base.github.sync.issues.comments.attribution) {
        base.github.sync.issues.comments.attribution.format =
          overrides?.format ?? 'quoted'
        base.github.sync.issues.comments.attribution.includeSourceLink =
          overrides?.includeSourceLink ?? true
      }
    }
    base.github.sync.pullRequests.enabled = overrides?.ghPRs ?? true
    if (base.github.sync.pullRequests.comments) {
      base.github.sync.pullRequests.comments.enabled =
        overrides?.ghPRComments ?? true
    }
  }

  if (base.gitlab.sync) {
    base.gitlab.sync.issues.enabled = overrides?.glIssues ?? true
    if (base.gitlab.sync.issues.comments) {
      base.gitlab.sync.issues.comments.enabled =
        overrides?.glIssueComments ?? true
    }
    base.gitlab.sync.pullRequests.enabled = overrides?.glPRs ?? true
    if (base.gitlab.sync.pullRequests.comments) {
      base.gitlab.sync.pullRequests.comments.enabled =
        overrides?.glPRComments ?? true
    }
  }

  return base
}

describe('#98 syncMetadata and idempotent footer stripping', () => {
  test('formats and parses hidden HTML metadata markers', () => {
    const marker = formatSyncMeta({ platform: 'github', type: 'issue', id: 42 })
    expect(marker).toBe(
      '<!-- gitsync:meta platform=github type=issue id=42 -->',
    )
    expect(parseSyncMeta(`body text\n\n${marker}`)).toEqual({
      platform: 'github',
      type: 'issue',
      id: 42,
    })
  })

  test('strips v2 delimited footers cleanly while ignoring mid-body examples', () => {
    const bodyWithV2Footer = `Original description here.

${wrapSyncFooter(`---

**Synced from GitHub**
- **Original Issue**: [Bug](https://github.com/o/r/issues/1)
<!-- gitsync:meta platform=github type=issue id=1 -->`)}`

    expect(stripSyncFooter(bodyWithV2Footer)).toBe('Original description here.')
  })

  test('preserves user edits appended below a v2 footer and detects them as a diff', () => {
    const footer = wrapSyncFooter(`---

**Synced from GitHub**
- **Original Issue**: [Fix bug](https://github.com/o/r/issues/7)
- **Repository**: [o/r](https://github.com/o/r)
- **Platform**: GitHub

> **Note**: For the complete discussion history and comments, please refer to the original issue above.
<!-- gitsync:meta platform=github type=issue id=7 -->`)
    const targetWithAppendedEdit = `Original description.

${footer}

User follow-up note appended below footer.`

    expect(stripSyncFooter(targetWithAppendedEdit)).toContain(
      'User follow-up note appended below footer.',
    )

    const result = compareIssues(
      [
        {
          number: 7,
          title: 'Fix bug',
          body: 'Original description.',
          labels: ['synced'],
          state: 'open',
        },
      ],
      [
        {
          number: 99,
          title: 'Fix bug',
          body: targetWithAppendedEdit,
          labels: ['synced'],
          state: 'open',
        },
      ],
      'github',
      'gitlab',
    )
    expect(result[0]?.action).toBe('update')
  })

  test('preserves user-authored sections sharing the heading without generated artifacts', () => {
    const userDoc = `Intro paragraph.

---

**Synced from GitHub**
This is a user-authored section explaining our mirror workflow.`

    expect(stripSyncFooter(userDoc)).toBe(userDoc)
  })

  test('round-trips prepareSourceLink output cleanly through stripSyncFooter', async () => {
    const config = buildConfig()
    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    ghClient.getRepoInfo = mock(async () => ({
      owner: 'octocat',
      repo: 'hello-world',
      description: '',
      url: 'https://github.com/octocat/hello-world',
    }))

    const rawBody = 'Line 1\n\nLine 2'
    const link = await prepareSourceLink(ghClient, {
      number: 15,
      title: 'Round trip',
      body: rawBody,
      labels: [],
      state: 'open',
    })
    const combined = `${stripSyncFooter(rawBody)}\n\n${link}`
    expect(stripSyncFooter(combined)).toBe(stripSyncFooter(rawBody))
  })

  test('compareIssues skips synced issues whose clean body matches source', () => {
    const source: Issue[] = [
      {
        number: 7,
        title: 'Fix bug',
        body: 'Steps to reproduce',
        labels: ['bug', 'synced'],
        state: 'open',
      },
    ]
    const target: Issue[] = [
      {
        number: 99,
        title: 'Fix bug',
        body: `Steps to reproduce\n\n${wrapSyncFooter('---\n\n**Synced from GitHub**\n- **Original Issue**: [Fix bug](https://github.com/o/r/issues/7)\n<!-- gitsync:meta platform=github type=issue id=7 -->')}`,
        labels: ['synced', 'bug'],
        state: 'open',
      },
    ]

    const result = compareIssues(source, target)
    expect(result).toHaveLength(1)
    expect(result[0]?.action).toBe('skip')
    expect(result[0]?.targetIssue?.number).toBe(99)
  })
})

describe('CommentFormatter markers, echo detection, and deterministic updates', () => {
  test('detects synced comments and extracts original ID across all 3 formats even without sourceLink', () => {
    for (const format of ['quoted', 'inline', 'minimal'] as const) {
      const config = buildConfig({ format, includeSourceLink: false })
      const ghClient = new GitHubClient(config, {
        owner: 'octocat',
        repo: 'hello-world',
      })
      const options = getCommentSyncOptions(config, 'issues', 'github')

      const formatted = CommentFormatter.formatSyncedComment(
        {
          id: 505,
          body: 'hello world',
          author: 'alice',
          createdAt: '2026-01-01T00:00:00Z',
        },
        ghClient,
        12,
        options,
      )

      expect(CommentFormatter.isCommentSynced(formatted)).toBe(true)
      expect(parseSyncMeta(formatted)).toEqual({
        platform: 'github',
        type: 'comment',
        id: 505,
      })
      // Deterministic update check ignores different cross-platform updatedAt timestamps
      expect(
        CommentFormatter.needsCommentUpdate(formatted, {
          id: 9001,
          body: formatted,
          author: 'bot',
          createdAt: '2026-01-02T00:00:00Z',
          updatedAt: '2026-01-03T00:00:00Z',
        }),
      ).toBe(false)
    }
  })
})

describe('issueSync target number routing, echo-loop prevention, and skipped-issue comments', () => {
  test('uses created target issue number, skips target comment fetch on new targets, and skips already-synced comments', async () => {
    const config = buildConfig({ ghIssues: true, ghIssueComments: true })
    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const glClient = new GitLabClient(config, {
      owner: 'gl-user',
      repo: 'hello-world',
    })

    const syncedEchoBody = `**Comment by @bob on GitLab**\n\n> echo me\n${formatSyncMeta({ platform: 'gitlab', type: 'comment', id: 300 })}`

    ghClient.syncIssues = mock(async () => [
      {
        number: 12,
        title: 'New issue',
        body: 'Body text',
        labels: ['bug', 'synced'],
        state: 'open',
        comments: [
          {
            id: 101,
            body: 'native GH comment',
            author: 'alice',
            createdAt: '2026-01-01T00:00:00Z',
          },
          {
            id: 102,
            body: syncedEchoBody,
            author: 'bot',
            createdAt: '2026-01-01T01:00:00Z',
          },
        ],
      },
    ])
    ghClient.getRepoInfo = mock(async () => ({
      owner: 'octocat',
      repo: 'hello-world',
      description: '',
      url: 'https://github.com/octocat/hello-world',
    }))

    glClient.syncIssues = mock(async () => [])
    // Target creates issue #88 (different from source #12!)
    glClient.createIssue = mock(async () => 88)

    const fetchStrictMock = mock(async () => [])
    const createCommentMock = mock(async () => {})
    glClient.issues.fetchIssueCommentsStrict = fetchStrictMock
    glClient.issues.createIssueComment = createCommentMock

    await syncIssues(ghClient, glClient)

    // Newly created target issue must skip target comment fetch
    expect(fetchStrictMock).toHaveBeenCalledTimes(0)
    expect(createCommentMock).toHaveBeenCalledTimes(1)
    // Must target GitLab issue #88, NOT source #12
    expect(createCommentMock.mock.calls[0]?.[0]).toBe(88)
    expect(String(createCommentMock.mock.calls[0]?.[1])).toContain(
      'native GH comment',
    )
  })

  test('syncs new comments on unchanged (skip) issues', async () => {
    const config = buildConfig({ ghIssues: true, ghIssueComments: true })
    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const glClient = new GitLabClient(config, {
      owner: 'gl-user',
      repo: 'hello-world',
    })

    ghClient.syncIssues = mock(async () => [
      {
        number: 12,
        title: 'Existing issue',
        body: 'Same body',
        labels: ['synced'],
        state: 'open',
        comments: [
          {
            id: 201,
            body: 'late comment on idle issue',
            author: 'alice',
            createdAt: '2026-01-05T00:00:00Z',
          },
        ],
      },
    ])

    glClient.syncIssues = mock(async () => [
      {
        number: 44,
        title: 'Existing issue',
        body: `Same body\n\n${wrapSyncFooter('---\n\n**Synced from GitHub**\n<!-- gitsync:meta platform=github type=issue id=12 -->')}`,
        labels: ['synced'],
        state: 'open',
      },
    ])

    const createCommentMock = mock(async () => {})
    glClient.issues.fetchIssueCommentsStrict = mock(async () => [])
    glClient.issues.createIssueComment = createCommentMock

    await syncIssues(ghClient, glClient)

    expect(createCommentMock).toHaveBeenCalledTimes(1)
    expect(createCommentMock.mock.calls[0]?.[0]).toBe(44)
  })
})

describe('prSync comments on existing PRs and GitLab system-note filtering', () => {
  test('syncs new comments onto an existing unchanged PR and filters system notes', async () => {
    const config = buildConfig({ ghPRs: true, ghPRComments: true })
    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const glClient = new GitLabClient(config, {
      owner: 'gl-user',
      repo: 'hello-world',
    })

    const pr: PullRequest = {
      id: 1,
      number: 5,
      title: 'Add feature',
      description: 'PR body',
      sourceBranch: 'feat',
      targetBranch: 'main',
      labels: ['synced'],
      state: 'open',
      comments: [
        {
          id: 901,
          body: 'looks good to me',
          author: 'reviewer',
          createdAt: '2026-01-05T00:00:00Z',
        },
      ],
    }

    ghClient.syncPullRequests = mock(async () => [pr])
    glClient.syncPullRequests = mock(async () => [
      {
        ...pr,
        id: 2,
        number: 19,
        description: `PR body\n\n${formatSyncMeta({ platform: 'github', type: 'pr', id: 5 })}`,
        comments: [],
      },
    ])

    const createPRCommentMock = mock(async () => {})
    glClient.mergeRequest.fetchPullRequestCommentsStrict = mock(async () => [])
    glClient.mergeRequest.createPullRequestComment = createPRCommentMock

    await syncPullRequests(ghClient, glClient)

    expect(createPRCommentMock).toHaveBeenCalledTimes(1)
    expect(createPRCommentMock.mock.calls[0]?.[0]).toBe(19)
    expect(String(createPRCommentMock.mock.calls[0]?.[1])).toContain(
      'looks good to me',
    )

    // Verify GitLab MR comment fetcher strips system notes
    const mockGitlab = {
      MergeRequestNotes: {
        all: mock(async () => [
          {
            id: 1,
            body: 'assigned to @bob',
            system: true,
            author: { username: 'bob' },
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
          },
          {
            id: 2,
            body: 'real comment',
            system: false,
            author: { username: 'alice' },
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
          },
        ]),
      },
    }
    const helper = new PullRequestHelper(
      mockGitlab as never,
      'gitlab',
      { owner: 'gl-user', repo: 'hello-world' },
      config,
      async () => 42,
      async () => 'https://gitlab.com/gl-user/hello-world',
    )
    const mrComments = await helper.fetchPullRequestComments(19)
    expect(mrComments).toHaveLength(1)
    expect(mrComments[0]?.body).toBe('real comment')
  })
})

describe('qodo chunk 2 edge cases', () => {
  test('does not misclassify ordinary comments mentioning "Comment by @" or "Synced from GitHub"', () => {
    expect(
      CommentFormatter.isCommentSynced(
        'I saw Comment by @alice and Synced from GitHub in the docs',
      ),
    ).toBe(false)
  })

  test('ignores issue metadata markers from the wrong platform', () => {
    const source: Issue[] = [
      {
        number: 7,
        title: 'Real issue',
        body: 'body',
        labels: ['synced'],
        state: 'open',
      },
    ]
    const target: Issue[] = [
      {
        number: 50,
        title: 'Unrelated issue with copied gitlab marker',
        body: `unrelated
${formatSyncMeta({ platform: 'gitlab', type: 'issue', id: 7 })}`,
        labels: ['synced'],
        state: 'open',
      },
    ]

    const result = compareIssues(source, target, 'github', 'gitlab')
    expect(result[0]?.action).toBe('create')
  })

  test('skips editing merged target PRs and embeds sync meta on newly created PRs', async () => {
    const config = buildConfig({ ghPRs: true, ghPRComments: false })
    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const glClient = new GitLabClient(config, {
      owner: 'gl-user',
      repo: 'hello-world',
    })

    ghClient.syncPullRequests = mock(async () => [
      {
        id: 1,
        number: 10,
        title: 'Renamed merged PR',
        description: 'new desc',
        sourceBranch: 'feat-a',
        targetBranch: 'main',
        labels: ['synced'],
        state: 'open',
      },
      {
        id: 2,
        number: 11,
        title: 'Brand new PR',
        description: 'fresh desc',
        sourceBranch: 'feat-b',
        targetBranch: 'main',
        labels: ['synced'],
        state: 'open',
      },
    ])

    glClient.syncPullRequests = mock(async () => [
      {
        id: 99,
        number: 30,
        title: 'Old title',
        description: `old desc

${formatSyncMeta({ platform: 'github', type: 'pr', id: 10 })}`,
        sourceBranch: 'feat-a',
        targetBranch: 'main',
        labels: ['synced'],
        state: 'merged',
      },
    ])

    const updateMock = mock(async () => {})
    const createMock = mock(async () => 31)
    glClient.updatePullRequest = updateMock
    glClient.createPullRequest = createMock

    await syncPullRequests(ghClient, glClient)

    // Merged target PR #30 must not be updated
    expect(updateMock).toHaveBeenCalledTimes(0)
    // New PR #11 must be created with hidden sync marker
    expect(createMock).toHaveBeenCalledTimes(1)
    const createdPR = createMock.mock.calls[0]?.[0] as PullRequest
    expect(createdPR.description).toContain(
      '<!-- gitsync:meta platform=github type=pr id=11 -->',
    )
  })

  test('isolates per-PR failures so subsequent PRs still sync and rethrows top-level fetch errors', async () => {
    const config = buildConfig({ ghPRs: true, ghPRComments: false })
    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const glClient = new GitLabClient(config, {
      owner: 'gl-user',
      repo: 'hello-world',
    })

    ghClient.syncPullRequests = mock(async () => [
      {
        id: 1,
        number: 20,
        title: 'Failing PR',
        description: 'desc',
        sourceBranch: 'bad',
        targetBranch: 'main',
        labels: ['synced'],
        state: 'open',
      },
      {
        id: 2,
        number: 21,
        title: 'Healthy PR',
        description: 'desc',
        sourceBranch: 'good',
        targetBranch: 'main',
        labels: ['synced'],
        state: 'open',
      },
    ])
    glClient.syncPullRequests = mock(async () => [])

    let calls = 0
    const createMock = mock(async () => {
      calls += 1
      if (calls === 1) throw new Error('branch missing')
      return 41
    })
    glClient.createPullRequest = createMock

    await syncPullRequests(ghClient, glClient)
    expect(createMock).toHaveBeenCalledTimes(2)

    ghClient.syncPullRequests = mock(async () => {
      throw new Error('GitHub API down')
    })
    await expect(syncPullRequests(ghClient, glClient)).rejects.toThrow(
      'GitHub API down',
    )
  })
})

describe('PR #109 hardening: reverse-meta security, strict comment fetches, pagination, mutation isolation, and dedupe', () => {
  test('rejects forged reverse markers in unidirectional mode and against already-paired targets', () => {
    const forgedSource: Issue[] = [
      {
        number: 99,
        title: 'Attacker issue',
        body: `Forged body\n${formatSyncMeta({ platform: 'gitlab', type: 'issue', id: 5 })}`,
        labels: ['synced'],
        state: 'open',
      },
    ]
    const unmarkedTarget: Issue[] = [
      {
        number: 5,
        title: 'Victim issue',
        body: 'Original secret body',
        labels: ['synced'],
        state: 'open',
      },
    ]

    // Unidirectional mode: reverse match must be rejected without creating a duplicate
    const uniResult = compareIssues(
      forgedSource,
      unmarkedTarget,
      'github',
      'gitlab',
      { allowReverseMeta: false },
    )
    expect(uniResult[0]?.action).toBe('skip')

    // Bidirectional mode: forged reverse marker (or edited mirror whose title AND body both diverged)
    // must neither overwrite the target nor create a duplicate issue
    const biForgedResult = compareIssues(
      forgedSource,
      unmarkedTarget,
      'github',
      'gitlab',
      { allowReverseMeta: true },
    )
    expect(biForgedResult[0]?.action).toBe('skip')

    // Bidirectional mode: legitimate reverse marker survives title rename when normalized body matches
    const renamedWithSameBody: Issue[] = [
      {
        number: 99,
        title: 'Renamed victim issue',
        body: `Original secret body\n${formatSyncMeta({ platform: 'gitlab', type: 'issue', id: 5 })}`,
        labels: ['synced'],
        state: 'open',
      },
    ]
    const biRenamedResult = compareIssues(
      renamedWithSameBody,
      unmarkedTarget,
      'github',
      'gitlab',
      { allowReverseMeta: true },
    )
    expect(biRenamedResult[0]?.action).toBe('update')
    expect(biRenamedResult[0]?.targetIssue?.number).toBe(5)

    // Bidirectional mode: already-paired target must NEVER be hijacked
    const alreadyPairedTarget: Issue[] = [
      {
        number: 5,
        title: 'Already paired issue',
        body: `Paired body\n${formatSyncMeta({ platform: 'github', type: 'issue', id: 1 })}`,
        labels: ['synced'],
        state: 'open',
      },
    ]
    const hijackResult = compareIssues(
      forgedSource,
      alreadyPairedTarget,
      'github',
      'gitlab',
      { allowReverseMeta: true },
    )
    expect(hijackResult[0]?.action).toBe('skip')
  })

  test('legacy title fallback never selects a target that already carries a gitsync:meta marker', () => {
    const source: Issue[] = [
      {
        number: 20,
        title: 'Duplicate title',
        body: 'New source body',
        labels: ['synced'],
        state: 'open',
      },
    ]
    const target: Issue[] = [
      {
        number: 10,
        title: 'Duplicate title',
        body: `Paired with GH #1\n${formatSyncMeta({ platform: 'github', type: 'issue', id: 1 })}`,
        labels: ['synced'],
        state: 'open',
      },
    ]

    const result = compareIssues(source, target, 'github', 'gitlab', {
      allowReverseMeta: true,
    })
    expect(result[0]?.action).toBe('create')
  })

  test('aborts comment sync without duplicating when client-level target comment fetch throws', async () => {
    const config = buildConfig({
      ghIssues: true,
      glIssues: false,
      ghIssueComments: true,
      ghPRs: true,
      glPRs: false,
      ghPRComments: true,
    })

    // 1. Issue path: GitLab IssueNotes.all throws
    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const glClient = new GitLabClient(config, {
      owner: 'gl-user',
      repo: 'hello-world',
    })

    ghClient.syncIssues = mock(async () => [
      {
        number: 12,
        title: 'Existing issue',
        body: 'Same body',
        labels: ['synced'],
        state: 'open',
        comments: [
          {
            id: 500,
            body: 'must not duplicate',
            author: 'alice',
            createdAt: '2026-01-01T00:00:00Z',
          },
        ],
      },
    ])
    glClient.syncIssues = mock(async () => [
      {
        number: 44,
        title: 'Existing issue',
        body: `Same body\n${formatSyncMeta({ platform: 'github', type: 'issue', id: 12 })}`,
        labels: ['synced'],
        state: 'open',
      },
    ])

    const createIssueNoteMock = mock(async () => {})
    const editIssueNoteMock = mock(async () => {})
    const failingGitlab = {
      IssueNotes: {
        all: mock(async () => {
          throw new Error('503 Service Unavailable')
        }),
        create: createIssueNoteMock,
        edit: editIssueNoteMock,
      },
    }
    glClient.issues = new IssueHelper(
      failingGitlab as never,
      'gitlab',
      { owner: 'gl-user', repo: 'hello-world' },
      config,
      async () => 42,
    )

    await syncIssues(ghClient, glClient)
    expect(createIssueNoteMock).toHaveBeenCalledTimes(0)
    expect(editIssueNoteMock).toHaveBeenCalledTimes(0)

    // 2. PR path: GitHub octokit.paginate(listComments) throws
    const glSource = new GitLabClient(
      buildConfig({ glPRs: true, ghPRs: false, glPRComments: true }),
      { owner: 'gl-user', repo: 'hello-world' },
    )
    const ghTarget = new GitHubClient(
      buildConfig({ glPRs: true, ghPRs: false, glPRComments: true }),
      { owner: 'octocat', repo: 'hello-world' },
    )

    glSource.syncPullRequests = mock(async () => [
      {
        id: 1,
        number: 7,
        title: 'Existing MR',
        description: 'body',
        sourceBranch: 'feat',
        targetBranch: 'main',
        labels: ['synced'],
        state: 'open',
        comments: [
          {
            id: 600,
            body: 'must not duplicate on PR',
            author: 'bob',
            createdAt: '2026-01-01T00:00:00Z',
          },
        ],
      },
    ])
    ghTarget.syncPullRequests = mock(async () => [
      {
        id: 2,
        number: 18,
        title: 'Existing MR',
        description: `body\n${formatSyncMeta({ platform: 'gitlab', type: 'pr', id: 7 })}`,
        sourceBranch: 'feat',
        targetBranch: 'main',
        labels: ['synced'],
        state: 'open',
      },
    ])

    const createPRCommentMock = mock(async () => {})
    const updatePRCommentMock = mock(async () => {})
    const failingOctokit = {
      paginate: mock(async () => {
        throw new Error('502 Bad Gateway')
      }),
      rest: {
        issues: {
          listComments: mock(async () => ({ data: [] })),
          createComment: createPRCommentMock,
          updateComment: updatePRCommentMock,
        },
      },
    }
    ghTarget.pullRequest = new PullRequestHelper(
      failingOctokit as never,
      'github',
      { owner: 'octocat', repo: 'hello-world' },
      ghTarget.config,
    )

    await syncPullRequests(glSource, ghTarget)
    expect(createPRCommentMock).toHaveBeenCalledTimes(0)
    expect(updatePRCommentMock).toHaveBeenCalledTimes(0)
  })

  test('paginates >100 GitHub PR comments so page-2 synced comment is matched without re-posting', async () => {
    const config = buildConfig({
      glPRs: true,
      ghPRs: false,
      glPRComments: true,
    })
    const glSource = new GitLabClient(config, {
      owner: 'gl-user',
      repo: 'hello-world',
    })
    const ghTarget = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })

    const sourceComment = {
      id: 777,
      body: 'already synced comment on page 2',
      author: 'alice',
      createdAt: '2026-01-01T00:00:00Z',
    }
    const formattedOnTarget = CommentFormatter.formatSyncedComment(
      sourceComment,
      glSource,
      7,
      getCommentSyncOptions(config, 'pullRequests', 'gitlab'),
    )

    glSource.syncPullRequests = mock(async () => [
      {
        id: 1,
        number: 7,
        title: 'Busy MR',
        description: 'body',
        sourceBranch: 'feat',
        targetBranch: 'main',
        labels: ['synced'],
        state: 'open',
        comments: [sourceComment],
      },
    ])
    ghTarget.syncPullRequests = mock(async () => [
      {
        id: 2,
        number: 18,
        title: 'Busy MR',
        description: `body\n${formatSyncMeta({ platform: 'gitlab', type: 'pr', id: 7 })}`,
        sourceBranch: 'feat',
        targetBranch: 'main',
        labels: ['synced'],
        state: 'open',
      },
    ])

    const page1 = Array.from({ length: 100 }, (_, i) => ({
      id: i + 1,
      body: `regular comment ${i + 1}`,
      user: { login: 'dev' },
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      html_url: `https://github.com/octocat/hello-world/pull/18#issuecomment-${i + 1}`,
    }))
    const page2 = [
      {
        id: 101,
        body: formattedOnTarget,
        user: { login: 'bot' },
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        html_url:
          'https://github.com/octocat/hello-world/pull/18#issuecomment-101',
      },
    ]

    const createCommentMock = mock(async () => {})
    const paginateMock = mock(async () => [...page1, ...page2])
    const mockOctokit = {
      paginate: paginateMock,
      rest: {
        issues: {
          listComments: mock(async () => ({ data: page1 })),
          createComment: createCommentMock,
          updateComment: mock(async () => {}),
        },
      },
    }
    ghTarget.pullRequest = new PullRequestHelper(
      mockOctokit as never,
      'github',
      { owner: 'octocat', repo: 'hello-world' },
      config,
    )

    await syncPullRequests(glSource, ghTarget)
    expect(paginateMock).toHaveBeenCalledTimes(1)
    expect(createCommentMock).toHaveBeenCalledTimes(0)
  })

  test('bounds GitHub per-issue concurrent comment fetches to concurrency 5', async () => {
    const config = buildConfig({ ghIssues: true, ghIssueComments: true })
    let inFlight = 0
    let maxInFlight = 0

    const mockOctokit = {
      paginate: mock(
        async (
          fn: (params: Record<string, unknown>) => Promise<{ data: unknown[] }>,
          params: Record<string, unknown>,
        ) => (await fn(params)).data,
      ),
      rest: {
        issues: {
          listForRepo: mock(async () => ({
            data: Array.from({ length: 12 }, (_, i) => ({
              number: i + 1,
              title: `Issue ${i + 1}`,
              body: 'body',
              state: 'open',
              labels: [],
            })),
          })),
          listComments: mock(async () => {
            inFlight += 1
            if (inFlight > maxInFlight) maxInFlight = inFlight
            await new Promise(resolve => setTimeout(resolve, 10))
            inFlight -= 1
            return { data: [] }
          }),
        },
      },
    }

    const helper = new IssueHelper(
      mockOctokit as never,
      'github',
      { owner: 'octocat', repo: 'hello-world' },
      config,
    )

    const issues = await helper.syncIssues()
    expect(issues).toHaveLength(12)
    expect(maxInFlight).toBeLessThanOrEqual(5)
    expect(maxInFlight).toBeGreaterThan(1)
  })

  test('isolates existing-target update/close failures so comments still sync on both issues and PRs', async () => {
    const config = buildConfig({
      ghIssues: true,
      ghIssueComments: true,
      ghPRs: true,
      ghPRComments: true,
    })
    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const glClient = new GitLabClient(config, {
      owner: 'gl-user',
      repo: 'hello-world',
    })

    // 1. Existing PR update throws, comments still sync
    ghClient.syncPullRequests = mock(async () => [
      {
        id: 1,
        number: 10,
        title: 'Updated title',
        description: 'new desc',
        sourceBranch: 'feat',
        targetBranch: 'main',
        labels: ['synced'],
        state: 'open',
        comments: [
          {
            id: 301,
            body: 'comment after failed update',
            author: 'alice',
            createdAt: '2026-01-01T00:00:00Z',
          },
        ],
      },
    ])
    glClient.syncPullRequests = mock(async () => [
      {
        id: 2,
        number: 25,
        title: 'Old title',
        description: `old desc\n${formatSyncMeta({ platform: 'github', type: 'pr', id: 10 })}`,
        sourceBranch: 'feat',
        targetBranch: 'main',
        labels: ['synced'],
        state: 'open',
      },
    ])
    glClient.updatePullRequest = mock(async () => {
      throw new Error('422 validation failed')
    })
    const createPRCommentMock = mock(async () => {})
    glClient.mergeRequest.fetchPullRequestCommentsStrict = mock(async () => [])
    glClient.mergeRequest.createPullRequestComment = createPRCommentMock

    await syncPullRequests(ghClient, glClient)
    expect(createPRCommentMock).toHaveBeenCalledTimes(1)
    expect(createPRCommentMock.mock.calls[0]?.[0]).toBe(25)

    // 2. Existing issue update throws, comments still sync
    ghClient.syncIssues = mock(async () => [
      {
        number: 11,
        title: 'Updated issue title',
        body: 'new body',
        labels: ['synced'],
        state: 'open',
        comments: [
          {
            id: 302,
            body: 'issue comment after failed update',
            author: 'bob',
            createdAt: '2026-01-01T00:00:00Z',
          },
        ],
      },
    ])
    ghClient.getRepoInfo = mock(async () => ({
      owner: 'octocat',
      repo: 'hello-world',
      description: '',
      url: 'https://github.com/octocat/hello-world',
    }))
    glClient.syncIssues = mock(async () => [
      {
        number: 26,
        title: 'Old issue title',
        body: `old body\n${formatSyncMeta({ platform: 'github', type: 'issue', id: 11 })}`,
        labels: ['synced'],
        state: 'open',
      },
    ])
    glClient.updateIssue = mock(async () => {
      throw new Error('403 forbidden')
    })
    const createIssueCommentMock = mock(async () => {})
    glClient.issues.fetchIssueCommentsStrict = mock(async () => [])
    glClient.issues.createIssueComment = createIssueCommentMock

    await syncIssues(ghClient, glClient)
    expect(createIssueCommentMock).toHaveBeenCalledTimes(1)
    expect(createIssueCommentMock.mock.calls[0]?.[0]).toBe(26)
  })

  test('hoists getRepoUrl once in syncGitLabMergeRequests and skips getRepoUrl on strict target dedupe', async () => {
    const config = buildConfig({ glPRs: true, glPRComments: true })
    const getRepoUrlMock = mock(
      async () => 'https://gitlab.com/org/team/my-repo',
    )
    const mockGitlab = {
      MergeRequests: {
        all: mock(async () => [
          {
            id: 1,
            iid: 1,
            title: 'MR 1',
            description: '',
            source_branch: 'a',
            target_branch: 'main',
            labels: [],
            state: 'opened',
          },
          {
            id: 2,
            iid: 2,
            title: 'MR 2',
            description: '',
            source_branch: 'b',
            target_branch: 'main',
            labels: [],
            state: 'opened',
          },
          {
            id: 3,
            iid: 3,
            title: 'MR 3',
            description: '',
            source_branch: 'c',
            target_branch: 'main',
            labels: [],
            state: 'opened',
          },
        ]),
      },
      MergeRequestNotes: {
        all: mock(async () => [
          {
            id: 10,
            body: 'hello',
            system: false,
            author: { username: 'dev' },
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
          },
        ]),
      },
    }

    const helper = new PullRequestHelper(
      mockGitlab as never,
      'gitlab',
      { owner: '', repo: '' },
      config,
      async () => 42,
      getRepoUrlMock,
    )

    const mrs = await helper.syncPullRequests()
    expect(mrs).toHaveLength(3)
    expect(getRepoUrlMock).toHaveBeenCalledTimes(1)
    expect(mrs[0]?.comments?.[0]?.sourceUrl).toBe(
      'https://gitlab.com/org/team/my-repo/-/merge_requests/1#note_10',
    )

    // Target dedupe strict fetch with includeSourceUrl: false must NOT call getRepoUrl
    getRepoUrlMock.mockClear()
    const dedupeComments = await helper.fetchPullRequestCommentsStrict(1, {
      includeSourceUrl: false,
    })
    expect(dedupeComments).toHaveLength(1)
    expect(getRepoUrlMock).toHaveBeenCalledTimes(0)
    expect(dedupeComments[0]?.sourceUrl).toBeUndefined()
  })

  test('ignores target comment gitsync:meta marker when platform mismatches sourcePlatform', async () => {
    const config = buildConfig({ ghIssues: true, ghIssueComments: true })
    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const glClient = new GitLabClient(config, {
      owner: 'gl-user',
      repo: 'hello-world',
    })

    ghClient.syncIssues = mock(async () => [
      {
        number: 12,
        title: 'Existing issue',
        body: 'Same body',
        labels: ['synced'],
        state: 'open',
        comments: [
          {
            id: 404,
            body: 'native GH comment #404',
            author: 'alice',
            createdAt: '2026-01-01T00:00:00Z',
          },
        ],
      },
    ])
    glClient.syncIssues = mock(async () => [
      {
        number: 44,
        title: 'Existing issue',
        body: `Same body\n${formatSyncMeta({ platform: 'github', type: 'issue', id: 12 })}`,
        labels: ['synced'],
        state: 'open',
      },
    ])

    // Target already has a synced comment with same id=404, but platform=gitlab (wrong platform!)
    glClient.issues.fetchIssueCommentsStrict = mock(async () => [
      {
        id: 900,
        body: `**Comment by @someone on GitLab**\n\n> unrelated\n${formatSyncMeta({ platform: 'gitlab', type: 'comment', id: 404 })}`,
        author: 'bot',
        createdAt: '2026-01-01T00:00:00Z',
      },
    ])

    const createCommentMock = mock(async () => {})
    glClient.issues.createIssueComment = createCommentMock

    await syncIssues(ghClient, glClient)
    expect(createCommentMock).toHaveBeenCalledTimes(1)
    const postedBody = String(createCommentMock.mock.calls[0]?.[1])
    expect(postedBody).toContain('native GH comment')
    expect(postedBody).toContain(
      '<!-- gitsync:meta platform=github type=comment id=404 -->',
    )
  })

  test('closes newly created GitHub issue when source issue state is closed and returns created number', async () => {
    const config = buildConfig({ ghIssues: true })
    const createMock = mock(async () => ({ data: { number: 73 } }))
    const updateMock = mock(async () => ({ data: { number: 73 } }))
    const mockOctokit = {
      rest: {
        issues: {
          create: createMock,
          update: updateMock,
        },
      },
    }

    const helper = new IssueHelper(
      mockOctokit as never,
      'github',
      { owner: 'octocat', repo: 'hello-world' },
      config,
    )

    const createdNumber = await helper.createIssue({
      title: 'Closed upstream issue',
      body: 'Already resolved',
      labels: ['bug'],
      state: 'closed',
    })

    expect(createdNumber).toBe(73)
    expect(createMock).toHaveBeenCalledTimes(1)
    expect(updateMock).toHaveBeenCalledTimes(1)
    expect(updateMock.mock.calls[0]?.[0]).toMatchObject({
      owner: 'octocat',
      repo: 'hello-world',
      issue_number: 73,
      state: 'closed',
    })
  })

  test('preserves 4-space indented code, multi-blank-line code blocks, and trailing newlines verbatim through stripSyncFooter and compareIssues', async () => {
    const indentedAndFenced =
      '    const x = 1;\n\n```ts\nconst a = 1;\n\n\nconst b = 2;\n```\n\n'

    // Without footer: returned byte-for-byte verbatim
    expect(stripSyncFooter(indentedAndFenced)).toBe(indentedAndFenced)

    // With generated footer appended: round-trips identically and second compareIssues skips
    const config = buildConfig()
    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    ghClient.getRepoInfo = mock(async () => ({
      owner: 'octocat',
      repo: 'hello-world',
      description: '',
      url: 'https://github.com/octocat/hello-world',
    }))
    const link = await prepareSourceLink(ghClient, {
      number: 55,
      title: 'Code formatting',
      body: indentedAndFenced,
      labels: ['synced'],
      state: 'open',
    })
    const syncedBody = `${stripSyncFooter(indentedAndFenced)}\n\n${link}`
    expect(stripSyncFooter(syncedBody)).toBe(indentedAndFenced)

    const secondPass = compareIssues(
      [
        {
          number: 55,
          title: 'Code formatting',
          body: indentedAndFenced,
          labels: ['synced'],
          state: 'open',
        },
      ],
      [
        {
          number: 88,
          title: 'Code formatting',
          body: syncedBody,
          labels: ['synced'],
          state: 'open',
        },
      ],
      'github',
      'gitlab',
    )
    expect(secondPass[0]?.action).toBe('skip')

    // Literal footer inside a 4-space indented code block must NOT be stripped
    const indentedFooterExample =
      '    ---\n\n    **Synced from GitHub**\n    - **Original Issue**: [Ex](https://github.com/o/r/issues/1)'
    expect(stripSyncFooter(indentedFooterExample)).toBe(indentedFooterExample)
  })

  test('ignores gitsync:meta and legacy markers inside fenced, tilde, indented, and inline code while resolving real trailing marker in quoted synced comments', async () => {
    const fencedBacktick =
      'Example marker:\n```html\n<!-- gitsync:meta platform=github type=comment id=42 -->\n```'
    const fencedTilde =
      'Tilde example:\n~~~\n<!-- gitsync:meta platform=gitlab type=comment id=43 -->\n~~~'
    const inlineSpan =
      'Use `<!-- gitsync:meta platform=github type=comment id=44 -->` in docs.'
    const multiLineInline =
      'Span ``code\n<!-- gitsync:meta platform=github type=comment id=45 -->`` end.'
    const legacyCodeExample =
      '```md\n*Synced from GitHub on 2026-01-01*\nhttps://github.com/o/r/issues/1#issuecomment-777\n```'

    for (const sample of [
      fencedBacktick,
      fencedTilde,
      inlineSpan,
      multiLineInline,
      legacyCodeExample,
    ]) {
      expect(parseSyncMeta(sample)).toBeNull()
      expect(CommentFormatter.isCommentSynced(sample)).toBe(false)
    }

    // Native comment containing a fenced marker example must sync normally
    const config = buildConfig({ ghIssues: true, ghIssueComments: true })
    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const glClient = new GitLabClient(config, {
      owner: 'gl-user',
      repo: 'hello-world',
    })

    const formattedQuoted = CommentFormatter.formatSyncedComment(
      {
        id: 999,
        body: fencedBacktick,
        author: 'alice',
        createdAt: '2026-01-01T00:00:00Z',
      },
      ghClient,
      12,
      getCommentSyncOptions(config, 'issues', 'github'),
    )
    // Quoted synced comment contains inner fake id=42 AND real trailing id=999 -> must resolve to 999
    expect(parseSyncMeta(formattedQuoted)).toEqual({
      platform: 'github',
      type: 'comment',
      id: 999,
    })
    expect(CommentFormatter.isCommentSynced(formattedQuoted)).toBe(true)

    ghClient.syncIssues = mock(async () => [
      {
        number: 12,
        title: 'Docs issue',
        body: 'body',
        labels: ['synced'],
        state: 'open',
        comments: [
          {
            id: 999,
            body: fencedBacktick,
            author: 'alice',
            createdAt: '2026-01-01T00:00:00Z',
          },
        ],
      },
    ])
    glClient.syncIssues = mock(async () => [
      {
        number: 44,
        title: 'Docs issue',
        body: `body\n${formatSyncMeta({ platform: 'github', type: 'issue', id: 12 })}`,
        labels: ['synced'],
        state: 'open',
      },
    ])
    const createCommentMock = mock(async () => {})
    glClient.issues.fetchIssueCommentsStrict = mock(async () => [])
    glClient.issues.createIssueComment = createCommentMock

    await syncIssues(ghClient, glClient)
    expect(createCommentMock).toHaveBeenCalledTimes(1)
  })

  test('PullRequestHelper.createPullRequest strictly creates the PR/MR without posting pr.comments', async () => {
    const config = buildConfig({ ghPRs: true, glPRs: true })
    const callOrder: string[] = []

    const mockGitlab = {
      MergeRequests: {
        create: mock(async () => {
          callOrder.push('create')
          return { iid: 51 }
        }),
        edit: mock(async () => {
          callOrder.push('edit')
        }),
      },
      MergeRequestNotes: {
        create: mock(async () => {
          callOrder.push('note')
        }),
      },
    }

    const glHelper = new PullRequestHelper(
      mockGitlab as never,
      'gitlab',
      { owner: 'gl-user', repo: 'hello-world' },
      config,
      async () => 42,
    )

    const createdIid = await glHelper.createPullRequest({
      id: 1,
      number: 1,
      title: 'Direct MR',
      description: 'desc',
      sourceBranch: 'feat',
      targetBranch: 'main',
      labels: [],
      state: 'closed',
      comments: [{ id: 1, body: 'ignored', author: 'a', createdAt: '' }],
    })

    expect(createdIid).toBe(51)
    expect(callOrder).toEqual(['create', 'edit'])
  })

  test('handles CRLF/CR markers, rejects multi-line markers, closes unclosed fences, and keeps minimal format & inline backticks safe', () => {
    // CRLF marker with trailing content
    const crlfBody =
      'Line 1\r\n<!-- gitsync:meta platform=github type=issue id=77 -->\r\nTrailing'
    expect(parseSyncMeta(crlfBody)).toEqual({
      platform: 'github',
      type: 'issue',
      id: 77,
    })

    // Multi-line marker must be rejected (horizontal whitespace only)
    const multiLineMarker =
      '<!-- gitsync:meta\nplatform=github type=issue id=77 -->'
    expect(parseSyncMeta(multiLineMarker)).toBeNull()

    // Minimal format comment ending with closed or unclosed code fence keeps marker outside code
    const config = buildConfig({ format: 'minimal', includeAuthor: true })
    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const opts = getCommentSyncOptions(config, 'issues', 'github')

    const closedFenceMinimal = CommentFormatter.formatSyncedComment(
      {
        id: 601,
        body: '```ts\nconst x = 1\n```',
        author: 'alice',
        createdAt: '2026-01-01T00:00:00Z',
      },
      ghClient,
      1,
      opts,
    )
    expect(CommentFormatter.isCommentSynced(closedFenceMinimal)).toBe(true)
    expect(parseSyncMeta(closedFenceMinimal)?.id).toBe(601)

    const unclosedFenceMinimal = CommentFormatter.formatSyncedComment(
      {
        id: 602,
        body: 'Log:\n```\nError: boom',
        author: 'bob',
        createdAt: '2026-01-01T00:00:00Z',
      },
      ghClient,
      1,
      opts,
    )
    expect(CommentFormatter.isCommentSynced(unclosedFenceMinimal)).toBe(true)
    expect(parseSyncMeta(unclosedFenceMinimal)?.id).toBe(602)

    // Unclosed top-level fence in issue body closes cleanly and stays idempotent on compareIssues
    const unclosedSourceBody = 'Stack trace:\n```\nReferenceError: x'
    const syncedTargetBody = `${closeUnclosedCodeFence(unclosedSourceBody)}\n\n${wrapSyncFooter('---\n\n**Synced from GitHub**\n- **Original Issue**: [Fix `parseSyncMeta`](https://github.com/o/r/issues/8)\n<!-- gitsync:meta platform=github type=issue id=8 -->')}`
    expect(parseSyncMeta(syncedTargetBody)?.id).toBe(8)
    expect(normalizeSyncedBody(unclosedSourceBody)).toBe(
      normalizeSyncedBody(syncedTargetBody),
    )

    // Unclosed inline backtick in body must NOT pair with backticks in footer title across blank line
    const unclosedBacktickBody = 'Forgot to close `this span'
    const targetWithBacktickTitle = `${unclosedBacktickBody}\n\n${wrapSyncFooter('---\n\n**Synced from GitHub**\n- **Original Issue**: [Fix `parseSyncMeta`](https://github.com/o/r/issues/9)\n<!-- gitsync:meta platform=github type=issue id=9 -->')}`
    expect(parseSyncMeta(targetWithBacktickTitle)?.id).toBe(9)
    expect(stripSyncFooter(targetWithBacktickTitle)).toBe(unclosedBacktickBody)

    // List-nested fences (direct, blank-line, nested, ordered, tab-indented) close at container indent and exit at column 0
    const listNested = '- item\n  ```js\n  code'
    expect(closeUnclosedCodeFence(listNested)).toBe(
      '- item\n  ```js\n  code\n  ```',
    )
    expect(
      parseSyncMeta(
        `${listNested}\n${formatSyncMeta({ platform: 'github', type: 'issue', id: 10 })}`,
      )?.id,
    ).toBe(10)

    const blankLineListFence = '- outer\n  - inner\n\n    ```\n    code'
    expect(closeUnclosedCodeFence(blankLineListFence)).toBe(
      '- outer\n  - inner\n\n    ```\n    code\n    ```',
    )

    const orderedListFence = '10. item\n    ```\n    code'
    expect(closeUnclosedCodeFence(orderedListFence)).toBe(
      '10. item\n    ```\n    code\n    ```',
    )

    const tabListFence = '- item\n\t```js\n\tcode'
    expect(closeUnclosedCodeFence(tabListFence)).toBe(
      '- item\n\t```js\n\tcode\n  ```',
    )

    // U+2028 / U+2029 line separators stay consistent between scanner, closeUnclosedCodeFence, and footer stripping
    const unicodeSepBody = `Line 1\u2028${formatSyncMeta({ platform: 'github', type: 'issue', id: 78 })}\u2029Trailing`
    expect(parseSyncMeta(unicodeSepBody)?.id).toBe(78)
    expect(closeUnclosedCodeFence('```\ncode\u2028')).toBe('```\ncode\u2028```')
  })

  test('v1ToV2 auto-migrator upgrades legacy issues, PRs, and comments in place and is a 0-call no-op once migrated', async () => {
    const config = buildConfig({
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
    const config = buildConfig({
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

  test('syncPullRequests isolates per-PR mutation errors and rethrows top-level fetch failures', async () => {
    const config = buildConfig({ ghPRs: true, ghPRComments: false })
    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const glClient = new GitLabClient(config, {
      owner: 'gl-user',
      repo: 'hello-world',
    })

    const pr1: PullRequest = {
      id: 1,
      number: 101,
      title: 'First PR',
      description: 'body 1',
      sourceBranch: 'feat-1',
      targetBranch: 'main',
      labels: [],
      state: 'open',
    }
    const pr2: PullRequest = {
      id: 2,
      number: 102,
      title: 'Second PR',
      description: 'body 2',
      sourceBranch: 'feat-2',
      targetBranch: 'main',
      labels: [],
      state: 'open',
    }

    ghClient.syncPullRequests = mock(async () => [pr1, pr2])
    glClient.syncPullRequests = mock(async () => [])
    const createdTitles: string[] = []
    glClient.createPullRequest = mock(async (pr: PullRequest) => {
      if (pr.number === 101) {
        throw new Error('422 Unprocessable Entity')
      }
      createdTitles.push(pr.title)
      return 202
    })

    await syncPullRequests(ghClient, glClient)
    expect(createdTitles).toEqual(['Second PR'])

    // Top-level fetch failure must propagate instead of silently returning []
    ghClient.syncPullRequests = mock(async () => {
      throw new Error('500 GitHub API outage')
    })
    await expect(syncPullRequests(ghClient, glClient)).rejects.toThrow(
      '500 GitHub API outage',
    )
  })

  test('preserves list context across nested blockquotes, preserves 4-space indentation in v1 migration, and hardens mapWithConcurrency', async () => {
    // 1. Mixed list -> nested blockquote -> unclosed fence stays inside list item
    const mixedListQuoteFence = '- item\n  > quoted text\n  ```\n  code'
    const closedMixed = closeUnclosedCodeFence(mixedListQuoteFence)
    expect(closedMixed).toBe('- item\n  > quoted text\n  ```\n  code\n  ```')
    const mixedWithMeta = `${closedMixed}\n\n${formatSyncMeta({ platform: 'github', type: 'issue', id: 77 })}`
    expect(parseSyncMeta(mixedWithMeta)).toEqual({
      platform: 'github',
      type: 'issue',
      id: 77,
    })

    // 2. parseLegacyIssueFooter preserves 4-space code indentation on opening & intermediate segments + Unicode terminators
    const config = buildConfig({ ghIssues: true, glIssues: false })
    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const glClient = new GitLabClient(config, {
      owner: 'gl-user',
      repo: 'hello-world',
    })
    let savedBody = ''
    glClient.updateIssue = mock(async (_n: number, issue: Issue) => {
      savedBody = issue.body
    })
    const indentedLegacyTarget: Issue[] = [
      {
        number: 55,
        title: 'Indented code issue',
        body: [
          '    const opening = 1',
          '    const second = 2',
          '',
          '---\r**Synced from GitLab**\r- **Original Issue**: [x](https://gitlab.com/gl-user/hello-world/-/issues/1)',
          '',
          '    const middleNote = 3',
          '',
          '---\u2028**Synced from GitHub**\u2029- **Original Issue**: [y](https://github.com/octocat/hello-world/issues/12)',
        ].join('\n'),
        labels: [],
        state: 'open',
      },
    ]
    const migratedIndented = await migrateLegacyIssues({
      source: ghClient,
      target: glClient,
      sourceIssues: [
        {
          number: 12,
          title: 'Indented code issue',
          body: '    const opening = 1\n    const second = 2',
          labels: [],
          state: 'open',
        },
      ],
      targetIssues: indentedLegacyTarget,
      sourcePlatform: 'github',
      targetPlatform: 'gitlab',
      allowReverseMeta: false,
      formatV2Body: async (_client, cleanBody, originIssue) =>
        `${cleanBody}\n\n${await prepareSourceLink(ghClient, originIssue)}`,
    })
    expect(migratedIndented).toBe(1)
    expect(
      savedBody.startsWith('    const opening = 1\n    const second = 2'),
    ).toBe(true)
    expect(savedBody).toContain(
      '\n\n    const middleNote = 3\n\n<!-- gitsync:footer -->',
    )
    expect(parseSyncMeta(savedBody)).toEqual({
      platform: 'github',
      type: 'issue',
      id: 12,
    })

    // 3. mapWithConcurrency edge cases: NaN, <=0, Infinity, fractional, empty, and abort-on-error
    await expect(
      mapWithConcurrency([1], Number.NaN, async x => x),
    ).rejects.toThrow(RangeError)
    expect(await mapWithConcurrency([], 3, async x => x)).toEqual([])
    expect(await mapWithConcurrency([1, 2, 3], 0, async x => x * 2)).toEqual([
      2, 4, 6,
    ])
    expect(await mapWithConcurrency([1, 2, 3], -5, async x => x * 2)).toEqual([
      2, 4, 6,
    ])
    expect(
      await mapWithConcurrency([1, 2, 3], Infinity, async x => x * 2),
    ).toEqual([2, 4, 6])
    expect(await mapWithConcurrency([1, 2, 3], 1.9, async x => x * 2)).toEqual([
      2, 4, 6,
    ])

    const started: number[] = []
    await expect(
      mapWithConcurrency([1, 2, 3, 4, 5], 2, async n => {
        started.push(n)
        if (n === 1) {
          throw new Error('boom')
        }
        await new Promise(resolve => setTimeout(resolve, 15))
        return n
      }),
    ).rejects.toThrow('boom')
    // Wait briefly to confirm sibling worker did not pull remaining queued items after abort
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(started).toEqual([1, 2])
  })
})
