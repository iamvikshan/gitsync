import { describe, expect, test } from 'bun:test'
import { CommentFormatter, getCommentSyncOptions } from './commentUtils'
import { parseSyncMeta } from './syncMetadata'
import { GitHubClient } from '../structures/GitHub'
import { GitLabClient } from '../structures/GitLab'
import { buildConfig, buildEnabledConfig } from '../testUtils'

describe('CommentFormatter', () => {
  test('detects synced comments and extracts original ID across all 3 formats even without sourceLink', () => {
    for (const format of ['quoted', 'inline', 'minimal'] as const) {
      const config = buildEnabledConfig({ format, includeSourceLink: false })
      const ghClient = new GitHubClient(config, {
        owner: 'octocat',
        repo: 'hello-world',
      })
      const options = getCommentSyncOptions(config, 'issues', 'github')

      const formatted = CommentFormatter.formatSyncedComment(
        {
          id: 505,
          body: 'hello world',
          author: 'alice',
          createdAt: '2026-01-01T00:00:00Z',
        },
        ghClient,
        12,
        options,
      )

      expect(CommentFormatter.isCommentSynced(formatted)).toBe(true)
      expect(parseSyncMeta(formatted)).toEqual({
        platform: 'github',
        type: 'comment',
        id: 505,
      })
      // Deterministic update check ignores different cross-platform updatedAt timestamps
      expect(
        CommentFormatter.needsCommentUpdate(formatted, {
          id: 9001,
          body: formatted,
          author: 'bot',
          createdAt: '2026-01-02T00:00:00Z',
          updatedAt: '2026-01-03T00:00:00Z',
        }),
      ).toBe(false)
    }
  })

  test('does not misclassify ordinary comments mentioning "Comment by @" or "Synced from GitHub"', () => {
    expect(
      CommentFormatter.isCommentSynced(
        'I saw Comment by @alice and Synced from GitHub in the docs',
      ),
    ).toBe(false)
  })

  test('CommentFormatter neutralizes GitLab quick actions on GitHub -> GitLab comments without altering paths or code blocks', () => {
    const config = buildConfig({
      ghIssues: true,
      ghIssueComments: true,
      glIssues: true,
      glIssueComments: true,
    })
    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const glClient = new GitLabClient(config, {
      owner: 'gl-user',
      repo: 'hello-world',
    })

    const comment = {
      id: 901,
      author: 'alice',
      body: [
        'Please review',
        '/close',
        '  /label ~urgent',
        '/api/v1/users stays intact',
        '```sh',
        '/close',
        '```',
        '',
        '    /reopen',
      ].join('\n'),
    }

    const minimalToGL = CommentFormatter.formatSyncedComment(
      comment,
      ghClient,
      1,
      {
        enabled: true,
        attribution: {
          includeAuthor: false,
          includeTimestamp: false,
          includeSourceLink: false,
          format: 'minimal',
        },
        handleUpdates: true,
        preserveFormatting: false,
        syncReplies: true,
      },
    )
    expect(minimalToGL).toContain('\n\\/close\n')
    expect(minimalToGL).toContain('\n  \\/label ~urgent\n')
    expect(minimalToGL).toContain('\n/api/v1/users stays intact\n')
    expect(minimalToGL).toContain('```sh\n/close\n```')
    expect(minimalToGL).toContain('\n    /reopen\n')

    // GitLab -> GitHub comments do not get backslash-escaped
    const minimalToGH = CommentFormatter.formatSyncedComment(
      comment,
      glClient,
      1,
      {
        enabled: true,
        attribution: {
          includeAuthor: false,
          includeTimestamp: false,
          includeSourceLink: false,
          format: 'minimal',
        },
        handleUpdates: true,
        preserveFormatting: false,
        syncReplies: true,
      },
    )
    expect(minimalToGH).toContain('\n/close\n')
    expect(minimalToGH).not.toContain('\\/close')
  })

  test('neutralizeGitLabQuickActions handles CommonMark paragraph-interrupting headings, setext underlines, and HTML-comment fences', () => {
    const config = buildConfig()
    const ghClient = new GitHubClient(config, {
      owner: 'octocat',
      repo: 'hello-world',
    })
    const minimalOpts = {
      enabled: true,
      attribution: {
        includeAuthor: false,
        includeTimestamp: false,
        includeSourceLink: false,
        format: 'minimal' as const,
      },
      handleUpdates: true,
      preserveFormatting: false,
      syncReplies: true,
    }

    const headingBypass = CommentFormatter.formatSyncedComment(
      {
        id: 201,
        author: 'alice',
        body: '`example\n# Heading\n/close\ntail`',
      },
      ghClient,
      1,
      minimalOpts,
    )
    expect(headingBypass).toContain('# Heading\n\\/close\ntail`')

    const setextBypass = CommentFormatter.formatSyncedComment(
      {
        id: 202,
        author: 'alice',
        body: '`example\n===\n/close\ntail`',
      },
      ghClient,
      1,
      minimalOpts,
    )
    expect(setextBypass).toContain('===\n\\/close\ntail`')

    const htmlCommentFenceBypass = CommentFormatter.formatSyncedComment(
      {
        id: 203,
        author: 'alice',
        body: '<!--\n~~~\n-->\n/close\n~~~',
      },
      ghClient,
      1,
      minimalOpts,
    )
    expect(htmlCommentFenceBypass).toContain('-->\n\\/close\n~~~')

    // Escaped backtick before multiline inline code span fails closed so GitLab extractor cannot run /close
    const escapedBacktickBypass = CommentFormatter.formatSyncedComment(
      {
        id: 204,
        author: 'alice',
        body: '\\` literal\n`foo\n/close\nbar`',
      },
      ghClient,
      1,
      minimalOpts,
    )
    expect(escapedBacktickBypass).toContain('`foo\n\\/close\nbar`')
  })
})
