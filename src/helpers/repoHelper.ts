import { Repository } from '../../types'
import { createLogger } from '../utils/logger'

import { GitHub } from '@actions/github/lib/utils'
import { Gitlab } from '@gitbeaker/core'

const log = createLogger('repo')

type PlatformClient = InstanceType<typeof GitHub> | Gitlab
type PlatformType = 'github' | 'gitlab'
type GitLabVisibility = 'private' | 'internal' | 'public'
type GitLabNamespaceInfo =
  | { id: number; type: 'group'; visibility?: GitLabVisibility }
  | { type: 'personal' }
  | { type: 'unknown' }

export class RepoHelper {
  constructor(
    private client: PlatformClient,
    private platform: PlatformType,
    private repo: Repository,
    private resolveVisibility?: () => Promise<'public' | 'private'>,
  ) {}

  async createIfNotExists(): Promise<boolean | number> {
    if (this.platform === 'github') {
      return this.createGitHubRepoIfNotExists()
    } else {
      return this.createGitLabProjectIfNotExists()
    }
  }

  private async createGitHubRepoIfNotExists(): Promise<boolean> {
    try {
      const octokit = this.client as InstanceType<typeof GitHub>
      await octokit.rest.repos.get({ ...this.repo })
      return false
    } catch (error: unknown) {
      const status = (error as { status?: number })?.status
      if (status === 404) {
        return await this.createGitHubRepository()
      }
      throw error
    }
  }

  private async createGitHubRepository(): Promise<boolean> {
    try {
      const octokit = this.client as InstanceType<typeof GitHub>
      log.info(
        `GitHub repository ${this.repo.owner}/${this.repo.repo} not found, creating it`,
      )

      const isOrg = await this.isGitHubOrganizationRepo()

      const repoConfig = {
        name: this.repo.repo,
        private: true,
        description:
          'Repository automatically created by gitsync for synchronization',
        auto_init: true,
        has_issues: true,
        has_projects: false,
        has_wiki: false,
      }

      if (isOrg) {
        await octokit.rest.repos.createInOrg({
          org: this.repo.owner,
          ...repoConfig,
        })
      } else {
        await octokit.rest.repos.createForAuthenticatedUser(repoConfig)
      }

      log.info(`created GitHub repository ${this.repo.owner}/${this.repo.repo}`)
      return true
    } catch (error: unknown) {
      const err = error as { status?: number; message?: string }
      if (err?.status === 403) {
        throw new Error(
          `Insufficient permissions to create repository ${this.repo.owner}/${this.repo.repo}. ` +
            'Ensure your token has the required "repo" scope.',
          { cause: error },
        )
      } else if (err?.status === 422) {
        throw new Error(
          `Repository name "${this.repo.repo}" conflicts or validation failed. ` +
            'This typically means the repository exists but is inaccessible due to permissions.',
          { cause: error },
        )
      } else {
        throw new Error(
          `Failed to create repository ${this.repo.owner}/${this.repo.repo}: ${
            err?.message || 'Unknown error'
          }`,
          { cause: error },
        )
      }
    }
  }

  private async isGitHubOrganizationRepo(): Promise<boolean> {
    try {
      const octokit = this.client as InstanceType<typeof GitHub>
      await octokit.rest.orgs.get({ org: this.repo.owner })
      return true
    } catch (error: unknown) {
      if ((error as { status?: number })?.status === 404) {
        return false
      }
      log.debug(
        `Could not determine if ${this.repo.owner} is an organization, assuming personal repository`,
      )
      return false
    }
  }

  private async createGitLabProjectIfNotExists(): Promise<number> {
    try {
      const gitlab = this.client as Gitlab
      const path = `${this.repo.owner}/${this.repo.repo}`
      const project = await gitlab.Projects.show(path)

      if (!project?.id) {
        throw new Error('Project ID not found in response')
      }

      return project.id
    } catch (error: unknown) {
      if (this.isNotFoundError(error)) {
        return await this.createGitLabProject()
      }
      throw error
    }
  }

