import { describe, expect, test, mock } from 'bun:test'
import {
  buildSocialOperations,
  executeSocialOperations,
} from '../src/sync/socialSync'
import { syncIssueCommentsOnly } from '../src/sync/issueSync'
import { syncPRCommentsOnly } from '../src/sync/prSync'
import { validateConfig } from '../src/handlers/validator/configValidator'
import { PermissionValidator } from '../src/handlers/validator/permValidator'
import { IssueHelper } from '../src/helpers/issueHelper'
import { PullRequestHelper } from '../src/helpers/pullRequestHelper'
import { GitHubClient } from '../src/structures/GitHub'
import { GitLabClient } from '../src/structures/GitLab'
import { formatSyncMeta } from '../src/utils/syncMetadata'
import { getDefaultConfig } from '../src/utils/defaults'
import { Config } from '../types'

function buildConfig(overrides?: {
  ghIssues?: boolean
  glIssues?: boolean
  ghIssueComments?: boolean
  glIssueComments?: boolean
  ghPRs?: boolean
  glPRs?: boolean
  ghPRComments?: boolean
  glPRComments?: boolean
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
    base.github.sync.issues.enabled = overrides?.ghIssues ?? false
    if (base.github.sync.issues.comments) {
      base.github.sync.issues.comments.enabled =
        overrides?.ghIssueComments ?? false
    }
    base.github.sync.pullRequests.enabled = overrides?.ghPRs ?? false
    if (base.github.sync.pullRequests.comments) {
      base.github.sync.pullRequests.comments.enabled =
        overrides?.ghPRComments ?? false
    }
  }

  if (base.gitlab.sync) {
    base.gitlab.sync.issues.enabled = overrides?.glIssues ?? false
    if (base.gitlab.sync.issues.comments) {
      base.gitlab.sync.issues.comments.enabled =
        overrides?.glIssueComments ?? false
    }
    base.gitlab.sync.pullRequests.enabled = overrides?.glPRs ?? false
    if (base.gitlab.sync.pullRequests.comments) {
      base.gitlab.sync.pullRequests.comments.enabled =
        overrides?.glPRComments ?? false
    }
  }

  return base
}

