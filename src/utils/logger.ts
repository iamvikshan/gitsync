import * as core from '@actions/core'

export interface ScopedLogger {
  info(message: string): void
  debug(message: string): void
  warning(message: string): void
  error(message: string): void
  setFailed(message: string): void
  group<T>(title: string, fn: () => Promise<T> | T): Promise<T>
}

export function createLogger(scope: string): ScopedLogger {
  const prefix = `[${scope}]`

  return {
    info: (message: string) => core.info(`${prefix} ${message}`),
    debug: (message: string) => core.debug(`${prefix} ${message}`),
    warning: (message: string) => core.warning(`${prefix} ${message}`),
    error: (message: string) => core.error(`${prefix} ${message}`),
    setFailed: (message: string) => core.setFailed(`${prefix} ${message}`),
    group: async <T>(title: string, fn: () => Promise<T> | T): Promise<T> => {
      core.startGroup(`${prefix} ${title}`)
      try {
        return await fn()
      } finally {
        core.endGroup()
      }
    },
  }
}
