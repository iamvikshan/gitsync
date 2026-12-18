import { describe, expect, mock, test } from 'bun:test'
import { RepoHelper } from './repoHelper'
import { buildConfig } from '../testUtils'

describe('RepoHelper', () => {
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
