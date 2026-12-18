import { describe, expect, mock, spyOn, test } from 'bun:test'
import * as core from '@actions/core'
import { GitLabClient } from './GitLab'
import { getDefaultConfig } from '../utils/defaults'
import { buildConfig } from '../testUtils'

describe('GitLabClient', () => {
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

  test('GitLabClient logs via scoped logger across getProjectId lookup, resolveProjectInfo fallback, and getCommitDetails error path', async () => {
    const debugSpy = spyOn(core, 'debug').mockImplementation(() => {})
    const warnSpy = spyOn(core, 'warning').mockImplementation(() => {})

    try {
      const cfg = getDefaultConfig()
      cfg.gitlab.enabled = true
      cfg.gitlab.token = 'gl-test-token'
      cfg.gitlab.owner = 'gl-org'
      cfg.gitlab.repo = 'demo-repo'

      type GitLabTestHandle = {
        gitlab: {
          Projects: { show: unknown }
          Commits: { show: unknown }
        }
        getProjectId(): Promise<number>
        resolveProjectInfo(): Promise<{
          id: number
          pathWithNamespace: string
          webUrl: string
          description: string | null
        }>
      }

      // 1. Successful getProjectId lookup without configured projectId
      const client = new GitLabClient(cfg, {
        owner: 'gl-org',
        repo: 'demo-repo',
      })
      const handle = client as unknown as GitLabTestHandle
      handle.gitlab.Projects.show = mock(async () => ({
        id: 4242,
        path_with_namespace: 'gl-org/demo-repo',
        web_url: 'https://gitlab.com/gl-org/demo-repo',
      }))
      expect(await handle.getProjectId()).toBe(4242)
      expect(debugSpy).toHaveBeenCalledWith(
        expect.stringContaining('[gitlab] project ID retrieved: 4242'),
      )

      // 2. resolveProjectInfo fallback path when Projects.show fails with owner/repo configured
      const fallbackCfg = structuredClone(cfg)
      fallbackCfg.gitlab.projectId = 4242
      const fallbackClient = new GitLabClient(fallbackCfg, {
        owner: 'gl-org',
        repo: 'demo-repo',
      })
      const fallbackHandle = fallbackClient as unknown as GitLabTestHandle
      fallbackHandle.gitlab.Projects.show = mock(async () => {
        throw new Error('503 Service Unavailable')
      })
      const info = await fallbackHandle.resolveProjectInfo()
      expect(info.pathWithNamespace).toBe('gl-org/demo-repo')
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('[gitlab]'))

      // 3. getCommitDetails error handler logs via scoped logger and returns null
      handle.gitlab.Commits.show = mock(async () => {
        throw new Error('404 Commit Not Found')
      })
      expect(await client.getCommitDetails('deadbeef')).toBeNull()
      expect(debugSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          '[gitlab] Failed to get commit details for deadbeef',
        ),
      )
    } finally {
      debugSpy.mockRestore()
      warnSpy.mockRestore()
    }
  })
})
