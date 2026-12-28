import { createLogger } from '../utils/logger'
import { Gitlab } from '@gitbeaker/rest'
import {
  Repository,
  Config,
  IClient,
  BranchFilterOptions,
  Issue,
  PullRequest,
  Release,
  ReleaseAsset,
  Tag,
} from '../../types'
import {
  BranchHelper,
  IssueHelper,
  PullRequestHelper,
  ReleaseHelper,
  TagHelper,
  PermsHelper,
  RepoHelper,
} from '@/src/helpers'
import { ErrorCodes } from '@/src/utils/errorCodes'

const log = createLogger('gitlab')

export class GitLabClient implements IClient {
  public config: Config
  public repo: Repository
  private gitlab
  public branches: BranchHelper
  public issues: IssueHelper
  public mergeRequest: PullRequestHelper
  public release: ReleaseHelper
  public tags: TagHelper
  private projectId: number | null = null
  private projectIdPromise: Promise<number> | null = null
  private projectInfo: {
    id: number
    pathWithNamespace: string
    webUrl: string
    description: string | null
  } | null = null
  private projectInfoPromise: Promise<{
    id: number
    pathWithNamespace: string
    webUrl: string
    description: string | null
  }> | null = null
  private perms: PermsHelper
  private projectCreator: RepoHelper

  constructor(
    config: Config,
    repo: Repository,
    resolveVisibility?: () => Promise<'public' | 'private'>,
  ) {
    this.config = config
    this.repo = repo
    if (!config.gitlab?.token) {
      throw new Error(`${ErrorCodes.EGLAB}: GitLab token is required`)
    }

    const host = this.formatHostUrl(config.gitlab.host || 'gitlab.com')
    log.debug(`initializing client for host ${host}`)

    this.gitlab = new Gitlab({
      token: config.gitlab.token,
      host,
    })

    // Initialize helpers with project metadata resolvers
    this.branches = new BranchHelper(
      this.gitlab,
      'gitlab',
      this.repo,
      this.config,
      () => this.getProjectId(),
      async () => (await this.resolveProjectInfo()).pathWithNamespace || null,
    )
    this.issues = new IssueHelper(
      this.gitlab,
      'gitlab',
      this.repo,
      this.config,
      () => this.getProjectId(),
      async () => (await this.resolveProjectInfo()).webUrl,
    )
    this.mergeRequest = new PullRequestHelper(
      this.gitlab,
      'gitlab',
      this.repo,
      this.config,
      () => this.getProjectId(),
      async () => (await this.resolveProjectInfo()).webUrl,
    )
    this.perms = new PermsHelper(
      this.gitlab,
      'gitlab',
      this.repo,
      this.config,
      () => this.getProjectId(),
    )
    this.release = new ReleaseHelper(
      this.gitlab,
      'gitlab',
      this.repo,
      this.config,
      () => this.getProjectId(),
    )
    this.tags = new TagHelper(
      this.gitlab,
      'gitlab',
      this.repo,
      this.config,
      () => this.getProjectId(),
    )
    this.projectCreator = new RepoHelper(
      this.gitlab,
      'gitlab',
      this.repo,
      resolveVisibility,
    )
    this.projectId = config.gitlab.projectId || null

    log.debug('client initialized')
  }

  private formatHostUrl(host: string): string {
    host = host.replace(/\/+$/, '')
    if (!host.startsWith('http://') && !host.startsWith('https://')) {
      host = `https://${host}`
    }
    return host
  }

  private async getProjectId(): Promise<number> {
    if (this.projectId) {
      return this.projectId
    }

    if (this.projectIdPromise) {
      return this.projectIdPromise
    }

    this.projectIdPromise = (async () => {
      try {
        if (this.config.gitlab?.projectId) {
          this.projectId = this.config.gitlab.projectId
          return this.projectId
        }

        // Try to create project if it doesn't exist, then get the project ID
        const result = await this.projectCreator.createIfNotExists()
        this.projectId = typeof result === 'number' ? result : null
        if (!this.projectId) {
          throw new Error('Failed to get project ID')
        }
        log.debug(`project ID retrieved: ${this.projectId}`)
        return this.projectId
      } catch (error) {
        throw new Error(
          `Failed to fetch project ID for ${this.repo.owner}/${this.repo.repo}: ${
            error instanceof Error ? error.message : 'Unknown error'
          }`,
          { cause: error },
        )
      }
    })().finally(() => {
      this.projectIdPromise = null
    })

    return this.projectIdPromise
  }

  private async resolveProjectInfo(): Promise<{
    id: number
    pathWithNamespace: string
    webUrl: string
    description: string | null
  }> {
    if (this.projectInfo) {
      return this.projectInfo
    }

    if (this.projectInfoPromise) {
      return this.projectInfoPromise
    }

    this.projectInfoPromise = (async () => {
      const projectId = await this.getProjectId()
      const host = this.formatHostUrl(this.config.gitlab.host || 'gitlab.com')
      const fallbackPath =
        this.repo.owner && this.repo.repo
          ? `${this.repo.owner}/${this.repo.repo}`
          : ''

      try {
        const project = await this.gitlab.Projects.show(projectId)
        const pathWithNamespace =
          (typeof project.path_with_namespace === 'string'
            ? project.path_with_namespace
            : '') || fallbackPath
        const webUrl =
          (typeof project.web_url === 'string' && project.web_url
            ? project.web_url.replace(/\/+$/, '')
            : '') || (pathWithNamespace ? `${host}/${pathWithNamespace}` : host)

        this.projectInfo = {
          id: projectId,
          pathWithNamespace,
          webUrl,
          description:
            typeof project.description === 'string'
              ? project.description
              : null,
        }
        return this.projectInfo
      } catch (error) {
        const errMsg = error instanceof Error ? error.message : String(error)
        if (!fallbackPath) {
          throw new Error(
            `Failed to resolve GitLab project metadata for projectId ${projectId}: ${errMsg}`,
            { cause: error },
          )
        }
        log.warning(
          `failed to fetch GitLab project metadata for ${fallbackPath} (ID: ${projectId}): ${errMsg}. Using configured path fallback.`,
        )
        this.projectInfo = {
          id: projectId,
          pathWithNamespace: fallbackPath,
          webUrl: `${host}/${fallbackPath}`,
          description: null,
        }
        return this.projectInfo
      }
    })().finally(() => {
      this.projectInfoPromise = null
    })

    return this.projectInfoPromise
  }

