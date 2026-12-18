import { describe, expect, mock, test } from 'bun:test'
import {
  compareIssues,
  prepareSourceLink,
  syncIssueComments,
  syncIssueCommentsOnly,
  syncIssues,
} from './issueSync'
import { syncPRCommentsOnly, syncPullRequests } from './prSync'
import { migrateLegacyIssues } from '../migrate/v1ToV2'
import { IssueHelper } from '../helpers/issueHelper'
import { PullRequestHelper } from '../helpers/pullRequestHelper'
import {
  formatSyncMeta,
  parseSyncMeta,
  wrapSyncFooter,
} from '../utils/syncMetadata'
import { GitHubClient } from '../structures/GitHub'
import { GitLabClient } from '../structures/GitLab'
import { buildConfig, buildEnabledConfig } from '../testUtils'
import { Issue, PullRequest } from '../../types'

describe('issueSync', () => {
  test('prepareSourceLink uses /-/issues/ for GitLabClient and /issues/ for GitHubClient', async () => {
    const glStub = Object.assign(
      Object.create(GitLabClient.prototype) as GitLabClient,
      {
        getRepoInfo: async () => ({
          owner: 'org/sub',
          repo: 'proj',
          description: null,
          url: 'https://gitlab.com/org/sub/proj',
        }),
      },
    )

    const ghStub = Object.assign(
      Object.create(GitHubClient.prototype) as GitHubClient,
      {
        getRepoInfo: async () => ({
          owner: 'octocat',
          repo: 'proj',
          description: null,
          url: 'https://github.com/octocat/proj',
        }),
      },
    )

    const issue = {
      number: 17,
      title: 'Broken link',
      body: 'details',
      labels: [],
      state: 'open' as const,
    }

    const glLink = await prepareSourceLink(glStub, issue)
    expect(glLink).toContain('https://gitlab.com/org/sub/proj/-/issues/17')

    const ghLink = await prepareSourceLink(ghStub, issue)
    expect(ghLink).toContain('https://github.com/octocat/proj/issues/17')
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

  test('uses created target issue number, skips target comment fetch on new targets, and skips already-synced comments', async () => {
    const config = buildEnabledConfig({ ghIssues: true, ghIssueComments: true })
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
    const config = buildEnabledConfig({ ghIssues: true, ghIssueComments: true })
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
    const config = buildEnabledConfig({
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
      buildEnabledConfig({ glPRs: true, ghPRs: false, glPRComments: true }),
      { owner: 'gl-user', repo: 'hello-world' },
    )
    const ghTarget = new GitHubClient(
      buildEnabledConfig({ glPRs: true, ghPRs: false, glPRComments: true }),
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

  test('isolates existing-target update/close failures so comments still sync on both issues and PRs', async () => {
    const config = buildEnabledConfig({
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

  test('ignores target comment gitsync:meta marker when platform mismatches sourcePlatform', async () => {
    const config = buildEnabledConfig({ ghIssues: true, ghIssueComments: true })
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

  test('confidential GitLab issues fail closed across fetch, entity compare, legacy migration, and comment-only claim counting', async () => {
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

    // 1. syncGitLabIssues fails closed when confidential is true or omitted, skipping note fetches
    const notesAll = mock(async (_projectId: number, iid: number) => [
      {
        id: iid * 10,
        body: `note on ${iid}`,
        system: false,
        internal: false,
        author: { username: 'alice' },
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
    ])
    const glHelper = new IssueHelper(
      {
        Issues: {
          all: mock(async () => [
            {
              iid: 1,
              title: 'Public',
              description: 'public',
              labels: [],
              state: 'opened',
              confidential: false,
            },
            {
              iid: 2,
              title: 'Confidential',
              description: 'secret',
              labels: [],
              state: 'opened',
              confidential: true,
            },
            {
              iid: 3,
              title: 'Missing Flag',
              description: 'unknown',
              labels: [],
              state: 'opened',
            },
          ]),
        },
        IssueNotes: { all: notesAll },
      } as never,
      'gitlab',
      { owner: 'gl-user', repo: 'hello-world' },
      config,
      async () => 42,
      async () => 'https://gitlab.com/gl-user/hello-world',
    )
    const fetched = await glHelper.syncIssues()
    expect(fetched.map(i => i.confidential)).toEqual([false, true, true])
    expect(notesAll).toHaveBeenCalledTimes(1)
    expect(fetched[0]?.comments).toHaveLength(1)
    expect(fetched[1]?.comments).toEqual([])
    expect(fetched[2]?.comments).toEqual([])

    // 2. compareIssues skips confidential source (GL -> GH) and skips updating confidential target (GH -> GL) without duplicating
    const glToGh = compareIssues(
      [
        {
          number: 2,
          title: 'Secret GL',
          body: 'secret',
          labels: [],
          state: 'open',
          confidential: true,
        },
      ],
      [],
      'gitlab',
      'github',
    )
    expect(glToGh[0]?.action).toBe('skip')
    expect(glToGh[0]?.targetIssue).toBeUndefined()

    const ghToGl = compareIssues(
      [
        {
          number: 10,
          title: 'Updated Public Title',
          body: 'updated public body',
          labels: [],
          state: 'open',
        },
      ],
      [
        {
          number: 20,
          title: 'Confidential GL Copy',
          body: `secret notes\n${formatSyncMeta({ platform: 'github', type: 'issue', id: 10 })}`,
          labels: [],
          state: 'open',
          confidential: true,
        },
      ],
      'github',
      'gitlab',
    )
    expect(ghToGl[0]?.action).toBe('skip')
    expect(ghToGl[0]?.targetIssue?.number).toBe(20)

    // 3. migrateLegacyIssues skips confidential target issues and skips migrating from confidential origin issues
    const ghUpdateIssue = mock(async () => {})
    const glUpdateIssue = mock(async () => {})
    ghClient.updateIssue = ghUpdateIssue as never
    glClient.updateIssue = glUpdateIssue as never

    const legacyMigrated = await migrateLegacyIssues({
      source: glClient,
      target: ghClient,
      sourceIssues: [
        {
          number: 5,
          title: 'Confidential Origin',
          body: 'secret',
          labels: [],
          state: 'open',
          confidential: true,
        },
      ],
      targetIssues: [
        {
          number: 50,
          title: 'Legacy GH Copy',
          body: 'old body\n\n---\n**Synced from GitLab**\n- **Original Issue**: [Confidential Origin](https://gitlab.com/gl-user/hello-world/-/issues/5)',
          labels: [],
          state: 'open',
        },
      ],
      sourcePlatform: 'gitlab',
      targetPlatform: 'github',
      allowReverseMeta: true,
      formatV2Body: async (_client, cleanBody) => cleanBody,
    })
    expect(legacyMigrated).toBe(0)
    expect(ghUpdateIssue).not.toHaveBeenCalled()
    expect(glUpdateIssue).not.toHaveBeenCalled()

    // 4. syncIssueCommentsOnly keeps confidential GL source in claim counting (blocking public peer) and skips writing confidential comments
    const ghCreateComment = mock(async () => {})
    ghClient.issue.createIssueComment = ghCreateComment as never
    ghClient.issue.fetchIssueCommentsStrict = mock(async () => []) as never

    glClient.syncIssues = mock(async () => [
      {
        number: 101,
        title: 'Shared Confidential',
        body: formatSyncMeta({ platform: 'github', type: 'issue', id: 70 }),
        labels: [],
        state: 'open' as const,
        confidential: true,
        comments: [{ id: 1, body: 'secret note', author: 'sec' }],
      },
      {
        number: 102,
        title: 'Shared Confidential',
        body: formatSyncMeta({ platform: 'github', type: 'issue', id: 70 }),
        labels: [],
        state: 'open' as const,
        confidential: false,
        comments: [
          {
            id: 2,
            body: 'public peer blocked by confidential claim',
            author: 'dev',
          },
        ],
      },
      {
        number: 103,
        title: 'Unique Confidential',
        body: formatSyncMeta({ platform: 'github', type: 'issue', id: 71 }),
        labels: [],
        state: 'open' as const,
        confidential: true,
        comments: [{ id: 3, body: 'must never mirror to GH', author: 'sec' }],
      },
    ])
    ghClient.syncIssues = mock(async () => [
      {
        number: 70,
        title: 'Shared Confidential',
        body: 'orig 70',
        labels: [],
        state: 'open' as const,
        comments: [],
      },
      {
        number: 71,
        title: 'Unique Confidential',
        body: 'orig 71',
        labels: [],
        state: 'open' as const,
        comments: [],
      },
    ])

    await syncIssueCommentsOnly(glClient, ghClient)
    expect(ghCreateComment).not.toHaveBeenCalled()

    // 5. GitHub -> GitLab deduplication still fetches target comments on confidential GitLab targets
    const glFetchTargetComments = mock(async () => [
      {
        id: 900,
        author: 'bot',
        body: `existing\n${formatSyncMeta({ platform: 'github', type: 'comment', id: 501 })}`,
      },
    ])
    const glCreateComment = mock(async () => {})
    glClient.issues.fetchIssueCommentsStrict = glFetchTargetComments as never
    glClient.issues.createIssueComment = glCreateComment as never
    glClient.issues.updateIssueComment = mock(async () => {}) as never

    await syncIssueComments(
      ghClient,
      glClient,
      {
        number: 10,
        title: 'Public GH',
        body: 'public',
        labels: [],
        state: 'open',
        comments: [{ id: 501, author: 'alice', body: 'already mirrored' }],
      },
      20,
    )
    expect(glFetchTargetComments).toHaveBeenCalledTimes(1)
    expect(glCreateComment).not.toHaveBeenCalled()
  })

  test('syncIssueCommentsOnly and syncPRCommentsOnly reject marked/contested reverse targets and ambiguous sources while preserving reciprocal markers and code-fenced examples', async () => {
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

    glClient.syncIssues = mock(async () => [
      {
        number: 1,
        title: 'Stale Marked Target',
        body: formatSyncMeta({ platform: 'github', type: 'issue', id: 100 }),
        labels: [],
        state: 'open' as const,
        comments: [{ id: 1, body: 'must not post to 100', author: 'a' }],
      },
      {
        number: 2,
        title: 'Ambiguous Forward Source',
        body: formatSyncMeta({ platform: 'github', type: 'issue', id: 103 }),
        labels: [],
        state: 'open' as const,
        comments: [{ id: 2, body: 'must not post to 103', author: 'a' }],
      },
      {
        number: 3,
        title: 'Contested Target Claim',
        body: formatSyncMeta({ platform: 'github', type: 'issue', id: 101 }),
        labels: [],
        state: 'open' as const,
        comments: [{ id: 3, body: 'must not post to 101', author: 'a' }],
      },
      {
        number: 4,
        title: 'Ambiguous Forward Source',
        body: formatSyncMeta({ platform: 'github', type: 'issue', id: 103 }),
        labels: [],
        state: 'open' as const,
        comments: [{ id: 4, body: 'blocked by #2 claim on 103', author: 'a' }],
      },
      {
        number: 5,
        title: 'Reciprocal Issue',
        body: formatSyncMeta({ platform: 'github', type: 'issue', id: 104 }),
        labels: [],
        state: 'open' as const,
        comments: [{ id: 5, body: 'reciprocal issue comment', author: 'a' }],
      },
      {
        number: 6,
        title: 'Unrelated Marker Type',
        body: formatSyncMeta({ platform: 'github', type: 'issue', id: 105 }),
        labels: [],
        state: 'open' as const,
        comments: [{ id: 6, body: 'must not post to 105', author: 'a' }],
      },
      {
        number: 7,
        title: 'Code Fence Marker',
        body: formatSyncMeta({ platform: 'github', type: 'issue', id: 106 }),
        labels: [],
        state: 'open' as const,
        comments: [{ id: 7, body: 'code fence issue comment', author: 'a' }],
      },
    ])

    ghClient.syncIssues = mock(async () => [
      {
        number: 100,
        title: 'Stale Marked Target',
        body: formatSyncMeta({ platform: 'gitlab', type: 'issue', id: 999 }),
        labels: [],
        state: 'open' as const,
        comments: [],
      },
      {
        number: 101,
        title: 'Contested Target Claim',
        body: formatSyncMeta({ platform: 'gitlab', type: 'issue', id: 2 }),
        labels: [],
        state: 'open' as const,
        comments: [],
      },
      {
        number: 102,
        title: 'Duplicate Target',
        body: formatSyncMeta({ platform: 'gitlab', type: 'issue', id: 2 }),
        labels: [],
        state: 'open' as const,
        comments: [],
      },
      {
        number: 103,
        title: 'Ambiguous Forward Source',
        body: 'unmarked 103',
        labels: [],
        state: 'open' as const,
        comments: [],
      },
      {
        number: 104,
        title: 'Reciprocal Issue',
        body: formatSyncMeta({ platform: 'gitlab', type: 'issue', id: 5 }),
        labels: [],
        state: 'open' as const,
        comments: [],
      },
      {
        number: 105,
        title: 'Unrelated Marker Type',
        body: formatSyncMeta({ platform: 'gitlab', type: 'comment', id: 77 }),
        labels: [],
        state: 'open' as const,
        comments: [],
      },
      {
        number: 106,
        title: 'Code Fence Marker',
        body: `example:\n\`\`\`md\n${formatSyncMeta({ platform: 'gitlab', type: 'issue', id: 888 })}\n\`\`\``,
        labels: [],
        state: 'open' as const,
        comments: [],
      },
    ])

    const postedIssueTargets: number[] = []
    ghClient.issue.fetchIssueCommentsStrict = mock(async () => []) as never
    ghClient.issue.createIssueComment = mock(async (num: number) => {
      postedIssueTargets.push(num)
    }) as never

    await syncIssueCommentsOnly(glClient, ghClient)
    expect(postedIssueTargets).toEqual([104, 106])

    glClient.syncPullRequests = mock(async () => [
      {
        number: 1,
        title: 'Stale Marked PR',
        description: formatSyncMeta({
          platform: 'github',
          type: 'pr',
          id: 200,
        }),
        sourceBranch: 'b1',
        targetBranch: 'main',
        labels: [],
        state: 'open' as const,
        comments: [{ id: 1, body: 'no', author: 'a' }],
      },
      {
        number: 2,
        title: 'Ambiguous PR Source',
        description: formatSyncMeta({
          platform: 'github',
          type: 'pr',
          id: 203,
        }),
        sourceBranch: 'b2',
        targetBranch: 'main',
        labels: [],
        state: 'open' as const,
        comments: [{ id: 2, body: 'no', author: 'a' }],
      },
      {
        number: 3,
        title: 'Contested PR Target',
        description: formatSyncMeta({
          platform: 'github',
          type: 'pr',
          id: 201,
        }),
        sourceBranch: 'b3',
        targetBranch: 'main',
        labels: [],
        state: 'open' as const,
        comments: [{ id: 3, body: 'no', author: 'a' }],
      },
      {
        number: 5,
        title: 'Reciprocal PR',
        description: formatSyncMeta({
          platform: 'github',
          type: 'pr',
          id: 204,
        }),
        sourceBranch: 'b5',
        targetBranch: 'main',
        labels: [],
        state: 'open' as const,
        comments: [{ id: 5, body: 'reciprocal pr comment', author: 'a' }],
      },
      {
        number: 7,
        title: 'Code Fence PR',
        description: formatSyncMeta({
          platform: 'github',
          type: 'pr',
          id: 206,
        }),
        sourceBranch: 'b7',
        targetBranch: 'main',
        labels: [],
        state: 'open' as const,
        comments: [{ id: 7, body: 'code fence pr comment', author: 'a' }],
      },
    ])

    ghClient.syncPullRequests = mock(async () => [
      {
        number: 200,
        title: 'Stale Marked PR',
        description: formatSyncMeta({
          platform: 'gitlab',
          type: 'pr',
          id: 999,
        }),
        sourceBranch: 'b1',
        targetBranch: 'main',
        labels: [],
        state: 'open' as const,
        comments: [],
      },
      {
        number: 201,
        title: 'Contested PR Target',
        description: formatSyncMeta({ platform: 'gitlab', type: 'pr', id: 2 }),
        sourceBranch: 'b3',
        targetBranch: 'main',
        labels: [],
        state: 'open' as const,
        comments: [],
      },
      {
        number: 202,
        title: 'Duplicate PR Target',
        description: formatSyncMeta({ platform: 'gitlab', type: 'pr', id: 2 }),
        sourceBranch: 'b2',
        targetBranch: 'main',
        labels: [],
        state: 'open' as const,
        comments: [],
      },
      {
        number: 203,
        title: 'Ambiguous PR Source',
        description: 'unmarked 203',
        sourceBranch: 'b2',
        targetBranch: 'main',
        labels: [],
        state: 'open' as const,
        comments: [],
      },
      {
        number: 204,
        title: 'Reciprocal PR',
        description: formatSyncMeta({ platform: 'gitlab', type: 'pr', id: 5 }),
        sourceBranch: 'b5',
        targetBranch: 'main',
        labels: [],
        state: 'open' as const,
        comments: [],
      },
      {
        number: 206,
        title: 'Code Fence PR',
        description: `\`\`\`md\n${formatSyncMeta({ platform: 'gitlab', type: 'pr', id: 888 })}\n\`\`\``,
        sourceBranch: 'b7',
        targetBranch: 'main',
        labels: [],
        state: 'open' as const,
        comments: [],
      },
    ])

    const postedPRTargets: number[] = []
    ghClient.pullRequest.fetchPullRequestCommentsStrict = mock(
      async () => [],
    ) as never
    ghClient.pullRequest.createPullRequestComment = mock(
      async (num: number) => {
        postedPRTargets.push(num)
      },
    ) as never

    await syncPRCommentsOnly(glClient, ghClient)
    expect(postedPRTargets).toEqual([204, 206])
  })
})
