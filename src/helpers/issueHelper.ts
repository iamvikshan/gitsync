import * as core from '@actions/core'
import { IssueSchema } from '@gitbeaker/rest'
import { Repository, Config, Issue, Comment } from '../../types'
import { LabelHelper } from '@/src/utils/labelsUtils'
import { GitHub } from '@actions/github/lib/utils'
import { Gitlab } from '@gitbeaker/core'

type PlatformClient = InstanceType<typeof GitHub> | Gitlab
type PlatformType = 'github' | 'gitlab'

const GITHUB_FETCH_CONCURRENCY = 5

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return []
  const results = new Array<R>(items.length)
  let nextIndex = 0
  const workerCount = Math.min(Math.max(1, concurrency), items.length)

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const currentIndex = nextIndex++
        results[currentIndex] = await mapper(items[currentIndex]!)
      }
    }),
  )

  return results
}

export class IssueHelper {
  constructor(
    private client: PlatformClient,
    private platform: PlatformType,
    private repo: Repository,
    private config: Config,
    private getProjectId?: () => Promise<number>,
    private getRepoUrl?: () => Promise<string>,
  ) {}

  private isIssueSyncActive(): boolean {
    const gh = this.config.github.sync?.issues
    const gl = this.config.gitlab.sync?.issues
    return Boolean(
      gh?.enabled ||
      gl?.enabled ||
      gh?.comments?.enabled ||
      gl?.comments?.enabled,
    )
  }

  private isIssueCommentSyncActive(): boolean {
    if (this.platform === 'github') {
      return Boolean(this.config.github.sync?.issues.comments?.enabled)
    }
    return Boolean(this.config.gitlab.sync?.issues.comments?.enabled)
  }

  async syncIssues(options?: { includeComments?: boolean }): Promise<Issue[]> {
    if (this.platform === 'github') {
      return this.syncGitHubIssues(options)
    } else {
      return this.syncGitLabIssues(options)
    }
  }

  private async syncGitHubIssues(options?: {
    includeComments?: boolean
  }): Promise<Issue[]> {
    if (!this.isIssueSyncActive()) {
      return []
    }

    try {
      const octokit = this.client as InstanceType<typeof GitHub>
      core.info('\x1b[36m❗ Fetching GitHub Issues...\x1b[0m')

      const issues = await octokit.paginate(octokit.rest.issues.listForRepo, {
        ...this.repo,
        state: 'all',
        per_page: 100,
      })

      const shouldFetchComments =
        options?.includeComments ?? this.isIssueCommentSyncActive()

      const filteredIssues = issues.filter(issue => !issue.pull_request)
      const processedIssues: Issue[] = await mapWithConcurrency(
        filteredIssues,
        GITHUB_FETCH_CONCURRENCY,
        async (issue): Promise<Issue> => {
          let comments: Comment[] = []

          if (shouldFetchComments) {
            comments = await this.fetchGitHubIssueComments(issue.number)
          }

          const rawLabels = issue.labels.map(label =>
            typeof label === 'string' ? label : (label.name ?? ''),
          )

          return {
            title: issue.title,
            body: issue.body || '',
            labels: LabelHelper.combineLabels(rawLabels, 'github'),
            number: issue.number,
            state: issue.state === 'closed' ? 'closed' : 'open',
            comments,
          }
        },
      )

      core.info(
        `\x1b[32m✓ Issues Fetched: ${processedIssues.length} total issues\x1b[0m`,
      )
      return processedIssues
    } catch (error) {
      core.warning(
        `\x1b[31m❌ Failed to Fetch GitHub Issues: ${error instanceof Error ? error.message : String(error)}\x1b[0m`,
      )
      return []
    }
  }

  private async syncGitLabIssues(options?: {
    includeComments?: boolean
  }): Promise<Issue[]> {
    if (!this.isIssueSyncActive()) {
      return []
    }

    try {
      const gitlab = this.client as Gitlab
      core.info('\x1b[36m❗ Fetching GitLab Issues...\x1b[0m')
      const projectId = await this.getProjectId!()

      const issues = await gitlab.Issues.all({
        projectId: projectId,
      })

      const shouldFetchComments =
        options?.includeComments ?? this.isIssueCommentSyncActive()

      let resolvedRepoUrl: string | null = null
      if (shouldFetchComments && issues.length > 0) {
        resolvedRepoUrl = await this.resolveGitLabRepoUrlOnce()
      }

      const processedIssues = await Promise.all(
        issues.map(async (issue: IssueSchema) => {
          let comments: Comment[] = []

          if (shouldFetchComments) {
            comments = await this.fetchGitLabIssueComments(
              projectId,
              issue.iid,
              resolvedRepoUrl,
            )
          }

          return {
            title: issue.title,
            body: issue.description || '',
            labels: LabelHelper.combineLabels(issue.labels, 'gitlab'),
            number: issue.iid,
            state: (issue.state === 'opened' ? 'open' : 'closed') as
              | 'open'
              | 'closed',
            comments,
          }
        }),
      )

      core.info(
        `\x1b[32m✓ Issues Fetched: ${processedIssues.length} total issues\x1b[0m`,
      )
      return processedIssues
    } catch (error) {
      core.warning(
        `\x1b[31m❌ Failed to Fetch GitLab Issues: ${error instanceof Error ? error.message : String(error)}\x1b[0m`,
      )
      return []
    }
  }

