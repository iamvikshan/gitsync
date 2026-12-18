import * as core from '@actions/core'
import * as exec from '@actions/exec'
import * as path from 'path'
import * as fs from 'fs'
import { Repository, Config, Branch, BranchFilterOptions } from '../../types'
import { globToRegex } from '@src/utils/repoUtils'
import {
  formatGitLabHost,
  buildGitLabRemoteUrl,
  buildGitHubRemoteUrl,
  buildGitAuthArgs,
  execGitSilent,
} from '@src/utils/gitAuth'
import { GitHub } from '@actions/github/lib/utils'
import { Gitlab } from '@gitbeaker/core'

type PlatformClient = InstanceType<typeof GitHub> | Gitlab
type PlatformType = 'github' | 'gitlab'

export class BranchHelper {
  private repoPath: string | null = null

  constructor(
    private client: PlatformClient,
    private platform: PlatformType,
    private repo: Repository,
    private config: Config,
    private getProjectId?: () => Promise<number>,
    private getRepoPath?: () => Promise<string | null>,
  ) {}

  private formatGitLabHost(): string {
    return formatGitLabHost(this.config.gitlab.host)
  }

  private buildGitLabRemoteUrl(repoPath: string): string {
    return buildGitLabRemoteUrl(this.config.gitlab.host, repoPath)
  }

  private async resolveGitLabRepoPath(): Promise<string | null> {
    if (this.repoPath) {
      return this.repoPath
    }

    if (this.getRepoPath) {
      const resolved = await this.getRepoPath()
      if (resolved) {
        this.repoPath = resolved
        return this.repoPath
      }
    }

    const fromConfig = this.getRepoPathFromConfig()
    if (fromConfig) {
      this.repoPath = fromConfig
      return this.repoPath
    }

    if (this.config.gitlab?.projectId) {
      const host = this.formatGitLabHost()
      const headers: Record<string, string> = {}
      if (this.config.gitlab.token) {
        headers['PRIVATE-TOKEN'] = this.config.gitlab.token
      }
      const response = await fetch(
        `${host}/api/v4/projects/${this.config.gitlab.projectId}`,
        { headers },
      )
      if (response.ok) {
        const project = (await response.json()) as {
          path_with_namespace?: string
        }
        if (project.path_with_namespace) {
          this.repoPath = project.path_with_namespace
          return this.repoPath
        }
      }
    }

    return null
  }

  private getRepoPathFromConfig(): string | null {
    if (this.config.gitlab?.projectId) {
      return null
    }

    const owner = this.config.gitlab.owner
    const repo = this.config.gitlab.repo

    if (owner && repo) {
      return `${owner}/${repo}`
    }

    return null
  }

  async fetch(filterOptions?: BranchFilterOptions): Promise<Branch[]> {
    if (this.platform === 'github') {
      return this.fetchGitHub(filterOptions)
    } else {
      return this.fetchGitLab(filterOptions)
    }
  }

  private async fetchGitHub(
    filterOptions?: BranchFilterOptions,
  ): Promise<Branch[]> {
    const octokit = this.client as InstanceType<typeof GitHub>
    core.info('\x1b[36m🌿 Fetching GitHub Branches...\x1b[0m')

    const branches = await octokit.paginate(octokit.rest.repos.listBranches, {
      ...this.repo,
    })

    interface GitHubBranch {
      name: string
      commit: {
        sha: string
      }
      protected: boolean
    }

    let processedBranches: Branch[] = await Promise.all(
      branches.map(async (branch: GitHubBranch) => {
        let lastCommitDate: string | undefined
        try {
          const { data: commit } = await octokit.rest.git.getCommit({
            ...this.repo,
            commit_sha: branch.commit.sha,
          })
          lastCommitDate = commit.author.date
        } catch (error) {
          core.debug(`Failed to get commit date for ${branch.name}: ${error}`)
        }

        return {
          name: branch.name,
          sha: branch.commit.sha,
          protected: branch.protected,
          ...(lastCommitDate !== undefined && { lastCommitDate }),
        }
      }),
    )

    if (filterOptions) {
      if (filterOptions.includeProtected === false) {
        processedBranches = processedBranches.filter(
          branch => !branch.protected,
        )
      }
      if (filterOptions.pattern) {
        const regex = globToRegex(filterOptions.pattern)
        processedBranches = processedBranches.filter(branch =>
          regex.test(branch.name),
        )
        core.info(
          `\x1b[36m🔍 Filtering branches with pattern: ${filterOptions.pattern}\x1b[0m`,
        )
      }
    }

    core.info(
      `\x1b[32m✓ Branches Fetched: ${processedBranches.length} branches (${processedBranches.map((branch: Branch) => branch.name).join(', ')})\x1b[0m`,
    )
    return processedBranches
  }

