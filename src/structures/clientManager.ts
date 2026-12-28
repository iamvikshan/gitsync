// src/structures/clientManager.ts
import { Config } from '../../types'
import { GitHubClient } from './GitHub'
import { GitLabClient } from './GitLab'
import { createLogger } from '../utils/logger'
import { getGitHubRepo, getGitLabRepo } from '../utils/repoUtils'

const log = createLogger('client')

export class ClientManager {
  private static githubClient: GitHubClient
  private static gitlabClient: GitLabClient

  static getGitHubClient(config: Config): GitHubClient {
    if (!this.githubClient) {
      this.githubClient = new GitHubClient(config, getGitHubRepo(config))
    }
    return this.githubClient
  }

  static getGitLabClient(config: Config): GitLabClient {
    if (!this.gitlabClient) {
      if (config.gitlab?.projectId) {
        log.debug(
          `initializing GitLab client for project id ${config.gitlab.projectId}`,
        )
      } else {
        log.debug(
          `initializing GitLab client for ${config.gitlab?.owner || ''}/${config.gitlab?.repo || ''}`,
        )
      }
      const resolveVisibility = config.github?.enabled
        ? () => this.getGitHubClient(config).getVisibility()
        : undefined
      this.gitlabClient = new GitLabClient(
        config,
        getGitLabRepo(config),
        resolveVisibility,
      )
    }
    return this.gitlabClient
  }
}
