// src/handlers/validator/permValidator.ts
import { PermissionCheck } from '../../../types'
import * as core from '@actions/core'

type SyncFeatureMap = Record<
  string,
  { enabled?: boolean; comments?: { enabled?: boolean } }
>

function getFeatureConfig(record: SyncFeatureMap | undefined, feature: string) {
  if (!record) return undefined
  return (
    record[feature] ??
    (feature === 'mergeRequests' ? record['pullRequests'] : undefined)
  )
}

export class PermissionValidator {
  static async validatePlatformPermissions(
    platform: 'github' | 'gitlab',
    checks: PermissionCheck[],
    sync: unknown,
    repoInfo: string,
    peerSync?: unknown,
    peerEnabled = true,
  ): Promise<void> {
    core.startGroup(`🔍 ${platform.toUpperCase()} Permissions Validation`)
    core.info(
      `\x1b[36mValidating ${platform} permissions for: ${repoInfo}\x1b[0m`,
    )

    const syncRecord = sync as SyncFeatureMap | undefined
    const peerSyncRecord = peerEnabled
      ? (peerSync as SyncFeatureMap | undefined)
      : undefined

    for (const check of checks) {
      const ownFeature = getFeatureConfig(syncRecord, check.feature)
      const peerFeature = getFeatureConfig(peerSyncRecord, check.feature)
      if (
        ownFeature?.enabled ||
        ownFeature?.comments?.enabled ||
        peerFeature?.enabled ||
        peerFeature?.comments?.enabled
      ) {
        try {
          await check.check()
          core.info(`\x1b[32m✓ ${check.feature} permissions verified\x1b[0m`)
        } catch {
          const errorMessage = `${platform}: ${check.warningMessage}`
          core.setFailed(`\x1b[31m✖ ${errorMessage}\x1b[0m`)
          throw new Error(errorMessage)
        }
      }
    }

    core.endGroup()
  }
}
