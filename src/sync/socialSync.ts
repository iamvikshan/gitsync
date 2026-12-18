import { createLogger } from '../utils/logger'

import { Config } from '../../types'
import { GitHubClient } from '../structures/GitHub'
import { GitLabClient } from '../structures/GitLab'
import { syncIssues, syncIssueCommentsOnly } from './issueSync'
import { syncPullRequests, syncPRCommentsOnly } from './prSync'

const log = createLogger('sync')

export interface SyncOperation {
  name: string
  enabled: boolean
  operation: () => Promise<void>
}

export interface SyncOperationResult {
  name: string
  status: 'success' | 'failed'
  error?: string
}

export function buildSocialOperations(
  config: Config,
  githubClient: GitHubClient,
  gitlabClient: GitLabClient,
): {
  entityOperations: SyncOperation[]
  commentOnlyOperations: SyncOperation[]
} {
  const hasBothPlatforms = Boolean(
    config.github.enabled && config.gitlab.enabled,
  )

  const ghPRsEnabled = Boolean(config.github.sync?.pullRequests.enabled)
  const glPRsEnabled = Boolean(config.gitlab.sync?.pullRequests.enabled)
  const ghPRCommentsEnabled = Boolean(
    config.github.sync?.pullRequests.comments?.enabled,
  )
  const glPRCommentsEnabled = Boolean(
    config.gitlab.sync?.pullRequests.comments?.enabled,
  )

  const ghIssuesEnabled = Boolean(config.github.sync?.issues.enabled)
  const glIssuesEnabled = Boolean(config.gitlab.sync?.issues.enabled)
  const ghIssueCommentsEnabled = Boolean(
    config.github.sync?.issues.comments?.enabled,
  )
  const glIssueCommentsEnabled = Boolean(
    config.gitlab.sync?.issues.comments?.enabled,
  )

  const entityOperations: SyncOperation[] = [
    {
      name: 'Pull Requests (GitHub -> GitLab)',
      enabled: hasBothPlatforms && ghPRsEnabled,
      operation: async () => {
        await syncPullRequests(githubClient, gitlabClient)
      },
    },
    {
      name: 'Pull Requests (GitLab -> GitHub)',
      enabled: hasBothPlatforms && glPRsEnabled,
      operation: async () => {
        await syncPullRequests(gitlabClient, githubClient)
      },
    },
    {
      name: 'Issues (GitHub -> GitLab)',
      enabled: hasBothPlatforms && ghIssuesEnabled,
      operation: async () => {
        await syncIssues(githubClient, gitlabClient)
      },
    },
    {
      name: 'Issues (GitLab -> GitHub)',
      enabled: hasBothPlatforms && glIssuesEnabled,
      operation: async () => {
        await syncIssues(gitlabClient, githubClient)
      },
    },
  ]

  // Decoupled comment-only passes run when comments are enabled in a direction
  // whose parent entity sync is disabled (e.g., bidirectional comments on a
  // unidirectional issue/PR sync).
  const commentOnlyOperations: SyncOperation[] = [
    {
      name: 'Pull Request Comments (GitHub -> GitLab)',
      enabled: hasBothPlatforms && !ghPRsEnabled && ghPRCommentsEnabled,
      operation: async () => {
        await syncPRCommentsOnly(githubClient, gitlabClient)
      },
    },
    {
      name: 'Pull Request Comments (GitLab -> GitHub)',
      enabled: hasBothPlatforms && !glPRsEnabled && glPRCommentsEnabled,
      operation: async () => {
        await syncPRCommentsOnly(gitlabClient, githubClient)
      },
    },
    {
      name: 'Issue Comments (GitHub -> GitLab)',
      enabled: hasBothPlatforms && !ghIssuesEnabled && ghIssueCommentsEnabled,
      operation: async () => {
        await syncIssueCommentsOnly(githubClient, gitlabClient)
      },
    },
    {
      name: 'Issue Comments (GitLab -> GitHub)',
      enabled: hasBothPlatforms && !glIssuesEnabled && glIssueCommentsEnabled,
      operation: async () => {
        await syncIssueCommentsOnly(gitlabClient, githubClient)
      },
    },
  ]

  return { entityOperations, commentOnlyOperations }
}

async function runOperationBatch(
  operations: SyncOperation[],
): Promise<SyncOperationResult[]> {
  const results: SyncOperationResult[] = []

  // Run sequentially within Phase 4 so opposite directions do not race on
  // newly created issues/PRs or their comments.
  for (const syncOp of operations) {
    try {
      log.debug(`starting ${syncOp.name}`)
      await syncOp.operation()
      log.info(`completed ${syncOp.name}`)
      results.push({ name: syncOp.name, status: 'success' })
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error)
      log.error(`failed ${syncOp.name}: ${errorMessage}`)
      results.push({
        name: syncOp.name,
        status: 'failed',
        error: errorMessage,
      })
    }
  }

  return results
}

export async function executeSocialOperations(
  entityOperations: SyncOperation[],
  commentOnlyOperations: SyncOperation[],
): Promise<SyncOperationResult[]> {
  const enabledEntityOps = entityOperations.filter(op => op.enabled)
  const enabledCommentOps = commentOnlyOperations.filter(op => op.enabled)

  const results: SyncOperationResult[] = []

  if (enabledEntityOps.length > 0) {
    results.push(...(await runOperationBatch(enabledEntityOps)))
  }

  if (enabledCommentOps.length > 0) {
    results.push(...(await runOperationBatch(enabledCommentOps)))
  }

  return results
}
