import { describe, expect, spyOn, test } from 'bun:test'
import * as core from '@actions/core'
import { validateConfig } from './configValidator'
import { TokenManager } from './tokenManager'
import { getDefaultConfig } from '../../utils/defaults'
import { buildConfig } from '../../testUtils'

describe('validateConfig', () => {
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

  test('validateConfig requires tokens when missing, honors config-supplied github/gitlab tokens with setSecret, and prefers action inputs', async () => {
    const prevGh = process.env.GITHUB_TOKEN
    const prevGl = process.env.GITLAB_TOKEN
    const prevInputGh = process.env['INPUT_GITHUB_TOKEN']
    const prevInputGl = process.env['INPUT_GITLAB_TOKEN']
    const secrets: string[] = []
    const secretSpy = spyOn(core, 'setSecret').mockImplementation(val => {
      secrets.push(val)
    })
    const exportSpy = spyOn(core, 'exportVariable').mockImplementation(() => {})
    const loadEnvSpy = spyOn(
      TokenManager as unknown as { loadEnvFile: () => void },
      'loadEnvFile',
    ).mockImplementation(() => {})
    try {
      delete process.env.GITHUB_TOKEN
      delete process.env['INPUT_GITHUB_TOKEN']
      delete process.env.GITLAB_TOKEN
      delete process.env['INPUT_GITLAB_TOKEN']

      // Missing both config and input GitLab token -> fails with EVAL01
      const missingGlConfig = buildConfig({
        ghIssues: true,
        ghIssueComments: true,
        glIssues: false,
        glIssueComments: true,
      })
      missingGlConfig.gitlab.token = ''
      await expect(validateConfig(missingGlConfig)).rejects.toThrow('[EVAL01]')

      // Config-only tokens (both GitHub and GitLab) pass validation and are masked via core.setSecret
      const configOnly = buildConfig({
        ghIssues: true,
        ghIssueComments: true,
        glIssues: false,
        glIssueComments: true,
      })
      configOnly.github.token = 'cfg-gh-secret'
      configOnly.gitlab.token = 'cfg-gl-secret'
      const validatedConfigOnly = await validateConfig(configOnly)
      expect(validatedConfigOnly.github.token).toBe('cfg-gh-secret')
      expect(validatedConfigOnly.gitlab.token).toBe('cfg-gl-secret')
      expect(secrets).toContain('cfg-gh-secret')
      expect(secrets).toContain('cfg-gl-secret')

      // Action input takes precedence over config-supplied token
      process.env['INPUT_GITLAB_TOKEN'] = 'input-gl-secret'
      const validatedPrecedence = await validateConfig(configOnly)
      expect(validatedPrecedence.gitlab.token).toBe('input-gl-secret')
      expect(validatedPrecedence.gitlab.sync?.issues?.comments?.enabled).toBe(
        true,
      )
    } finally {
      secretSpy.mockRestore()
      exportSpy.mockRestore()
      loadEnvSpy.mockRestore()
      if (prevGh === undefined) delete process.env.GITHUB_TOKEN
      else process.env.GITHUB_TOKEN = prevGh
      if (prevGl === undefined) delete process.env.GITLAB_TOKEN
      else process.env.GITLAB_TOKEN = prevGl
      if (prevInputGh === undefined) delete process.env['INPUT_GITHUB_TOKEN']
      else process.env['INPUT_GITHUB_TOKEN'] = prevInputGh
      if (prevInputGl === undefined) delete process.env['INPUT_GITLAB_TOKEN']
      else process.env['INPUT_GITLAB_TOKEN'] = prevInputGl
      process.exitCode = 0
    }
  })

  test('validateConfig auto-enables branches for PRs and tags for releases, but not branches for issues', async () => {
    const prevGh = process.env.GITHUB_TOKEN
    const prevGl = process.env.INPUT_GITLAB_TOKEN
    const prevGlEnv = process.env.GITLAB_TOKEN

    try {
      process.env.GITHUB_TOKEN = 'gh-test-token'
      process.env.INPUT_GITLAB_TOKEN = 'gl-test-token'

      const issueOnly = getDefaultConfig()
      issueOnly.github.enabled = true
      issueOnly.github.owner = 'octocat'
      issueOnly.github.repo = 'hello-world'
      issueOnly.gitlab.enabled = true
      issueOnly.gitlab.owner = 'gl-user'
      issueOnly.gitlab.repo = 'hello-world'
      issueOnly.github.sync!.issues.enabled = true
      issueOnly.github.sync!.branches.enabled = false
      issueOnly.github.sync!.pullRequests.enabled = false

      const validatedIssues = await validateConfig(issueOnly)
      expect(validatedIssues.github.sync?.branches?.enabled).toBe(false)

      const prAndRelease = getDefaultConfig()
      prAndRelease.github.enabled = true
      prAndRelease.github.owner = 'octocat'
      prAndRelease.github.repo = 'hello-world'
      prAndRelease.gitlab.enabled = true
      prAndRelease.gitlab.owner = 'gl-user'
      prAndRelease.gitlab.repo = 'hello-world'
      prAndRelease.github.sync!.pullRequests.enabled = true
      prAndRelease.github.sync!.branches.enabled = false
      prAndRelease.github.sync!.releases.enabled = true
      prAndRelease.github.sync!.tags.enabled = false

      const validatedPR = await validateConfig(prAndRelease)
      expect(validatedPR.github.sync?.branches?.enabled).toBe(true)
      expect(validatedPR.github.sync?.tags?.enabled).toBe(true)
    } finally {
      if (prevGh === undefined) delete process.env.GITHUB_TOKEN
      else process.env.GITHUB_TOKEN = prevGh
      if (prevGl === undefined) delete process.env.INPUT_GITLAB_TOKEN
      else process.env.INPUT_GITLAB_TOKEN = prevGl
      if (prevGlEnv === undefined) delete process.env.GITLAB_TOKEN
      else process.env.GITLAB_TOKEN = prevGlEnv
      process.exitCode = 0
    }
  })
})
