import { describe, expect, spyOn, test } from 'bun:test'
import * as core from '@actions/core'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { getConfig } from '../config'
import { loadConfig } from './loader'

describe('loadConfig and getConfig', () => {
  test('loadConfig throws ECFG02 without calling core.setFailed for empty file and non-object YAML config', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitsync-loader-'))
    const emptyPath = path.join(tmpDir, 'empty.yml')
    const arrayPath = path.join(tmpDir, 'array.yml')
    fs.writeFileSync(emptyPath, '   \n\t  ', 'utf8')
    fs.writeFileSync(arrayPath, '- item1\n- item2\n', 'utf8')

    const prevConfigPath = process.env.INPUT_CONFIG_PATH
    const setFailedSpy = spyOn(core, 'setFailed').mockImplementation(() => {})

    try {
      process.env.INPUT_CONFIG_PATH = emptyPath
      await expect(loadConfig()).rejects.toThrow('Empty configuration file')

      process.env.INPUT_CONFIG_PATH = arrayPath
      await expect(loadConfig()).rejects.toThrow(
        'Empty or invalid configuration',
      )

      expect(setFailedSpy).toHaveBeenCalledTimes(0)
    } finally {
      setFailedSpy.mockRestore()
      if (prevConfigPath === undefined) delete process.env.INPUT_CONFIG_PATH
      else process.env.INPUT_CONFIG_PATH = prevConfigPath
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('loadConfig and getConfig throw formatted ZodError without calling core.setFailed (single reporting boundary in run)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitsync-zod-'))
    const invalidFile = path.join(tmpDir, 'invalid.yml')
    fs.writeFileSync(
      invalidFile,
      [
        'github:',
        '  enabled: true',
        '  sync:',
        '    issues:',
        '      comments:',
        '        attribution:',
        '          format: invalid-format',
        'gitlab:',
        '  enabled: false',
      ].join('\n'),
      'utf8',
    )

    const prevConfigPath = process.env.INPUT_CONFIG_PATH
    const setFailedSpy = spyOn(core, 'setFailed').mockImplementation(() => {})

    try {
      process.env.INPUT_CONFIG_PATH = invalidFile
      await expect(loadConfig()).rejects.toThrow('config validation failed:')
      await expect(getConfig()).rejects.toThrow('config validation failed:')
      expect(setFailedSpy).not.toHaveBeenCalled()
    } finally {
      setFailedSpy.mockRestore()
      if (prevConfigPath === undefined) delete process.env.INPUT_CONFIG_PATH
      else process.env.INPUT_CONFIG_PATH = prevConfigPath
      process.exitCode = 0
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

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
})