  private async fetchGitLab(
    filterOptions?: BranchFilterOptions,
  ): Promise<Branch[]> {
    const gitlab = this.client as Gitlab
    core.info('\x1b[36m🌿 Fetching GitLab Branches...\x1b[0m')

    const projectId = await this.getProjectId!()
    const repo = await gitlab.Projects.show(projectId)
    if (repo && repo.path_with_namespace) {
      try {
        const decodedPath = decodeURIComponent(repo.path_with_namespace)
        this.repoPath = decodedPath
        core.debug(`Extracted repo path: ${this.repoPath}`)
      } catch (error) {
        const errMsg = (error && (error as Error).message) || String(error)
        core.warning(
          `Failed to decode repository path 'path_with_namespace'. Falling back to update() repo path resolution. Error: ${errMsg}`,
        )
      }
    } else {
      core.debug(
        "GitLab project does not have 'path_with_namespace'; will use fallback repo path resolution in update()",
      )
    }
    const branches = await gitlab.Branches.all(projectId)

    interface GitLabBranch {
      name: string
      commit: { id: string }
      protected: boolean
    }

    let processedBranches: Branch[] = await Promise.all(
      branches.map(async (branch: GitLabBranch) => {
        let lastCommitDate: string | undefined
        try {
          const commit = await gitlab.Commits.show(projectId, branch.commit.id)
          lastCommitDate = commit.created_at
        } catch (error) {
          core.debug(`Failed to get commit date for ${branch.name}: ${error}`)
        }

        return {
          name: branch.name,
          sha: branch.commit.id,
          protected: branch.protected,
          ...(lastCommitDate !== undefined && { lastCommitDate }),
        }
      }),
    )

    if (filterOptions) {
      if (filterOptions.includeProtected === false) {
        processedBranches = processedBranches.filter(
          branch => !branch.protected,
        )
      }

      if (filterOptions.pattern) {
        const regex = globToRegex(filterOptions.pattern)
        processedBranches = processedBranches.filter(branch =>
          regex.test(branch.name),
        )
        core.info(
          `\x1b[36m🔍 Filtering branches with pattern: ${filterOptions.pattern}\x1b[0m`,
        )
      }
    }

    core.info(
      `\x1b[32m✓ Branches Fetched: ${processedBranches.length} branches (${processedBranches.map((branch: Branch) => branch.name).join(', ')})\x1b[0m`,
    )
    return processedBranches
  }

  async update(name: string, commitSha: string): Promise<void> {
    if (this.platform === 'github') {
      return this.updateGitHub(name, commitSha)
    } else {
      return this.updateGitLab(name, commitSha)
    }
  }

