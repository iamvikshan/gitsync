import { createLogger } from '../utils/logger'

const log = createLogger('config')
import * as fs from 'fs'
import * as yaml from 'js-yaml'
import { ConfigSchema, Config } from '../../types'
import { ZodError } from 'zod'
import { getDefaultConfig } from '@utils/defaults'
import { getActionInput, logConfigDetails } from './inputs'
import { processConfig } from './reason'
import { validateConfig } from './validator'
import { ErrorCodes } from '../utils/errorCodes'
import { mergeWithDefaults } from '../utils/configMerger'

/**
 * Normalize YAML arrays that might be parsed as objects
 * This handles cases where YAML arrays like ["item1", "item2"] get parsed as objects
 */
function normalizeYamlArrays(obj: unknown): unknown {
  if (Array.isArray(obj)) {
    return obj.map(normalizeYamlArrays)
  }

  if (obj && typeof obj === 'object') {
    const result: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(obj)) {
      // Check if this looks like an array that was parsed as an object
      if (
        key === 'labels' &&
        value &&
        typeof value === 'object' &&
        !Array.isArray(value)
      ) {
        const values = Object.values(value)
        // If all values are strings and keys are numeric-like, convert to array
        if (values.every(v => typeof v === 'string')) {
          const keys = Object.keys(value)
          const isNumericKeys = keys.every(k => /^\d+$/.test(k))
          if (isNumericKeys) {
            result[key] = values
            continue
          }
        }
      }
      result[key] = normalizeYamlArrays(value)
    }
    return result
  }

  return obj
}

export async function loadConfig(): Promise<Config> {
  return log.group('configuration loading', async () => {
    try {
      const CONFIG_PATH = getActionInput('CONFIG_PATH', false)
      const configPath = CONFIG_PATH || '.github/sync-config.yml'
      const defaultConfig = getDefaultConfig()

      if (CONFIG_PATH) {
        log.debug(`using custom config file: ${CONFIG_PATH}`)
      }

      if (!fs.existsSync(configPath)) {
        log.warning(
          `${ErrorCodes.EFS01}: config not found at ${configPath}, using defaults`,
        )
        const validatedConfig = await validateConfig(defaultConfig)
        logConfigDetails(validatedConfig)
        return validatedConfig
      }

      const configContent = fs.readFileSync(configPath, 'utf8')

      if (!configContent.trim()) {
        throw new Error(`${ErrorCodes.ECFG02}: Empty configuration file.`)
      }

      let parsedConfig: Record<string, unknown>

      try {
        parsedConfig = yaml.load(configContent) as Record<string, unknown>
      } catch (yamlError) {
        log.warning(
          `${ErrorCodes.ECFG01}: yaml parsing error: ${(yamlError as Error).message}`,
        )
        const fixedContent = configContent
          .replace(/:\s*([truefals]{4,})\s*$/gim, ': $1')
          .replace(/^\s*([^:]+?)\s*[=]\s*(.+)$/gm, '$1: $2')

        try {
          parsedConfig = yaml.load(fixedContent) as Record<string, unknown>
          log.warning('auto-repaired yaml syntax errors')
        } catch {
          throw yamlError
        }
      }

      const normalized = normalizeYamlArrays(parsedConfig)

      if (
        !normalized ||
        typeof normalized !== 'object' ||
        Array.isArray(normalized) ||
        Object.keys(normalized).length === 0
      ) {
        throw new Error(`${ErrorCodes.ECFG02}: Empty or invalid configuration.`)
      }
      parsedConfig = normalized as Record<string, unknown>

      const reasonedConfig = processConfig(parsedConfig)

      try {
        const mergedConfig = mergeWithDefaults(reasonedConfig, defaultConfig)
        const config = ConfigSchema.parse(mergedConfig)
        const validatedConfig = await validateConfig(config)
        logConfigDetails(validatedConfig)
        log.info(`loaded config from ${configPath}`)
        return validatedConfig
      } catch (error) {
        if (error instanceof ZodError) {
          const errorMessages = error.issues
            .map(err => `${err.path.join('.')}: ${err.message}`)
            .join('\n')
          log.setFailed(`config validation failed:\n${errorMessages}`)
          throw error
        }
        throw error
      }
    } catch (error) {
      if (error instanceof Error) {
        log.setFailed(`failed to load config: ${error.message}`)
      } else {
        log.setFailed('unexpected error loading config')
      }
      throw error
    }
  })
}
