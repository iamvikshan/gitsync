import { describe, expect, test, spyOn } from 'bun:test'
import * as core from '@actions/core'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { BranchHelper } from '../helpers/branchHelper'
import {
  buildGitAuthArgs,
  buildGitLabRemoteUrl,
  execGitSilent,
  redactSecrets,
} from './gitAuth'
import { buildConfig } from '../testUtils'

describe('gitAuth', () => {
  test('builds credential-free GitLab .git remote URL and resolves path via helper', async () => {
    const config = buildConfig({ projectId: 42 })
    config.gitlab.host = 'https://gitlab.example.com/'

    const helper = new BranchHelper(
      {} as never,
      'gitlab',
      { owner: '', repo: '' },
      config,
      async () => 42,
      async () => 'org/subteam/my-repo',
    )

    const resolvedPath = await (
      helper as unknown as {
        resolveGitLabRepoPath: () => Promise<string | null>
      }
    ).resolveGitLabRepoPath()
    expect(resolvedPath).toBe('org/subteam/my-repo')

    const remoteUrl = buildGitLabRemoteUrl(config.gitlab.host, resolvedPath!)
    expect(remoteUrl).toBe('https://gitlab.example.com/org/subteam/my-repo.git')
    expect(remoteUrl).not.toContain(config.gitlab.token!)
  })

  test('masks raw token, percent-encoded variant (@ -> %40), and base64 header via core.setSecret', () => {
    const setSecretSpy = spyOn(core, 'setSecret').mockImplementation(() => {})
    try {
      const token = 'glpat-custom@prefix:secret/123'
      const args = buildGitAuthArgs(
        'https://gitlab.example.com/org/repo.git',
        'oauth2',
        token,
      )

      const expectedBasic = Buffer.from(`oauth2:${token}`, 'utf8').toString(
        'base64',
      )
      expect(args).toEqual([
        '-c',
        `http.https://gitlab.example.com/.extraHeader=Authorization: Basic ${expectedBasic}`,
      ])

      const maskedValues = setSecretSpy.mock.calls.map(c => c[0])
      expect(maskedValues).toContain(token)
      expect(maskedValues).toContain(encodeURIComponent(token))
      expect(maskedValues).toContain(expectedBasic)
      expect(maskedValues).toContain(`Authorization: Basic ${expectedBasic}`)

      const leaked = `fatal: unable to access token=${token} enc=${encodeURIComponent(token)} b64=${expectedBasic}`
      const sanitized = redactSecrets(leaked, [token])
      expect(sanitized).not.toContain(token)
      expect(sanitized).not.toContain(encodeURIComponent(token))
      expect(sanitized).not.toContain(expectedBasic)
    } finally {
      setSecretSpy.mockRestore()
    }
  })

  test('execGitSilent works against a local bare repo and redacts secrets on failure', async () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'gitsync-git-test-'))
    const bareDir = path.join(tmpBase, 'bare.git')
    const workDir = path.join(tmpBase, 'work')
    fs.mkdirSync(bareDir)
    fs.mkdirSync(workDir)

    try {
      await execGitSilent(['init', '--bare'], bareDir)
      await execGitSilent(['init'], workDir)
      await execGitSilent(['remote', 'add', 'origin', bareDir], workDir)

      const gitConfig = fs.readFileSync(
        path.join(workDir, '.git', 'config'),
        'utf8',
      )
      expect(gitConfig).toContain(bareDir)

      await expect(
        execGitSilent(['fetch', 'origin', 'nonexistent-ref-xyz'], workDir, [
          'super@secret',
        ]),
      ).rejects.toThrow('git command failed')
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true })
    }
  })
})
