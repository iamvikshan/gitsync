import * as core from '@actions/core'
import { Config } from '../../types'
import { createLogger } from '../utils/logger'

const log = createLogger('config')

// Helper function to get input that works with both core.getInput and process.env
export function getActionInput(name: string, required = false): string {
  // Try getting from environment first (composite actions)
  const envValue = process.env[`INPUT_${name.toUpperCase()}`]
  if (envValue !== undefined) {
    return envValue
  }

  // Fallback to core.getInput (node actions)
  return core.getInput(name, { required })
}

// Utility function to safely log configuration details
export function logConfigDetails(config: Partial<Config>, hideTokens = true) {
  // Create a deep copy to avoid mutating the original config
  const safeConfig = JSON.parse(JSON.stringify(config))

  if (hideTokens) {
    if (safeConfig.gitlab?.token) safeConfig.gitlab.token = '***'
    if (safeConfig.github?.token) safeConfig.github.token = '***'
  }

  log.debug(
    `platforms: github=${Boolean(safeConfig.github?.enabled)}, gitlab=${Boolean(safeConfig.gitlab?.enabled)}`,
  )
  if (safeConfig.github?.sync) {
    log.debug(`github sync: ${JSON.stringify(safeConfig.github.sync)}`)
  }
  if (safeConfig.gitlab?.sync) {
    log.debug(`gitlab sync: ${JSON.stringify(safeConfig.gitlab.sync)}`)
  }
}