  async fetchIssueComments(
    issueNumber: number,
    projectId?: number,
  ): Promise<Comment[]> {
    if (this.platform === 'github') {
      return this.fetchGitHubIssueComments(issueNumber)
    } else {
      if (projectId === undefined) {
        projectId = await this.getProjectId!()
      }
      return this.fetchGitLabIssueComments(projectId, issueNumber)
    }
  }

  async fetchIssueCommentsStrict(
    issueNumber: number,
    options?: { includeSourceUrl?: boolean },
  ): Promise<Comment[]> {
    const includeSourceUrl = options?.includeSourceUrl ?? false
    if (this.platform === 'github') {
      return this.fetchGitHubIssueCommentsStrict(issueNumber)
    } else {
      const projectId = await this.getProjectId!()
      return this.fetchGitLabIssueCommentsStrict(
        projectId,
        issueNumber,
        includeSourceUrl ? undefined : null,
      )
    }
  }

  private async fetchGitHubIssueCommentsStrict(
    issueNumber: number,
  ): Promise<Comment[]> {
    const octokit = this.client as InstanceType<typeof GitHub>
    const comments = await octokit.paginate(octokit.rest.issues.listComments, {
      ...this.repo,
      issue_number: issueNumber,
      per_page: 100,
    })

    return comments.map((comment): Comment => ({
      id: comment.id,
      body: comment.body ?? '',
      author: comment.user?.login ?? '',
      createdAt: comment.created_at,
      updatedAt: comment.updated_at,
      sourceUrl: comment.html_url,
    }))
  }

  private async fetchGitHubIssueComments(
    issueNumber: number,
  ): Promise<Comment[]> {
    try {
      return await this.fetchGitHubIssueCommentsStrict(issueNumber)
    } catch (error) {
      core.warning(
        `Failed to fetch comments for issue #${issueNumber}: ${error instanceof Error ? error.message : String(error)}`,
      )
      return []
    }
  }

  private async resolveGitLabRepoUrlOnce(): Promise<string | null> {
    if (this.getRepoUrl) {
      try {
        return await this.getRepoUrl()
      } catch (urlError) {
        core.warning(
          `Failed to resolve GitLab repository URL for issue comments: ${
            urlError instanceof Error ? urlError.message : String(urlError)
          }`,
        )
        return null
      }
    }
    if (this.config.gitlab.owner && this.config.gitlab.repo) {
      const fallbackHost = (
        this.config.gitlab.host || 'https://gitlab.com'
      ).replace(/\/+$/, '')
      return `${fallbackHost}/${this.config.gitlab.owner}/${this.config.gitlab.repo}`
    }
    return null
  }

  private async fetchGitLabIssueCommentsStrict(
    projectId: number,
    issueIid: number,
    preResolvedRepoUrl?: string | null,
  ): Promise<Comment[]> {
    const gitlab = this.client as Gitlab
    const notes = await gitlab.IssueNotes.all(projectId, issueIid)
    const repoUrl =
      preResolvedRepoUrl !== undefined
        ? preResolvedRepoUrl || undefined
        : (await this.resolveGitLabRepoUrlOnce()) || undefined

    return notes
      .filter(note => !note.system)
      .map((note): Comment => ({
        id: note.id,
        body: note.body || '',
        author: note.author?.username || '',
        createdAt: String(note.created_at),
        updatedAt: String(note.updated_at),
        ...(repoUrl
          ? { sourceUrl: `${repoUrl}/-/issues/${issueIid}#note_${note.id}` }
          : {}),
      }))
  }

  private async fetchGitLabIssueComments(
    projectId: number,
    issueIid: number,
    preResolvedRepoUrl?: string | null,
  ): Promise<Comment[]> {
    try {
      return await this.fetchGitLabIssueCommentsStrict(
        projectId,
        issueIid,
        preResolvedRepoUrl,
      )
    } catch (error) {
      core.warning(
        `Failed to fetch comments for issue #${issueIid}: ${error instanceof Error ? error.message : String(error)}`,
      )
      return []
    }
  }

  async createIssue(issue: Issue): Promise<number | undefined> {
    if (this.platform === 'github') {
      return this.createGitHubIssue(issue)
    } else {
      return this.createGitLabIssue(issue)
    }
  }

