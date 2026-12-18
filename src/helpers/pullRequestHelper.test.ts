import { describe, expect, mock, spyOn, test } from 'bun:test'
import * as core from '@actions/core'
import { PullRequestHelper } from './pullRequestHelper'
import { GitHubClient } from '../structures/GitHub'
import { GitLabClient } from '../structures/GitLab'
import { syncPullRequests } from '../sync/prSync'
import { buildConfig, buildEnabledConfig } from '../testUtils'
import { PullRequest } from '../../types'

describe('PullRequestHelper', () => {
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

  test('hoists getRepoUrl once in syncGitLabMergeRequests and skips getRepoUrl on strict target dedupe', async () => {
    const config = buildEnabledConfig({ glPRs: true, glPRComments: true })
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

  test('PullRequestHelper.createPullRequest strictly creates the PR/MR without posting pr.comments', async () => {
    const config = buildEnabledConfig({ ghPRs: true, glPRs: true })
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
})
