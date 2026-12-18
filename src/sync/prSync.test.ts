import { describe, expect, mock, test } from 'bun:test'
import { syncPRComments, syncPRCommentsOnly, syncPullRequests } from './prSync'
import { compareIssues, syncIssueCommentsOnly } from './issueSync'
import { CommentFormatter, getCommentSyncOptions } from '../utils/commentUtils'
import { PullRequestHelper } from '../helpers/pullRequestHelper'
import { formatSyncMeta, parseSyncMeta } from '../utils/syncMetadata'
import { GitHubClient } from '../structures/GitHub'
import { GitLabClient } from '../structures/GitLab'
import { buildConfig, buildEnabledConfig } from '../testUtils'
import { Issue, PullRequest } from '../../types'

describe('prSync', () => {
  test('syncs new comments onto an existing unchanged PR and filters system notes', async () => {
    const config = buildEnabledConfig({ ghPRs: true, ghPRComments: true })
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

  test('skips editing merged target PRs and embeds sync meta on newly created PRs', async () => {
    const config = buildEnabledConfig({ ghPRs: true, ghPRComments: false })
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
    const config = buildEnabledConfig({ ghPRs: true, ghPRComments: false })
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

  test('paginates >100 GitHub PR comments so page-2 synced comment is matched without re-posting', async () => {
    const config = buildEnabledConfig({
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

  test('syncPullRequests isolates per-PR mutation errors and rethrows top-level fetch failures', async () => {
    const config = buildEnabledConfig({ ghPRs: true, ghPRComments: false })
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
})
