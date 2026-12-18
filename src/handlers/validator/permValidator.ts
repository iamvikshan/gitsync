// src/handlers/validator/permValidator.ts
import { PermissionCheck } from '../../../types'
import { createLogger } from '../../utils/logger'

const log = createLogger('auth')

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
    await log.group(`${platform} permissions (${repoInfo})`, async () => {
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
            log.debug(`${platform} ${check.feature} permissions verified`)
          } catch {
            const errorMessage = `${platform}: ${check.warningMessage}`
            log.setFailed(errorMessage)
            throw new Error(errorMessage)
          }
        }
      }
    })
  }
}