  /**
   * Get repository information
   * @returns Repository details including URL
   */
  async getRepoInfo() {
    const info = await this.resolveProjectInfo()
    let owner = this.repo.owner
    let repo = this.repo.repo

    if ((!owner || !repo) && info.pathWithNamespace) {
      const lastSlash = info.pathWithNamespace.lastIndexOf('/')
      if (lastSlash > 0) {
        owner = info.pathWithNamespace.slice(0, lastSlash)
        repo = info.pathWithNamespace.slice(lastSlash + 1)
      }
    }

    return {
      owner,
      repo,
      description: info.description,
      url: info.webUrl,
    }
  }

  async getProjectDescription(): Promise<string | null> {
    const info = await this.resolveProjectInfo()
    return info.description
  }

  async updateProjectDescription(description: string): Promise<void> {
    try {
      const projectId = await this.getProjectId()
      await this.gitlab.Projects.edit(projectId, { description })
      if (this.projectInfo) {
        this.projectInfo.description = description
      }
    } catch {
      // Silent failure - description sync is not critical
    }
  }

  async validateAccess(): Promise<void> {
    return this.perms.validateAccess()
  }

  // Delegate to branch helper
  async fetchBranches(filterOptions?: BranchFilterOptions) {
    return this.branches.fetch(filterOptions)
  }

  async createBranch(name: string, commitSha: string) {
    return this.branches.create(name, commitSha)
  }

  async updateBranch(name: string, commitSha: string) {
    return this.branches.update(name, commitSha)
  }

  async deleteBranch(name: string) {
    return this.branches.delete(name)
  }

  async commitExists(commitSha: string): Promise<boolean> {
    try {
      const projectId = await this.getProjectId()
      await this.gitlab.Commits.show(projectId, commitSha)
      return true
    } catch (error) {
      return false
    }
  }

  async getRecentCommits(
    branchName: string,
    limit: number,
  ): Promise<unknown[]> {
    try {
      const projectId = await this.getProjectId()
      const commits = await this.gitlab.Commits.all(projectId, {
        refName: branchName,
        perPage: limit,
      })
      return commits
    } catch (error) {
      throw new Error(`Failed to get recent commits: ${error}`, {
        cause: error,
      })
    }
  }

  async getCommitDetails(
    commitSha: string,
  ): Promise<{ sha: string; date: string } | null> {
    try {
      const projectId = await this.getProjectId()
      const commit = await this.gitlab.Commits.show(projectId, commitSha)
      return {
        sha: commitSha,
        date: commit.created_at,
      }
    } catch (error) {
      log.debug(`Failed to get commit details for ${commitSha}: ${error}`)
      return null
    }
  }

  // Delegate to pull request helper
  async syncPullRequests(options?: {
    includeComments?: boolean
    strict?: boolean
  }) {
    return this.mergeRequest.syncPullRequests(options)
  }

  async createPullRequest(pr: PullRequest) {
    return this.mergeRequest.createPullRequest(pr)
  }

  async updatePullRequest(number: number, pr: PullRequest) {
    return this.mergeRequest.updatePullRequest(number, pr)
  }

  async updatePullRequestDescription(number: number, description: string) {
    return this.mergeRequest.updatePullRequestDescription(number, description)
  }

  async closePullRequest(number: number) {
    return this.mergeRequest.closePullRequest(number)
  }

  // Delegate to issue helper
  async syncIssues(options?: { includeComments?: boolean; strict?: boolean }) {
    return this.issues.syncIssues(options)
  }

  async createIssue(issue: Issue) {
    return this.issues.createIssue(issue)
  }

  async updateIssue(issueNumber: number, issue: Issue) {
    return this.issues.updateIssue(issueNumber, issue)
  }

  // Delegate to release helper
  async syncReleases() {
    return this.release.syncReleases()
  }

  async createRelease(release: Release) {
    return this.release.createRelease(release)
  }

  async updateRelease(release: Release) {
    return this.release.updateRelease(release)
  }

  async downloadReleaseAsset(releaseId: string, asset: ReleaseAsset) {
    return this.release.downloadReleaseAsset(releaseId, asset)
  }

  async uploadReleaseAsset(
    releaseId: string,
    asset: ReleaseAsset,
    content?: Buffer,
  ) {
    return this.release.uploadReleaseAsset(releaseId, asset, content)
  }

  // Delegate to tag helper
  async syncTags() {
    return this.tags.syncTags()
  }

  async createTag(tag: Tag) {
    return this.tags.createTag(tag)
  }

  async updateTag(tag: Tag) {
    return this.tags.updateTag(tag)
  }
}