describe('#95 decoupled bidirectional comment sync', () => {
  test('enables reverse comment-only pass when entity sync is one-way GH -> GL', () => {
    const config = buildConfig({
      ghIssues: true,
      ghIssueComments: true,
      glIssues: false,
      glIssueComments: true,
      ghPRs: true,
      ghPRComments: true,
      glPRs: false,
      glPRComments: true,
    })

    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const glClient = new GitLabClient(config, {
      owner: 'gl-user',
      repo: 'hello-world',
    })

    const { entityOperations, commentOnlyOperations } = buildSocialOperations(
      config,
      ghClient,
      glClient,
    )

    expect(
      entityOperations.filter(op => op.enabled).map(op => op.name),
    ).toEqual(['Pull Requests (GitHub -> GitLab)', 'Issues (GitHub -> GitLab)'])

    expect(
      commentOnlyOperations.filter(op => op.enabled).map(op => op.name),
    ).toEqual([
      'Pull Request Comments (GitLab -> GitHub)',
      'Issue Comments (GitLab -> GitHub)',
    ])
  })

  test('syncIssueCommentsOnly mirrors GitLab comments back to matched GitHub issue without mutating issues or echoing', async () => {
    const config = buildConfig({
      ghIssues: true,
      ghIssueComments: true,
      glIssues: false,
      glIssueComments: true,
    })

    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const glClient = new GitLabClient(config, {
      owner: 'gl-user',
      repo: 'hello-world',
    })

    const mirroredFromGH = `**Comment by @alice on GitHub**\n\n> from gh\n${formatSyncMeta({ platform: 'github', type: 'comment', id: 10 })}`

    glClient.syncIssues = mock(async () => [
      {
        number: 55,
        title: 'Synced issue',
        body: `desc\n\n---\n\n**Synced from GitHub**\n${formatSyncMeta({ platform: 'github', type: 'issue', id: 7 })}`,
        labels: ['synced'],
        state: 'open',
        comments: [
          {
            id: 501,
            body: mirroredFromGH,
            author: 'bot',
            createdAt: '2026-01-01T00:00:00Z',
          },
          {
            id: 502,
            body: 'reply from gitlab user',
            author: 'gl-dev',
            createdAt: '2026-01-02T00:00:00Z',
          },
        ],
      },
      {
        number: 56,
        title: 'Unmatched GitLab-only issue',
        body: 'only on gitlab',
        labels: [],
        state: 'open',
        comments: [
          {
            id: 503,
            body: 'should not create issue on github',
            author: 'gl-dev',
            createdAt: '2026-01-02T00:00:00Z',
          },
        ],
      },
    ])

    ghClient.syncIssues = mock(async () => [
      {
        number: 7,
        title: 'Synced issue',
        body: 'desc',
        labels: ['synced'],
        state: 'open',
      },
    ])

    const createIssueMock = mock(async () => 999)
    const updateIssueMock = mock(async () => {})
    const createCommentMock = mock(async () => {})
    ghClient.createIssue = createIssueMock
    ghClient.updateIssue = updateIssueMock
    ghClient.issue.fetchIssueComments = mock(async () => [])
    ghClient.issue.createIssueComment = createCommentMock

    await syncIssueCommentsOnly(glClient, ghClient)

    // Never creates or edits issues on GitHub
    expect(createIssueMock).toHaveBeenCalledTimes(0)
    expect(updateIssueMock).toHaveBeenCalledTimes(0)
    // Only mirrors the native GitLab comment (#502) onto matched GitHub issue #7
    expect(createCommentMock).toHaveBeenCalledTimes(1)
    expect(createCommentMock.mock.calls[0]?.[0]).toBe(7)
    expect(String(createCommentMock.mock.calls[0]?.[1])).toContain(
      'reply from gitlab user',
    )
    expect(String(createCommentMock.mock.calls[0]?.[1])).toContain(
      '<!-- gitsync:meta platform=gitlab type=comment id=502 -->',
    )
  })

  test('syncPRCommentsOnly mirrors GitLab MR comments back to matched GitHub PR without mutating PRs', async () => {
    const config = buildConfig({
      ghPRs: true,
      ghPRComments: true,
      glPRs: false,
      glPRComments: true,
    })

    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const glClient = new GitLabClient(config, {
      owner: 'gl-user',
      repo: 'hello-world',
    })

    glClient.syncPullRequests = mock(async () => [
      {
        id: 10,
        number: 33,
        title: 'Mirrored PR',
        description: `pr body\n\n${formatSyncMeta({ platform: 'github', type: 'pr', id: 14 })}`,
        sourceBranch: 'feat',
        targetBranch: 'main',
        labels: ['synced'],
        state: 'open',
        comments: [
          {
            id: 701,
            body: 'gitlab review note',
            author: 'gl-reviewer',
            createdAt: '2026-01-03T00:00:00Z',
          },
        ],
      },
    ])

    ghClient.syncPullRequests = mock(async () => [
      {
        id: 1,
        number: 14,
        title: 'Mirrored PR',
        description: 'pr body',
        sourceBranch: 'feat',
        targetBranch: 'main',
        labels: ['synced'],
        state: 'open',
      },
    ])

    const createPRMock = mock(async () => 999)
    const updatePRMock = mock(async () => {})
    const createPRCommentMock = mock(async () => {})
    ghClient.createPullRequest = createPRMock
    ghClient.updatePullRequest = updatePRMock
    ghClient.pullRequest.fetchPullRequestComments = mock(async () => [])
    ghClient.pullRequest.createPullRequestComment = createPRCommentMock

    await syncPRCommentsOnly(glClient, ghClient)

    expect(createPRMock).toHaveBeenCalledTimes(0)
    expect(updatePRMock).toHaveBeenCalledTimes(0)
    expect(createPRCommentMock).toHaveBeenCalledTimes(1)
    expect(createPRCommentMock.mock.calls[0]?.[0]).toBe(14)
    expect(String(createPRCommentMock.mock.calls[0]?.[1])).toContain(
      'gitlab review note',
    )
  })

  test('executeSocialOperations runs entity operations before comment-only passes', async () => {
    const order: string[] = []
    const results = await executeSocialOperations(
      [
        {
          name: 'Issues (GitHub -> GitLab)',
          enabled: true,
          operation: async () => {
            order.push('entity')
          },
        },
      ],
      [
        {
          name: 'Issue Comments (GitLab -> GitHub)',
          enabled: true,
          operation: async () => {
            order.push('comments-only')
          },
        },
      ],
    )

    expect(order).toEqual(['entity', 'comments-only'])
    expect(results.map(r => r.status)).toEqual(['success', 'success'])
  })

  test('PermissionValidator validates feature permissions when only comments.enabled is true', async () => {
    const checkMock = mock(async () => {})
    await PermissionValidator.validatePlatformPermissions(
      'gitlab',
      [
        {
          feature: 'issues',
          check: checkMock,
          warningMessage: 'missing issues permission',
        },
      ],
      {
        issues: {
          enabled: false,
          comments: { enabled: true },
        },
      },
      'gl-user/hello-world',
    )

    expect(checkMock).toHaveBeenCalledTimes(1)
  })
  test('syncIssueCommentsOnly refuses bare title-only matches and forged markers', async () => {
    const config = buildConfig({
      ghIssues: true,
      ghIssueComments: true,
      glIssues: false,
      glIssueComments: true,
    })

    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const glClient = new GitLabClient(config, {
      owner: 'gl-user',
      repo: 'hello-world',
    })

    glClient.syncIssues = mock(async () => [
      {
        number: 60,
        title: 'Collision Title',
        body: 'unrelated gitlab issue with same title',
        labels: [],
        state: 'open',
        comments: [
          {
            id: 601,
            body: 'should not leak via title match',
            author: 'stranger',
            createdAt: '2026-01-02T00:00:00Z',
          },
        ],
      },
      {
        number: 61,
        title: 'Different Title',
        body: `forged marker
${formatSyncMeta({ platform: 'github', type: 'issue', id: 7 })}`,
        labels: [],
        state: 'open',
        comments: [
          {
            id: 602,
            body: 'should not leak via forged marker',
            author: 'stranger',
            createdAt: '2026-01-02T00:00:00Z',
          },
        ],
      },
    ])

    ghClient.syncIssues = mock(async () => [
      {
        number: 7,
        title: 'Collision Title',
        body: 'private github thread',
        labels: [],
        state: 'open',
      },
    ])

    const createCommentMock = mock(async () => {})
    ghClient.issue.fetchIssueComments = mock(async () => [])
    ghClient.issue.createIssueComment = createCommentMock

    await syncIssueCommentsOnly(glClient, ghClient)
    expect(createCommentMock).toHaveBeenCalledTimes(0)
  })

  test('PermissionValidator checks target platform permissions when peerSync enables comments', async () => {
    const checkMock = mock(async () => {})
    await PermissionValidator.validatePlatformPermissions(
      'github',
      [
        {
          feature: 'issues',
          check: checkMock,
          warningMessage: 'missing issues permission',
        },
      ],
      { issues: { enabled: false, comments: { enabled: false } } },
      'octocat/hello-world',
      { issues: { enabled: false, comments: { enabled: true } } },
    )

    expect(checkMock).toHaveBeenCalledTimes(1)
  })

  test('PermissionValidator ignores peerSync when peer platform is disabled', async () => {
    const checkMock = mock(async () => {})
    await PermissionValidator.validatePlatformPermissions(
      'github',
      [
        {
          feature: 'issues',
          check: checkMock,
          warningMessage: 'missing issues permission',
        },
      ],
      { issues: { enabled: false, comments: { enabled: false } } },
      'octocat/hello-world',
      { issues: { enabled: true, comments: { enabled: true } } },
      false,
    )

    expect(checkMock).toHaveBeenCalledTimes(0)
  })

  test('syncIssueCommentsOnly still pairs a renamed mirror when clean body matches', async () => {
    const config = buildConfig({
      ghIssues: true,
      glIssueComments: true,
    })
    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const glClient = new GitLabClient(config, {
      owner: 'gl-user',
      repo: 'hello-world',
    })

    glClient.syncIssues = mock(async () => [
      {
        number: 70,
        title: 'Old Title Before Rename',
        body: `Shared issue body content

${formatSyncMeta({ platform: 'github', type: 'issue', id: 12 })}`,
        labels: [],
        state: 'open' as const,
        comments: [
          {
            id: 701,
            body: 'Reply after rename',
            author: 'gl-dev',
            createdAt: '2026-01-03T00:00:00Z',
          },
        ],
      },
    ])

    ghClient.syncIssues = mock(async () => [
      {
        number: 12,
        title: 'Renamed GitHub Title',
        body: 'Shared issue body content',
        labels: [],
        state: 'open' as const,
      },
    ])

    const createCommentMock = mock(async () => {})
    ghClient.issue.fetchIssueComments = mock(async () => [])
    ghClient.issue.createIssueComment = createCommentMock

    await syncIssueCommentsOnly(glClient, ghClient)
    expect(createCommentMock).toHaveBeenCalledTimes(1)
  })

  test('IssueHelper uses octokit.paginate, falls back when absent, and isolates comment fetch failures', async () => {
    const config = buildConfig({
      ghIssues: true,
      ghIssueComments: true,
    })
    const repo = { owner: 'octocat', repo: 'hello-world' }

    const listForRepo = mock(async () => ({
      data: [
        {
          number: 1,
          title: 'Fallback issue',
          body: 'body',
          labels: [],
          state: 'open',
        },
      ],
    }))
    const listComments = mock(async () => ({
      data: [
        {
          id: 11,
          body: 'fallback comment',
          user: { login: 'alice' },
          created_at: '2026-01-01T00:00:00Z',
        },
      ],
    }))

    // 1. Paginate path with per-item comment failure isolation
    const paginate = mock(
      async (fn: unknown, params: Record<string, unknown>) => {
        if (fn === listForRepo) {
          return [
            {
              number: 10,
              title: 'Failing comments issue',
              body: 'a',
              labels: [],
              state: 'open',
            },
            {
              number: 11,
              title: 'Healthy issue',
              body: 'b',
              labels: [],
              state: 'open',
            },
          ]
        }
        if (params.issue_number === 10) {
          throw new Error('rate limit hit')
        }
        return [
          {
            id: 22,
            body: 'paginated comment',
            user: { login: 'bob' },
            created_at: '2026-01-02T00:00:00Z',
          },
        ]
      },
    )

    const paginatedHelper = new IssueHelper(
      { paginate, rest: { issues: { listForRepo, listComments } } } as never,
      'github',
      repo,
      config,
    )
    const paginatedIssues = await paginatedHelper.syncIssues()
    expect(paginatedIssues).toHaveLength(2)
    expect(paginatedIssues[0]?.comments).toHaveLength(0)
    expect(paginatedIssues[1]?.comments).toHaveLength(1)
    expect(paginate).toHaveBeenCalledTimes(3)

    // 2. Fallback path when octokit.paginate is not defined
    const fallbackHelper = new IssueHelper(
      { rest: { issues: { listForRepo, listComments } } } as never,
      'github',
      repo,
      config,
    )
    const fallbackIssues = await fallbackHelper.syncIssues()
    expect(fallbackIssues).toHaveLength(1)
    expect(fallbackIssues[0]?.comments).toHaveLength(1)
    expect(listForRepo).toHaveBeenCalledTimes(1)
    expect(listComments).toHaveBeenCalledTimes(1)
  })

  test('PullRequestHelper uses octokit.paginate, falls back when absent, and isolates per-PR failures', async () => {
    const config = buildConfig({
      ghPRs: true,
      ghPRComments: true,
    })
    const repo = { owner: 'octocat', repo: 'hello-world' }

    const listPRs = mock(async () => ({
      data: [
        {
          id: 1,
          number: 5,
          title: 'Fallback PR',
          body: 'desc',
          head: { ref: 'feat' },
          base: { ref: 'main' },
          labels: [],
          state: 'open',
          merged_at: null,
        },
      ],
    }))
    const listComments = mock(async () => ({
      data: [
        {
          id: 51,
          body: 'fallback pr comment',
          user: { login: 'alice' },
          created_at: '2026-01-01T00:00:00Z',
        },
      ],
    }))
    const listReviews = mock(async (params: { pull_number: number }) => {
      if (params.pull_number === 20) {
        throw new Error('review rate limit')
      }
      return { data: [] }
    })

    const paginate = mock(
      async (fn: unknown, params: Record<string, unknown>) => {
        if (fn === listPRs) {
          return [
            {
              id: 20,
              number: 20,
              title: 'PR with failing comment/review',
              body: 'd1',
              head: { ref: 'b1' },
              base: { ref: 'main' },
              labels: [],
              state: 'open',
              merged_at: null,
            },
            {
              id: 21,
              number: 21,
              title: 'Healthy PR',
              body: 'd2',
              head: { ref: 'b2' },
              base: { ref: 'main' },
              labels: [],
              state: 'open',
              merged_at: null,
            },
          ]
        }
        if (params.issue_number === 20) {
          throw new Error('comment rate limit')
        }
        return [
          {
            id: 61,
            body: 'paginated pr comment',
            user: { login: 'reviewer' },
            created_at: '2026-01-02T00:00:00Z',
          },
        ]
      },
    )

    const paginatedPRHelper = new PullRequestHelper(
      {
        paginate,
        rest: {
          pulls: { list: listPRs, listReviews },
          issues: { listComments },
        },
      } as never,
      'github',
      repo,
      config,
    )
    const paginatedPRs = await paginatedPRHelper.syncPullRequests()
    expect(paginatedPRs).toHaveLength(2)
    expect(paginatedPRs[0]?.comments).toHaveLength(0)
    expect(paginatedPRs[1]?.comments).toHaveLength(1)

    const fallbackPRHelper = new PullRequestHelper(
      {
        rest: {
          pulls: { list: listPRs, listReviews },
          issues: { listComments },
        },
      } as never,
      'github',
      repo,
      config,
    )
    const fallbackPRs = await fallbackPRHelper.syncPullRequests()
    expect(fallbackPRs).toHaveLength(1)
    expect(fallbackPRs[0]?.comments).toHaveLength(1)
    expect(listPRs).toHaveBeenCalledTimes(1)
    expect(listComments).toHaveBeenCalledTimes(1)
  })

  test('validateConfig requires GitLab token when only gitlab comments.enabled is true', async () => {
    const prevGh = process.env.GITHUB_TOKEN
    const prevGl = process.env.GITLAB_TOKEN
    try {
      process.env.GITHUB_TOKEN = 'gh-test-token'
      delete process.env.GITLAB_TOKEN
      delete process.env['INPUT_GITLAB_TOKEN']

      const config = buildConfig({
        ghIssues: true,
        ghIssueComments: true,
        glIssues: false,
        glIssueComments: true,
      })

      await expect(validateConfig(config)).rejects.toThrow('[EVAL01]')

      process.env['INPUT_GITLAB_TOKEN'] = 'gl-test-token'
      const validated = await validateConfig(config)
      expect(validated.gitlab.token).toBe('gl-test-token')
      expect(validated.gitlab.sync?.issues?.comments?.enabled).toBe(true)
    } finally {
      if (prevGh === undefined) delete process.env.GITHUB_TOKEN
      else process.env.GITHUB_TOKEN = prevGh
      if (prevGl === undefined) delete process.env.GITLAB_TOKEN
      else process.env.GITLAB_TOKEN = prevGl
      delete process.env['INPUT_GITLAB_TOKEN']
      process.exitCode = 0
    }
  })
})
