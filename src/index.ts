// index.ts

import { createLogger } from './utils/logger'

import { getConfig } from './config'
import { syncBranches, syncBranchesBidirectional } from './sync/branchSync'
import {
  buildSocialOperations,
  executeSocialOperations,
} from './sync/socialSync'
import { syncReleases } from './sync/releaseSync'
import { ClientManager } from './structures/clientManager'
import { syncTags } from './sync/tagSync'
import { MetadataSync } from './sync/metadataSync'

const log = createLogger('sync')

async function run(): Promise<void> {
  try {
    // Enhanced startup logging
    log.info('starting repository sync')

    // Load configuration
    const config = await getConfig()

    // Use ClientManager to get client instances
    const githubClient = ClientManager.getGitHubClient(config)
    const gitlabClient = ClientManager.getGitLabClient(config)

    // validate permissions
    if (config.github.enabled) {
      await githubClient.validateAccess()
    }
    if (config.gitlab.enabled) {
      await gitlabClient.validateAccess()
    }

    // Determine if any sync operations are configured
    const hasGitHubSync = config.github.enabled && config.github.sync
    const hasGitLabSync = config.gitlab.enabled && config.gitlab.sync
    const hasBothPlatforms = config.github.enabled && config.gitlab.enabled

    if (hasGitHubSync || hasGitLabSync) {
      if (hasGitHubSync && hasGitLabSync) {
        log.info('direction: bidirectional (GitHub <-> GitLab)')
      } else if (hasGitHubSync) {
        log.info('direction: GitHub -> GitLab')
      } else {
        log.info('direction: GitLab -> GitHub')
      }

      // Sync operations organized by chronological dependencies
      // CRITICAL: Branches must be synced first (foundation)
      // HIGH: Tags and Releases depend on branch history
      // MEDIUM: PRs and Issues can run in parallel after core sync

      const coreOperations: {
        name: string
        enabled: boolean
        operation: () => Promise<void>
      }[] = [
        // PHASE 1: Repository Metadata Sync (silent and lightweight)
        {
          name: 'Repository Metadata Sync',
          enabled: hasBothPlatforms, // Only when both platforms are enabled
          operation: async () => {
            const metadataSync = new MetadataSync(githubClient, gitlabClient)
            await metadataSync.syncDescription()
          },
        },
        // PHASE 1: Branches (CRITICAL - must run first, with improved bidirectional sync)
        {
          name: 'branches (bidirectional)',
          enabled:
            hasBothPlatforms &&
            (config.github.sync?.branches.enabled || false) &&
            (config.gitlab.sync?.branches.enabled || false),
          operation: async () => {
            await syncBranchesBidirectional(githubClient, gitlabClient)
          },
        },
        // Fallback to unidirectional sync if only one direction is enabled
        {
          name: 'branches (GitHub -> GitLab)',
          enabled:
            hasBothPlatforms &&
            (config.github.sync?.branches.enabled || false) &&
            !(config.gitlab.sync?.branches.enabled || false),
          operation: async () => {
            await syncBranches(githubClient, gitlabClient)
          },
        },
        {
          name: 'branches (GitLab -> GitHub)',
          enabled:
            hasBothPlatforms &&
            !(config.github.sync?.branches.enabled || false) &&
            (config.gitlab.sync?.branches.enabled || false),
          operation: async () => {
            await syncBranches(gitlabClient, githubClient)
          },
        },
      ]

      const tagOperations: {
        name: string
        enabled: boolean
        operation: () => Promise<void>
      }[] = [
        // PHASE 2: Tags (HIGH - depend on branch history)
        {
          name: 'tags (GitHub -> GitLab)',
          enabled:
            hasBothPlatforms && (config.github.sync?.tags.enabled || false),
          operation: async () => {
            await syncTags(githubClient, gitlabClient)
          },
        },
        {
          name: 'tags (GitLab -> GitHub)',
          enabled:
            hasBothPlatforms && (config.gitlab.sync?.tags.enabled || false),
          operation: async () => {
            await syncTags(gitlabClient, githubClient)
          },
        },
      ]

      const releaseOperations: {
        name: string
        enabled: boolean
        operation: () => Promise<void>
      }[] = [
        // PHASE 3: Releases (HIGH - depend on tags)
        {
          name: 'releases (GitHub -> GitLab)',
          enabled:
            hasBothPlatforms && (config.github.sync?.releases.enabled || false),
          operation: async () => {
            await syncReleases(githubClient, gitlabClient)
          },
        },
        {
          name: 'releases (GitLab -> GitHub)',
          enabled:
            hasBothPlatforms && (config.gitlab.sync?.releases.enabled || false),
          operation: async () => {
            await syncReleases(gitlabClient, githubClient)
          },
        },
      ]

      const {
        entityOperations: socialEntityOperations,
        commentOnlyOperations: socialCommentOperations,
      } = buildSocialOperations(config, githubClient, gitlabClient)
      const socialOperations = [
        ...socialEntityOperations,
        ...socialCommentOperations,
      ]

      // Execute sync operations in chronological order
      const allOperations = [
        ...coreOperations,
        ...tagOperations,
        ...releaseOperations,
        ...socialOperations,
      ]
      const enabledOperations = allOperations.filter(op => op.enabled)

      if (enabledOperations.length === 0) {
        log.warning('no sync operations are enabled')
        return
      }

      log.debug(`scheduled ${enabledOperations.length} sync operations`)

      // Execute operations in phases to respect dependencies
      const results: Array<{
        name: string
        status: 'success' | 'failed'
        error?: string
      }> = []

      // PHASE 1: Core operations (branches) - sequential within phase
      const enabledCoreOps = coreOperations.filter(op => op.enabled)
      if (enabledCoreOps.length > 0) {
        log.debug('phase 1: branches')
        for (const syncOp of enabledCoreOps) {
          try {
            // Skip logging for silent metadata sync
            if (syncOp.name !== 'Repository Metadata Sync') {
              log.debug(`starting ${syncOp.name}`)
            }
            await syncOp.operation()
            if (syncOp.name !== 'Repository Metadata Sync') {
              log.info(`completed ${syncOp.name}`)
            }
            results.push({ name: syncOp.name, status: 'success' })
          } catch (error) {
            const errorMessage =
              error instanceof Error ? error.message : String(error)
            // Skip error logging for silent metadata sync
            if (syncOp.name !== 'Repository Metadata Sync') {
              log.error(`failed ${syncOp.name}: ${errorMessage}`)
            }
            results.push({
              name: syncOp.name,
              status: 'failed',
              error: errorMessage,
            })
          }
        }
      }

      // PHASE 2: Tag operations - parallel within phase
      const enabledTagOps = tagOperations.filter(op => op.enabled)
      if (enabledTagOps.length > 0) {
        log.debug('phase 2: tags')
        const tagResults = await Promise.allSettled(
          enabledTagOps.map(async syncOp => {
            try {
              log.debug(`starting ${syncOp.name}`)
              await syncOp.operation()
              log.info(`completed ${syncOp.name}`)
              return { name: syncOp.name, status: 'success' as const }
            } catch (error) {
              const errorMessage =
                error instanceof Error ? error.message : String(error)
              log.error(`failed ${syncOp.name}: ${errorMessage}`)
              return {
                name: syncOp.name,
                status: 'failed' as const,
                error: errorMessage,
              }
            }
          }),
        )
        results.push(
          ...tagResults.map(r =>
            r.status === 'fulfilled'
              ? r.value
              : {
                  name: 'tag-sync',
                  status: 'failed' as const,
                  error:
                    r.reason instanceof Error
                      ? r.reason.message
                      : String(r.reason),
                },
          ),
        )
      }

      // PHASE 3: Release operations - parallel within phase
      const enabledReleaseOps = releaseOperations.filter(op => op.enabled)
      if (enabledReleaseOps.length > 0) {
        log.debug('phase 3: releases')
        const releaseResults = await Promise.allSettled(
          enabledReleaseOps.map(async syncOp => {
            try {
              log.debug(`starting ${syncOp.name}`)
              await syncOp.operation()
              log.info(`completed ${syncOp.name}`)
              return { name: syncOp.name, status: 'success' as const }
            } catch (error) {
              const errorMessage =
                error instanceof Error ? error.message : String(error)
              log.error(`failed ${syncOp.name}: ${errorMessage}`)
              return {
                name: syncOp.name,
                status: 'failed' as const,
                error: errorMessage,
              }
            }
          }),
        )
        results.push(
          ...releaseResults.map(r =>
            r.status === 'fulfilled'
              ? r.value
              : {
                  name: 'release-sync',
                  status: 'failed' as const,
                  error:
                    r.reason instanceof Error
                      ? r.reason.message
                      : String(r.reason),
                },
          ),
        )
      }

      // PHASE 4: Social operations (entity sync first, then decoupled comment-only passes)
      const enabledSocialOps = socialOperations.filter(op => op.enabled)
      if (enabledSocialOps.length > 0) {
        log.info(
          'Phase 4: Social feature synchronization (PRs, Issues & Comments)',
        )
        const socialResults = await executeSocialOperations(
          socialEntityOperations,
          socialCommentOperations,
        )
        results.push(...socialResults)
      }

      // Report results
      const successful = results.filter(r => r.status === 'success')
      const failed = results.filter(r => r.status === 'failed')

      log.info(
        `completed: ${successful.length}/${results.length} operations succeeded`,
      )
      if (failed.length > 0) {
        log.warning(`${failed.length} operations failed`)
        // Don't fail the entire action if some operations fail, just warn
      }

      log.debug('all operations finished without errors')
    } else {
      log.warning('sync skipped: no sync entities enabled on either platform')
    }

    log.debug('sync run exited')
    log.debug('repository sync finished')
  } catch (error) {
    log.debug('sync run exited')

    if (error instanceof Error) {
      log.setFailed(
        error.stack
          ? `sync failed: ${error.message}\n${error.stack}`
          : `sync failed: ${error.message}`,
      )
    } else {
      log.setFailed('unexpected error during synchronization')
    }

    log.debug('sync run exited')
  }
}

run()