  private async updateGitHub(name: string, commitSha: string): Promise<void> {
    const tmpDir = path.join(
      process.cwd(),
      `.tmp-git-${Date.now()}-${Math.random().toString(36).substring(2, 11)}`,
    )

    try {
      if (!fs.existsSync(tmpDir)) {
        fs.mkdirSync(tmpDir, { recursive: true })
      }

      await exec.exec('git', ['init', '--initial-branch=sync-main'], {
        cwd: tmpDir,
      })
      await exec.exec('git', ['config', 'user.name', 'gitsync'], {
        cwd: tmpDir,
      })
      await exec.exec(
        'git',
        ['config', 'user.email', 'gitsync@users.noreply.github.com'],
        { cwd: tmpDir },
      )

      const resolvedGitLabPath = await this.resolveGitLabRepoPath()
      if (!resolvedGitLabPath) {
        throw new Error('Could not determine GitLab repository path')
      }
      const secrets = [this.config.gitlab.token, this.config.github.token]
      const gitlabRemoteUrl = this.buildGitLabRemoteUrl(resolvedGitLabPath)

      await execGitSilent(
        ['remote', 'add', 'gitlab', gitlabRemoteUrl],
        tmpDir,
        secrets,
      )

      try {
        const gitlabAuthArgs = buildGitAuthArgs(
          gitlabRemoteUrl,
          'oauth2',
          this.config.gitlab.token,
        )
        await execGitSilent(
          [...gitlabAuthArgs, 'fetch', 'gitlab', commitSha],
          tmpDir,
          secrets,
        )
      } catch (fetchError) {
        throw new Error(
          `Failed to fetch commit ${commitSha} from GitLab: ${String(fetchError)}`,
          { cause: fetchError },
        )
      }

      const githubRemoteUrl = buildGitHubRemoteUrl(
        this.config.github.owner,
        this.config.github.repo,
      )
      await execGitSilent(
        ['remote', 'add', 'github', githubRemoteUrl],
        tmpDir,
        secrets,
      )

      try {
        const githubAuthArgs = buildGitAuthArgs(
          githubRemoteUrl,
          'x-access-token',
          this.config.github.token,
        )
        await execGitSilent(
          [
            ...githubAuthArgs,
            'push',
            '-f',
            'github',
            `${commitSha}:refs/heads/${name}`,
          ],
          tmpDir,
          secrets,
        )
      } catch (pushError) {
        const errorStr = String(pushError)
        if (errorStr.includes('workflow') && errorStr.includes('scope')) {
          throw new Error(
            `Failed to push to GitHub: Token lacks 'workflow' scope. Please use a Personal Access Token with workflow scope instead of GITHUB_TOKEN.`,
            { cause: pushError },
          )
        }
        throw new Error(
          `Failed to push branch ${name} to GitHub: ${errorStr}`,
          { cause: pushError },
        )
      }
    } catch (error) {
      throw new Error(
        `Failed to update branch ${name} on GitHub: ${String(error)}`,
        { cause: error },
      )
    } finally {
      if (fs.existsSync(tmpDir)) {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    }
  }

  private async updateGitLab(name: string, commitSha: string): Promise<void> {
    const resolvedPath = await this.resolveGitLabRepoPath()
    if (!resolvedPath) {
      throw new Error('Could not determine repository path')
    }
    const tmpDir = path.join(
      process.cwd(),
      `.tmp-git-${Date.now()}-${Math.random().toString(36).substring(2, 11)}`,
    )

    try {
      if (!fs.existsSync(tmpDir)) {
        fs.mkdirSync(tmpDir, { recursive: true })
      }

      await exec.exec('git', ['init', '--initial-branch=sync-main'], {
        cwd: tmpDir,
      })
      await exec.exec('git', ['config', 'user.name', 'gitsync'], {
        cwd: tmpDir,
      })
      await exec.exec(
        'git',
        ['config', 'user.email', 'gitsync@users.noreply.github.com'],
        { cwd: tmpDir },
      )

      const secrets = [this.config.gitlab.token, this.config.github.token]
      const githubRemoteUrl = buildGitHubRemoteUrl(
        this.config.github.owner,
        this.config.github.repo,
      )
      await execGitSilent(
        ['remote', 'add', 'github', githubRemoteUrl],
        tmpDir,
        secrets,
      )

      try {
        const githubAuthArgs = buildGitAuthArgs(
          githubRemoteUrl,
          'x-access-token',
          this.config.github.token,
        )
        await execGitSilent(
          [...githubAuthArgs, 'fetch', 'github', commitSha],
          tmpDir,
          secrets,
        )
      } catch (fetchError) {
        throw new Error(
          `Failed to fetch commit ${commitSha} from GitHub: ${String(fetchError)}`,
          { cause: fetchError },
        )
      }

      const gitlabRemoteUrl = this.buildGitLabRemoteUrl(resolvedPath)
      await execGitSilent(
        ['remote', 'add', 'gitlab', gitlabRemoteUrl],
        tmpDir,
        secrets,
      )

      try {
        const gitlabAuthArgs = buildGitAuthArgs(
          gitlabRemoteUrl,
          'oauth2',
          this.config.gitlab.token,
        )
        await execGitSilent(
          [
            ...gitlabAuthArgs,
            'push',
            '-f',
            'gitlab',
            `${commitSha}:refs/heads/${name}`,
          ],
          tmpDir,
          secrets,
        )
      } catch (pushError) {
        const errorStr = String(pushError)
        if (errorStr.includes('workflow') && errorStr.includes('scope')) {
          throw new Error(
            `Failed to push to GitLab: GitHub token lacks 'workflow' scope. Please use a Personal Access Token with workflow scope.`,
            { cause: pushError },
          )
        }
        throw new Error(
          `Failed to push branch ${name} to GitLab: ${errorStr}`,
          { cause: pushError },
        )
      }
    } catch (error) {
      throw new Error(
        `Failed to update branch ${name} on GitLab: ${String(error)}`,
        { cause: error },
      )
    } finally {
      if (fs.existsSync(tmpDir)) {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    }
  }

  async create(name: string, commitSha: string): Promise<void> {
    await this.update(name, commitSha)
  }

  async delete(name: string): Promise<void> {
    if (this.platform === 'gitlab') {
      try {
        const gitlab = this.client as Gitlab
        const projectId = await this.getProjectId!()
        await gitlab.Branches.remove(projectId, name)
        core.info(`✓ Deleted branch ${name} from GitLab`)
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : String(error)
        throw new Error(
          `Failed to delete branch ${name} from GitLab: ${errorMessage}`,
          { cause: error },
        )
      }
    } else {
      throw new Error('Branch deletion is only supported for GitLab')
    }
  }
}
