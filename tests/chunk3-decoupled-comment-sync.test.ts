import { describe, expect, test, mock, spyOn } from 'bun:test'
import * as core from '@actions/core'
import {
  buildSocialOperations,
  executeSocialOperations,
} from '../src/sync/socialSync'
import { compareIssues, syncIssueCommentsOnly } from '../src/sync/issueSync'
import { syncPRCommentsOnly, syncPullRequests } from '../src/sync/prSync'
import { migrateLegacyComments } from '../src/migrate/v1ToV2'
import { validateConfig } from '../src/handlers/validator/configValidator'
import { TokenManager } from '../src/handlers/validator/tokenManager'
import { PermissionValidator } from '../src/handlers/validator/permValidator'
import { IssueHelper } from '../src/helpers/issueHelper'
import { PullRequestHelper } from '../src/helpers/pullRequestHelper'
import { GitHubClient } from '../src/structures/GitHub'
import { GitLabClient } from '../src/structures/GitLab'
import {
  formatSyncMeta,
  hasAnySyncMeta,
  parseSyncMeta,
} from '../src/utils/syncMetadata'
import { CommentFormatter } from '../src/utils/commentUtils'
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
        state: 'open' as const,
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
        state: 'open' as const,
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
        state: 'open' as const,
      },
    ])

    const createIssueMock = mock(async () => 999)
    const updateIssueMock = mock(async () => {})
    const createCommentMock = mock(
      async (_targetNum: number, _body: string) => {},
    )
    ghClient.createIssue = createIssueMock
    ghClient.updateIssue = updateIssueMock
    ghClient.issue.fetchIssueCommentsStrict = mock(async () => [])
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
        state: 'open' as const,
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
        state: 'open' as const,
      },
    ])

    const createPRMock = mock(async () => 999)
    const updatePRMock = mock(async () => {})
    const createPRCommentMock = mock(
      async (_targetNum: number, _body: string) => {},
    )
    ghClient.createPullRequest = createPRMock
    ghClient.updatePullRequest = updatePRMock
    ghClient.pullRequest.fetchPullRequestCommentsStrict = mock(async () => [])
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
        state: 'open' as const,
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
        state: 'open' as const,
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
        state: 'open' as const,
      },
    ])

    const createCommentMock = mock(async () => {})
    ghClient.issue.fetchIssueCommentsStrict = mock(async () => [])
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
    ghClient.issue.fetchIssueCommentsStrict = mock(async () => [])
    ghClient.issue.createIssueComment = createCommentMock

    await syncIssueCommentsOnly(glClient, ghClient)
    expect(createCommentMock).toHaveBeenCalledTimes(1)
  })

  test('IssueHelper uses octokit.paginate and isolates comment fetch failures', async () => {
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
          state: 'open' as const,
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
              state: 'open' as const,
            },
            {
              number: 11,
              title: 'Healthy issue',
              body: 'b',
              labels: [],
              state: 'open' as const,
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
  })

  test('PullRequestHelper uses octokit.paginate, skips review fetches, and isolates per-PR comment failures', async () => {
    const config = buildConfig({
      ghPRs: true,
      ghPRComments: true,
    })
    const repo = { owner: 'octocat', repo: 'hello-world' }

    const listPRs = mock(async () => ({ data: [] }))
    const listComments = mock(async () => ({ data: [] }))

    const paginate = mock(
      async (fn: unknown, params: Record<string, unknown>) => {
        if (fn === listPRs) {
          return [
            {
              id: 20,
              number: 20,
              title: 'PR with failing comments',
              body: 'd1',
              head: { ref: 'b1' },
              base: { ref: 'main' },
              labels: [],
              state: 'open' as const,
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
              state: 'open' as const,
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

    const warnings: string[] = []
    const warnSpy = spyOn(core, 'warning').mockImplementation(msg => {
      warnings.push(String(msg))
    })
    try {
      const paginatedPRHelper = new PullRequestHelper(
        {
          paginate,
          rest: {
            pulls: { list: listPRs },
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
      // 1 listPRs call + 2 listComments calls (zero listReviews calls)
      expect(paginate).toHaveBeenCalledTimes(3)
      expect(
        warnings.some(w =>
          w.includes(
            '1 PR(s) had comment fetch failures and will be retried next run',
          ),
        ),
      ).toBe(true)
    } finally {
      warnSpy.mockRestore()
    }
  })

  test('validateConfig requires tokens when missing, honors config-supplied github/gitlab tokens with setSecret, and prefers action inputs', async () => {
    const prevGh = process.env.GITHUB_TOKEN
    const prevGl = process.env.GITLAB_TOKEN
    const prevInputGh = process.env['INPUT_GITHUB_TOKEN']
    const prevInputGl = process.env['INPUT_GITLAB_TOKEN']
    const secrets: string[] = []
    const secretSpy = spyOn(core, 'setSecret').mockImplementation(val => {
      secrets.push(val)
    })
    const exportSpy = spyOn(core, 'exportVariable').mockImplementation(() => {})
    const loadEnvSpy = spyOn(
      TokenManager as unknown as { loadEnvFile: () => void },
      'loadEnvFile',
    ).mockImplementation(() => {})
    try {
      delete process.env.GITHUB_TOKEN
      delete process.env['INPUT_GITHUB_TOKEN']
      delete process.env.GITLAB_TOKEN
      delete process.env['INPUT_GITLAB_TOKEN']

      // Missing both config and input GitLab token -> fails with EVAL01
      const missingGlConfig = buildConfig({
        ghIssues: true,
        ghIssueComments: true,
        glIssues: false,
        glIssueComments: true,
      })
      missingGlConfig.gitlab.token = ''
      await expect(validateConfig(missingGlConfig)).rejects.toThrow('[EVAL01]')

      // Config-only tokens (both GitHub and GitLab) pass validation and are masked via core.setSecret
      const configOnly = buildConfig({
        ghIssues: true,
        ghIssueComments: true,
        glIssues: false,
        glIssueComments: true,
      })
      configOnly.github.token = 'cfg-gh-secret'
      configOnly.gitlab.token = 'cfg-gl-secret'
      const validatedConfigOnly = await validateConfig(configOnly)
      expect(validatedConfigOnly.github.token).toBe('cfg-gh-secret')
      expect(validatedConfigOnly.gitlab.token).toBe('cfg-gl-secret')
      expect(secrets).toContain('cfg-gh-secret')
      expect(secrets).toContain('cfg-gl-secret')

      // Action input takes precedence over config-supplied token
      process.env['INPUT_GITLAB_TOKEN'] = 'input-gl-secret'
      const validatedPrecedence = await validateConfig(configOnly)
      expect(validatedPrecedence.gitlab.token).toBe('input-gl-secret')
      expect(validatedPrecedence.gitlab.sync?.issues?.comments?.enabled).toBe(
        true,
      )
    } finally {
      secretSpy.mockRestore()
      exportSpy.mockRestore()
      loadEnvSpy.mockRestore()
      if (prevGh === undefined) delete process.env.GITHUB_TOKEN
      else process.env.GITHUB_TOKEN = prevGh
      if (prevGl === undefined) delete process.env.GITLAB_TOKEN
      else process.env.GITLAB_TOKEN = prevGl
      if (prevInputGh === undefined) delete process.env['INPUT_GITHUB_TOKEN']
      else process.env['INPUT_GITHUB_TOKEN'] = prevInputGh
      if (prevInputGl === undefined) delete process.env['INPUT_GITLAB_TOKEN']
      else process.env['INPUT_GITLAB_TOKEN'] = prevInputGl
      process.exitCode = 0
    }
  })

  test('comment-only passes skip target comments, propagate strict list errors, normalize unclosed fences, and reject forged/colliding forward markers', async () => {
    // 1. parseSyncMeta rejects non-positive and non-safe-integer IDs
    expect(
      parseSyncMeta('<!-- gitsync:meta platform=github type=issue id=0 -->'),
    ).toBeNull()
    expect(
      parseSyncMeta(
        '<!-- gitsync:meta platform=github type=issue id=9007199254740993 -->',
      ),
    ).toBeNull()

    // 2. strict: true propagates GitHub & GitLab list failures while strict: false returns []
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
    const failingGhIssues = new IssueHelper(
      {
        paginate: mock(async () => {
          throw new Error('GH issues 500')
        }),
        rest: { issues: { listForRepo: mock(async () => ({ data: [] })) } },
      } as never,
      'github',
      { owner: 'octocat', repo: 'hello-world' },
      config,
    )
    expect(await failingGhIssues.syncIssues()).toEqual([])
    await expect(failingGhIssues.syncIssues({ strict: true })).rejects.toThrow(
      'GH issues 500',
    )

    const failingGlPRs = new PullRequestHelper(
      {
        MergeRequests: {
          all: mock(async () => {
            throw new Error('GL MRs 503')
          }),
        },
      } as never,
      'gitlab',
      { owner: 'gl-user', repo: 'hello-world' },
      config,
      async () => 42,
    )
    expect(await failingGlPRs.syncPullRequests()).toEqual([])
    await expect(
      failingGlPRs.syncPullRequests({ strict: true }),
    ).rejects.toThrow('GL MRs 503')

    // 3. syncIssueCommentsOnly passes { strict: true } / { includeComments: false, strict: true },
    //    matches renamed mirror with unclosed fence via normalizeSyncedBody,
    //    rejects forged forward marker with unrelated title/body, and rejects duplicate targetBySourceId collisions
    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const glClient = new GitLabClient(config, {
      owner: 'gl-user',
      repo: 'hello-world',
    })

    const sourceOptsSeen: Array<Record<string, unknown> | undefined> = []
    const targetOptsSeen: Array<Record<string, unknown> | undefined> = []

    glClient.syncIssues = mock(async (opts?: Record<string, unknown>) => {
      sourceOptsSeen.push(opts)
      return [
        // Renamed mirror whose original GH #12 had an unclosed fence closed by buildSyncedIssueBody
        {
          number: 50,
          title: 'Renamed on GitLab',
          body: `\`\`\`ts
const x = 1
\`\`\`

<!-- gitsync:footer -->
${formatSyncMeta({ platform: 'github', type: 'issue', id: 12 })}
<!-- /gitsync:footer -->`,
          labels: [],
          state: 'open' as const,
          comments: [
            { id: 1, body: 'reply on renamed fence issue', author: 'dev' },
          ],
        },
        // Source issue #60 targeted by forged marker on unrelated GH issue
        {
          number: 60,
          title: 'Private GitLab Issue',
          body: 'Private details',
          labels: [],
          state: 'open' as const,
          comments: [{ id: 2, body: 'private comment', author: 'dev' }],
        },
        // Source issue #70 claimed by TWO GH issues (ambiguous collision)
        {
          number: 70,
          title: 'Shared Title',
          body: 'Body 70',
          labels: [],
          state: 'open' as const,
          comments: [{ id: 3, body: 'ambiguous comment', author: 'dev' }],
        },
      ]
    })

    ghClient.syncIssues = mock(async (opts?: Record<string, unknown>) => {
      targetOptsSeen.push(opts)
      return [
        {
          number: 12,
          title: 'Original GH Title',
          body: '```ts\nconst x = 1',
          labels: [],
          state: 'open' as const,
          comments: [],
        },
        {
          number: 99,
          title: 'Unrelated Attacker Issue',
          body: `Spoofed
${formatSyncMeta({ platform: 'gitlab', type: 'issue', id: 60 })}`,
          labels: [],
          state: 'open' as const,
          comments: [],
        },
        {
          number: 101,
          title: 'Shared Title',
          body: `Body 70
${formatSyncMeta({ platform: 'gitlab', type: 'issue', id: 70 })}`,
          labels: [],
          state: 'open' as const,
          comments: [],
        },
        {
          number: 102,
          title: 'Shared Title',
          body: `Body 70
${formatSyncMeta({ platform: 'gitlab', type: 'issue', id: 70 })}`,
          labels: [],
          state: 'open' as const,
          comments: [],
        },
      ]
    })

    const createdTargets: number[] = []
    ghClient.issue.fetchIssueCommentsStrict = mock(async () => [])
    ghClient.issue.createIssueComment = mock(async (targetNum: number) => {
      createdTargets.push(targetNum)
    })

    await syncIssueCommentsOnly(glClient, ghClient)
    expect(sourceOptsSeen).toEqual([{ strict: true }])
    expect(targetOptsSeen).toEqual([{ includeComments: false, strict: true }])
    // Only #12 (valid renamed unclosed-fence mirror) receives comments; #99 (forged) & #101/#102 (collision) are skipped
    expect(createdTargets).toEqual([12])
  })

  test('syncPRCommentsOnly skips target comments, normalizes unclosed fences, corroborates branches, and rejects forged/colliding forward markers', async () => {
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

    const sourceOptsSeen: Array<Record<string, unknown> | undefined> = []
    const targetOptsSeen: Array<Record<string, unknown> | undefined> = []

    glClient.syncPullRequests = mock(async (opts?: Record<string, unknown>) => {
      sourceOptsSeen.push(opts)
      return [
        // 1. Renamed mirror MR whose original GH PR #21 had an unclosed fence
        {
          id: 501,
          number: 51,
          title: 'Renamed MR on GitLab',
          description:
            '```ts\nconst pr = 1\n```\n\n<!-- gitsync:footer -->\n' +
            formatSyncMeta({ platform: 'github', type: 'pr', id: 21 }) +
            '\n<!-- /gitsync:footer -->',
          sourceBranch: 'renamed-head',
          targetBranch: 'renamed-base',
          labels: [],
          state: 'open' as const,
          comments: [
            { id: 101, body: 'comment on unclosed-fence PR', author: 'dev' },
          ],
        },
        // 2. Renamed + edited MR corroborated by matching sourceBranch/targetBranch
        {
          id: 502,
          number: 52,
          title: 'Retitled Branch-Corroborated MR',
          description:
            'Completely edited description\n\n' +
            formatSyncMeta({ platform: 'github', type: 'pr', id: 22 }),
          sourceBranch: 'feat/auth',
          targetBranch: 'main',
          labels: [],
          state: 'open' as const,
          comments: [
            { id: 102, body: 'comment on branch-matched PR', author: 'dev' },
          ],
        },
        // 3. Source MR #60 targeted by forged forward marker on unrelated GH PR #99
        {
          id: 503,
          number: 60,
          title: 'Private GitLab MR',
          description: 'Internal MR description',
          sourceBranch: 'internal/secret',
          targetBranch: 'main',
          labels: [],
          state: 'open' as const,
          comments: [{ id: 103, body: 'private mr comment', author: 'dev' }],
        },
        // 4. Source MR #70 claimed by TWO GH PRs (ambiguous forward collision)
        {
          id: 504,
          number: 70,
          title: 'Colliding PR Title',
          description: 'Body 70',
          sourceBranch: 'feat/shared',
          targetBranch: 'main',
          labels: [],
          state: 'open' as const,
          comments: [{ id: 104, body: 'colliding mr comment', author: 'dev' }],
        },
      ]
    })

    ghClient.syncPullRequests = mock(async (opts?: Record<string, unknown>) => {
      targetOptsSeen.push(opts)
      return [
        {
          id: 21,
          number: 21,
          title: 'Original GH PR Title',
          description: '```ts\nconst pr = 1',
          sourceBranch: 'orig-head',
          targetBranch: 'orig-base',
          labels: [],
          state: 'open' as const,
          comments: [],
        },
        {
          id: 22,
          number: 22,
          title: 'Original Auth PR',
          description: 'Original description',
          sourceBranch: 'feat/auth',
          targetBranch: 'main',
          labels: [],
          state: 'open' as const,
          comments: [],
        },
        {
          id: 99,
          number: 99,
          title: 'Attacker PR',
          description:
            'Spoofed\n' +
            formatSyncMeta({ platform: 'gitlab', type: 'pr', id: 60 }),
          sourceBranch: 'attacker/branch',
          targetBranch: 'dev',
          labels: [],
          state: 'open' as const,
          comments: [],
        },
        {
          id: 201,
          number: 201,
          title: 'Colliding PR Title',
          description:
            'Body 70\n' +
            formatSyncMeta({ platform: 'gitlab', type: 'pr', id: 70 }),
          sourceBranch: 'feat/shared',
          targetBranch: 'main',
          labels: [],
          state: 'open' as const,
          comments: [],
        },
        {
          id: 202,
          number: 202,
          title: 'Colliding PR Title',
          description:
            'Body 70\n' +
            formatSyncMeta({ platform: 'gitlab', type: 'pr', id: 70 }),
          sourceBranch: 'feat/shared',
          targetBranch: 'main',
          labels: [],
          state: 'open' as const,
          comments: [],
        },
      ]
    })

    const createdTargets: number[] = []
    ghClient.pullRequest.fetchPullRequestCommentsStrict = mock(async () => [])
    ghClient.pullRequest.createPullRequestComment = mock(
      async (targetNum: number) => {
        createdTargets.push(targetNum)
      },
    )

    await syncPRCommentsOnly(glClient, ghClient)
    expect(sourceOptsSeen).toEqual([{ strict: true }])
    expect(targetOptsSeen).toEqual([{ includeComments: false, strict: true }])
    // Only #21 (unclosed-fence mirror) and #22 (branch-corroborated mirror) receive comments
    expect(createdTargets).toEqual([21, 22])
  })

  test('parseSyncMeta fails closed on duplicate markers while hasAnySyncMeta still detects them', () => {
    const identicalDup = `${formatSyncMeta({ platform: 'github', type: 'issue', id: 5 })}\n${formatSyncMeta({ platform: 'github', type: 'issue', id: 5 })}`
    const conflictingDup = `${formatSyncMeta({ platform: 'github', type: 'issue', id: 5 })}\n${formatSyncMeta({ platform: 'github', type: 'issue', id: 6 })}`
    const singleValid = `body\n${formatSyncMeta({ platform: 'github', type: 'issue', id: 5 })}`

    expect(parseSyncMeta(identicalDup)).toBeNull()
    expect(parseSyncMeta(conflictingDup)).toBeNull()
    expect(hasAnySyncMeta(identicalDup)).toBe(true)
    expect(hasAnySyncMeta(conflictingDup)).toBe(true)
    expect(parseSyncMeta(singleValid)).toEqual({
      platform: 'github',
      type: 'issue',
      id: 5,
    })
    expect(hasAnySyncMeta('plain text without markers')).toBe(false)
    const dupComment = `${formatSyncMeta({ platform: 'github', type: 'comment', id: 1 })}\n${formatSyncMeta({ platform: 'github', type: 'comment', id: 2 })}`
    expect(parseSyncMeta(dupComment)).toBeNull()
    expect(CommentFormatter.isCommentSynced(dupComment)).toBe(true)
  })

  test('GitLab issue and MR note mappers exclude internal and legacy confidential notes while keeping public notes', async () => {
    const config = buildConfig({
      ghIssues: false,
      glIssues: true,
      glIssueComments: true,
      ghPRs: false,
      glPRs: true,
      glPRComments: true,
    })
    const repo = { owner: 'gl-user', repo: 'hello-world' }

    const issueNotes = [
      {
        id: 1,
        body: 'public issue note',
        system: false,
        internal: false,
        author: { username: 'alice' },
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
      {
        id: 2,
        body: 'internal issue note',
        system: false,
        internal: true,
        author: { username: 'sec' },
        created_at: '2026-01-01T00:01:00Z',
        updated_at: '2026-01-01T00:01:00Z',
      },
      {
        id: 3,
        body: 'legacy confidential issue note',
        system: false,
        confidential: true,
        author: { username: 'sec' },
        created_at: '2026-01-01T00:02:00Z',
        updated_at: '2026-01-01T00:02:00Z',
      },
      {
        id: 4,
        body: 'system note',
        system: true,
        author: { username: 'bot' },
        created_at: '2026-01-01T00:03:00Z',
        updated_at: '2026-01-01T00:03:00Z',
      },
    ]

    const glIssueHelper = new IssueHelper(
      {
        Issues: {
          all: mock(async () => [
            {
              iid: 10,
              title: 'GL Issue',
              description: 'desc',
              labels: [],
              state: 'opened',
            },
          ]),
        },
        IssueNotes: {
          all: mock(async () => issueNotes),
        },
      } as never,
      'gitlab',
      repo,
      config,
      async () => 42,
      async () => 'https://gitlab.com/gl-user/hello-world',
    )
    const syncedIssues = await glIssueHelper.syncIssues()
    expect(syncedIssues[0]?.comments?.map(c => c.id)).toEqual([1])

    const glPRHelper = new PullRequestHelper(
      {
        MergeRequests: {
          all: mock(async () => [
            {
              id: 100,
              iid: 20,
              title: 'GL MR',
              description: 'desc',
              source_branch: 'feat',
              target_branch: 'main',
              labels: [],
              state: 'opened',
            },
          ]),
        },
        MergeRequestNotes: {
          all: mock(async () => issueNotes),
        },
      } as never,
      'gitlab',
      repo,
      config,
      async () => 42,
      async () => 'https://gitlab.com/gl-user/hello-world',
    )
    const syncedPRs = await glPRHelper.syncPullRequests()
    expect(syncedPRs[0]?.comments?.map(c => c.id)).toEqual([1])
  })

  test('CommentFormatter neutralizes GitLab quick actions on GitHub -> GitLab comments without altering paths or code blocks', () => {
    const config = buildConfig({
      ghIssues: true,
      ghIssueComments: true,
      glIssues: true,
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

    const comment = {
      id: 901,
      author: 'alice',
      body: [
        'Please review',
        '/close',
        '  /label ~urgent',
        '/api/v1/users stays intact',
        '```sh',
        '/close',
        '```',
        '',
        '    /reopen',
      ].join('\n'),
    }

    const minimalToGL = CommentFormatter.formatSyncedComment(
      comment,
      ghClient,
      1,
      {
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
    )
    expect(minimalToGL).toContain('\n\\/close\n')
    expect(minimalToGL).toContain('\n  \\/label ~urgent\n')
    expect(minimalToGL).toContain('\n/api/v1/users stays intact\n')
    expect(minimalToGL).toContain('```sh\n/close\n```')
    expect(minimalToGL).toContain('\n    /reopen\n')

    // GitLab -> GitHub comments do not get backslash-escaped
    const minimalToGH = CommentFormatter.formatSyncedComment(
      comment,
      glClient,
      1,
      {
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
    )
    expect(minimalToGH).toContain('\n/close\n')
    expect(minimalToGH).not.toContain('\\/close')
  })

  test('syncIssueCommentsOnly and syncPRCommentsOnly reject shared-target (incl. 0-comment), cross-path, and multi-target source conflicts while syncing unique pairs', async () => {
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

    // Issues:
    // - Target #10 claimed by GL #1 (0 comments, reverse) AND GL #2 (has comment, reverse) -> both dropped
    // - Target #20 claimed by GL #3 (forward marker on #20) AND GL #4 (reverse marker to #20) -> cross-path conflict, both dropped
    // - GL #5 claims target #30 (forward) AND target #31 (reverse) -> multi-target source, dropped
    // - GL #6 uniquely pairs with target #40 -> syncs cleanly
    glClient.syncIssues = mock(async () => [
      {
        number: 1,
        title: 'Shared Target',
        body: formatSyncMeta({ platform: 'github', type: 'issue', id: 10 }),
        labels: [],
        state: 'open' as const,
        comments: [],
      },
      {
        number: 2,
        title: 'Shared Target',
        body: formatSyncMeta({ platform: 'github', type: 'issue', id: 10 }),
        labels: [],
        state: 'open' as const,
        comments: [
          { id: 1, body: 'should be blocked by 0-comment peer', author: 'a' },
        ],
      },
      {
        number: 3,
        title: 'Cross Path',
        body: 'forward source',
        labels: [],
        state: 'open' as const,
        comments: [{ id: 2, body: 'forward comment', author: 'a' }],
      },
      {
        number: 4,
        title: 'Cross Path',
        body: formatSyncMeta({ platform: 'github', type: 'issue', id: 20 }),
        labels: [],
        state: 'open' as const,
        comments: [{ id: 3, body: 'reverse comment', author: 'a' }],
      },
      {
        number: 5,
        title: 'Multi Target',
        body: formatSyncMeta({ platform: 'github', type: 'issue', id: 31 }),
        labels: [],
        state: 'open' as const,
        comments: [{ id: 4, body: 'multi target comment', author: 'a' }],
      },
      {
        number: 6,
        title: 'Unique Issue',
        body: formatSyncMeta({ platform: 'github', type: 'issue', id: 40 }),
        labels: [],
        state: 'open' as const,
        comments: [{ id: 5, body: 'unique issue comment', author: 'a' }],
      },
    ])

    ghClient.syncIssues = mock(async () => [
      {
        number: 10,
        title: 'Shared Target',
        body: 'orig 10',
        labels: [],
        state: 'open' as const,
        comments: [],
      },
      {
        number: 20,
        title: 'Cross Path',
        body: formatSyncMeta({ platform: 'gitlab', type: 'issue', id: 3 }),
        labels: [],
        state: 'open' as const,
        comments: [],
      },
      {
        number: 30,
        title: 'Multi Target',
        body: formatSyncMeta({ platform: 'gitlab', type: 'issue', id: 5 }),
        labels: [],
        state: 'open' as const,
        comments: [],
      },
      {
        number: 31,
        title: 'Multi Target',
        body: 'orig 31',
        labels: [],
        state: 'open' as const,
        comments: [],
      },
      {
        number: 40,
        title: 'Unique Issue',
        body: 'orig 40',
        labels: [],
        state: 'open' as const,
        comments: [],
      },
    ])

    const issueTargets: number[] = []
    ghClient.issue.fetchIssueCommentsStrict = mock(async () => [])
    ghClient.issue.createIssueComment = mock(async (num: number) => {
      issueTargets.push(num)
    })

    await syncIssueCommentsOnly(glClient, ghClient)
    expect(issueTargets).toEqual([40])

    // PRs: same cross-path + shared-target (0-comment) + unique-pair test
    glClient.syncPullRequests = mock(async () => [
      {
        id: 1,
        number: 1,
        title: 'Shared PR',
        description: formatSyncMeta({ platform: 'github', type: 'pr', id: 10 }),
        sourceBranch: 's1',
        targetBranch: 'main',
        labels: [],
        state: 'open' as const,
        comments: [],
      },
      {
        id: 2,
        number: 2,
        title: 'Shared PR',
        description: formatSyncMeta({ platform: 'github', type: 'pr', id: 10 }),
        sourceBranch: 's2',
        targetBranch: 'main',
        labels: [],
        state: 'open' as const,
        comments: [{ id: 11, body: 'blocked pr comment', author: 'a' }],
      },
      {
        id: 3,
        number: 3,
        title: 'Cross Path PR',
        description: 'forward pr',
        sourceBranch: 'cp',
        targetBranch: 'main',
        labels: [],
        state: 'open' as const,
        comments: [{ id: 12, body: 'cross path pr 1', author: 'a' }],
      },
      {
        id: 4,
        number: 4,
        title: 'Cross Path PR',
        description: formatSyncMeta({ platform: 'github', type: 'pr', id: 20 }),
        sourceBranch: 'cp2',
        targetBranch: 'main',
        labels: [],
        state: 'open' as const,
        comments: [{ id: 13, body: 'cross path pr 2', author: 'a' }],
      },
      {
        id: 5,
        number: 5,
        title: 'Unique PR',
        description: formatSyncMeta({ platform: 'github', type: 'pr', id: 40 }),
        sourceBranch: 'uniq',
        targetBranch: 'main',
        labels: [],
        state: 'open' as const,
        comments: [{ id: 14, body: 'unique pr comment', author: 'a' }],
      },
    ])

    ghClient.syncPullRequests = mock(async () => [
      {
        id: 10,
        number: 10,
        title: 'Shared PR',
        description: 'orig',
        sourceBranch: 's1',
        targetBranch: 'main',
        labels: [],
        state: 'open' as const,
        comments: [],
      },
      {
        id: 20,
        number: 20,
        title: 'Cross Path PR',
        description: formatSyncMeta({ platform: 'gitlab', type: 'pr', id: 3 }),
        sourceBranch: 'cp',
        targetBranch: 'main',
        labels: [],
        state: 'open' as const,
        comments: [],
      },
      {
        id: 40,
        number: 40,
        title: 'Unique PR',
        description: 'orig 40',
        sourceBranch: 'uniq',
        targetBranch: 'main',
        labels: [],
        state: 'open' as const,
        comments: [],
      },
    ])

    const prTargets: number[] = []
    ghClient.pullRequest.fetchPullRequestCommentsStrict = mock(async () => [])
    ghClient.pullRequest.createPullRequestComment = mock(
      async (num: number) => {
        prTargets.push(num)
      },
    )

    await syncPRCommentsOnly(glClient, ghClient)
    expect(prTargets).toEqual([40])
  })

  test('neutralizeGitLabQuickActions handles CommonMark paragraph-interrupting headings, setext underlines, and HTML-comment fences', () => {
    const config = buildConfig()
    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const minimalOpts = {
      enabled: true,
      attribution: {
        includeAuthor: false,
        includeTimestamp: false,
        includeSourceLink: false,
        format: 'minimal' as const,
      },
      handleUpdates: true,
      preserveFormatting: false,
      syncReplies: true,
    }

    const headingBypass = CommentFormatter.formatSyncedComment(
      {
        id: 201,
        author: 'alice',
        body: '`example\n# Heading\n/close\ntail`',
      },
      ghClient,
      1,
      minimalOpts,
    )
    expect(headingBypass).toContain('# Heading\n\\/close\ntail`')

    const setextBypass = CommentFormatter.formatSyncedComment(
      {
        id: 202,
        author: 'alice',
        body: '`example\n===\n/close\ntail`',
      },
      ghClient,
      1,
      minimalOpts,
    )
    expect(setextBypass).toContain('===\n\\/close\ntail`')

    const htmlCommentFenceBypass = CommentFormatter.formatSyncedComment(
      {
        id: 203,
        author: 'alice',
        body: '<!--\n~~~\n-->\n/close\n~~~',
      },
      ghClient,
      1,
      minimalOpts,
    )
    expect(htmlCommentFenceBypass).toContain('-->\n\\/close\n~~~')

    // Escaped backtick before multiline inline code span fails closed so GitLab extractor cannot run /close
    const escapedBacktickBypass = CommentFormatter.formatSyncedComment(
      {
        id: 204,
        author: 'alice',
        body: '\\` literal\n`foo\n/close\nbar`',
      },
      ghClient,
      1,
      minimalOpts,
    )
    expect(escapedBacktickBypass).toContain('`foo\n\\/close\nbar`')
  })

  test('ambiguous duplicate target markers block duplicate creates on issues, PRs, comments, and comment-only pairing', async () => {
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

    // 1. compareIssues skips creating a duplicate when a target issue repeats the source marker
    const dupIssueMarker = [
      'Existing mirror',
      formatSyncMeta({ platform: 'github', type: 'issue', id: 10 }),
      formatSyncMeta({ platform: 'github', type: 'issue', id: 10 }),
    ].join('\n')
    const issueComparisons = compareIssues(
      [
        {
          number: 10,
          title: 'Source Issue 10',
          body: 'Source body',
          labels: [],
          state: 'open',
        },
      ],
      [
        {
          number: 99,
          title: 'Source Issue 10',
          body: dupIssueMarker,
          labels: [],
          state: 'open',
        },
      ],
      'github',
      'gitlab',
    )
    expect(issueComparisons).toHaveLength(1)
    expect(issueComparisons[0]?.action).toBe('skip')

    // 2. syncPullRequests skips creating a duplicate when a target PR repeats the source marker
    const dupPRMarker = [
      'Existing PR mirror',
      formatSyncMeta({ platform: 'github', type: 'pr', id: 12 }),
      formatSyncMeta({ platform: 'github', type: 'pr', id: 12 }),
    ].join('\n')
    ghClient.syncPullRequests = mock(async () => [
      {
        id: 12,
        number: 12,
        title: 'Source PR 12',
        description: 'PR body',
        sourceBranch: 'feat/x',
        targetBranch: 'main',
        labels: [],
        state: 'open' as const,
        comments: [],
      },
    ])
    glClient.syncPullRequests = mock(async () => [
      {
        id: 77,
        number: 77,
        title: 'Source PR 12',
        description: dupPRMarker,
        sourceBranch: 'feat/x',
        targetBranch: 'main',
        labels: [],
        state: 'open' as const,
        comments: [],
      },
    ])
    const createdPRs: string[] = []
    glClient.createPullRequest = mock(async (pr: { title: string }) => {
      createdPRs.push(pr.title)
      return 78
    })
    await syncPullRequests(ghClient, glClient)
    expect(createdPRs).toEqual([])

    // 3. syncIssueCommentsOnly skips creating duplicate comments when a target comment has duplicate markers
    //    AND marks all refs from an ambiguous target issue in ambiguousSourceIds regardless of iteration order
    const dupCommentMarker = [
      'Existing comment mirror',
      formatSyncMeta({ platform: 'gitlab', type: 'comment', id: 500 }),
      formatSyncMeta({ platform: 'gitlab', type: 'comment', id: 500 }),
    ].join('\n')
    glClient.syncIssues = mock(async () => [
      {
        number: 1,
        title: 'Ambiguous Pair',
        body: 'source 1',
        labels: [],
        state: 'open' as const,
        comments: [{ id: 400, body: 'should not pair', author: 'a' }],
      },
      {
        number: 2,
        title: 'Clean Pair',
        body: 'source 2',
        labels: [],
        state: 'open' as const,
        comments: [
          { id: 500, body: 'already mirrored with dup marker', author: 'a' },
          { id: 501, body: 'brand new comment', author: 'a' },
        ],
      },
    ])
    ghClient.syncIssues = mock(async () => [
      {
        number: 100,
        title: 'Ambiguous Pair',
        body: formatSyncMeta({ platform: 'gitlab', type: 'issue', id: 1 }),
        labels: [],
        state: 'open' as const,
        comments: [],
      },
      {
        number: 101,
        title: 'Ambiguous Pair',
        body: [
          formatSyncMeta({ platform: 'gitlab', type: 'issue', id: 1 }),
          formatSyncMeta({ platform: 'gitlab', type: 'issue', id: 999 }),
        ].join('\n'),
        labels: [],
        state: 'open' as const,
        comments: [],
      },
      {
        number: 200,
        title: 'Clean Pair',
        body: formatSyncMeta({ platform: 'gitlab', type: 'issue', id: 2 }),
        labels: [],
        state: 'open' as const,
        comments: [],
      },
    ])
    ghClient.issue.fetchIssueCommentsStrict = mock(async (num: number) =>
      num === 200 ? [{ id: 900, author: 'bot', body: dupCommentMarker }] : [],
    )
    const createdComments: Array<{ issueNumber: number; body: string }> = []
    ghClient.issue.createIssueComment = mock(
      async (issueNumber: number, body: string) => {
        createdComments.push({ issueNumber, body })
      },
    )

    await syncIssueCommentsOnly(glClient, ghClient)
    expect(createdComments).toHaveLength(1)
    expect(createdComments[0]?.issueNumber).toBe(200)
    expect(createdComments[0]?.body).toContain('brand new comment')

    // 4. syncPRCommentsOnly skips creating duplicate PR comments when a target comment has duplicate markers
    glClient.syncPullRequests = mock(async () => [
      {
        id: 2,
        number: 2,
        title: 'Clean PR Pair',
        description: 'source pr 2',
        sourceBranch: 'feat/y',
        targetBranch: 'main',
        labels: [],
        state: 'open' as const,
        comments: [
          { id: 600, body: 'already mirrored pr comment', author: 'a' },
          { id: 601, body: 'brand new pr comment', author: 'a' },
        ],
      },
    ])
    ghClient.syncPullRequests = mock(async () => [
      {
        id: 210,
        number: 210,
        title: 'Clean PR Pair',
        description: formatSyncMeta({ platform: 'gitlab', type: 'pr', id: 2 }),
        sourceBranch: 'feat/y',
        targetBranch: 'main',
        labels: [],
        state: 'open' as const,
        comments: [],
      },
    ])
    const dupPRCommentMarker = [
      'Existing PR comment mirror',
      formatSyncMeta({ platform: 'gitlab', type: 'comment', id: 600 }),
      formatSyncMeta({ platform: 'gitlab', type: 'comment', id: 600 }),
    ].join('\n')
    ghClient.pullRequest.fetchPullRequestCommentsStrict = mock(async () => [
      { id: 910, author: 'bot', body: dupPRCommentMarker },
    ])
    const createdPRComments: Array<{ prNumber: number; body: string }> = []
    ghClient.pullRequest.createPullRequestComment = mock(
      async (prNumber: number, body: string) => {
        createdPRComments.push({ prNumber, body })
      },
    )

    await syncPRCommentsOnly(glClient, ghClient)
    expect(createdPRComments).toHaveLength(1)
    expect(createdPRComments[0]?.prNumber).toBe(210)
    expect(createdPRComments[0]?.body).toContain('brand new pr comment')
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
    expect(inlineMigrated).toBe(1)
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
})
