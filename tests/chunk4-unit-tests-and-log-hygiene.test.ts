import { describe, expect, spyOn, test } from 'bun:test'
import * as core from '@actions/core'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { loadConfig } from '../src/handlers/loader'
import { validateConfig } from '../src/handlers/validator/configValidator'
import { getDefaultConfig } from '../src/utils/defaults'
import { LabelHelper } from '../src/utils/labelsUtils'
import { createLogger } from '../src/utils/logger'

function collectTsFiles(dir: string): string[] {
  const results: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(fullPath))
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      results.push(fullPath)
    }
  }
  return results
}

describe('#99 logger and log hygiene guardrails', () => {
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

  test('src/ contains zero emojis, zero ANSI escape codes, and balanced core groups', () => {
    const srcRoot = path.resolve(import.meta.dir, '../src')
    const files = collectTsFiles(srcRoot)
    const emojiPattern =
      /\p{Extended_Pictographic}|[\u{1F100}-\u{1F2FF}\u2713\u2714\u2716\uFE0F]/u
    const ansiPattern = /\\x1b\[[0-9;]*m/

    const violations: string[] = []
    let startGroups = 0
    let endGroups = 0

    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8')
      const rel = path.relative(srcRoot, file)

      if (emojiPattern.test(content)) {
        violations.push(`${rel}: contains literal emoji`)
      }
      if (ansiPattern.test(content)) {
        violations.push(`${rel}: contains raw ANSI escape code`)
      }

      startGroups += (content.match(/\bcore\.startGroup\(/g) ?? []).length
      endGroups += (content.match(/\bcore\.endGroup\(/g) ?? []).length
    }

    expect(violations).toEqual([])
    expect(startGroups).toBe(endGroups)
  })
})

describe('#99 core config loader, validator, and label unit tests', () => {
  test('loadConfig throws ECFG02 for an empty config file and loads valid YAML', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitsync-cfg-'))
    const emptyFile = path.join(tmpDir, 'empty.yml')
    const validFile = path.join(tmpDir, 'valid.yml')
    fs.writeFileSync(emptyFile, '   \n  ', 'utf8')
    fs.writeFileSync(
      validFile,
      [
        'github:',
        '  enabled: true',
        '  owner: octocat',
        '  repo: hello-world',
        '  sync:',
        '    issues:',
        '      enabled: true',
        'gitlab:',
        '  enabled: true',
        '  owner: gl-user',
        '  repo: hello-world',
      ].join('\n'),
      'utf8',
    )

    const prevConfigPath = process.env.INPUT_CONFIG_PATH
    const prevGh = process.env.GITHUB_TOKEN
    const prevGl = process.env.INPUT_GITLAB_TOKEN
    const prevGlEnv = process.env.GITLAB_TOKEN

    try {
      process.env.GITHUB_TOKEN = 'gh-test-token'
      process.env.INPUT_GITLAB_TOKEN = 'gl-test-token'

      process.env.INPUT_CONFIG_PATH = emptyFile
      await expect(loadConfig()).rejects.toThrow('Empty configuration file')

      process.env.INPUT_CONFIG_PATH = validFile
      const loaded = await loadConfig()
      expect(loaded.github.enabled).toBe(true)
      expect(loaded.github.owner).toBe('octocat')
      expect(loaded.github.sync?.issues?.enabled).toBe(true)
      expect(loaded.github.sync?.branches?.enabled).toBe(true)
    } finally {
      if (prevConfigPath === undefined) delete process.env.INPUT_CONFIG_PATH
      else process.env.INPUT_CONFIG_PATH = prevConfigPath
      if (prevGh === undefined) delete process.env.GITHUB_TOKEN
      else process.env.GITHUB_TOKEN = prevGh
      if (prevGl === undefined) delete process.env.INPUT_GITLAB_TOKEN
      else process.env.INPUT_GITLAB_TOKEN = prevGl
      if (prevGlEnv === undefined) delete process.env.GITLAB_TOKEN
      else process.env.GITLAB_TOKEN = prevGlEnv
      process.exitCode = 0
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('validateConfig auto-enables branches for PRs and tags for releases, but not branches for issues', async () => {
    const prevGh = process.env.GITHUB_TOKEN
    const prevGl = process.env.INPUT_GITLAB_TOKEN
    const prevGlEnv = process.env.GITLAB_TOKEN

    try {
      process.env.GITHUB_TOKEN = 'gh-test-token'
      process.env.INPUT_GITLAB_TOKEN = 'gl-test-token'

      const issueOnly = getDefaultConfig()
      issueOnly.github.enabled = true
      issueOnly.github.owner = 'octocat'
      issueOnly.github.repo = 'hello-world'
      issueOnly.gitlab.enabled = true
      issueOnly.gitlab.owner = 'gl-user'
      issueOnly.gitlab.repo = 'hello-world'
      issueOnly.github.sync!.issues.enabled = true
      issueOnly.github.sync!.branches.enabled = false
      issueOnly.github.sync!.pullRequests.enabled = false

      const validatedIssues = await validateConfig(issueOnly)
      expect(validatedIssues.github.sync?.branches?.enabled).toBe(false)

      const prAndRelease = getDefaultConfig()
      prAndRelease.github.enabled = true
      prAndRelease.github.owner = 'octocat'
      prAndRelease.github.repo = 'hello-world'
      prAndRelease.gitlab.enabled = true
      prAndRelease.gitlab.owner = 'gl-user'
      prAndRelease.gitlab.repo = 'hello-world'
      prAndRelease.github.sync!.pullRequests.enabled = true
      prAndRelease.github.sync!.branches.enabled = false
      prAndRelease.github.sync!.releases.enabled = true
      prAndRelease.github.sync!.tags.enabled = false

      const validatedPR = await validateConfig(prAndRelease)
      expect(validatedPR.github.sync?.branches?.enabled).toBe(true)
      expect(validatedPR.github.sync?.tags?.enabled).toBe(true)
    } finally {
      if (prevGh === undefined) delete process.env.GITHUB_TOKEN
      else process.env.GITHUB_TOKEN = prevGh
      if (prevGl === undefined) delete process.env.INPUT_GITLAB_TOKEN
      else process.env.INPUT_GITLAB_TOKEN = prevGl
      if (prevGlEnv === undefined) delete process.env.GITLAB_TOKEN
      else process.env.GITLAB_TOKEN = prevGlEnv
      process.exitCode = 0
    }
  })

  test('LabelHelper compares label sets order-insensitively and deduplicates combined labels', () => {
    expect(LabelHelper.areLabelsEqual(['bug', 'p1'], ['p1', 'bug'])).toBe(true)
    expect(LabelHelper.areLabelsEqual(['bug'], ['enhancement'])).toBe(false)

    const combined = LabelHelper.combineLabels(
      ['bug', { name: 'bug' }, { name: 'urgent' }],
      'github',
    )
    expect(combined).toContain('bug')
    expect(combined).toContain('urgent')
    expect(combined.filter(l => l === 'bug')).toHaveLength(1)
  })
})
