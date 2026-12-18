import { describe, expect, spyOn, test } from 'bun:test'
import * as core from '@actions/core'
import * as fs from 'fs'
import * as path from 'path'
import { createLogger } from './logger'

function collectTsFiles(dir: string): string[] {
  const results: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(fullPath))
    } else if (
      entry.isFile() &&
      entry.name.endsWith('.ts') &&
      !entry.name.endsWith('.test.ts') &&
      !entry.name.endsWith('.spec.ts') &&
      entry.name !== 'testUtils.ts'
    ) {
      results.push(fullPath)
    }
  }
  return results
}

describe('logger and log hygiene guardrails', () => {
  test('createLogger prefixes messages with scope and guarantees balanced groups on throw', async () => {
    const infoSpy = spyOn(core, 'info').mockImplementation(() => {})
    const debugSpy = spyOn(core, 'debug').mockImplementation(() => {})
    const warnSpy = spyOn(core, 'warning').mockImplementation(() => {})
    const errorSpy = spyOn(core, 'error').mockImplementation(() => {})
    const startSpy = spyOn(core, 'startGroup').mockImplementation(() => {})
    const endSpy = spyOn(core, 'endGroup').mockImplementation(() => {})

    try {
      const log = createLogger('sync')
      log.info('started')
      log.debug('details')
      log.warning('recoverable')
      log.error('fatal')

      expect(infoSpy).toHaveBeenCalledWith('[sync] started')
      expect(debugSpy).toHaveBeenCalledWith('[sync] details')
      expect(warnSpy).toHaveBeenCalledWith('[sync] recoverable')
      expect(errorSpy).toHaveBeenCalledWith('[sync] fatal')

      const result = await log.group('ok group', async () => 42)
      expect(result).toBe(42)
      expect(startSpy).toHaveBeenCalledWith('[sync] ok group')
      expect(endSpy).toHaveBeenCalledTimes(1)

      await expect(
        log.group('failing group', async () => {
          throw new Error('boom')
        }),
      ).rejects.toThrow('boom')
      expect(startSpy).toHaveBeenCalledWith('[sync] failing group')
      expect(endSpy).toHaveBeenCalledTimes(2)
    } finally {
      infoSpy.mockRestore()
      debugSpy.mockRestore()
      warnSpy.mockRestore()
      errorSpy.mockRestore()
      startSpy.mockRestore()
      endSpy.mockRestore()
    }
  })

  test('debugGroup gates group wrappers on core.isDebug() for sync/async returns and errors', async () => {
    let debugEnabled = false
    const isDebugSpy = spyOn(core, 'isDebug').mockImplementation(
      () => debugEnabled,
    )
    const startSpy = spyOn(core, 'startGroup').mockImplementation(() => {})
    const endSpy = spyOn(core, 'endGroup').mockImplementation(() => {})

    try {
      const log = createLogger('branches')

      // Debug OFF: executes fn without opening or closing a group
      expect(log.debugGroup('hidden sync', () => 7)).toBe(7)
      expect(await log.debugGroup('hidden async', async () => 'ok')).toBe('ok')
      expect(() =>
        log.debugGroup('hidden throw', () => {
          throw new Error('sync err')
        }),
      ).toThrow('sync err')
      await expect(
        log.debugGroup('hidden reject', async () => {
          throw new Error('async err')
        }),
      ).rejects.toThrow('async err')
      expect(startSpy).not.toHaveBeenCalled()
      expect(endSpy).not.toHaveBeenCalled()

      // Debug ON: opens and always closes in finally for sync/async returns and errors
      debugEnabled = true
      expect(log.debugGroup('shown sync', () => 9)).toBe(9)
      expect(await log.debugGroup('shown async', async () => 'done')).toBe(
        'done',
      )
      expect(() =>
        log.debugGroup('shown throw', () => {
          throw new Error('sync boom')
        }),
      ).toThrow('sync boom')
      await expect(
        log.debugGroup('shown reject', async () => {
          throw new Error('async boom')
        }),
      ).rejects.toThrow('async boom')

      expect(startSpy).toHaveBeenCalledTimes(4)
      expect(endSpy).toHaveBeenCalledTimes(4)
      expect(startSpy).toHaveBeenCalledWith('[branches] shown sync')
    } finally {
      isDebugSpy.mockRestore()
      startSpy.mockRestore()
      endSpy.mockRestore()
    }
  })

  test('src/ contains zero emojis, zero ANSI escape codes, and raw core groups only inside utils/logger.ts', () => {
    const srcRoot = path.resolve(import.meta.dir, '..')
    const files = collectTsFiles(srcRoot)
    const emojiPattern =
      /\p{Extended_Pictographic}|[\u{1F100}-\u{1F2FF}\u2713\u2714\u2716\uFE0F]/u
    const ansiPattern =
      /(?:\x1b|\x9b|\\x1b\[|\\u001b\[|\\033\[)[0-9;?]*[ -/]*[@-~]?/i

    const violations: string[] = []
    let loggerStartGroups = 0
    let loggerEndGroups = 0

    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8')
      const rel = path.relative(srcRoot, file).replace(/\\/g, '/')

      if (emojiPattern.test(content)) {
        violations.push(`${rel}: contains literal emoji`)
      }
      if (ansiPattern.test(content)) {
        violations.push(`${rel}: contains raw ANSI escape code`)
      }

      const starts = (content.match(/\bcore\.startGroup\(/g) ?? []).length
      const ends = (content.match(/\bcore\.endGroup\(/g) ?? []).length

      if (rel === 'utils/logger.ts') {
        loggerStartGroups += starts
        loggerEndGroups += ends
      } else {
        if (starts > 0 || ends > 0) {
          violations.push(
            `${rel}: uses raw core.startGroup/core.endGroup (${starts}/${ends}) instead of logger.group/debugGroup`,
          )
        }
      }
    }

    expect(violations).toEqual([])
    expect(loggerStartGroups).toBeGreaterThan(0)
    expect(loggerStartGroups).toBe(loggerEndGroups)
  })
})
