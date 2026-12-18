import { Config } from '../types'
import { loadConfig } from '@/src/handlers/loader'
import { validateConfig } from '@/src/handlers/validator'

export async function getConfig(): Promise<Config> {
  // Load and validate configuration
  const config = await loadConfig()
  await validateConfig(config)
  return config
}
