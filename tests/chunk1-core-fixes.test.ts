import { describe, expect, test, mock } from 'bun:test'
import { IssueHelper } from '../src/helpers/issueHelper'
import { PullRequestHelper } from '../src/helpers/pullRequestHelper'
import { RepoHelper } from '../src/helpers/repoHelper'
import { GitLabClient } from '../src/structures/GitLab'
import { LabelHelper } from '../src/utils/labelsUtils'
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
  projectId?: number
  gitlabOwner?: string
  gitlabRepo?: string
}): Config {
  const base = getDefaultConfig()
  base.github.enabled = true
  base.github.token = 'gh-test-token'
  base.github.owner = 'octocat'
  base.github.repo = 'hello-world'

  base.gitlab.enabled = true
  base.gitlab.token = 'gl-test-token'
  base.gitlab.host = 'https://gitlab.com'
  base.gitlab.owner = overrides?.gitlabOwner ?? 'gl-user'
  base.gitlab.repo = overrides?.gitlabRepo ?? 'hello-world'
  if (overrides?.projectId !== undefined) {
    base.gitlab.projectId = overrides.projectId
    base.gitlab.owner = ''
    base.gitlab.repo = ''
  }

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

describe('LabelHelper.combineLabels', () => {
  test('preserves GitHub labels whether passed as objects or strings', () => {
    expect(
      LabelHelper.combineLabels(
        [{ name: 'bug' }, { name: 'urgent' }],
        'github',
      ),
    ).toEqual(['bug', 'urgent', 'synced'])

    expect(LabelHelper.combineLabels(['bug', 'urgent'], 'github')).toEqual([
      'bug',
      'urgent',
      'synced',
    ])
  })
})

describe('#96 one-way issue and PR sync direction guards', () => {
  test('one-way GH -> GL fetches both GitHub source issues and GitLab target issues', async () => {
    const config = buildConfig({ ghIssues: true, glIssues: false })

    const mockOctokit = {
      rest: {
        issues: {
          listForRepo: mock(async () => ({
            data: [
              {
                number: 1,
                title: 'GH issue',
                body: 'body',
                state: 'open',
                labels: [{ name: 'bug' }],
              },
            ],
          })),
          listComments: mock(async () => ({ data: [] })),
        },
      },
    }

    const mockGitlab = {
      Issues: {
        all: mock(async () => [
          {
            iid: 10,
            title: 'Existing GL issue',
            description: 'desc',
            state: 'opened',
            labels: ['synced'],
          },
        ]),
      },
      IssueNotes: {
        all: mock(async () => []),
      },
    }

    const ghHelper = new IssueHelper(
      mockOctokit as never,
      'github',
      { owner: 'octocat', repo: 'hello-world' },
      config,
    )
    const glHelper = new IssueHelper(
      mockGitlab as never,
      'gitlab',
      { owner: 'gl-user', repo: 'hello-world' },
      config,
      async () => 42,
      async () => 'https://gitlab.com/gl-user/hello-world',
    )

    const ghIssues = await ghHelper.syncIssues()
    const glIssues = await glHelper.syncIssues()

    expect(ghIssues).toHaveLength(1)
    expect(ghIssues[0]?.labels).toEqual(['bug', 'synced'])
    expect(glIssues).toHaveLength(1)
    expect(glIssues[0]?.title).toBe('Existing GL issue')
  })

  test('fetches GitLab issue comments when only gitlab.sync.issues.comments.enabled is true', async () => {
    const config = buildConfig({
      ghIssues: false,
      glIssues: true,
      ghIssueComments: false,
      glIssueComments: true,
    })

    const notesMock = mock(async () => [
      {
        id: 77,
        body: 'hello from gitlab',
        system: false,
        author: { username: 'gl-dev' },
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
    ])

    const mockGitlab = {
      Issues: {
        all: mock(async () => [
          {
            iid: 5,
            title: 'GL issue',
            description: 'desc',
            state: 'opened',
            labels: [],
          },
        ]),
      },
      IssueNotes: { all: notesMock },
    }

    const glHelper = new IssueHelper(
      mockGitlab as never,
      'gitlab',
      { owner: '', repo: '' },
      config,
      async () => 42,
      async () => 'https://gitlab.com/group/sub/repo',
    )

    const issues = await glHelper.syncIssues()
    expect(notesMock).toHaveBeenCalledTimes(1)
    expect(issues[0]?.comments).toHaveLength(1)
    expect(issues[0]?.comments?.[0]?.sourceUrl).toBe(
      'https://gitlab.com/group/sub/repo/-/issues/5#note_77',
    )
  })

  test('preserves fetched GitLab comments even if repo URL lookup fails', async () => {
    const config = buildConfig({
      ghIssues: false,
      glIssues: true,
      ghIssueComments: false,
      glIssueComments: true,
      projectId: 42,
    })

    const mockGitlab = {
      Issues: {
        all: mock(async () => [
          {
            iid: 5,
            title: 'GL issue',
            description: 'desc',
            state: 'opened',
            labels: [],
          },
        ]),
      },
      IssueNotes: {
        all: mock(async () => [
          {
            id: 88,
            body: 'keep me',
            system: false,
            author: { username: 'gl-dev' },
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
          },
        ]),
      },
    }

    const glHelper = new IssueHelper(
      mockGitlab as never,
      'gitlab',
      { owner: '', repo: '' },
      config,
      async () => 42,
      async () => {
        throw new Error('transient 503')
      },
    )

    const issues = await glHelper.syncIssues()
    expect(issues[0]?.comments).toHaveLength(1)
    expect(issues[0]?.comments?.[0]?.body).toBe('keep me')
    expect(issues[0]?.comments?.[0]?.sourceUrl).toBeUndefined()
  })

  test('does not fetch PR comments when PR comment sync is disabled', async () => {
    const config = buildConfig({
      ghPRs: true,
      glPRs: false,
      ghPRComments: false,
      glPRComments: false,
    })

    const listCommentsMock = mock(async () => ({
      data: [
        {
          id: 1,
          body: 'should not copy',
          user: { login: 'u' },
          created_at: '',
        },
      ],
    }))

    const mockOctokit = {
      rest: {
        pulls: {
          list: mock(async () => ({
            data: [
              {
                id: 100,
                number: 3,
                title: 'Feature PR',
                body: 'desc',
                head: { ref: 'feat' },
                base: { ref: 'main' },
                labels: [{ name: 'enhancement' }],
                state: 'open',
                merged_at: null,
              },
            ],
          })),
          listReviews: mock(async () => ({ data: [] })),
        },
        issues: {
          listComments: listCommentsMock,
        },
      },
    }

    const prHelper = new PullRequestHelper(
      mockOctokit as never,
      'github',
      { owner: 'octocat', repo: 'hello-world' },
      config,
    )

    const prs = await prHelper.syncPullRequests()
    expect(prs).toHaveLength(1)
    expect(listCommentsMock).toHaveBeenCalledTimes(0)
    expect(prs[0]?.comments).toEqual([])
  })
})

describe('#97 GitLab projectId metadata resolution', () => {
  test('resolves nested group owner, repo, and web_url from Projects.show', async () => {
    const config = buildConfig({ projectId: 12345 })
    const client = new GitLabClient(config, { owner: '', repo: '' })

    const showMock = mock(async () => ({
      id: 12345,
      path_with_namespace: 'org/team/my-repo',
      web_url: 'https://gitlab.com/org/team/my-repo',
      description: 'synced repo',
    }))

    ;(
      client as unknown as { gitlab: { Projects: { show: typeof showMock } } }
    ).gitlab = {
      Projects: { show: showMock },
    }

    const info = await client.getRepoInfo()
    expect(info).toEqual({
      owner: 'org/team',
      repo: 'my-repo',
      description: 'synced repo',
      url: 'https://gitlab.com/org/team/my-repo',
    })

    // Second call uses cached metadata
    await client.getRepoInfo()
    expect(showMock).toHaveBeenCalledTimes(1)
  })

  test('throws clearly when projectId-only metadata lookup fails', async () => {
    const config = buildConfig({ projectId: 99999 })
    const client = new GitLabClient(config, { owner: '', repo: '' })

    ;(
      client as unknown as {
        gitlab: { Projects: { show: () => Promise<never> } }
      }
    ).gitlab = {
      Projects: {
        show: async () => {
          throw new Error('500 Internal Server Error')
        },
      },
    }

    await expect(client.getRepoInfo()).rejects.toThrow(
      'Failed to resolve GitLab project metadata for projectId 99999',
    )
  })
})

describe('#4 empty GitLab project creation and namespace guard', () => {
  test('creates GitLab project with initializeWithReadme: false', async () => {
    const createMock = mock(async () => ({ id: 555 }))
    const mockGitlab = {
      Projects: {
        show: mock(async () => {
          throw Object.assign(new Error('404 Not Found'), {
            response: { status: 404 },
          })
        }),
        create: createMock,
      },
      Groups: {
        show: mock(async () => {
          throw new Error('404 Not Found')
        }),
      },
      Users: {
        showCurrentUser: mock(async () => ({ username: 'gl-user' })),
      },
    }

    const helper = new RepoHelper(mockGitlab as never, 'gitlab', {
      owner: 'gl-user',
      repo: 'new-repo',
    })

    const id = await helper.createIfNotExists()
    expect(id).toBe(555)
    expect(createMock).toHaveBeenCalledTimes(1)
    const payload = createMock.mock.calls[0]?.[0] as Record<string, unknown>
    expect(payload.initializeWithReadme).toBe(false)
  })

  test('propagates Namespace mismatch error instead of silently swallowing it', async () => {
    const mockGitlab = {
      Projects: {
        show: mock(async () => {
          throw Object.assign(new Error('404 Not Found'), {
            response: { status: 404 },
          })
        }),
        create: mock(async () => ({ id: 1 })),
      },
      Groups: {
        show: mock(async () => {
          throw new Error('404 Not Found')
        }),
      },
      Users: {
        showCurrentUser: mock(async () => ({ username: 'actual-user' })),
      },
    }

    const helper = new RepoHelper(mockGitlab as never, 'gitlab', {
      owner: 'wrong-user',
      repo: 'new-repo',
    })

    await expect(helper.createIfNotExists()).rejects.toThrow(
      'Namespace mismatch',
    )
  })
})
