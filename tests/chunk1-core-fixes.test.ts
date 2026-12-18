import { describe, expect, test, mock, spyOn } from 'bun:test'
import * as core from '@actions/core'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { BranchHelper } from '../src/helpers/branchHelper'
import { IssueHelper } from '../src/helpers/issueHelper'
import { PullRequestHelper } from '../src/helpers/pullRequestHelper'
import { RepoHelper } from '../src/helpers/repoHelper'
import { GitHubClient } from '../src/structures/GitHub'
import { GitLabClient } from '../src/structures/GitLab'
import { loadConfig } from '../src/handlers/loader'
import { validateConfig } from '../src/handlers/validator/configValidator'
import { prepareSourceLink } from '../src/sync/issueSync'
import { syncPullRequests } from '../src/sync/prSync'
import {
  buildGitAuthArgs,
  buildGitLabRemoteUrl,
  execGitSilent,
  redactSecrets,
} from '../src/utils/gitAuth'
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
      paginate: async (
        fn: (params: Record<string, unknown>) => Promise<{ data: unknown[] }>,
        params: Record<string, unknown>,
      ) => (await fn(params)).data,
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
            confidential: false,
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
            confidential: false,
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
      paginate: async (
        fn: (params: Record<string, unknown>) => Promise<{ data: unknown[] }>,
        params: Record<string, unknown>,
      ) => (await fn(params)).data,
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

describe('Finding 3: Git remote URL resolution, token masking, and silent git exec', () => {
  test('builds credential-free GitLab .git remote URL and resolves path via helper', async () => {
    const config = buildConfig({ projectId: 42 })
    config.gitlab.host = 'https://gitlab.example.com/'

    const helper = new BranchHelper(
      {} as never,
      'gitlab',
      { owner: '', repo: '' },
      config,
      async () => 42,
      async () => 'org/subteam/my-repo',
    )

    const resolvedPath = await (
      helper as unknown as {
        resolveGitLabRepoPath: () => Promise<string | null>
      }
    ).resolveGitLabRepoPath()
    expect(resolvedPath).toBe('org/subteam/my-repo')

    const remoteUrl = buildGitLabRemoteUrl(config.gitlab.host, resolvedPath!)
    expect(remoteUrl).toBe('https://gitlab.example.com/org/subteam/my-repo.git')
    expect(remoteUrl).not.toContain(config.gitlab.token!)
  })

  test('masks raw token, percent-encoded variant (@ -> %40), and base64 header via core.setSecret', () => {
    const setSecretSpy = spyOn(core, 'setSecret').mockImplementation(() => {})
    try {
      const token = 'glpat-custom@prefix:secret/123'
      const args = buildGitAuthArgs(
        'https://gitlab.example.com/org/repo.git',
        'oauth2',
        token,
      )

      const expectedBasic = Buffer.from(`oauth2:${token}`, 'utf8').toString(
        'base64',
      )
      expect(args).toEqual([
        '-c',
        `http.https://gitlab.example.com/.extraHeader=Authorization: Basic ${expectedBasic}`,
      ])

      const maskedValues = setSecretSpy.mock.calls.map(c => c[0])
      expect(maskedValues).toContain(token)
      expect(maskedValues).toContain(encodeURIComponent(token))
      expect(maskedValues).toContain(expectedBasic)
      expect(maskedValues).toContain(`Authorization: Basic ${expectedBasic}`)

      const leaked = `fatal: unable to access token=${token} enc=${encodeURIComponent(token)} b64=${expectedBasic}`
      const sanitized = redactSecrets(leaked, [token])
      expect(sanitized).not.toContain(token)
      expect(sanitized).not.toContain(encodeURIComponent(token))
      expect(sanitized).not.toContain(expectedBasic)
    } finally {
      setSecretSpy.mockRestore()
    }
  })

  test('execGitSilent works against a local bare repo and redacts secrets on failure', async () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'gitsync-git-test-'))
    const bareDir = path.join(tmpBase, 'bare.git')
    const workDir = path.join(tmpBase, 'work')
    fs.mkdirSync(bareDir)
    fs.mkdirSync(workDir)

    try {
      await execGitSilent(['init', '--bare'], bareDir)
      await execGitSilent(['init'], workDir)
      await execGitSilent(['remote', 'add', 'origin', bareDir], workDir)

      const gitConfig = fs.readFileSync(
        path.join(workDir, '.git', 'config'),
        'utf8',
      )
      expect(gitConfig).toContain(bareDir)

      await expect(
        execGitSilent(['fetch', 'origin', 'nonexistent-ref-xyz'], workDir, [
          'super@secret',
        ]),
      ).rejects.toThrow('git command failed')
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true })
    }
  })
})

