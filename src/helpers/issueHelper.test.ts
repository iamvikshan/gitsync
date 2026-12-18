import { describe, expect, mock, test } from 'bun:test'
import { IssueHelper } from './issueHelper'
import { PullRequestHelper } from './pullRequestHelper'
import { GitHubClient } from '../structures/GitHub'
import { GitLabClient } from '../structures/GitLab'
import { buildConfig, buildEnabledConfig } from '../testUtils'
import { Issue } from '../../types'

describe('IssueHelper', () => {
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

  test('bounds GitHub per-issue concurrent comment fetches to concurrency 5', async () => {
    const config = buildEnabledConfig({ ghIssues: true, ghIssueComments: true })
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

  test('closes newly created GitHub issue when source issue state is closed and returns created number', async () => {
    const config = buildEnabledConfig({ ghIssues: true })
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
              confidential: false,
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
})
