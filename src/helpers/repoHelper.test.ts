import { describe, expect, mock, test } from 'bun:test'
import { RepoHelper } from './repoHelper'
import { GitHubClient } from '../structures/GitHub'
import { getDefaultConfig } from '../utils/defaults'

describe('RepoHelper', () => {
  test('creates GitLab project with initializeWithReadme: false', async () => {
    const createMock = mock(async (_opts: Record<string, unknown>) => ({
      id: 555,
    }))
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
    const payload = createMock.mock.calls[0]?.[0] as unknown as Record<
      string,
      unknown
    >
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

  test('creates public GitLab project when resolveVisibility returns public', async () => {
    const createMock = mock(async (_opts: Record<string, unknown>) => ({
      id: 901,
    }))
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
        showCurrentUser: mock(async () => ({ username: 'gl-user' })),
      },
    }

    const helper = new RepoHelper(
      mockGitlab as never,
      'gitlab',
      { owner: 'gl-user', repo: 'public-repo' },
      async () => 'public',
    )

    const id = await helper.createIfNotExists()
    expect(id).toBe(901)
    expect(createMock).toHaveBeenCalledTimes(1)
    const payload = createMock.mock.calls[0]?.[0] as unknown as Record<
      string,
      unknown
    >
    expect(payload.visibility).toBe('public')
  })

  test('fails closed to private when resolveVisibility throws', async () => {
    const createMock = mock(async (_opts: Record<string, unknown>) => ({
      id: 902,
    }))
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
        showCurrentUser: mock(async () => ({ username: 'gl-user' })),
      },
    }

    const helper = new RepoHelper(
      mockGitlab as never,
      'gitlab',
      { owner: 'gl-user', repo: 'fallback-repo' },
      async () => {
        throw new Error('GitHub API 503')
      },
    )

    const id = await helper.createIfNotExists()
    expect(id).toBe(902)
    const payload = createMock.mock.calls[0]?.[0] as unknown as Record<
      string,
      unknown
    >
    expect(payload.visibility).toBe('private')
  })

  test('clamps public visibility to group visibility when target GitLab group is private or internal', async () => {
    for (const groupVisibility of ['private', 'internal', 'public'] as const) {
      const createMock = mock(async (_opts: Record<string, unknown>) => ({
        id: 903,
      }))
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
          show: mock(async () => ({ id: 42, visibility: groupVisibility })),
        },
        Users: {
          showCurrentUser: mock(async () => ({ username: 'gl-user' })),
        },
      }

      const helper = new RepoHelper(
        mockGitlab as never,
        'gitlab',
        { owner: 'my-group', repo: 'group-repo' },
        async () => 'public',
      )

      const id = await helper.createIfNotExists()
      expect(id).toBe(903)
      const payload = createMock.mock.calls[0]?.[0] as unknown as Record<
        string,
        unknown
      >
      expect(payload.namespaceId).toBe(42)
      expect(payload.visibility).toBe(groupVisibility)
    }
  })

  test('GitHubClient.getVisibility returns public for public repo, private for private repo, and fails closed on error', async () => {
    const cfg = getDefaultConfig()
    cfg.github.enabled = true
    cfg.github.token = 'gh-test-token'

    const client = new GitHubClient(cfg, { owner: 'octocat', repo: 'demo' })
    const handle = client as unknown as {
      octokit: {
        rest: { repos: { get: () => Promise<{ data: { private?: boolean } }> } }
      }
    }

    handle.octokit.rest.repos.get = mock(async () => ({
      data: { private: false },
    }))
    expect(await client.getVisibility()).toBe('public')

    handle.octokit.rest.repos.get = mock(async () => ({
      data: { private: true },
    }))
    expect(await client.getVisibility()).toBe('private')

    handle.octokit.rest.repos.get = mock(async () => {
      throw new Error('500 Internal Server Error')
    })
    expect(await client.getVisibility()).toBe('private')
  })
})