describe('Finding 2: Directional comment gating and target dedupe', () => {
  test('one-way GL -> GH with GL PR comments disabled and GH PR comments enabled fetches and copies zero comments', async () => {
    const config = buildConfig({
      ghPRs: false,
      glPRs: true,
      ghPRComments: true,
      glPRComments: false,
    })

    const mrNotesMock = mock(async () => [
      {
        id: 11,
        body: 'disabled comment',
        author: { username: 'alice' },
        created_at: '2026-01-01T00:00:00Z',
      },
    ])

    const mockGitlab = {
      MergeRequests: {
        all: mock(async () => [
          {
            id: 1,
            iid: 2,
            title: 'GL MR',
            description: 'desc',
            source_branch: 'feat',
            target_branch: 'main',
            labels: [],
            state: 'opened',
          },
        ]),
      },
      MergeRequestNotes: { all: mrNotesMock },
    }

    const glHelper = new PullRequestHelper(
      mockGitlab as never,
      'gitlab',
      { owner: 'gl-user', repo: 'hello-world' },
      config,
      async () => 42,
    )

    const mrs = await glHelper.syncPullRequests()
    expect(mrs).toHaveLength(1)
    expect(mrNotesMock).toHaveBeenCalledTimes(0)
    expect(mrs[0]?.comments).toEqual([])

    // Also verify syncPullRequests strips comments if source somehow had them while source flag is disabled
    const createdPRs: Array<{ comments?: unknown[] }> = []
    const fakeSource = Object.assign(
      Object.create(GitLabClient.prototype) as GitLabClient,
      {
        config,
        syncPullRequests: mock(async () => [
          {
            id: 1,
            number: 2,
            title: 'GL MR',
            description: 'desc',
            sourceBranch: 'feat',
            targetBranch: 'main',
            labels: [],
            state: 'open' as const,
            comments: [
              {
                id: 99,
                body: 'must not leak',
                author: 'alice',
                createdAt: '2026-01-01T00:00:00Z',
              },
            ],
          },
        ]),
      },
    )
    const fakeTarget = Object.assign(
      Object.create(GitHubClient.prototype) as GitHubClient,
      {
        config,
        syncPullRequests: mock(async () => []),
        createPullRequest: mock(async (pr: { comments?: unknown[] }) => {
          createdPRs.push(pr)
        }),
      },
    )

    await syncPullRequests(fakeSource, fakeTarget)
    expect(createdPRs).toHaveLength(1)
    expect(createdPRs[0]?.comments).toEqual([])
  })

  test('one-way GH -> GL with GH issue comments disabled and GL issue comments enabled skips GH comment fetch, while target dedupe fetch still works', async () => {
    const config = buildConfig({
      ghIssues: true,
      glIssues: false,
      ghIssueComments: false,
      glIssueComments: true,
    })

    const ghListComments = mock(async () => ({
      data: [
        {
          id: 1,
          body: 'existing comment',
          user: { login: 'u' },
          created_at: '',
          updated_at: '',
          html_url: '',
        },
      ],
    }))
    const mockOctokit = {
      paginate: async (
        fn: (params: Record<string, unknown>) => Promise<{ data: unknown[] }>,
        params: Record<string, unknown>,
      ) => (await fn(params)).data,
      rest: {
        issues: {
          listForRepo: mock(async () => ({
            data: [
              {
                number: 1,
                title: 'GH issue',
                body: 'body',
                state: 'open',
                labels: [],
              },
            ],
          })),
          listComments: ghListComments,
        },
      },
    }

    const ghHelper = new IssueHelper(
      mockOctokit as never,
      'github',
      { owner: 'octocat', repo: 'hello-world' },
      config,
    )

    const issues = await ghHelper.syncIssues()
    expect(issues).toHaveLength(1)
    expect(ghListComments).toHaveBeenCalledTimes(0)
    expect(issues[0]?.comments).toEqual([])

    // Target-side dedupe calls fetchIssueComments directly and must still fetch even when target flag is false
    const dedupeComments = await ghHelper.fetchIssueComments(1)
    expect(ghListComments).toHaveBeenCalledTimes(1)
    expect(dedupeComments).toHaveLength(1)
  })
})