  private async createGitLabProject(): Promise<number> {
    try {
      const gitlab = this.client as Gitlab
      log.info(
        `GitLab project ${this.repo.owner}/${this.repo.repo} not found, creating it`,
      )

      let visibility: GitLabVisibility = 'private'
      if (this.resolveVisibility) {
        try {
          visibility =
            (await this.resolveVisibility()) === 'public' ? 'public' : 'private'
        } catch (error) {
          log.warning(
            `failed to resolve target visibility for ${this.repo.owner}/${this.repo.repo}, defaulting to private: ${
              error instanceof Error ? error.message : String(error)
            }`,
          )
        }
      }

      const namespaceInfo = await this.findGitLabNamespace()

      if (
        visibility === 'public' &&
        namespaceInfo.type === 'group' &&
        namespaceInfo.visibility &&
        namespaceInfo.visibility !== 'public'
      ) {
        log.warning(
          `GitLab group ${this.repo.owner} has visibility "${namespaceInfo.visibility}"; clamping new project visibility from "public" to "${namespaceInfo.visibility}"`,
        )
        visibility = namespaceInfo.visibility
      } else if (visibility !== 'private' && namespaceInfo.type === 'unknown') {
        log.warning(
          `could not verify target namespace for ${this.repo.owner}/${this.repo.repo}; defaulting new project visibility to "private"`,
        )
        visibility = 'private'
      }

      const buildPayload = (targetVisibility: GitLabVisibility) => ({
        name: this.repo.repo,
        path: this.repo.repo,
        visibility: targetVisibility,
        description:
          'Repository automatically created by gitsync for synchronization',
        initializeWithReadme: false,
        issuesAccessLevel: 'enabled' as const,
        mergeRequestsAccessLevel: 'enabled' as const,
        wikiAccessLevel: 'disabled' as const,
        snippetsAccessLevel: 'disabled' as const,
        containerRegistryAccessLevel: 'disabled' as const,
        onlyAllowMergeIfPipelineSucceeds: false,
        onlyAllowMergeIfAllDiscussionsAreResolved: false,
        ...(namespaceInfo.type === 'group' && {
          namespaceId: namespaceInfo.id,
        }),
      })

      let finalVisibility = visibility
      let createdProject
      try {
        createdProject = await gitlab.Projects.create(
          buildPayload(finalVisibility),
        )
      } catch (createError) {
        if (
          finalVisibility !== 'private' &&
          this.isVisibilityRestrictionError(createError)
        ) {
          log.warning(
            `GitLab rejected visibility "${finalVisibility}" for ${this.repo.owner}/${this.repo.repo}; retrying as "private"`,
          )
          finalVisibility = 'private'
          createdProject = await gitlab.Projects.create(buildPayload('private'))
        } else {
          throw createError
        }
      }

      if (!createdProject?.id) {
        throw new Error('Failed to get project ID from created project')
      }

      log.info(
        `created GitLab project ${this.repo.owner}/${this.repo.repo} (${finalVisibility})`,
      )
      return createdProject.id
    } catch (error: unknown) {
      const status = this.getErrorStatus(error)
      const err = error as { message?: string }
      if (status === 403) {
        throw new Error(
          `Insufficient permissions to create project ${this.repo.owner}/${this.repo.repo}. ` +
            'Ensure your token has the required "api" scope.',
          { cause: error },
        )
      } else if (status === 400) {
        throw new Error(
          `Project name "${this.repo.repo}" conflicts or validation failed. ` +
            'This typically means the project exists but is inaccessible due to permissions.',
          { cause: error },
        )
      } else {
        throw new Error(
          `Failed to create project ${this.repo.owner}/${this.repo.repo}: ${
            err?.message || 'Unknown error'
          }`,
          { cause: error },
        )
      }
    }
  }

  private getErrorStatus(error: unknown): number | undefined {
    const err = error as {
      status?: number
      response?: { status?: number }
      cause?: { status?: number; response?: { status?: number } }
    }
    return (
      err?.cause?.response?.status ??
      err?.response?.status ??
      err?.cause?.status ??
      err?.status
    )
  }