  private async createGitHubIssue(issue: Issue): Promise<number | undefined> {
    try {
      const octokit = this.client as InstanceType<typeof GitHub>
      const normalizedLabels = LabelHelper.combineLabels(issue.labels, 'github')

      const { data: created } = await octokit.rest.issues.create({
        ...this.repo,
        title: issue.title,
        body: issue.body,
        labels: normalizedLabels,
      })

      if (issue.state === 'closed' && created.number) {
        await octokit.rest.issues.update({
          ...this.repo,
          issue_number: created.number,
          state: 'closed',
        })
      }

      return created.number
    } catch (error) {
      throw new Error(
        `Failed to create issue "${issue.title}": ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      )
    }
  }

  private async createGitLabIssue(issue: Issue): Promise<number | undefined> {
    try {
      const gitlab = this.client as Gitlab
      const projectId = await this.getProjectId!()
      const normalizedLabels = LabelHelper.combineLabels(issue.labels, 'gitlab')

      const createdIssue = await gitlab.Issues.create(projectId, issue.title, {
        description: issue.body,
        labels: LabelHelper.formatForGitLab(normalizedLabels),
      })

      // Close the issue if needed (must be done after creation)
      if (issue.state === 'closed' && createdIssue.iid) {
        await gitlab.Issues.edit(projectId, createdIssue.iid, {
          stateEvent: 'close',
        })
      }

      return createdIssue.iid
    } catch (error) {
      throw new Error(
        `Failed to create issue "${issue.title}": ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      )
    }
  }

  async updateIssue(issueNumber: number, issue: Issue): Promise<void> {
    if (this.platform === 'github') {
      return this.updateGitHubIssue(issueNumber, issue)
    } else {
      return this.updateGitLabIssue(issueNumber, issue)
    }
  }

  private async updateGitHubIssue(
    issueNumber: number,
    issue: Issue,
  ): Promise<void> {
    try {
      const octokit = this.client as InstanceType<typeof GitHub>
      const normalizedLabels = LabelHelper.combineLabels(issue.labels, 'github')

      await octokit.rest.issues.update({
        ...this.repo,
        issue_number: issueNumber,
        title: issue.title,
        body: issue.body,
        labels: normalizedLabels,
        ...(issue.state !== undefined && { state: issue.state }),
      })
    } catch (error) {
      throw new Error(
        `Failed to update issue #${issueNumber}: ${
          error instanceof Error ? error.message : String(error)
        }`,
        { cause: error },
      )
    }
  }

  private async updateGitLabIssue(
    issueNumber: number,
    issue: Issue,
  ): Promise<void> {
    try {
      const gitlab = this.client as Gitlab
      const projectId = await this.getProjectId!()
      const normalizedLabels = LabelHelper.combineLabels(issue.labels, 'gitlab')

      await gitlab.Issues.edit(projectId, issueNumber, {
        title: issue.title,
        description: issue.body,
        labels: LabelHelper.formatForGitLab(normalizedLabels),
        stateEvent: issue.state === 'closed' ? 'close' : 'reopen',
      })
    } catch (error) {
      throw new Error(
        `Failed to update issue #${issueNumber}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      )
    }
  }

  async createIssueComment(issueNumber: number, body: string): Promise<void> {
    if (this.platform === 'github') {
      return this.createGitHubIssueComment(issueNumber, body)
    } else {
      return this.createGitLabIssueComment(issueNumber, body)
    }
  }

  private async createGitHubIssueComment(
    issueNumber: number,
    body: string,
  ): Promise<void> {
    try {
      const octokit = this.client as InstanceType<typeof GitHub>
      await octokit.rest.issues.createComment({
        ...this.repo,
        issue_number: issueNumber,
        body,
      })
    } catch (error) {
      throw new Error(
        `Failed to create comment on issue #${issueNumber}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      )
    }
  }

  private async createGitLabIssueComment(
    issueNumber: number,
    body: string,
  ): Promise<void> {
    try {
      const gitlab = this.client as Gitlab
      const projectId = await this.getProjectId!()
      await gitlab.IssueNotes.create(projectId, issueNumber, body)
    } catch (error) {
      throw new Error(
        `Failed to create comment on issue #${issueNumber}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      )
    }
  }

  async updateIssueComment(
    issueNumber: number,
    commentId: number,
    body: string,
  ): Promise<void> {
    if (this.platform === 'github') {
      return this.updateGitHubIssueComment(commentId, body)
    } else {
      return this.updateGitLabIssueComment(issueNumber, commentId, body)
    }
  }

  private async updateGitHubIssueComment(
    commentId: number,
    body: string,
  ): Promise<void> {
    try {
      const octokit = this.client as InstanceType<typeof GitHub>
      await octokit.rest.issues.updateComment({
        ...this.repo,
        comment_id: commentId,
        body,
      })
    } catch (error) {
      throw new Error(
        `Failed to update comment #${commentId}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      )
    }
  }

  private async updateGitLabIssueComment(
    issueNumber: number,
    noteId: number,
    body: string,
  ): Promise<void> {
    try {
      const gitlab = this.client as Gitlab
      const projectId = await this.getProjectId!()
      await gitlab.IssueNotes.edit(projectId, issueNumber, noteId, {
        body,
      })
    } catch (error) {
      throw new Error(
        `Failed to update comment #${noteId} on issue #${issueNumber}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      )
    }
  }
}