describe('Finding 5: Namespace casing and non-404 group lookup resilience', () => {
  test('matches personal namespace case-insensitively and ignores surrounding whitespace', async () => {
    const createMock = mock(async () => ({ id: 777 }))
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
          throw Object.assign(new Error('404 Not Found'), {
            response: { status: 404 },
          })
        }),
      },
      Users: {
        showCurrentUser: mock(async () => ({ username: 'vikshan' })),
      },
    }

    const helper = new RepoHelper(mockGitlab as never, 'gitlab', {
      owner: ' Vikshan ',
      repo: 'new-repo',
    })

    const id = await helper.createIfNotExists()
    expect(id).toBe(777)
    expect(createMock).toHaveBeenCalledTimes(1)
  })

  test('falls back with warning on transient non-404 Groups.show error instead of throwing Namespace mismatch', async () => {
    const createMock = mock(async () => ({ id: 888 }))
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
          throw Object.assign(new Error('503 Service Unavailable'), {
            response: { status: 503 },
          })
        }),
      },
      Users: {
        showCurrentUser: mock(async () => ({ username: 'different-user' })),
      },
    }

    const helper = new RepoHelper(mockGitlab as never, 'gitlab', {
      owner: 'private-org',
      repo: 'new-repo',
    })

    const id = await helper.createIfNotExists()
    expect(id).toBe(888)
    expect(createMock).toHaveBeenCalledTimes(1)
  })
})

