import * as core from '@actions/core'
import * as exec from '@actions/exec'

export function formatGitLabHost(rawHost?: string): string {
  let host = (rawHost || 'https://gitlab.com').replace(/\/+$/, '')
  if (!host.startsWith('http://') && !host.startsWith('https://')) {
    host = `https://${host}`
  }
  return host
}

export function buildGitLabRemoteUrl(
  rawHost: string | undefined,
  repoPath: string,
): string {
  const cleanPath = repoPath.replace(/^\/+/, '').replace(/\.git$/, '')
  return new URL(`${formatGitLabHost(rawHost)}/${cleanPath}.git`).toString()
}

export function buildGitHubRemoteUrl(owner: string, repo: string): string {
  return new URL(`https://github.com/${owner}/${repo}.git`).toString()
}

export function maskTokenVariants(token: string): void {
  if (!token) return
  core.setSecret(token)
  const encoded = encodeURIComponent(token)
  if (encoded !== token) {
    core.setSecret(encoded)
  }
}

export function buildGitAuthArgs(
  remoteUrl: string,
  username: string,
  token?: string,
): string[] {
  if (!token) {
    return []
  }

  maskTokenVariants(token)
  const basic = Buffer.from(`${username}:${token}`, 'utf8').toString('base64')
  const header = `Authorization: Basic ${basic}`
  core.setSecret(basic)
  core.setSecret(header)

  const origin = new URL(remoteUrl).origin
  return ['-c', `http.${origin}/.extraHeader=${header}`]
}

export function redactSecrets(
  text: string,
  secrets: (string | undefined)[],
): string {
  let sanitized = text
  for (const secret of secrets) {
    if (!secret) continue
    sanitized = sanitized.split(secret).join('***')
    const encoded = encodeURIComponent(secret)
    if (encoded !== secret) {
      sanitized = sanitized.split(encoded).join('***')
    }
    const basic = Buffer.from(`oauth2:${secret}`, 'utf8').toString('base64')
    sanitized = sanitized.split(basic).join('***')
    const ghBasic = Buffer.from(`x-access-token:${secret}`, 'utf8').toString(
      'base64',
    )
    sanitized = sanitized.split(ghBasic).join('***')
  }
  return sanitized
}

export async function execGitSilent(
  args: string[],
  cwd: string,
  secrets: (string | undefined)[] = [],
): Promise<{ stdout: string; stderr: string }> {
  let stdout = ''
  let stderr = ''

  const exitCode = await exec.exec('git', args, {
    cwd,
    silent: true,
    ignoreReturnCode: true,
    listeners: {
      stdout: (data: Buffer) => {
        stdout += data.toString()
      },
      stderr: (data: Buffer) => {
        stderr += data.toString()
      },
    },
  })

  if (exitCode !== 0) {
    const safeStderr = redactSecrets(stderr.trim(), secrets)
    throw new Error(
      `git command failed with exit code ${exitCode}${safeStderr ? `: ${safeStderr}` : ''}`,
    )
  }

  return { stdout, stderr }
}
