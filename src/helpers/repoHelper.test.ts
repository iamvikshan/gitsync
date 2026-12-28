import { describe, expect, mock, test } from 'bun:test'
import { RepoHelper } from './repoHelper'
import { GitHubClient } from '../structures/GitHub'
import { getDefaultConfig } from '../utils/defaults'

const makeGitBeakerError = (status: number, description: string) =>
  new Error(description, {
    cause: {
      description,
      response: { status },
    },
  })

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

  test('falls back with warning on transient non-404 Groups.show error and fails closed to private', async () => {
    const createMock = mock(async (_opts: Record<string, unknown>) => ({
      id: 888,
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
          throw Object.assign(new Error('503 Service Unavailable'), {
            response: { status: 503 },
          })
        }),
      },
      Users: {
        showCurrentUser: mock(async () => ({ username: 'different-user' })),
      },
    }

    const helper = new RepoHelper(
      mockGitlab as never,
      'gitlab',
      {
        owner: 'private-org',
        repo: 'new-repo',
      },
      async () => 'public',
    )

    const id = await helper.createIfNotExists()
    expect(id).toBe(888)
    expect(createMock).toHaveBeenCalledTimes(1)
    const payload = createMock.mock.calls[0]?.[0] as unknown as Record<
      string,
      unknown
    >
    expect(payload.visibility).toBe('private')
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

  test('retries once as private on GitBeaker 400 visibility_level restriction for public and internal visibility', async () => {
    for (const groupVisibility of ['public', 'internal'] as const) {
      let attempt = 0
      const createMock = mock(async (_opts: Record<string, unknown>) => {
        attempt += 1
        if (attempt === 1) {
          throw makeGitBeakerError(
            400,
            JSON.stringify({
              visibility_level: [
                `${groupVisibility} has been restricted by your GitLab administrator`,
              ],
            }),
          )
        }
        return { id: 904 }
      })

      const mockGitlab = {
        Projects: {
          show: mock(async () => {
            throw makeGitBeakerError(404, '404 Project Not Found')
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
        { owner: 'my-group', repo: 'restricted-repo' },
        async () => 'public',
      )

      const id = await helper.createIfNotExists()
      expect(id).toBe(904)
      expect(createMock).toHaveBeenCalledTimes(2)
      const firstPayload = createMock.mock.calls[0]?.[0] as unknown as Record<
        string,
        unknown
      >
      const secondPayload = createMock.mock.calls[1]?.[0] as unknown as Record<
        string,
        unknown
      >
      expect(firstPayload.visibility).toBe(groupVisibility)
      expect(secondPayload.visibility).toBe('private')
    }
  })

  test('does not retry on unrelated 400, 403 mentioning visibility, or 5xx errors', async () => {
    const cases = [
      {
        error: makeGitBeakerError(
          400,
          JSON.stringify({ name: ['has already been taken'] }),
        ),
        expectedMessage: 'conflicts or validation failed',
      },
      {
        error: makeGitBeakerError(
          403,
          'You do not have permission to change project visibility settings',
        ),
        expectedMessage: 'Insufficient permissions',
      },
      {
        error: makeGitBeakerError(500, '500 Internal Server Error'),
        expectedMessage: 'Failed to create project',
      },
    ]

    for (const { error, expectedMessage } of cases) {
      const createMock = mock(async () => {
        throw error
      })
      const mockGitlab = {
        Projects: {
          show: mock(async () => {
            throw makeGitBeakerError(404, '404 Project Not Found')
          }),
          create: createMock,
        },
        Groups: {
          show: mock(async () => {
            throw makeGitBeakerError(404, '404 Group Not Found')
          }),
        },
        Users: {
          showCurrentUser: mock(async () => ({ username: 'gl-user' })),
        },
      }

      const helper = new RepoHelper(
        mockGitlab as never,
        'gitlab',
        { owner: 'gl-user', repo: 'no-retry-repo' },
        async () => 'public',
      )

      await expect(helper.createIfNotExists()).rejects.toThrow(expectedMessage)
      expect(createMock).toHaveBeenCalledTimes(1)
    }
  })

  test('propagates error without further retries when private retry also fails', async () => {
    let attempt = 0
    const createMock = mock(async () => {
      attempt += 1
      if (attempt === 1) {
        throw makeGitBeakerError(
          400,
          JSON.stringify({
            visibility_level: [
              'public has been restricted by your GitLab administrator',
            ],
          }),
        )
      }
      throw makeGitBeakerError(403, '403 Forbidden')
    })

    const mockGitlab = {
      Projects: {
        show: mock(async () => {
          throw makeGitBeakerError(404, '404 Project Not Found')
        }),
        create: createMock,
      },
      Groups: {
        show: mock(async () => {
          throw makeGitBeakerError(404, '404 Group Not Found')
        }),
      },
      Users: {
        showCurrentUser: mock(async () => ({ username: 'gl-user' })),
      },
    }

    const helper = new RepoHelper(
      mockGitlab as never,
      'gitlab',
      { owner: 'gl-user', repo: 'retry-fail-repo' },
      async () => 'public',
    )

    await expect(helper.createIfNotExists()).rejects.toThrow(
      'Insufficient permissions',
    )
    expect(createMock).toHaveBeenCalledTimes(2)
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