describe('Finding 4: Concurrent GitLab metadata deduplication and hoisted repoUrl', () => {
  test('deduplicates concurrent resolveProjectInfo calls under Promise.all to a single Projects.show request', async () => {
    const config = buildConfig({ projectId: 12345 })
    const client = new GitLabClient(config, { owner: '', repo: '' })

    const showMock = mock(async () => {
      await new Promise(resolve => setTimeout(resolve, 15))
      return {
        id: 12345,
        path_with_namespace: 'org/team/my-repo',
        web_url: 'https://gitlab.com/org/team/my-repo',
        description: 'concurrent repo',
      }
    })

    ;(
      client as unknown as { gitlab: { Projects: { show: typeof showMock } } }
    ).gitlab = {
      Projects: { show: showMock },
    }

    const results = await Promise.all([
      client.getRepoInfo(),
      client.getRepoInfo(),
      client.getRepoInfo(),
    ])

    expect(showMock).toHaveBeenCalledTimes(1)
    expect(
      results.every(r => r.url === 'https://gitlab.com/org/team/my-repo'),
    ).toBe(true)
  })

  test('hoists getRepoUrl once per syncGitLabIssues call across multiple issues', async () => {
    const config = buildConfig({
      ghIssues: false,
      glIssues: true,
      glIssueComments: true,
      projectId: 42,
    })

    const getRepoUrlMock = mock(async () => {
      throw new Error('503 unavailable')
    })

    const mockGitlab = {
      Issues: {
        all: mock(async () => [
          {
            iid: 1,
            title: 'Issue 1',
            description: '',
            state: 'opened',
            labels: [],
          },
          {
            iid: 2,
            title: 'Issue 2',
            description: '',
            state: 'opened',
            labels: [],
          },
          {
            iid: 3,
            title: 'Issue 3',
            description: '',
            state: 'opened',
            labels: [],
          },
        ]),
      },
      IssueNotes: {
        all: mock(async () => [
          {
            id: 10,
            body: 'note',
            system: false,
            author: { username: 'dev' },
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
      getRepoUrlMock,
    )

    const issues = await glHelper.syncIssues()
    expect(issues).toHaveLength(3)
    expect(getRepoUrlMock).toHaveBeenCalledTimes(1)
  })
})

describe('Finding 1: prepareSourceLink, loader throws, and configValidator PR-only branch auto-enable', () => {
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

  test('loadConfig throws ECFG02 without calling core.setFailed for empty file and non-object YAML config', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitsync-loader-'))
    const emptyPath = path.join(tmpDir, 'empty.yml')
    const arrayPath = path.join(tmpDir, 'array.yml')
    fs.writeFileSync(emptyPath, '   \n\t  ', 'utf8')
    fs.writeFileSync(arrayPath, '- item1\n- item2\n', 'utf8')

    const prevConfigPath = process.env.INPUT_CONFIG_PATH
    const setFailedSpy = spyOn(core, 'setFailed').mockImplementation(() => {})

    try {
      process.env.INPUT_CONFIG_PATH = emptyPath
      await expect(loadConfig()).rejects.toThrow('Empty configuration file')

      process.env.INPUT_CONFIG_PATH = arrayPath
      await expect(loadConfig()).rejects.toThrow(
        'Empty or invalid configuration',
      )

      expect(setFailedSpy).toHaveBeenCalledTimes(0)
    } finally {
      setFailedSpy.mockRestore()
      if (prevConfigPath === undefined) delete process.env.INPUT_CONFIG_PATH
      else process.env.INPUT_CONFIG_PATH = prevConfigPath
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('validateConfig auto-enables branches only when pullRequests.enabled is true, not for issues-only', async () => {
    const prevGhToken = process.env.GITHUB_TOKEN
    const prevGlToken = process.env.GITLAB_TOKEN
    const prevInputGlToken = process.env.INPUT_GITLAB_TOKEN
    process.env.GITHUB_TOKEN = 'gh-token-test'
    process.env.GITLAB_TOKEN = 'gl-token-test'
    process.env.INPUT_GITLAB_TOKEN = 'gl-token-test'

    try {
      const issuesOnly = buildConfig({ ghIssues: true, ghPRs: false })
      issuesOnly.github.sync!.branches.enabled = false
      const validatedIssuesOnly = await validateConfig(issuesOnly)
      expect(validatedIssuesOnly.github.sync?.branches.enabled).toBe(false)

      const prsEnabled = buildConfig({ ghIssues: false, ghPRs: true })
      prsEnabled.github.sync!.branches.enabled = false
      const validatedPrs = await validateConfig(prsEnabled)
      expect(validatedPrs.github.sync?.branches.enabled).toBe(true)
    } finally {
      if (prevGhToken === undefined) delete process.env.GITHUB_TOKEN
      else process.env.GITHUB_TOKEN = prevGhToken
      if (prevGlToken === undefined) delete process.env.GITLAB_TOKEN
      else process.env.GITLAB_TOKEN = prevGlToken
      if (prevInputGlToken === undefined) delete process.env.INPUT_GITLAB_TOKEN
      else process.env.INPUT_GITLAB_TOKEN = prevInputGlToken
    }
  })
})