  private hasVisibilityValidationKey(value: unknown): boolean {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return false
    }
    const record = value as Record<string, unknown>
    if ('visibility_level' in record || 'visibility' in record) {
      return true
    }
    return (
      this.hasVisibilityValidationKey(record.message) ||
      this.hasVisibilityValidationKey(record.error)
    )
  }

  private isVisibilityRestrictionError(error: unknown): boolean {
    const status = this.getErrorStatus(error)
    if (status !== 400 && status !== 403) {
      return false
    }

    const err = error as {
      description?: unknown
      message?: unknown
      cause?: { description?: unknown }
    }

    const candidates = [
      err?.cause?.description,
      err?.description,
      err?.message,
    ].filter(
      (value): value is string => typeof value === 'string' && value.length > 0,
    )

    const restrictionPattern =
      /\bvisibility(?:_level)?\b[^.\n]*(?:restricted|not allowed|cannot be|forbidden|disabled)|(?:restricted|not allowed|cannot be|forbidden|disabled)[^.\n]*\bvisibility(?:_level)?\b/i

    for (const text of candidates) {
      const trimmed = text.trim()
      if (trimmed.startsWith('{')) {
        try {
          const parsed: unknown = JSON.parse(trimmed)
          if (this.hasVisibilityValidationKey(parsed)) {
            return true
          }
        } catch {
          // fall through to text match
        }
      }
      if (restrictionPattern.test(text)) {
        return true
      }
    }

    return false
  }

  private isNotFoundError(error: unknown): boolean {
    const status = this.getErrorStatus(error)
    if (status !== undefined) {
      return status === 404
    }
    const err = error as { message?: string }
    const msg = (err?.message || String(error)).toLowerCase()
    return msg.includes('404') || msg.includes('not found')
  }

  private async findGitLabNamespace(): Promise<GitLabNamespaceInfo> {
    try {
      const gitlab = this.client as Gitlab
      const configuredOwner = this.repo.owner.trim()

      // 1. Check if the owner is a group namespace
      try {
        const group = await gitlab.Groups.show(configuredOwner)
        if (group?.id) {
          const rawVis = (group as { visibility?: unknown }).visibility
          const visibility: GitLabVisibility | undefined =
            rawVis === 'private' || rawVis === 'internal' || rawVis === 'public'
              ? rawVis
              : undefined
          log.debug(
            `found group namespace: ${configuredOwner} (ID: ${group.id}${
              visibility ? `, visibility: ${visibility}` : ''
            })`,
          )
          return visibility
            ? { id: group.id, type: 'group', visibility }
            : { id: group.id, type: 'group' }
        }
      } catch (error) {
        if (!this.isNotFoundError(error)) {
          log.warning(
            `group lookup for ${configuredOwner} failed with non-404 error (${
              error instanceof Error ? error.message : String(error)
            }), using default namespace`,
          )
          return { type: 'unknown' }
        }
        log.debug(
          `${configuredOwner} is not a group, checking personal namespace: ${error}`,
        )
      }

      // 2. For personal namespaces, verify the owner matches the authenticated user.
      //    We skip namespace_id entirely for personal namespaces because GitLab
      //    user IDs are not valid namespace IDs — omitting it lets GitLab default
      //    to the authenticated user's personal namespace.
      let currentUser: { username?: string } | undefined
      try {
        currentUser = await gitlab.Users.showCurrentUser()
      } catch (error) {
        log.debug(`Could not get current user: ${error}`)
      }

      if (currentUser?.username) {
        if (
          currentUser.username.trim().toLowerCase() ===
          configuredOwner.toLowerCase()
        ) {
          log.debug(`using personal namespace for user ${configuredOwner}`)
          return { type: 'personal' }
        }

        // Owner doesn't match the authenticated user and isn't a group
        throw new Error(
          `Namespace mismatch: configured owner "${configuredOwner}" does not match ` +
            `the authenticated GitLab user "${currentUser.username}" and is not a group. ` +
            `Cannot create projects in another user's namespace. ` +
            `Please ensure the gitlab.owner matches your GitLab username or is a group you have access to.`,
        )
      }

      log.warning(
        `Could not determine namespace for ${this.repo.owner}, using default namespace`,
      )
      return { type: 'unknown' }
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.startsWith('Namespace mismatch:')
      ) {
        throw error
      }
      log.warning(
        `Error during namespace resolution for ${this.repo.owner}: ${
          error instanceof Error ? error.message : 'Unknown error'
        }, using default namespace`,
      )
      return { type: 'unknown' }
    }
  }
}
