import { getDefaultConfig } from './utils/defaults'
import { Config } from '../types'

export interface TestConfigOverrides {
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
  format?: 'quoted' | 'inline' | 'minimal'
  includeSourceLink?: boolean
  includeAuthor?: boolean
}

function createBaseTestConfig(
  defaultEnabled: boolean,
  overrides?: TestConfigOverrides,
): Config {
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
    base.github.sync.issues.enabled = overrides?.ghIssues ?? defaultEnabled
    if (base.github.sync.issues.comments) {
      base.github.sync.issues.comments.enabled =
        overrides?.ghIssueComments ?? defaultEnabled
      if (base.github.sync.issues.comments.attribution) {
        if (overrides?.format !== undefined) {
          base.github.sync.issues.comments.attribution.format = overrides.format
        }
        if (overrides?.includeSourceLink !== undefined) {
          base.github.sync.issues.comments.attribution.includeSourceLink =
            overrides.includeSourceLink
        }
        if (overrides?.includeAuthor !== undefined) {
          base.github.sync.issues.comments.attribution.includeAuthor =
            overrides.includeAuthor
        }
      }
    }
    base.github.sync.pullRequests.enabled = overrides?.ghPRs ?? defaultEnabled
    if (base.github.sync.pullRequests.comments) {
      base.github.sync.pullRequests.comments.enabled =
        overrides?.ghPRComments ?? defaultEnabled
    }
  }

  if (base.gitlab.sync) {
    base.gitlab.sync.issues.enabled = overrides?.glIssues ?? defaultEnabled
    if (base.gitlab.sync.issues.comments) {
      base.gitlab.sync.issues.comments.enabled =
        overrides?.glIssueComments ?? defaultEnabled
    }
    base.gitlab.sync.pullRequests.enabled = overrides?.glPRs ?? defaultEnabled
    if (base.gitlab.sync.pullRequests.comments) {
      base.gitlab.sync.pullRequests.comments.enabled =
        overrides?.glPRComments ?? defaultEnabled
    }
  }

  return base
}

export function buildConfig(overrides?: TestConfigOverrides): Config {
  return createBaseTestConfig(false, overrides)
}

export function buildEnabledConfig(overrides?: TestConfigOverrides): Config {
  return createBaseTestConfig(true, overrides)
}
