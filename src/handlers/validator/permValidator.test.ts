import { describe, expect, test, mock } from 'bun:test'
import { PermissionValidator } from './permValidator'

describe('PermissionValidator', () => {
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
})
