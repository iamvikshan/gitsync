import { describe, expect, test } from 'bun:test'
import { buildSocialOperations, executeSocialOperations } from './socialSync'
import { GitHubClient } from '../structures/GitHub'
import { GitLabClient } from '../structures/GitLab'
import { buildConfig } from '../testUtils'

describe('socialSync', () => {
  test('enables reverse comment-only pass when entity sync is one-way GH -> GL', () => {
    const config = buildConfig({
      ghIssues: true,
      ghIssueComments: true,
      glIssues: false,
      glIssueComments: true,
      ghPRs: true,
      ghPRComments: true,
      glPRs: false,
      glPRComments: true,
    })

    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const glClient = new GitLabClient(config, {
      owner: 'gl-user',
      repo: 'hello-world',
    })

    const { entityOperations, commentOnlyOperations } = buildSocialOperations(
      config,
      ghClient,
      glClient,
    )

    expect(
      entityOperations.filter(op => op.enabled).map(op => op.name),
    ).toEqual(['Pull Requests (GitHub -> GitLab)', 'Issues (GitHub -> GitLab)'])

    expect(
      commentOnlyOperations.filter(op => op.enabled).map(op => op.name),
    ).toEqual([
      'Pull Request Comments (GitLab -> GitHub)',
      'Issue Comments (GitLab -> GitHub)',
    ])
  })

  test('executeSocialOperations runs entity operations before comment-only passes', async () => {
    const order: string[] = []
    const results = await executeSocialOperations(
      [
        {
          name: 'Issues (GitHub -> GitLab)',
          enabled: true,
          operation: async () => {
            order.push('entity')
          },
        },
      ],
      [
        {
          name: 'Issue Comments (GitLab -> GitHub)',
          enabled: true,
          operation: async () => {
            order.push('comments-only')
          },
        },
      ],
    )

    expect(order).toEqual(['entity', 'comments-only'])
    expect(results.map(r => r.status)).toEqual(['success', 'success'])
  })
})
