import { describe, expect, test, mock } from 'bun:test'
import {
  formatSyncMeta,
  parseSyncMeta,
  stripSyncFooter,
} from '../src/utils/syncMetadata'
import {
  CommentFormatter,
  getCommentSyncOptions,
} from '../src/utils/commentUtils'
import { compareIssues, syncIssues } from '../src/sync/issueSync'
import { syncPullRequests } from '../src/sync/prSync'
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

  test('strips current, legacy emoji, and stacked duplicate footers cleanly', () => {
    const stacked = `Original description here.

---

**📋 Synced from GitHub**
- **Original Issue**: [Bug](https://github.com/o/r/issues/1)

> 💬 **Note**: legacy note

---

**Synced from GitLab**
- **Original Issue**: [Bug](https://gitlab.com/o/r/-/issues/1)
<!-- gitsync:meta platform=gitlab type=issue id=1 -->`

    expect(stripSyncFooter(stacked)).toBe('Original description here.')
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
        body: `Steps to reproduce\n\n---\n\n**Synced from GitHub**\n- **Original Issue**: [Fix bug](https://github.com/o/r/issues/7)\n<!-- gitsync:meta platform=github type=issue id=7 -->`,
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
      expect(CommentFormatter.extractOriginalCommentId(formatted)).toBe(505)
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
  test('uses created target issue number (not source number) and skips already-synced comments', async () => {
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

    const createCommentMock = mock(async () => {})
    glClient.issues.fetchIssueComments = mock(async () => [])
    glClient.issues.createIssueComment = createCommentMock

    await syncIssues(ghClient, glClient)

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
        body: `Same body\n\n---\n\n**Synced from GitHub**\n<!-- gitsync:meta platform=github type=issue id=12 -->`,
        labels: ['synced'],
        state: 'open',
      },
    ])

    const createCommentMock = mock(async () => {})
    glClient.issues.fetchIssueComments = mock(async () => [])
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
      { ...pr, id: 2, number: 19, comments: [] },
    ])

    const createPRCommentMock = mock(async () => {})
    glClient.mergeRequest.fetchPullRequestComments = mock(async () => [])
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
